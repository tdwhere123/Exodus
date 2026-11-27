import { isOrchestrationV2WorkActive } from "@exodus/contracts/execution";
import type { ProviderTurnId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import { observeSessionActivity as observeActivity, sessionKey } from "../IdleCompactionSession.ts";
import type { LiveSessionEntry } from "../liveSessionEntry.ts";
import {
  writeProviderSessionEvents,
  writeReleasedWorkNote,
} from "../sessionReleaseReconciliation.ts";
import {
  PROVIDER_RETRY_STALL_TIMEOUT,
  type ProviderRetryItem,
  MAX_PROMPT_SUGGESTIONS,
  eventStreamError,
  sessionScopedArtifactThreadId,
} from "./providerSessionTypes.ts";
import type { captureProviderSessionState } from "./providerSessionState.ts";
import type { makeSessionSubscribers } from "./sessionSubscribers.ts";
import type { makeProviderSessionRelease } from "./providerSessionRelease.ts";
import type { makeProviderSessionReclamation } from "./providerSessionReclamation.ts";
import type { makeProviderThreadAttachment } from "./providerThreadAttachment.ts";

export const makeProviderSessionEventPump = ({
  commandOutput,
  promptSuggestionStore,
  providerEventIngestor,
  projectionStore,
  layerScope,
  shutdownSignal,
  sessions,
  publishToSubscribers,
  recordServices,
  logReleaseFailure,
  releaseEntry,
  touchActivity,
  forgetProviderThreadLoaded,
  markIdle,
}: Pick<
  Effect.Success<ReturnType<typeof captureProviderSessionState>>,
  | "commandOutput"
  | "promptSuggestionStore"
  | "providerEventIngestor"
  | "projectionStore"
  | "layerScope"
  | "shutdownSignal"
  | "sessions"
> &
  Pick<ReturnType<typeof makeSessionSubscribers>, "publishToSubscribers" | "recordServices"> &
  Pick<ReturnType<typeof makeProviderSessionRelease>, "logReleaseFailure" | "releaseEntry"> &
  Pick<Effect.Success<ReturnType<typeof makeProviderSessionReclamation>>, "touchActivity"> &
  Pick<
    ReturnType<typeof makeProviderThreadAttachment>,
    "forgetProviderThreadLoaded" | "markIdle"
  >) => {
  const persistProviderSessionUpdate = Effect.fn(
    "ProviderSessionManager.persistProviderSessionUpdate",
  )(
    function* (
      entry: LiveSessionEntry,
      event: Extract<
        ProviderAdapter.ProviderAdapterV2Event,
        { readonly type: "provider_session.updated" }
      >,
    ) {
      const current = (yield* Ref.get(sessions)).get(sessionKey(entry.runtime.providerSessionId));
      if (current?.runtime !== entry.runtime) {
        return;
      }
      yield* writeProviderSessionEvents(recordServices, {
        runtime: entry.runtime,
        threadIds: current.attachedThreadIds,
        type: "provider-session.updated",
        payload: event.providerSession,
      });
    },
    (effect, entry, _event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.driver-session.status-persist-failed", {
            providerSessionId: entry.runtime.providerSessionId,
            cause,
          }),
        ),
      ),
  );

  const makeRetryStallWatch = (entry: LiveSessionEntry) => {
    const runningRetries = new Map<ProviderTurnId, ProviderRetryItem>();
    const stalledRetries = new Map<ProviderTurnId, ProviderRetryItem>();
    const stallTimers = new Map<ProviderTurnId, Fiber.Fiber<void>>();
    // Claude and Pi keep the retry row running while a recovered reply streams, so any
    // event on the retry's thread counts as the provider being alive.
    const activeSinceCheck = new Set<ProviderTurnId>();
    const noteThreadActivity = (event: ProviderAdapter.ProviderAdapterV2Event) => {
      if (runningRetries.size === 0) return;
      const threadId =
        event.type === "turn_item.updated"
          ? event.turnItem.threadId
          : event.type === "message.updated"
            ? event.message.threadId
            : event.type === "node.updated"
              ? event.node.threadId
              : event.type === "plan.updated"
                ? event.plan.threadId
                : undefined;
      if (threadId === undefined) return;
      for (const item of runningRetries.values()) {
        if (item.threadId === threadId) activeSinceCheck.add(item.providerTurnId);
      }
    };
    // Stops the stalled turn; its interrupted terminal is then reported as the retry's failure.
    const stopStalledRetry = Effect.fn("ProviderSessionManager.stopStalledRetry")(
      function* (item: ProviderRetryItem) {
        if (runningRetries.get(item.providerTurnId) !== item) return;
        // The terminal this stop causes must not interrupt the stop itself.
        stallTimers.delete(item.providerTurnId);
        const current = (yield* Ref.get(sessions)).get(sessionKey(entry.runtime.providerSessionId));
        if (current?.runtime !== entry.runtime) return;
        const { providerThread } = yield* projectionStore.getProviderControlContext(item.threadId, {
          providerThreadId: item.providerThreadId,
          providerTurnId: item.providerTurnId,
        });
        if (providerThread === undefined || runningRetries.get(item.providerTurnId) !== item)
          return;
        stalledRetries.set(item.providerTurnId, item);
        yield* entry.exposedRuntime
          .interruptTurn({ providerThread, providerTurnId: item.providerTurnId })
          .pipe(
            // A slow stop can still end the turn later, so that terminal keeps the retry failure.
            Effect.catchTags({
              ProviderAdapterInterruptTimeoutError: (cause) =>
                Effect.logWarning("orchestration-v2.provider-retry-stall-stop-timed-out", {
                  providerSessionId: entry.runtime.providerSessionId,
                  cause,
                }),
            }),
          );
      },
      (effect, item) =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => stalledRetries.delete(item.providerTurnId)).pipe(
              Effect.andThen(
                Effect.logWarning("orchestration-v2.provider-retry-stall-stop-failed", {
                  providerSessionId: entry.runtime.providerSessionId,
                  cause,
                }),
              ),
            ),
          ),
        ),
    );
    const stopStallTimer = (providerTurnId: ProviderTurnId) => {
      const fiber = stallTimers.get(providerTurnId);
      stallTimers.delete(providerTurnId);
      activeSinceCheck.delete(providerTurnId);
      return fiber === undefined ? Effect.void : Fiber.interrupt(fiber);
    };
    const trackProviderRetry = (
      event: ProviderAdapter.ProviderAdapterV2Event,
    ): {
      readonly event: ProviderAdapter.ProviderAdapterV2Event;
      readonly armed?: ProviderRetryItem;
      readonly settled?: ProviderTurnId;
    } => {
      noteThreadActivity(event);
      if (event.type === "turn_item.updated") {
        const item = event.turnItem;
        if (
          item.type !== "error" ||
          item.retry === undefined ||
          item.providerTurnId === null ||
          item.providerThreadId === null
        )
          return { event };
        const retryItem = {
          ...item,
          providerTurnId: item.providerTurnId,
          providerThreadId: item.providerThreadId,
          retry: item.retry,
        };
        if (item.status === "running") {
          runningRetries.set(retryItem.providerTurnId, retryItem);
          return { event, armed: retryItem };
        }
        // A stall marker is set only once the stop is sent, so only the terminal clears it.
        runningRetries.delete(retryItem.providerTurnId);
        return { event, settled: retryItem.providerTurnId };
      }
      if (event.type === "provider_turn.updated") {
        if (event.providerTurn.status === "running") return { event };
        runningRetries.delete(event.providerTurn.id);
        const settled = event.providerTurn.id;
        return stalledRetries.has(settled) &&
          (event.providerTurn.status === "interrupted" || event.providerTurn.status === "cancelled")
          ? {
              event: { ...event, providerTurn: { ...event.providerTurn, status: "failed" } },
              settled,
            }
          : { event, settled };
      }
      if (event.type !== "turn.terminal") return { event };
      runningRetries.delete(event.providerTurnId);
      const stalled = stalledRetries.get(event.providerTurnId);
      stalledRetries.delete(event.providerTurnId);
      const settled = event.providerTurnId;
      if (stalled === undefined || (event.status !== "interrupted" && event.status !== "cancelled"))
        return { event, settled };
      return {
        settled,
        event: {
          type: "turn.terminal",
          driver: event.driver,
          providerThreadId: event.providerThreadId,
          providerTurnId: event.providerTurnId,
          runOrdinal: event.runOrdinal,
          failureItemOrdinal: stalled.ordinal,
          status: "failed",
          failure: { ...stalled.failure, retryable: false },
          retry: stalled.retry,
          ...(stalled.startedAt === null ? {} : { retryStartedAt: stalled.startedAt }),
          threadDisposition: event.threadDisposition,
          ...(event.retainedRuntimeRequestIds === undefined
            ? {}
            : { retainedRuntimeRequestIds: event.retainedRuntimeRequestIds }),
        },
      };
    };
    return {
      track: trackProviderRetry,
      // Runs for every provider event; spans would be per-event noise. Timers are children
      // of the pump fiber, so a released session takes them down.
      update: Effect.fnUntraced(function* (tracked: ReturnType<typeof trackProviderRetry>) {
        const item = tracked.armed;
        if (item === undefined) {
          if (tracked.settled !== undefined) yield* stopStallTimer(tracked.settled);
          return;
        }
        yield* stopStallTimer(item.providerTurnId);
        const window = Duration.sum(
          PROVIDER_RETRY_STALL_TIMEOUT,
          Duration.millis(item.retry.retryDelayMs ?? 0),
        );
        const timer = yield* Effect.gen(function* () {
          // Only a thread that stayed silent for a whole window has stalled.
          do {
            activeSinceCheck.delete(item.providerTurnId);
            yield* Effect.sleep(window);
          } while (activeSinceCheck.has(item.providerTurnId));
          yield* stopStalledRetry(item);
        }).pipe(Effect.forkChild({ startImmediately: true }));
        stallTimers.set(item.providerTurnId, timer);
      }),
    };
  };

  const startEventPump = (entry: LiveSessionEntry, sessionClosed: Deferred.Deferred<void>) => {
    let stoppedByProvider = false;
    let lastSessionStatus = entry.runtime.providerSession.status;
    const retryStalls = makeRetryStallWatch(entry);
    return entry.runtime.events.pipe(
      // Several adapters never end their event stream, and a parked pump retains the whole session.
      Stream.interruptWhen(Deferred.await(sessionClosed)),
      Stream.runForEach((nativeEvent) => {
        if (shutdownSignal.received) return Effect.void;
        // Live output bypasses persistence and subscribers so floods cannot delay domain events.
        if (nativeEvent.type === "command_output.delta") {
          return commandOutput.append(nativeEvent);
        }
        // A query process can exit under a live session, after the run's last event.
        if (nativeEvent.type === "background_work.lost") {
          return writeReleasedWorkNote(recordServices, {
            threadId: nativeEvent.threadId,
            providerSessionId: entry.runtime.providerSessionId,
            providerThreadId: nativeEvent.providerThreadId,
            lostTasks: nativeEvent.tasks,
            lostItems: [],
          }).pipe(Effect.mapError((cause) => eventStreamError(entry.runtime, cause)));
        }
        if (nativeEvent.type === "prompt_suggestion.updated") {
          return SubscriptionRef.update(promptSuggestionStore, (current) => {
            const next = new Map(current);
            next.delete(nativeEvent.threadId);
            next.set(nativeEvent.threadId, {
              runId: nativeEvent.runId,
              text: nativeEvent.text,
            });
            for (const threadId of next.keys()) {
              if (next.size <= MAX_PROMPT_SUGGESTIONS) break;
              next.delete(threadId);
            }
            return next;
          });
        }
        const tracked = retryStalls.track(nativeEvent);
        const event = tracked.event;
        const armRetryStall = retryStalls.update(tracked);
        const releaseLiveOutput =
          event.type === "turn_item.updated" &&
          event.turnItem.type === "command_execution" &&
          !isOrchestrationV2WorkActive(event.turnItem.status)
            ? commandOutput.finish({
                threadId: event.turnItem.threadId,
                itemId: event.turnItem.id,
              })
            : Effect.void;
        // Metadata can change while idle without extending the runtime's lifetime.
        const metadataOnly =
          event.type === "provider_session.updated" &&
          event.providerSession.status === lastSessionStatus;
        if (event.type === "provider_session.updated") {
          lastSessionStatus = event.providerSession.status;
          if (lastSessionStatus === "stopped") stoppedByProvider = true;
        }
        return observeActivity(
          entry.runtime.providerSessionId,
          event.type === "turn.terminal"
            ? markIdle(entry.runtime.providerSessionId, event.providerThreadId, event.runOrdinal)
            : metadataOnly
              ? Effect.void
              : touchActivity(entry.runtime.providerSessionId, { providerActivity: true }),
        ).pipe(
          Effect.andThen(armRetryStall),
          Effect.andThen(
            event.type === "provider_session.updated"
              ? persistProviderSessionUpdate(entry, event)
              : Effect.void,
          ),
          Effect.andThen(
            Effect.gen(function* () {
              if (
                event.type === "provider_thread.updated" &&
                event.providerThread.status === "error" &&
                event.providerThread.appThreadId !== null
              ) {
                yield* forgetProviderThreadLoaded({
                  providerSessionId: entry.runtime.providerSessionId,
                  threadId: event.providerThread.appThreadId,
                  runtime: entry.runtime,
                });
              }
              // Requests and recovered background commands can arrive before a run subscribes.
              const threadId = sessionScopedArtifactThreadId(event);
              if (threadId !== undefined) {
                yield* Effect.gen(function* () {
                  const current = (yield* Ref.get(sessions)).get(
                    sessionKey(entry.runtime.providerSessionId),
                  );
                  if (
                    current?.runtime !== entry.runtime ||
                    ((event.type === "provider_thread.updated" ||
                      (event.type === "turn_item.updated" &&
                        event.turnItem.type === "command_execution")) &&
                      !current.attachedThreadIds.has(threadId))
                  )
                    return;
                  yield* providerEventIngestor
                    .ingestNormalized({
                      providerSessionId: entry.runtime.providerSessionId,
                      providerInstanceId: entry.runtime.instanceId,
                      threadId,
                      event,
                    })
                    .pipe(Effect.mapError((cause) => eventStreamError(entry.runtime, cause)));
                }).pipe(entry.requestEventPermit.withPermits(1));
                yield* releaseLiveOutput;
                return;
              }
              yield* publishToSubscribers(entry.eventSubscribers, { type: "event", event });
              yield* releaseLiveOutput;
            }),
          ),
        );
      }),
      Effect.exit,
      Effect.flatMap((exit) =>
        Effect.gen(function* () {
          if (shutdownSignal.received) return;
          const current = (yield* Ref.get(sessions)).get(
            sessionKey(entry.runtime.providerSessionId),
          );
          if (current?.runtime !== entry.runtime) {
            return;
          }
          if (stoppedByProvider && Exit.isSuccess(exit)) {
            yield* releaseEntry({
              providerSessionId: entry.runtime.providerSessionId,
              reason: "manual_shutdown",
              gracefulSubscribers: true,
            }).pipe(logReleaseFailure(entry.runtime.providerSessionId));
            return;
          }
          // Subscribers read an interrupt as server shutdown, so keep it for that.
          const cause =
            Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
              ? exit.cause
              : Cause.fail(
                  eventStreamError(entry.runtime, "Provider event stream ended unexpectedly."),
                );
          // lastError is the thread banner, so it gets the same bounded
          // message as a failed turn; the raw cause survives only in the log.
          yield* Effect.logWarning("orchestration-v2.provider-session-runtime-failed", {
            providerSessionId: entry.runtime.providerSessionId,
            cause,
          });
          yield* releaseEntry({
            providerSessionId: entry.runtime.providerSessionId,
            reason: "runtime_error",
            detail: makeProviderFailure({ cause }).message,
            eventStreamCause: cause,
          }).pipe(logReleaseFailure(entry.runtime.providerSessionId));
        }),
      ),
      Effect.forkIn(layerScope),
    );
  };

  return { startEventPump };
};
