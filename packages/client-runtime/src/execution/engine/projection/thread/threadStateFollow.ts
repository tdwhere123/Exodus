import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadStreamItem,
} from "@exodus/contracts/execution";
import type {
  EnvironmentId as EnvironmentIdType,
  ThreadId as ThreadIdType,
} from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ConnectionWakeups from "../../../../host/connection/supervisor/wakeups.ts";
import * as EnvironmentSupervisor from "../../../../host/connection/supervisor/supervisor.ts";
import {
  isAuthorizationFailure,
  subscribeDynamicWithInput,
  subscriptionRetryDelay,
} from "../../../../transport/rpc/client.ts";
import { EMPTY_THREAD_HISTORY_META, type ThreadHistoryMeta } from "./threadHistoryMerge.ts";
import * as ThreadSnapshotLoader from "../threadSnapshotHttp.ts";
import { type EnvironmentThreadState } from "../threadState.ts";
import {
  THREAD_SYNC_ERROR,
  formatThreadError,
  type ThreadResumeCache,
} from "./threadStateHelpers.ts";

const THREAD_SUBSCRIPTION_RETRY_DELAY = "250 millis";

export interface ThreadFollowContext {
  readonly environmentId: EnvironmentIdType;
  readonly threadId: ThreadIdType;
  readonly supervisor: Context.Service.Shape<typeof EnvironmentSupervisor.EnvironmentSupervisor>;
  readonly snapshotLoader: Context.Service.Shape<typeof ThreadSnapshotLoader.ThreadSnapshotLoader>;
  readonly state: SubscriptionRef.SubscriptionRef<EnvironmentThreadState>;
  readonly lastSequence: SubscriptionRef.SubscriptionRef<number>;
  readonly awaitingCompletion: Ref.Ref<boolean>;
  readonly applyLock: Semaphore.Semaphore;
  readonly canLoadHistory: boolean;
  readonly resumeCache: ThreadResumeCache | undefined;
  readonly owner: object;
  readonly forceSnapshot: Ref.Ref<boolean>;
  readonly acceptsBoundedSocketSnapshots: Ref.Ref<boolean>;
  readonly wakeups: Option.Option<
    Context.Service.Shape<typeof ConnectionWakeups.ConnectionWakeups>
  >;
  readonly resumeLiveInitially: boolean;
  readonly startAttempt: Effect.Effect<unknown>;
  readonly streamAttempt: { current: unknown };
  readonly receiveItems: (
    received: ReadonlyArray<
      readonly [input: unknown, item: OrchestrationV2ThreadStreamItem]
    >,
  ) => Effect.Effect<unknown>;
  readonly setThread: (
    thread: OrchestrationV2ThreadProjection,
    options?: {
      readonly resetHistory?: boolean;
      readonly history?: ThreadHistoryMeta;
    },
  ) => Effect.Effect<unknown>;
  readonly setDeleted: () => Effect.Effect<unknown>;
  readonly remember: Effect.Effect<void>;
  readonly setStreamError: (message: string) => Effect.Effect<unknown>;
}

export const followEnvironmentThread = Effect.fn("EnvironmentThreadState.follow")(function* (
  ctx: ThreadFollowContext,
) {
    const {
      environmentId,
      threadId,
      supervisor,
      snapshotLoader,
      state,
      lastSequence,
      awaitingCompletion,
      applyLock,
      canLoadHistory,
      resumeCache,
      owner,
      forceSnapshot,
      acceptsBoundedSocketSnapshots,
      wakeups,
      resumeLiveInitially,
      startAttempt,
      streamAttempt,
      receiveItems,
      setThread,
      setDeleted,
      remember,
      setStreamError,
    } = ctx;
    const foregroundResubscriptions = Option.match(wakeups, {
      onNone: () => Stream.never,
      onSome: (service) =>
        service.changes.pipe(Stream.filter(ConnectionWakeups.shouldResubscribeAfterWakeup)),
    });

    // Only the first subscription after a warm live resume keeps the retained
    // status. A replacement session or foreground resubscribe on the same scope
    // may have missed events, so those show sync progress until confirmed.
    const resumingLive = yield* Ref.make(resumeLiveInitially);
    // A cold open tries the socket snapshot once. Any later cold attempt, after a
    // failure or a dropped session, asks HTTP, which also tells a missing thread
    // apart from a failed load.
    const socketOpenTried = yield* Ref.make(false);
    const socketOnlyOpen = yield* Ref.make(false);
    const failedSocketOnlyOpen = Effect.gen(function* () {
      return (
        (yield* Ref.get(socketOnlyOpen)) && Option.isNone((yield* SubscriptionRef.get(state)).data)
      );
    });
    // A stream defect parks the subscription until something resubscribes it.
    const resubscribes = yield* Queue.unbounded<void>();
    // A resumed replay that dies (an event this client cannot decode) dies the same
    // way from the same cursor, so later attempts reload the full snapshot until one applies.
    const resuming = yield* Ref.make(false);
    const markSynchronizing = Effect.gen(function* () {
      if (yield* Ref.get(resumingLive)) return;
      yield* SubscriptionRef.update(state, (current) =>
        current.status === "deleted"
          ? current
          : { ...current, status: "synchronizing" as const, error: Option.none() },
      );
    });

    yield* markSynchronizing;
    // A 404 can arrive before the thread exists, so a miss asks HTTP again while mounted.
    let httpMisses = 0;
    let defectRetries = 0;
    const backOffAfterDefect = Effect.suspend(() => {
      const retryDelay = subscriptionRetryDelay(THREAD_SUBSCRIPTION_RETRY_DELAY, defectRetries);
      defectRetries += 1;
      return setStreamError(THREAD_SYNC_ERROR).pipe(Effect.andThen(Effect.sleep(retryDelay)));
    });
    const followThread = (): Effect.Effect<
      void,
      never,
      EnvironmentSupervisor.EnvironmentSupervisor
    > =>
      subscribeDynamicWithInput(
        ORCHESTRATION_V2_WS_METHODS.subscribeThread,
        Effect.fn("EnvironmentThreadState.makeSubscribeInput")(function* (session) {
          yield* startAttempt;
          let current = yield* SubscriptionRef.get(state);
          // A delete event already cleared this thread. Park without opening the socket.
          if (current.status === "deleted" && httpMisses === 0) {
            return yield* Effect.never;
          }

          const config = yield* Effect.option(session.initialConfig);
          yield* Ref.set(awaitingCompletion, true);
          yield* markSynchronizing;
          yield* Ref.set(resumingLive, false);

          // A server that pages snapshots sends the same bounded window over the
          // socket, so a cold open can skip the HTTP round trip.
          const socketOnly =
            Option.isNone(current.data) &&
            canLoadHistory &&
            Option.exists(config, (value) => value.threadSnapshotPagination === true) &&
            !(yield* Ref.getAndSet(socketOpenTried, true));
          yield* Ref.set(socketOnlyOpen, socketOnly);

          if (Option.isNone(current.data) && !socketOnly) {
            const prepared = yield* SubscriptionRef.get(supervisor.prepared).pipe(
              Effect.flatMap(
                Option.match({
                  onSome: Effect.succeed,
                  onNone: () =>
                    SubscriptionRef.changes(supervisor.prepared).pipe(
                      Stream.filter(Option.isSome),
                      Stream.map((value) => value.value),
                      Stream.runHead,
                      Effect.map(Option.getOrThrow),
                    ),
                }),
              ),
            );
            const httpResult: ThreadSnapshotLoader.ThreadSnapshotLoadResult =
              yield* snapshotLoader.load(prepared, threadId);
            switch (httpResult._tag) {
              case "present": {
                httpMisses = 0;
                if (canLoadHistory && httpResult.history !== undefined) {
                  yield* Ref.set(acceptsBoundedSocketSnapshots, true);
                }
                // Atomic projection + progressive meta so a settled bounded window
                // never persists as a complete full-timeline cache entry. Socket
                // snapshots still go through applyItem (resetHistory).
                yield* applyLock.withPermits(1)(
                  Effect.gen(function* () {
                    yield* SubscriptionRef.set(lastSequence, httpResult.snapshot.snapshotSequence);
                    const history: ThreadHistoryMeta =
                      httpResult.history !== undefined
                        ? {
                            historyCursor: httpResult.history.historyCursor,
                            hasMoreHistory: httpResult.history.hasMoreHistory,
                            loading: false,
                            error: null,
                            expanded: false,
                            latestLocalTurnOrdinal: httpResult.history.latestLocalTurnOrdinal ?? null,
                          }
                        : EMPTY_THREAD_HISTORY_META;
                    yield* setThread(httpResult.snapshot.projection, { history });
                    yield* remember;
                  }),
                );
                current = yield* SubscriptionRef.get(state);
                break;
              }
              case "missing": {
                if (current.status !== "deleted") yield* setDeleted();
                // A 404 also means "not created yet". Only a delete event may outlive this mount.
                if (resumeCache?.owner === owner) resumeCache.snapshot = undefined;
                yield* Effect.sleep(
                  subscriptionRetryDelay(THREAD_SUBSCRIPTION_RETRY_DELAY, httpMisses++),
                );
                yield* Queue.offer(resubscribes, undefined);
                return yield* Effect.never;
              }
              case "unavailable": {
                break;
              }
            }
          }

          const sequence = yield* SubscriptionRef.get(lastSequence);
          const canResume = Option.isSome(current.data) && !(yield* Ref.get(forceSnapshot));
          yield* Ref.set(resuming, canResume);
          const acceptBoundedSnapshot = yield* Ref.get(acceptsBoundedSocketSnapshots);

          const input = {
            threadId,
            ...(canResume ? { afterSequence: sequence } : {}),
            requestCompletionMarker: true as const,
            ...(acceptBoundedSnapshot
              ? {
                  acceptBoundedSnapshot: true as const,
                  acceptDeferredWork: true as const,
                  acceptCompactTurnItems: true as const,
                  acceptCompactIds: true as const,
                }
              : {}),
            acceptDedupedBodies: true as const,
          };
          streamAttempt.current = input;
          return input;
        }),
        {
          // A socket-only open that fails retries over HTTP, which tells a
          // missing thread apart from a failure, before showing an error.
          onDefect: Effect.fn("EnvironmentThreadState.onDefect")(function* (cause) {
            if (yield* failedSocketOnlyOpen) {
              yield* Ref.set(socketOnlyOpen, false);
              return yield* Queue.offer(resubscribes, undefined);
            }
            if (!Cause.hasDies(cause)) {
              return yield* setStreamError(THREAD_SYNC_ERROR);
            }
            yield* Ref.set(forceSnapshot, true);
            if (yield* Ref.getAndSet(resuming, false)) {
              return yield* Queue.offer(resubscribes, undefined);
            }
            yield* backOffAfterDefect;
            yield* Queue.offer(resubscribes, undefined);
          }),
          onExpectedFailure: Effect.fn("EnvironmentThreadState.onExpectedFailure")(function* (cause) {
            const retryOverHttp = !isAuthorizationFailure(cause) && (yield* failedSocketOnlyOpen);
            if (!retryOverHttp) yield* setStreamError(formatThreadError(cause));
          }),
          retryExpectedFailureAfter: THREAD_SUBSCRIPTION_RETRY_DELAY,
          resubscribe: Stream.merge(foregroundResubscriptions, Stream.fromQueue(resubscribes)),
        },
      ).pipe(
        Stream.runForEachArray((items) =>
          receiveItems(items).pipe(
            Effect.andThen(
              Effect.sync(() => {
                defectRetries = 0;
              }),
            ),
          ),
        ),
        // A defect while applying items ends the stream; resubscribe for a fresh snapshot.
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.logWarning("Thread subscription failed; resubscribing.", {
                cause: Cause.pretty(cause),
                environmentId,
                threadId,
              }).pipe(
                Effect.andThen(Ref.set(forceSnapshot, true)),
                Effect.andThen(backOffAfterDefect),
                Effect.andThen(Effect.suspend(followThread)),
              ),
        ),
      );
    yield* Effect.forkScoped(followThread());
});
