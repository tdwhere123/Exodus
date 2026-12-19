import { isOrchestrationV2WorkActive } from "@exodus/contracts/execution";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { ProviderAdapterV2Event } from "../../policy/runtime/providerRuntimeEvents.ts";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import { observeSessionActivity as observeActivity, sessionKey } from "../IdleCompactionSession.ts";
import type { LiveSessionEntry } from "../liveSessionEntry.ts";
import {
  writeProviderSessionEvents,
  writeReleasedWorkNote,
} from "../sessionReleaseReconciliation.ts";
import {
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
      event: Extract<ProviderAdapterV2Event, { readonly type: "provider_session.updated" }>,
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

  const startEventPump = (entry: LiveSessionEntry, sessionClosed: Deferred.Deferred<void>) => {
    let stoppedByProvider = false;
    let lastSessionStatus = entry.runtime.providerSession.status;
    return entry.runtime.events.pipe(
      // Several adapters never end their event stream, and a parked pump retains the whole session.
      Stream.interruptWhen(Deferred.await(sessionClosed)),
      Stream.runForEach((event) => {
        if (shutdownSignal.received) return Effect.void;
        // A query process can exit under a live session, after the run's last event.
        if (event.type === "background_work.lost") {
          return writeReleasedWorkNote(recordServices, {
            threadId: event.threadId,
            providerSessionId: entry.runtime.providerSessionId,
            providerThreadId: event.providerThreadId,
            lostTasks: event.tasks,
            lostItems: [],
          }).pipe(Effect.mapError((cause) => eventStreamError(entry.runtime, cause)));
        }
        if (event.type === "prompt_suggestion.updated") {
          return SubscriptionRef.update(promptSuggestionStore, (current) => {
            const next = new Map(current);
            next.delete(event.threadId);
            next.set(event.threadId, {
              runId: event.runId,
              text: event.text,
            });
            for (const threadId of next.keys()) {
              if (next.size <= MAX_PROMPT_SUGGESTIONS) break;
              next.delete(threadId);
            }
            return next;
          });
        }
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
          event.type === "turn.terminal" || event.type === "turn.settled"
            ? markIdle(entry.runtime.providerSessionId, event.providerThreadId, event.runOrdinal)
            : metadataOnly
              ? Effect.void
              : touchActivity(entry.runtime.providerSessionId, { providerActivity: true }),
        ).pipe(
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
