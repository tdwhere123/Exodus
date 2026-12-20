import { ProviderSessionId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as ProviderInstallationGate from "../../provider/installation/ProviderInstallationGate.ts";
import type * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import type * as ProviderMcpCredentialPort from "@exodus/provider-core/server/ProviderMcpCredentialPort";
import type * as EventSink from "../commit/EventSink.ts";
import type * as CommandOutputHub from "./CommandOutputHub.ts";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import type * as ProviderEventIngestor from "../commit/ProviderEventIngestor.ts";
import type * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as Pool from "./idleSessionPool.ts";
import { sessionKey } from "./IdleCompactionSession.ts";
import type * as ProjectionStore from "../projection/ProjectionStore.ts";
import { providerThreadLoadKey } from "./liveSessionEntry.ts";
import {
  type ProviderSessionManagerV2Shape,
  type ProviderSessionManagerV2LayerOptions,
  ProviderSessionLookupError,
  mapCloseError,
  mapReleaseError,
} from "./runtime/providerSessionTypes.ts";
import { captureProviderSessionState } from "./runtime/providerSessionState.ts";
import { makeSessionMcpCredentials } from "./runtime/sessionMcpCredentials.ts";
import { makeSessionSubscribers } from "./runtime/sessionSubscribers.ts";
import { makeProviderSessionRelease } from "./runtime/providerSessionRelease.ts";
import { makeLinkedEnvironmentSession } from "./runtime/linkedEnvironmentSession.ts";
import { makeProviderSessionReclamation } from "./runtime/providerSessionReclamation.ts";
import { makeProviderThreadAttachment } from "./runtime/providerThreadAttachment.ts";
import { makeProviderSessionRuntime } from "./runtime/providerSessionRuntime.ts";
import { makeProviderSessionEventPump } from "./runtime/providerSessionEventPump.ts";
import { makeProviderSessionRegistration } from "./runtime/providerSessionRegistration.ts";
export {
  PROVIDER_INTERRUPT_TIMEOUT_MS,
  delegatedTaskWillWake,
  ProviderSessionOpenError,
  ProviderSessionLookupError,
  ProviderSessionCloseError,
  ProviderSessionReleaseError,
  ProviderSessionActivityError,
  ProviderSessionManagerV2Error,
  type ProviderSessionManagerV2Shape,
  type ProviderSessionManagerV2LayerOptions,
} from "./runtime/providerSessionTypes.ts";

export { ProviderSessionReleaseReason } from "./sessionReleaseReconciliation.ts";

export class ProviderSessionManagerV2 extends Context.Service<
  ProviderSessionManagerV2,
  ProviderSessionManagerV2Shape
>()("@exodus/server/execution/engine/sessions/ProviderSessionManager/ProviderSessionManagerV2") {}

export const layerWithOptions = (
  options: ProviderSessionManagerV2LayerOptions = {},
): Layer.Layer<
  ProviderSessionManagerV2,
  never,
  | CommandOutputHub.CommandOutputHub
  | EventSink.EventSinkV2
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | ProviderMcpCredentialPort.ProviderMcpCredentialPort
  | ProjectionStore.ProjectionStoreV2
  | ProviderEventIngestor.ProviderEventIngestorV2
  | ProviderAdapterRegistry.ProviderAdapterRegistryV2
  | ProviderInstallationGate.ProviderInstallationGate
> =>
  Layer.effect(
    ProviderSessionManagerV2,
    Effect.gen(function* () {
      const state = yield* captureProviderSessionState({ options });
      const credentials = yield* makeSessionMcpCredentials({ ...state, options });
      const subscribers = makeSessionSubscribers(state);
      const releases = makeProviderSessionRelease({ ...state, ...credentials, ...subscribers });
      const reclamation = yield* makeProviderSessionReclamation({
        ...state,
        ...credentials,
        ...releases,
        options,
      });
      const linkedEnvironments = makeLinkedEnvironmentSession({
        ...state,
        ...releases,
        ...reclamation,
      });
      const attachments = makeProviderThreadAttachment({
        ...state,
        ...credentials,
        ...subscribers,
        ...releases,
        ...reclamation,
      });
      const runtime = makeProviderSessionRuntime({
        ...state,
        ...subscribers,
        ...reclamation,
        ...attachments,
      });
      const events = makeProviderSessionEventPump({
        ...state,
        ...subscribers,
        ...releases,
        ...reclamation,
        ...attachments,
      });
      const { open, shutdown } = yield* makeProviderSessionRegistration({
        ...state,
        ...credentials,
        ...subscribers,
        ...releases,
        ...linkedEnvironments,
        ...reclamation,
        ...attachments,
        ...runtime,
        ...events,
        options,
      });
      const { sessions, updateSessionEntry } = state;
      const { releaseEntry } = releases;
      const { clearMcpSession } = credentials;
      const {
        reclaimIdleSessions,
        compactIdleThread,
        setCompactionState,
        touchActivity,
        scheduleIdleReleaseInternal,
      } = reclamation;

      return ProviderSessionManagerV2.of({
        shutdown,
        compactIdleThread,
        setCompactionState,
        setSessionIdleClass: (input) =>
          updateSessionEntry(input.providerSessionId, (c) =>
            c.threadId === input.threadId ? Pool.withIdleClass(c, input.sessionIdleClass, true) : c,
          ).pipe(
            Effect.andThen(
              scheduleIdleReleaseInternal(input.providerSessionId).pipe(Effect.ignore),
            ),
          ),
        reclaimIdleSessions,
        open,
        isLive: (providerSessionId) =>
          Ref.get(sessions).pipe(
            Effect.map((current) => current.has(sessionKey(providerSessionId))),
          ),
        get: Effect.fn("ProviderSessionManager.get")(
          function* (providerSessionId) {
            const entry = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
            if (entry === undefined) return Option.none();
            yield* touchActivity(providerSessionId, entry.runtime);
            return Option.some(entry.exposedRuntime);
          },
          (effect, providerSessionId) =>
            effect.pipe(
              Effect.mapError(
                (cause) => new ProviderSessionLookupError({ providerSessionId, cause }),
              ),
            ),
        ),
        close: (providerSessionId) =>
          releaseEntry({ providerSessionId, reason: "manual_shutdown" }).pipe(
            mapCloseError(providerSessionId),
          ),
        closeInstance: Effect.fn("ProviderSessionManager.closeInstance")(
          function* (instanceId) {
            const active = [...(yield* Ref.get(sessions)).values()].filter(
              (entry) => entry.runtime.instanceId === instanceId,
            );
            const outcomes = yield* Effect.forEach(
              active,
              (entry) =>
                releaseEntry({
                  providerSessionId: entry.runtime.providerSessionId,
                  reason: "manual_shutdown",
                  onlyRuntime: entry.runtime,
                  detail: `Provider instance ${instanceId} logged out.`,
                }).pipe(Effect.exit),
              { concurrency: "unbounded" },
            );
            const failure = outcomes.find(Exit.isFailure);
            if (failure !== undefined && Exit.isFailure(failure)) {
              return yield* Effect.failCause(failure.cause);
            }
          },
          (effect, instanceId) =>
            effect.pipe(
              mapCloseError(
                ProviderSessionId.make(`provider-session:provider-instance:${instanceId}`),
              ),
            ),
        ),
        release: releaseEntry,
        detach: Effect.fn("ProviderSessionManager.detach")(
          function* (input) {
            const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
            if (entry !== undefined && entry.threadId !== input.threadId) return;
            const revoke =
              input.revokeMcpCredential === true ? clearMcpSession(input.threadId) : Effect.void;
            if (entry === undefined) return yield* revoke;
            yield* releaseEntry({
              providerSessionId: input.providerSessionId,
              reason: "manual_shutdown",
              ...(input.detail === undefined ? {} : { detail: input.detail }),
              detachedThreadId: input.threadId,
              onlyRuntime: entry.runtime,
            }).pipe(Effect.ensuring(revoke));
          },
          (effect, input) =>
            effect.pipe(mapReleaseError(input.providerSessionId, "manual_shutdown")),
        ),
        forgetLoadedProviderThread: (input) =>
          updateSessionEntry(input.providerSessionId, (entry) =>
            entry.threadId !== input.threadId ||
            entry.loadedProviderThreadKey !== providerThreadLoadKey(input)
              ? entry
              : { ...entry, loadedProviderThreadKey: undefined },
          ),
      } satisfies ProviderSessionManagerV2Shape);
    }),
  );

export const layer = layerWithOptions();
