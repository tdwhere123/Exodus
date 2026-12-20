import type { OrchestrationV2ProviderThread } from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { normalizeModelMetricLabel } from "../../../../platform/observability/Attributes.ts";
import {
  providerTurnDuration,
  providerTurnsTotal,
  withMetrics,
} from "../../../../platform/observability/Metrics.ts";
import {
  type ProviderAdapterV2Error,
  ProviderAdapterInterruptTimeoutError,
  ProviderAdapterTurnStartError,
  ProviderAdapterProtocolError,
} from "../../policy/runtime/providerRuntimeErrors.ts";
import type {
  RuntimeSessionSubscription,
  ProviderAdapterV2SessionRuntime,
} from "../../policy/runtime/providerRuntimeTypes.ts";
import { observeSessionActivity as observeActivity, sessionKey } from "../IdleCompactionSession.ts";
import { type LiveSessionEntry, providerThreadLoadKey } from "../liveSessionEntry.ts";
import type { RuntimeSessionEvent } from "../../policy/runtime/providerRuntimeEvents.ts";
import { PROVIDER_INTERRUPT_TIMEOUT_MS, busyTurnKey } from "./providerSessionTypes.ts";
import type { captureProviderSessionState } from "./providerSessionState.ts";
import type { makeSessionSubscribers } from "./sessionSubscribers.ts";
import type { makeProviderSessionReclamation } from "./providerSessionReclamation.ts";
import type { makeProviderThreadAttachment } from "./providerThreadAttachment.ts";

const turnMetrics = (
  provider: ProviderAdapterV2SessionRuntime["driver"],
  operation: string,
  model?: string,
) =>
  withMetrics({
    counter: providerTurnsTotal,
    ...(operation === "send" ? { timer: providerTurnDuration } : {}),
    attributes: { provider, operation, modelFamily: normalizeModelMetricLabel(model) },
  });

type SessionState = Effect.Success<ReturnType<typeof captureProviderSessionState>>;
type TurnActivity = Pick<
  ReturnType<typeof makeProviderThreadAttachment>,
  "markBusy" | "markIdle" | "forgetProviderThreadLoaded"
> &
  Pick<SessionState, "resolveThreadIdleClass">;

// A failed start may have no settlement event. Own busy marking and rollback in one scope.
function managedTurnStart(
  { markBusy, markIdle, forgetProviderThreadLoaded, resolveThreadIdleClass }: TurnActivity,
  runtime: ProviderAdapterV2SessionRuntime,
  requireBoundThread: (threadId: ThreadId) => Effect.Effect<ThreadId, ProviderAdapterProtocolError>,
): ProviderAdapterV2SessionRuntime["startTurn"] {
  const providerSessionId = runtime.providerSessionId;
  return (input) =>
    requireBoundThread(input.threadId).pipe(
      Effect.andThen(resolveThreadIdleClass(input.threadId, undefined, input.appThread)),
      Effect.flatMap((idleClass) =>
        Effect.acquireUseRelease(
          markBusy(
            providerSessionId,
            busyTurnKey(input.providerThread.id, input.runOrdinal),
            runtime,
            input.threadId,
            idleClass,
          ).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.driver-session.activity-failed", {
                providerSessionId,
                cause,
              }).pipe(Effect.as(true)),
            ),
            // A release between attach and markBusy leaves nothing to mark: fail the
            // start instead of running it on a runtime being torn down.
            Effect.flatMap((marked) =>
              marked
                ? Effect.void
                : Effect.fail(
                    new ProviderAdapterTurnStartError({
                      driver: runtime.driver,
                      threadId: input.threadId,
                      providerThreadId: input.providerThread.id,
                      runId: input.runId,
                      cause: "The provider session was released while the turn started.",
                    }),
                  ),
            ),
          ),
          () =>
            requireBoundThread(input.threadId).pipe(
              Effect.andThen(runtime.startTurn(input)),
              turnMetrics(runtime.driver, "send", input.modelSelection.model),
            ),
          (_, exit) =>
            Exit.isFailure(exit)
              ? observeActivity(
                  providerSessionId,
                  markIdle(providerSessionId, input.providerThread.id, input.runOrdinal, runtime),
                ).pipe(
                  // A failed start can invalidate Pi's loaded thread.
                  Effect.andThen(
                    forgetProviderThreadLoaded({
                      providerSessionId,
                      threadId: input.threadId,
                      runtime,
                    }),
                  ),
                )
              : Effect.void,
        ),
      ),
    );
}

export const makeProviderSessionRuntime = ({
  sessions,
  nextSubscriberId,
  resolveThreadIdleClass,
  subscriberReleaseCleanup,
  touchActivity,
  isProviderThreadLoaded,
  forgetProviderThreadLoaded,
  markProviderThreadLoaded,
  markBusy,
  markIdle,
}: Pick<
  Effect.Success<ReturnType<typeof captureProviderSessionState>>,
  "sessions" | "nextSubscriberId" | "resolveThreadIdleClass"
> &
  Pick<ReturnType<typeof makeSessionSubscribers>, "subscriberReleaseCleanup"> &
  Pick<Effect.Success<ReturnType<typeof makeProviderSessionReclamation>>, "touchActivity"> &
  Pick<
    ReturnType<typeof makeProviderThreadAttachment>,
    | "isProviderThreadLoaded"
    | "forgetProviderThreadLoaded"
    | "markProviderThreadLoaded"
    | "markBusy"
    | "markIdle"
  >) => {
  const makeEventSubscription = Effect.fn("ProviderSessionManager.makeEventSubscription")(
    function* (
      subscribers: LiveSessionEntry["eventSubscribers"],
      runtime: ProviderAdapterV2SessionRuntime,
    ): Effect.fn.Return<RuntimeSessionSubscription> {
      const queue = yield* Queue.unbounded<
        RuntimeSessionEvent,
        ProviderAdapterV2Error | Cause.Done
      >();
      const subscriberId = yield* Ref.getAndUpdate(nextSubscriberId, (value) => value + 1);
      yield* Ref.update(subscribers, (current) => new Map(current).set(subscriberId, queue));
      const close = Ref.modify(subscribers, (current) => {
        if (!current.has(subscriberId)) return [false, current] as const;
        const updated = new Map(current);
        updated.delete(subscriberId);
        return [true, updated] as const;
      }).pipe(
        Effect.flatMap((removed) =>
          removed
            ? Queue.end(queue).pipe(Effect.andThen(Queue.shutdown(queue)), Effect.asVoid)
            : Effect.void,
        ),
        // Detached so the consumer's run failure is not ordered behind release cleanup.
        Effect.andThen(
          Effect.suspend(() => {
            const cleanup = subscriberReleaseCleanup.get(queue);
            subscriberReleaseCleanup.delete(queue);
            return cleanup === undefined ? Effect.void : Effect.forkDetach(cleanup);
          }),
        ),
      );
      const current = (yield* Ref.get(sessions)).get(sessionKey(runtime.providerSessionId));
      if (current?.runtime !== runtime) {
        yield* Queue.fail(
          queue,
          new ProviderAdapterProtocolError({
            driver: runtime.driver,
            detail: "The runtime has been released.",
          }),
        );
      }
      const events = Stream.fromQueue(queue).pipe(Stream.ensuring(close));
      return { events, close } satisfies RuntimeSessionSubscription;
    },
  );

  const decorateRuntime = (
    runtime: ProviderAdapterV2SessionRuntime,
    eventSubscribers: LiveSessionEntry["eventSubscribers"],
    boundThreadId: ThreadId,
  ): ProviderAdapterV2SessionRuntime => {
    const providerSessionId = runtime.providerSessionId;
    const requireBoundThread = (threadId: ThreadId | null | undefined) =>
      Ref.get(sessions).pipe(
        Effect.flatMap((current) => {
          const entry = current.get(sessionKey(providerSessionId));
          return entry?.runtime === runtime && threadId != null && entry.threadId === threadId
            ? Effect.succeed(threadId)
            : Effect.fail(
                new ProviderAdapterProtocolError({
                  driver: runtime.driver,
                  detail:
                    "The runtime must be live and exclusively bound to the requested app thread",
                }),
              );
        }),
      );
    const subscribeEvents = makeEventSubscription(eventSubscribers, runtime);
    const touchAndRun = <A, E>(effect: Effect.Effect<A, E>, threadId = boundThreadId) =>
      requireBoundThread(threadId).pipe(
        Effect.andThen(
          observeActivity(providerSessionId, touchActivity(providerSessionId, runtime)),
        ),
        Effect.andThen(requireBoundThread(threadId)),
        Effect.andThen(effect),
      );
    const recordLoadedThread = (
      threadId: ThreadId,
      loaded: OrchestrationV2ProviderThread,
      selection?: Omit<Parameters<typeof providerThreadLoadKey>[0], "providerThread">,
    ) =>
      markProviderThreadLoaded({
        providerSessionId,
        threadId,
        providerThreadKey: providerThreadLoadKey({ ...selection, providerThread: loaded }),
        runtime,
      }).pipe(Effect.andThen(requireBoundThread(threadId)), Effect.as(loaded));
    return {
      ...runtime,
      // Pi replaces its session snapshot as metadata changes.
      get providerSession() {
        return runtime.providerSession;
      },
      subscribeEvents,
      events: Stream.unwrap(
        subscribeEvents.pipe(Effect.map((subscription) => subscription.events)),
      ),
      ensureThread: (input) =>
        requireBoundThread(input.threadId).pipe(
          Effect.andThen(runtime.ensureThread(input)),
          Effect.flatMap((result) => recordLoadedThread(input.threadId, result, input)),
        ),
      resumeThread: (input) => {
        const threadId = input.threadId ?? input.providerThread.appThreadId;
        const providerThreadKey = providerThreadLoadKey(input);
        return requireBoundThread(threadId).pipe(
          Effect.flatMap((boundThreadId) =>
            isProviderThreadLoaded({
              providerSessionId,
              threadId: boundThreadId,
              providerThreadKey,
              runtime,
            }).pipe(
              Effect.flatMap((loaded) =>
                loaded ? Effect.succeed(input.providerThread) : runtime.resumeThread(input),
              ),
              Effect.flatMap((result) => recordLoadedThread(boundThreadId, result, input)),
            ),
          ),
        );
      },
      forkThread: (input) =>
        requireBoundThread(input.targetThreadId).pipe(
          Effect.andThen(runtime.forkThread(input)),
          Effect.flatMap((result) => recordLoadedThread(input.targetThreadId, result, input)),
        ),
      startTurn: managedTurnStart(
        { markBusy, markIdle, forgetProviderThreadLoaded, resolveThreadIdleClass },
        runtime,
        requireBoundThread,
      ),
      rollbackThread: (input) =>
        touchAndRun(runtime.rollbackThread(input), input.providerThread.appThreadId ?? undefined),
      ...(runtime.applyModelSelection === undefined
        ? {}
        : {
            applyModelSelection: (
              input: Parameters<
                NonNullable<ProviderAdapterV2SessionRuntime["applyModelSelection"]>
              >[0],
            ) =>
              touchAndRun(
                runtime.applyModelSelection!(input),
                input.providerThread.appThreadId ?? undefined,
              ),
          }),
      ...(runtime.compactThread === undefined
        ? {}
        : {
            compactThread: (
              input: Parameters<NonNullable<ProviderAdapterV2SessionRuntime["compactThread"]>>[0],
            ) => touchAndRun(runtime.compactThread!(input), input.threadId),
          }),
      ...(runtime.compactIdle === undefined
        ? {}
        : {
            compactIdle: (
              input: Parameters<NonNullable<ProviderAdapterV2SessionRuntime["compactIdle"]>>[0],
            ) =>
              touchAndRun(
                runtime.compactIdle!(input),
                input.providerThread.appThreadId ?? undefined,
              ).pipe(
                Effect.orElseSucceed(() => ({
                  status: "skipped" as const,
                  reason: "The Pi session is detached.",
                })),
              ),
          }),
      steerTurn: (input) =>
        touchAndRun(
          runtime.steerTurn(input).pipe(turnMetrics(runtime.driver, "steer")),
          input.threadId,
        ),
      // A provider starved of memory can stop answering, so no caller may wait on it unbounded.
      interruptTurn: (input) =>
        touchAndRun(
          runtime.interruptTurn(input).pipe(
            Effect.timeoutOrElse({
              duration: PROVIDER_INTERRUPT_TIMEOUT_MS,
              orElse: () =>
                Effect.fail(
                  new ProviderAdapterInterruptTimeoutError({
                    driver: runtime.driver,
                    providerThreadId: input.providerThread.id,
                    providerTurnId: input.providerTurnId,
                    timeoutMs: PROVIDER_INTERRUPT_TIMEOUT_MS,
                  }),
                ),
            }),
            turnMetrics(runtime.driver, "interrupt"),
          ),
          input.providerThread.appThreadId ?? undefined,
        ),
      respondToRuntimeRequest: (input) =>
        touchAndRun(
          runtime
            .respondToRuntimeRequest(input)
            .pipe(turnMetrics(runtime.driver, "runtime-request-response")),
        ),
    };
  };

  return { decorateRuntime };
};
