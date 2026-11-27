import type { OrchestrationV2ProviderThread } from "@exodus/contracts/execution";
import { ProviderSessionId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as ProviderInstallationGate from "../../provider/installation/ProviderInstallationGate.ts";
import type * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import type * as ProviderMcpCredentialPort from "@exodus/provider-core/server/ProviderMcpCredentialPort";
import type * as EventSink from "../commit/EventSink.ts";
import type * as CommandOutputHub from "./CommandOutputHub.ts";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import type * as ProviderEventIngestor from "../commit/ProviderEventIngestor.ts";
import type * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as Pool from "./idleSessionPool.ts";
import { cancelIdleFiber, sessionKey } from "./IdleCompactionSession.ts";
import type * as ProjectionStore from "../projection/ProjectionStore.ts";
import { providerThreadLoadKey } from "./liveSessionEntry.ts";
import {
  type ProviderSessionManagerV2Shape,
  type ProviderSessionManagerV2LayerOptions,
  WORKING_RUN_STATUSES,
  ProviderSessionLookupError,
  mapCloseError,
  mapReleaseError,
  withoutMapKey,
} from "./runtime/providerSessionTypes.ts";
import { captureProviderSessionState } from "./runtime/providerSessionState.ts";
import { makeSessionMcpCredentials } from "./runtime/sessionMcpCredentials.ts";
import { makeSessionSubscribers } from "./runtime/sessionSubscribers.ts";
import { makeProviderSessionRelease } from "./runtime/providerSessionRelease.ts";
import { makeIdleThreadUnload } from "./runtime/idleThreadUnload.ts";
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
      const idleThreads = makeIdleThreadUnload({ ...state, ...releases });
      const reclamation = yield* makeProviderSessionReclamation({
        ...state,
        ...credentials,
        ...releases,
        ...idleThreads,
        options,
      });
      const attachments = makeProviderThreadAttachment({
        ...state,
        ...credentials,
        ...subscribers,
        ...releases,
        ...idleThreads,
        ...reclamation,
      });
      const runtime = makeProviderSessionRuntime({
        ...state,
        ...subscribers,
        ...idleThreads,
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
        ...idleThreads,
        ...reclamation,
        ...attachments,
        ...runtime,
        ...events,
        options,
      });
      const {
        sessions,
        projectionStore,
        threadAttachment,
        threadAttachmentKey,
        promptSuggestionStore,
        updateSessionEntry,
      } = state;
      const { clearMcpSession } = credentials;
      const { releaseEntry } = releases;
      const { unloadWithTimeout } = idleThreads;
      const {
        reclaimIdleSessions,
        compactIdleThread,
        setCompactionState,
        touchActivity,
        scheduleIdleRelease,
        scheduleIdleReleaseInternal,
      } = reclamation;

      return ProviderSessionManagerV2.of({
        shutdown,
        compactIdleThread,
        setCompactionState,
        setSessionIdleClass: (input) =>
          updateSessionEntry(input.providerSessionId, (c) =>
            Pool.withThreadIdleClass(c, input.threadId, input.sessionIdleClass, true),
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
            yield* touchActivity(providerSessionId);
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
        releaseUnlessBusy: Effect.fn("ProviderSessionManager.releaseUnlessBusy")(function* (input) {
          const key = sessionKey(input.providerSessionId);
          const before = (yield* Ref.get(sessions)).get(key);
          yield* releaseEntry({
            providerSessionId: input.providerSessionId,
            reason: input.reason,
            ...(input.detail === undefined ? {} : { detail: input.detail }),
            keepIfBusyOtherThan: {
              providerThreadIds: input.ownProviderThreadIds,
              throughRunOrdinal: input.throughRunOrdinal,
            },
            ...(input.keepIf === undefined ? {} : { keepIf: input.keepIf }),
          });
          // Scope, not presence: open can install a replacement under the same id meanwhile, and
          // a kept entry is rewritten with the same scope.
          const released =
            before !== undefined && (yield* Ref.get(sessions)).get(key)?.scope !== before.scope;
          // The stopped turn's markBusy cancelled the idle timer and its markIdle may never come.
          if (!released) yield* scheduleIdleReleaseInternal(input.providerSessionId);
          return released;
        }),
        otherWorkingThreads: Effect.fn("ProviderSessionManager.otherWorkingThreads")(
          function* (input) {
            const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
            if (entry === undefined || !entry.supportsMultipleProviderThreads) return [];
            return yield* Effect.filter(
              [...entry.attachedThreadIds].filter((threadId) => threadId !== input.threadId),
              (threadId) =>
                // Runs, not the shell's activeRunId: the shell omits silent runs such as idle
                // compaction. Background work outlives its run and still needs the process.
                Effect.zipWith(
                  projectionStore.getThreadRecords(threadId, ["runs"]),
                  projectionStore.getThreadShell(threadId),
                  ({ runs }, shell) =>
                    runs.some((run) => WORKING_RUN_STATUSES.has(run.status)) ||
                    (shell?.pendingBackgroundTasks?.length ?? 0) > 0,
                ).pipe(
                  // An unreadable thread may still be working; never kill it unseen.
                  Effect.orElseSucceed(() => true),
                ),
            );
          },
        ),
        detach: Effect.fn("ProviderSessionManager.detach")(
          function* (input) {
            const key = sessionKey(input.providerSessionId);
            const currentEntry = (yield* Ref.get(sessions)).get(key);
            let detachedProviderThreads: ReadonlyArray<OrchestrationV2ProviderThread> = [];
            if (currentEntry?.supportsMultipleProviderThreads === true) {
              const projection = yield* Effect.option(
                projectionStore.getThreadRecords(input.threadId, [
                  "providerThreads",
                  "providerTurns",
                ]),
              );
              if (Option.isSome(projection)) {
                const providerThreads = new Map(
                  projection.value.providerThreads
                    .filter((thread) => thread.providerSessionId === input.providerSessionId)
                    .map((thread) => [thread.id, thread] as const),
                );
                detachedProviderThreads = [...providerThreads.values()];
                const activeTurns = projection.value.providerTurns.filter(
                  (turn) => turn.status === "running" && providerThreads.has(turn.providerThreadId),
                );
                yield* Effect.forEach(
                  activeTurns,
                  (turn) =>
                    currentEntry.exposedRuntime
                      .interruptTurn({
                        providerThread: providerThreads.get(turn.providerThreadId)!,
                        providerTurnId: turn.id,
                      })
                      .pipe(
                        Effect.catchCause((cause) =>
                          Effect.logWarning(
                            "orchestration-v2.driver-session.detach-interrupt-failed",
                            {
                              providerSessionId: input.providerSessionId,
                              threadId: input.threadId,
                              providerTurnId: turn.id,
                              cause,
                            },
                          ),
                        ),
                      ),
                  { concurrency: 1, discard: true },
                );
              }
            }
            const detachResult = yield* Ref.modify(sessions, (current) => {
              const entry = current.get(key);
              if (entry === undefined || !entry.attachedThreadIds.has(input.threadId)) {
                return [undefined, current] as const;
              }
              const next = Pool.detachThreadEntryState(entry, input.threadId, {
                revokeMcpCredential: input.revokeMcpCredential === true,
                clearIdleUnloads: true,
              });
              return [next, new Map(current).set(key, next.entry)] as const;
            });
            if (detachResult !== undefined) {
              yield* Effect.forEach(detachResult.idleUnloadFibers, cancelIdleFiber, {
                discard: true,
              });
            }
            const detached = detachResult?.entry;
            // Plain detaches preserve credentials held by live shared providers across workspace handoffs.
            if (input.revokeMcpCredential === true) yield* clearMcpSession(input.threadId);
            if (detached === undefined) return;
            if (
              detached.attachedThreadIds.size === 0 &&
              !detached.supportsMultipleProviderThreads
            ) {
              yield* releaseEntry({
                providerSessionId: input.providerSessionId,
                reason: "manual_shutdown",
                ...(input.detail === undefined ? {} : { detail: input.detail }),
                detachedThreadId: input.threadId,
              });
              return;
            }
            const unloadThread = detached.exposedRuntime.unloadThread;
            if (detached.supportsMultipleProviderThreads && unloadThread !== undefined) {
              // The projection includes native children owned by other app threads;
              // lock each owner so an attached child stays loaded and later attaches wait.
              for (const providerThread of detachedProviderThreads) {
                if (providerThread.nativeThreadRef === null) continue;
                const ownerThreadId = providerThread.appThreadId ?? input.threadId;
                yield* threadAttachment.withLock(
                  threadAttachmentKey({
                    providerSessionId: input.providerSessionId,
                    threadId: ownerThreadId,
                  }),
                  Effect.gen(function* () {
                    const entry = (yield* Ref.get(sessions)).get(key);
                    if (
                      entry?.runtime !== detached.runtime ||
                      entry.attachedThreadIds.has(ownerThreadId)
                    )
                      return;
                    yield* unloadWithTimeout(unloadThread, {
                      providerSessionId: input.providerSessionId,
                      threadId: ownerThreadId,
                      providerThread,
                      logEvent: "orchestration-v2.driver-session.detach-unload-failed",
                    });
                  }),
                );
              }
            }
            yield* scheduleIdleRelease(input.providerSessionId);
          },
          (effect, input) =>
            effect.pipe(mapReleaseError(input.providerSessionId, "manual_shutdown")),
        ),
        forgetLoadedProviderThread: (input) =>
          updateSessionEntry(input.providerSessionId, (entry) =>
            entry.loadedProviderThreadKeyByThread.get(input.threadId) !==
            providerThreadLoadKey({ ...input, runtime: entry.runtime })
              ? entry
              : {
                  ...entry,
                  loadedProviderThreadKeyByThread: withoutMapKey(
                    entry.loadedProviderThreadKeyByThread,
                    input.threadId,
                  ),
                },
          ),
        // Stored suggestions can outlive a deleted thread, so check the thread before serving one.
        subscribePromptSuggestion: (threadId) =>
          SubscriptionRef.changes(promptSuggestionStore).pipe(
            Stream.map((suggestions) => suggestions.get(threadId) ?? null),
            Stream.changes,
            Stream.mapEffect((suggestion) =>
              suggestion === null
                ? Effect.succeed(null)
                : projectionStore.getThread(threadId).pipe(
                    Effect.map((thread) => (thread.deletedAt === null ? suggestion : null)),
                    Effect.orElseSucceed(() => null),
                  ),
            ),
            Stream.changes,
          ),
      } satisfies ProviderSessionManagerV2Shape);
    }),
  );

export const layer = layerWithOptions();
