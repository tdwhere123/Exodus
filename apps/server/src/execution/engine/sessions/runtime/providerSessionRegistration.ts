import type { ProviderSessionManagerV2LayerOptions } from "./providerSessionTypes.ts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { providerSessionsTotal, withMetrics } from "../../../../platform/observability/Metrics.ts";
import { ProviderWorkspaceMissingError } from "../../../provider/registry/Errors.ts";
import * as Pool from "../idleSessionPool.ts";
import { sessionKey } from "../IdleCompactionSession.ts";
import type { LiveSessionEntry, ProviderSessionEventQueue } from "../liveSessionEntry.ts";
import { writeProviderSessionEvents } from "../sessionReleaseReconciliation.ts";
import { type ProviderSessionManagerV2Shape, openSessionError } from "./providerSessionTypes.ts";
import type { captureProviderSessionState } from "./providerSessionState.ts";
import type { makeSessionMcpCredentials } from "./sessionMcpCredentials.ts";
import type { makeSessionSubscribers } from "./sessionSubscribers.ts";
import type { makeProviderSessionRelease } from "./providerSessionRelease.ts";
import type { makeIdleThreadUnload } from "./idleThreadUnload.ts";
import type { makeProviderSessionReclamation } from "./providerSessionReclamation.ts";
import type { makeProviderThreadAttachment } from "./providerThreadAttachment.ts";
import type { makeProviderSessionRuntime } from "./providerSessionRuntime.ts";
import type { makeProviderSessionEventPump } from "./providerSessionEventPump.ts";
import type {
  LiveCommandOutputSink,
  ProviderAdapterV2OpenSessionInput,
} from "../../policy/runtime/providerRuntimeTypes.ts";

function makeCommandOutputAdmission(
  {
    sessions,
    shutdownSignal,
    commandOutput,
  }: Pick<
    Effect.Success<ReturnType<typeof captureProviderSessionState>>,
    "sessions" | "shutdownSignal" | "commandOutput"
  >,
  key: ReturnType<typeof sessionKey>,
) {
  let openedRuntime: LiveSessionEntry["runtime"] | undefined;
  const onCommandOutput: LiveCommandOutputSink = (output, isCurrentTurn) =>
    commandOutput.append(output, () => {
      const active = Ref.getUnsafe(sessions).get(key);
      return (
        !shutdownSignal.received &&
        active !== undefined &&
        active.runtime === openedRuntime &&
        active.attachedThreadIds.has(output.threadId) &&
        isCurrentTurn()
      );
    });
  return {
    onCommandOutput,
    setRuntime(runtime: LiveSessionEntry["runtime"]) {
      openedRuntime = runtime;
    },
  };
}

function buildSessionOpenInput(
  input: Parameters<ProviderSessionManagerV2Shape["open"]>[0],
): ProviderAdapterV2OpenSessionInput {
  return {
    threadId: input.threadId,
    providerSessionId: input.providerSessionId,
    modelSelection: input.modelSelection,
    runtimePolicy: input.runtimePolicy,
    ...(input.execution ? { execution: input.execution } : {}),
    ...(input.initialNativeThreadId !== undefined
      ? { initialNativeThreadId: input.initialNativeThreadId }
      : {}),
  };
}

function matchesExecution(
  live: LiveSessionEntry,
  requested: ProviderAdapterV2OpenSessionInput["execution"],
) {
  const skills = requested?.skills ?? [];
  return (
    live.execution?.runId === requested?.identity.runId &&
    live.execution?.bindingId === requested?.identity.bindingId &&
    live.execution?.bindingGeneration === requested?.identity.bindingGeneration &&
    live.executionSkills.length === skills.length &&
    live.executionSkills.every(
      (skill, index) => skill.name === skills[index]?.name && skill.path === skills[index]?.path,
    )
  );
}

export const makeProviderSessionRegistration = Effect.fnUntraced(function* ({
  sessions,
  commandOutput,
  shutdownSignal,
  agentScope,
  clearSkippedCompaction,
  resolveThreadIdleClass,
  updateSessionEntry,
  registry,
  idAllocator,
  fileSystem,
  sourceAuthorization,
  installationGate,
  readLinkedEnvironments,
  sessionOpen,
  nextIdleSeq,
  prepareMcpSession,
  clearMcpSession,
  recordServices,
  closeScopeWithin,
  releaseEntry,
  logReleaseFailure,
  releaseForLinkedEnvironments,
  reclaimIdleSessions,
  touchActivity,
  withActivityError,
  scheduleIdleRelease,
  ensureThreadAttached,
  makeMcpReservationDropper,
  decorateRuntime,
  startEventPump,
  options,
}: Pick<
  Effect.Success<ReturnType<typeof captureProviderSessionState>>,
  | "sessions"
  | "commandOutput"
  | "shutdownSignal"
  | "agentScope"
  | "clearSkippedCompaction"
  | "resolveThreadIdleClass"
  | "updateSessionEntry"
  | "registry"
  | "idAllocator"
  | "fileSystem"
  | "sourceAuthorization"
  | "installationGate"
  | "readLinkedEnvironments"
  | "sessionOpen"
  | "nextIdleSeq"
> &
  Pick<
    Effect.Success<ReturnType<typeof makeSessionMcpCredentials>>,
    "prepareMcpSession" | "clearMcpSession"
  > &
  Pick<ReturnType<typeof makeSessionSubscribers>, "recordServices"> &
  Pick<
    ReturnType<typeof makeProviderSessionRelease>,
    "closeScopeWithin" | "releaseEntry" | "logReleaseFailure"
  > &
  Pick<ReturnType<typeof makeIdleThreadUnload>, "releaseForLinkedEnvironments"> &
  Pick<
    Effect.Success<ReturnType<typeof makeProviderSessionReclamation>>,
    "reclaimIdleSessions" | "touchActivity" | "withActivityError" | "scheduleIdleRelease"
  > &
  Pick<
    ReturnType<typeof makeProviderThreadAttachment>,
    "ensureThreadAttached" | "makeMcpReservationDropper"
  > &
  Pick<ReturnType<typeof makeProviderSessionRuntime>, "decorateRuntime"> &
  Pick<ReturnType<typeof makeProviderSessionEventPump>, "startEventPump"> & {
    readonly options: ProviderSessionManagerV2LayerOptions;
  }) {
  // Shutdown must fit the launcher's 5 s deadline with up to 15 sessions.
  const sessionScopes = yield* Scope.make("parallel");
  const shutdown = Effect.gen(function* () {
    const activeSessions = [...(yield* Ref.get(sessions)).values()];
    yield* Effect.forEach(
      activeSessions,
      (entry) =>
        releaseEntry({
          providerSessionId: entry.runtime.providerSessionId,
          reason: "server_shutdown",
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.driver-session.shutdown-release-failed", {
              providerSessionId: entry.runtime.providerSessionId,
              cause,
            }),
          ),
        ),
      { concurrency: "unbounded", discard: true },
    );
  }).pipe(Effect.withSpan("ProviderSessionManager.shutdown"));
  yield* Effect.addFinalizer(() =>
    shutdown.pipe(Effect.ensuring(closeScopeWithin(sessionScopes, { reason: "server_shutdown" }))),
  );

  const reuseExistingOpenSession = Effect.fn("ProviderSessionManager.reuseExistingOpenSession")(
    function* (
      existing: LiveSessionEntry,
      input: Parameters<ProviderSessionManagerV2Shape["open"]>[0],
    ) {
      const attached = existing.attachedThreadIds.has(input.threadId);
      if (!attached && !existing.supportsMultipleProviderThreads) {
        return yield* openSessionError(
          input.modelSelection.instanceId,
          input.providerSessionId,
          `Provider ${existing.runtime.driver} does not support attaching multiple app threads to one session.`,
        );
      }
      if (!attached) yield* agentScope.clear(input.threadId);
      yield* ensureThreadAttached({
        providerSessionId: input.providerSessionId,
        threadId: input.threadId,
        providerInstanceId: existing.runtime.instanceId,
      });
      if (input.sessionIdleClass !== undefined || !existing.idleClassByThread.has(input.threadId)) {
        const resolvedClass = yield* resolveThreadIdleClass(input.threadId, input.sessionIdleClass);
        yield* updateSessionEntry(input.providerSessionId, (c) =>
          Pool.withThreadIdleClass(
            c,
            input.threadId,
            resolvedClass,
            input.sessionIdleClass !== undefined,
          ),
        );
      }
      yield* clearSkippedCompaction([input.threadId]);
      yield* touchActivity(input.providerSessionId);
      yield* reclaimIdleSessions({ preserveProviderSessionId: input.providerSessionId });
      return existing.exposedRuntime;
    },
  );
  const open: ProviderSessionManagerV2Shape["open"] = (input) =>
    sessionOpen.withLock(
      input.providerSessionId,
      Effect.gen(function* () {
        const execution = input.execution?.identity;
        const openError = (cause: unknown) =>
          openSessionError(input.modelSelection.instanceId, input.providerSessionId, cause);
        if (Option.isSome(sourceAuthorization)) {
          const allowed = yield* sourceAuthorization.value
            .authorizeExecution({
              threadId: input.threadId,
              providerInstanceId: input.modelSelection.instanceId,
              ...(execution === undefined ? {} : { execution }),
            })
            .pipe(
              Effect.map((decision) => decision.decision === "allow"),
              Effect.orElseSucceed(() => false),
            );
          if (!allowed) return yield* openError("The thread has no live Run authorization.");
        } else if (execution !== undefined) {
          return yield* openError("Run authorization is unavailable.");
        }
        if (execution !== undefined && options.configureMcp === false) {
          return yield* openError("Protected execution requires MCP configuration.");
        }
        const cwd = input.runtimePolicy.cwd;
        if (cwd !== null) {
          const workspaceIsDirectory = yield* fileSystem.stat(cwd).pipe(
            Effect.map((stat) => stat.type === "Directory"),
            Effect.catch((error) => Effect.succeed(error.reason._tag !== "NotFound")),
          );
          if (!workspaceIsDirectory) {
            return yield* new ProviderWorkspaceMissingError({
              threadId: input.threadId,
              cwd,
            });
          }
        }
        const key = sessionKey(input.providerSessionId);
        const live = (yield* Ref.get(sessions)).get(key);
        if (live !== undefined && !matchesExecution(live, input.execution)) {
          if (live.busyTurns.size > 0)
            return yield* openError("An active turn still owns this provider session.");
          // Native sessions can resume on a fresh process. An older process or retry
          // must never acquire the successor Run's immutable credential.
          // Re-prepared native packages also need a new process: the old process
          // still mounts its original private tree, even within the same frozen Run.
          yield* releaseEntry({
            providerSessionId: input.providerSessionId,
            reason: "manual_shutdown",
          });
        } else if (live !== undefined) {
          yield* releaseForLinkedEnvironments(live);
        }
        const existing = (yield* Ref.get(sessions)).get(key);
        if (existing !== undefined) return yield* reuseExistingOpenSession(existing, input);

        const adapter = yield* registry
          .get(input.modelSelection.instanceId)
          .pipe(Effect.mapError(openError));
        const openedWithLinkedEnvironments = yield* readLinkedEnvironments;
        const prepared = yield* prepareMcpSession(
          input.threadId,
          input.modelSelection.instanceId,
          execution,
        );
        const mcpCredentialId = prepared.mcpCredentialId;
        const dropReservation = Effect.sync(
          makeMcpReservationDropper(input.threadId, () => mcpCredentialId),
        );
        const sessionScope = yield* Scope.fork(sessionScopes);
        // Added before the adapter's finalizers so it runs after them: the pump drains shutdown events first.
        const sessionClosed = yield* Deferred.make<void>();
        yield* Scope.addFinalizer(sessionScope, Deferred.done(sessionClosed, Exit.void));
        yield* agentScope.clear(input.threadId);
        const output = makeCommandOutputAdmission({ sessions, shutdownSignal, commandOutput }, key);
        const runtime = yield* installationGate
          .execute(
            input.modelSelection.instanceId,
            adapter.openSession(
              {
                ...buildSessionOpenInput(input),
                onCommandOutput: output.onCommandOutput,
              },
              idAllocator,
            ),
          )
          .pipe(
            Effect.provideService(Scope.Scope, sessionScope),
            // Bound scope close after cleanup; a wedged finalizer must not hold the open lock or interrupter.
            Effect.onError(() =>
              dropReservation.pipe(
                Effect.andThen(
                  prepared.issued ? clearMcpSession(input.threadId, mcpCredentialId) : Effect.void,
                ),
                Effect.ensuring(
                  closeScopeWithin(sessionScope, {
                    providerSessionId: input.providerSessionId,
                    reason: "open_failed",
                  }),
                ),
              ),
            ),
            Effect.mapError(openError),
            withMetrics({
              counter: providerSessionsTotal,
              attributes: { provider: adapter.driver, operation: "open" },
            }),
          );
        output.setRuntime(runtime);
        const nowMs = yield* Clock.currentTimeMillis;
        const resolvedIdleClass = yield* resolveThreadIdleClass(
          input.threadId,
          input.sessionIdleClass,
        );
        const eventSubscribers = yield* Ref.make<ReadonlyMap<number, ProviderSessionEventQueue>>(
          new Map(),
        );
        const exposedRuntime = decorateRuntime(runtime, eventSubscribers);
        const entry: LiveSessionEntry = {
          ...Pool.createInitialSessionEntryFields({
            threadId: input.threadId,
            idleClass: resolvedIdleClass,
            explicitIdleClass: input.sessionIdleClass !== undefined,
            nowMs,
            idleSeq: nextIdleSeq(),
            mcpCredentialId,
            supportsMultipleProviderThreads:
              runtime.providerSession.capabilities.sessions
                .supportsMultipleProviderThreadsPerSession,
          }),
          ...(execution === undefined ? {} : { execution }),
          executionSkills: input.execution?.skills.map(({ name, path }) => ({ name, path })) ?? [],
          openedWithLinkedEnvironments,
          runtime,
          exposedRuntime,
          eventSubscribers,
          requestEventPermit: yield* Semaphore.make(1),
          scope: sessionScope,
        };
        yield* Ref.update(sessions, (current) => new Map(current).set(key, entry));
        yield* dropReservation;
        yield* withActivityError(
          input.providerSessionId,
          writeProviderSessionEvents(recordServices, {
            runtime,
            threadIds: [input.threadId],
            type: "provider-session.attached",
            payload: runtime.providerSession,
          }),
        ).pipe(
          // Release on interruption too; no event pump or idle timer exists to clean up yet.
          Effect.onError((cause) =>
            releaseEntry({
              providerSessionId: input.providerSessionId,
              ...(Cause.hasInterruptsOnly(cause)
                ? {
                    reason: "manual_shutdown" as const,
                    detail: "The provider session start was interrupted.",
                  }
                : {
                    reason: "runtime_error" as const,
                    detail: "Failed to persist the provider-session attachment.",
                  }),
            }).pipe(logReleaseFailure(input.providerSessionId)),
          ),
        );
        yield* startEventPump(entry, sessionClosed);
        yield* scheduleIdleRelease(input.providerSessionId);
        yield* clearSkippedCompaction([input.threadId]);
        yield* reclaimIdleSessions({ preserveProviderSessionId: input.providerSessionId });
        return exposedRuntime;
      }),
    );
  return { open, shutdown };
});
