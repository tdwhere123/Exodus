import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type { ProviderAdapterV2Error } from "../../policy/runtime/providerRuntimeErrors.ts";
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

type EventPumpDeps = Pick<
  Effect.Success<ReturnType<typeof captureProviderSessionState>>,
  "commandOutput" | "providerEventIngestor" | "layerScope" | "shutdownSignal" | "sessions"
> &
  Pick<ReturnType<typeof makeSessionSubscribers>, "publishToSubscribers" | "recordServices"> &
  Pick<ReturnType<typeof makeProviderSessionRelease>, "logReleaseFailure" | "releaseEntry"> &
  Pick<Effect.Success<ReturnType<typeof makeProviderSessionReclamation>>, "touchActivity"> &
  Pick<ReturnType<typeof makeProviderThreadAttachment>, "forgetProviderThreadLoaded" | "markIdle">;

interface EventPumpCursor {
  stoppedByProvider: boolean;
  lastSessionStatus: LiveSessionEntry["runtime"]["providerSession"]["status"];
}

// Per-event pump helpers stay untraced to avoid span overhead on high-frequency provider streams.
const ingestSessionEvent = Effect.fnUntraced(function* (
  deps: EventPumpDeps,
  entry: LiveSessionEntry,
  event:
    | Extract<RuntimeSessionEvent, { type: "steer.updated" }>
    | (Extract<RuntimeSessionEvent, { type: "interaction.requested" | "interaction.resolved" }> & {
        readonly providerTurnId: null;
      }),
) {
  const { providerSessionId } = entry.runtime;
  const current = (yield* Ref.get(deps.sessions)).get(sessionKey(providerSessionId));
  if (current?.runtime !== entry.runtime || current.threadId !== event.threadId) return;
  yield* deps.providerEventIngestor
    .ingestNormalized({
      providerSessionId,
      providerInstanceId: entry.runtime.instanceId,
      threadId: event.threadId,
      event,
    })
    .pipe(Effect.mapError((cause) => eventStreamError(entry.runtime, cause)));
});

const handlePumpEvent = Effect.fnUntraced(function* (
  deps: EventPumpDeps,
  entry: LiveSessionEntry,
  cursor: EventPumpCursor,
  event: RuntimeSessionEvent,
) {
  if (deps.shutdownSignal.received) return;
  const { providerSessionId } = entry.runtime;
  const finished = finishedCommandOutput(event);
  const releaseLiveOutput = finished ? deps.commandOutput.finish(finished) : Effect.void;
  // Metadata can change while idle without extending the runtime's lifetime.
  const metadataOnly = event.type === "session.status" && event.status === cursor.lastSessionStatus;
  if (event.type === "session.status") {
    cursor.lastSessionStatus = event.status;
    if (cursor.lastSessionStatus === "stopped") cursor.stoppedByProvider = true;
  }
  const live = Ref.getUnsafe(deps.sessions).get(sessionKey(providerSessionId));
  yield* observeActivity(
    providerSessionId,
    live?.runtime !== entry.runtime
      ? Effect.void
      : event.type === "turn.settled"
        ? deps.markIdle(providerSessionId, event.providerThreadId, event.runOrdinal, entry.runtime)
        : metadataOnly
          ? Effect.void
          : deps.touchActivity(providerSessionId, entry.runtime),
  );
  if (event.type === "session.status") {
    yield* persistProviderSessionUpdate(deps.sessions, deps.recordServices, entry, event);
  }
  if (
    event.type === "turn.settled" &&
    event.origin === "native" &&
    event.threadDisposition === "broken" &&
    event.providerThread.appThreadId !== null
  ) {
    yield* deps.forgetProviderThreadLoaded({
      providerSessionId,
      threadId: event.providerThread.appThreadId,
      runtime: entry.runtime,
    });
  }
  // Session interactions can arrive before a run subscribes.
  if (event.type === "steer.updated") {
    yield* ingestSessionEvent(deps, entry, event);
  } else if (isSessionInteraction(event)) {
    yield* ingestSessionEvent(deps, entry, event).pipe(entry.requestEventPermit.withPermits(1));
  } else {
    yield* deps.publishToSubscribers(entry.eventSubscribers, event);
  }
  yield* releaseLiveOutput;
});

const handlePumpExit = Effect.fnUntraced(function* (
  deps: EventPumpDeps,
  entry: LiveSessionEntry,
  cursor: EventPumpCursor,
  exit: Exit.Exit<void, ProviderAdapterV2Error>,
) {
  if (deps.shutdownSignal.received) return;
  const { providerSessionId } = entry.runtime;
  const current = (yield* Ref.get(deps.sessions)).get(sessionKey(providerSessionId));
  if (current?.runtime !== entry.runtime) {
    return;
  }
  if (cursor.stoppedByProvider && Exit.isSuccess(exit)) {
    yield* deps
      .releaseEntry({
        providerSessionId,
        reason: "manual_shutdown",
        onlyRuntime: entry.runtime,
        gracefulSubscribers: true,
      })
      .pipe(deps.logReleaseFailure(providerSessionId));
    return;
  }
  // Subscribers read an interrupt as server shutdown, so keep it for that.
  const cause =
    Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
      ? exit.cause
      : Cause.fail(eventStreamError(entry.runtime, "Provider event stream ended unexpectedly."));
  // lastError is the thread banner, so it gets the same bounded
  // message as a failed turn; the raw cause survives only in the log.
  yield* Effect.logWarning("orchestration-v2.provider-session-runtime-failed", {
    providerSessionId,
    cause,
  });
  yield* deps
    .releaseEntry({
      providerSessionId,
      reason: "runtime_error",
      onlyRuntime: entry.runtime,
      detail: makeProviderFailure({ cause }).message,
      eventStreamCause: cause,
    })
    .pipe(deps.logReleaseFailure(providerSessionId));
});

export const makeProviderSessionEventPump = (deps: EventPumpDeps) => {
  const startEventPump = (entry: LiveSessionEntry, sessionClosed: Deferred.Deferred<void>) => {
    const cursor: EventPumpCursor = {
      stoppedByProvider: false,
      lastSessionStatus: entry.runtime.providerSession.status,
    };
    return entry.runtime.events.pipe(
      // Several adapters never end their event stream, and a parked pump retains the whole session.
      Stream.interruptWhen(Deferred.await(sessionClosed)),
      Stream.runForEach((event) => handlePumpEvent(deps, entry, cursor, event)),
      Effect.exit,
      Effect.flatMap((exit) => handlePumpExit(deps, entry, cursor, exit)),
      Effect.forkIn(deps.layerScope),
    );
  };

  return { startEventPump };
};
