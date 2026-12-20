import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import {
  applySessionStatus,
  type RuntimeSessionEvent,
} from "../../policy/runtime/providerRuntimeEvents.ts";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import { observeSessionActivity as observeActivity, sessionKey } from "../IdleCompactionSession.ts";
import type { LiveSessionEntry } from "../liveSessionEntry.ts";
import { writeProviderSessionEvents } from "../sessionReleaseReconciliation.ts";
import {
  eventStreamError,
  finishedCommandOutput,
  isSessionInteraction,
} from "./providerSessionTypes.ts";
import type { captureProviderSessionState } from "./providerSessionState.ts";
import type { makeSessionSubscribers } from "./sessionSubscribers.ts";
import type { makeProviderSessionRelease } from "./providerSessionRelease.ts";
import type { makeProviderSessionReclamation } from "./providerSessionReclamation.ts";
import type { makeProviderThreadAttachment } from "./providerThreadAttachment.ts";

const persistProviderSessionUpdate = Effect.fn(
  "ProviderSessionManager.persistProviderSessionUpdate",
)(
  function* (
    sessions: Effect.Success<ReturnType<typeof captureProviderSessionState>>["sessions"],
    recordServices: ReturnType<typeof makeSessionSubscribers>["recordServices"],
    entry: LiveSessionEntry,
    event: Extract<RuntimeSessionEvent, { readonly type: "session.status" }>,
  ) {
    const current = (yield* Ref.get(sessions)).get(sessionKey(entry.runtime.providerSessionId));
    if (current?.runtime !== entry.runtime) {
      return;
    }
    yield* writeProviderSessionEvents(recordServices, {
      runtime: entry.runtime,
      threadId: current.threadId,
      type: "provider-session.updated",
      payload: applySessionStatus(entry.runtime.providerSession, event),
    });
  },
  (effect, _sessions, _services, entry) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("orchestration-v2.driver-session.status-persist-failed", {
          providerSessionId: entry.runtime.providerSessionId,
          cause,
        }),
      ),
    ),
);

export const makeProviderSessionEventPump = ({
  commandOutput,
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
  "commandOutput" | "providerEventIngestor" | "layerScope" | "shutdownSignal" | "sessions"
> &
  Pick<ReturnType<typeof makeSessionSubscribers>, "publishToSubscribers" | "recordServices"> &
  Pick<ReturnType<typeof makeProviderSessionRelease>, "logReleaseFailure" | "releaseEntry"> &
  Pick<Effect.Success<ReturnType<typeof makeProviderSessionReclamation>>, "touchActivity"> &
  Pick<
    ReturnType<typeof makeProviderThreadAttachment>,
    "forgetProviderThreadLoaded" | "markIdle"
  >) => {
  const startEventPump = (entry: LiveSessionEntry, sessionClosed: Deferred.Deferred<void>) => {
    const { providerSessionId } = entry.runtime;
    let stoppedByProvider = false;
    let lastSessionStatus = entry.runtime.providerSession.status;
    return entry.runtime.events.pipe(
      // Several adapters never end their event stream, and a parked pump retains the whole session.
      Stream.interruptWhen(Deferred.await(sessionClosed)),
      Stream.runForEach((event) => {
        if (shutdownSignal.received) return Effect.void;
        const finished = finishedCommandOutput(event);
        const releaseLiveOutput = finished ? commandOutput.finish(finished) : Effect.void;
        // Metadata can change while idle without extending the runtime's lifetime.
        const metadataOnly = event.type === "session.status" && event.status === lastSessionStatus;
        if (event.type === "session.status") {
          lastSessionStatus = event.status;
          if (lastSessionStatus === "stopped") stoppedByProvider = true;
        }
        const live = Ref.getUnsafe(sessions).get(sessionKey(providerSessionId));
        return observeActivity(
          providerSessionId,
          live?.runtime !== entry.runtime
            ? Effect.void
            : event.type === "turn.settled"
              ? markIdle(providerSessionId, event.providerThreadId, event.runOrdinal, entry.runtime)
              : metadataOnly
                ? Effect.void
                : touchActivity(providerSessionId, entry.runtime),
        ).pipe(
          Effect.andThen(
            event.type === "session.status"
              ? persistProviderSessionUpdate(sessions, recordServices, entry, event)
              : Effect.void,
          ),
          Effect.andThen(
            Effect.gen(function* () {
              if (
                event.type === "turn.settled" &&
                event.origin === "native" &&
                event.threadDisposition === "broken" &&
                event.providerThread.appThreadId !== null
              ) {
                yield* forgetProviderThreadLoaded({
                  providerSessionId,
                  threadId: event.providerThread.appThreadId,
                  runtime: entry.runtime,
                });
              }
              // Session interactions can arrive before a run subscribes.
              if (isSessionInteraction(event)) {
                const threadId = event.threadId;
                yield* Effect.gen(function* () {
                  const current = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
                  if (current?.runtime !== entry.runtime || current.threadId !== threadId) return;
                  yield* providerEventIngestor
                    .ingestNormalized({
                      providerSessionId,
                      providerInstanceId: entry.runtime.instanceId,
                      threadId,
                      event,
                    })
                    .pipe(Effect.mapError((cause) => eventStreamError(entry.runtime, cause)));
                }).pipe(entry.requestEventPermit.withPermits(1));
              } else yield* publishToSubscribers(entry.eventSubscribers, event);
              yield* releaseLiveOutput;
            }),
          ),
        );
      }),
      Effect.exit,
      Effect.flatMap((exit) =>
        Effect.gen(function* () {
          if (shutdownSignal.received) return;
          const current = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
          if (current?.runtime !== entry.runtime) {
            return;
          }
          if (stoppedByProvider && Exit.isSuccess(exit)) {
            yield* releaseEntry({
              providerSessionId,
              reason: "manual_shutdown",
              onlyRuntime: entry.runtime,
              gracefulSubscribers: true,
            }).pipe(logReleaseFailure(providerSessionId));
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
            providerSessionId,
            cause,
          });
          yield* releaseEntry({
            providerSessionId,
            reason: "runtime_error",
            onlyRuntime: entry.runtime,
            detail: makeProviderFailure({ cause }).message,
            eventStreamCause: cause,
          }).pipe(logReleaseFailure(providerSessionId));
        }),
      ),
      Effect.forkIn(layerScope),
    );
  };

  return { startEventPump };
};
