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
import { providerSessionsTotal, withMetrics } from "../../../platform/observability/Metrics.ts";
import { ProviderWorkspaceMissingError } from "../../provider/registry/Errors.ts";
import * as Pool from "../idleSessionPool.ts";
import { sessionKey } from "../IdleCompactionSession.ts";
import type { LiveSessionEntry, ProviderSessionEventQueue } from "../liveSessionEntry.ts";
import { writeProviderSessionEvents } from "../sessionReleaseReconciliation.ts";
import { type ProviderSessionManagerV2Shape, openSessionError } from "./providerSessionTypes.ts";
import type { captureProviderSessionState } from "./providerSessionState.ts";
import type { makeSessionMcpCredentials } from "./sessionMcpCredentials.ts";
import type { makeSessionSubscribers } from "./sessionSubscribers.ts";
import type { makeProviderSessionRelease } from "./providerSessionRelease.ts";
import type { makeLinkedEnvironmentSession } from "./linkedEnvironmentSession.ts";
import type { makeProviderSessionReclamation } from "./providerSessionReclamation.ts";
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
        active.threadId === output.threadId &&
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

type RegistrationDeps = Pick<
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
    "prepareMcpSession" | "clearMcpSession" | "makeMcpReservationDropper"
  > &
  Pick<ReturnType<typeof makeSessionSubscribers>, "recordServices"> &
  Pick<
    ReturnType<typeof makeProviderSessionRelease>,
    "closeScopeWithin" | "releaseEntry" | "logReleaseFailure"
  > &
  Pick<ReturnType<typeof makeLinkedEnvironmentSession>, "releaseForLinkedEnvironments"> &
  Pick<
    Effect.Success<ReturnType<typeof makeProviderSessionReclamation>>,
    "reclaimIdleSessions" | "touchActivity" | "withActivityError" | "scheduleIdleRelease"
  > &
  Pick<ReturnType<typeof makeProviderSessionRuntime>, "decorateRuntime"> &
  Pick<ReturnType<typeof makeProviderSessionEventPump>, "startEventPump"> & {
    readonly options: ProviderSessionManagerV2LayerOptions;
  };

type OpenInput = Parameters<ProviderSessionManagerV2Shape["open"]>[0];
type OpenErrorFactory = (cause: unknown) => ReturnType<typeof openSessionError>;

const shutdownAllSessions = Effect.fn("ProviderSessionManager.shutdown")(function* (
  deps: RegistrationDeps,
) {
  const activeSessions = [...(yield* Ref.get(deps.sessions)).values()];
  yield* Effect.forEach(
    activeSessions,
    (entry) =>
      deps
        .releaseEntry({
          providerSessionId: entry.runtime.providerSessionId,
          reason: "server_shutdown",
          onlyRuntime: entry.runtime,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.driver-session.shutdown-release-failed", {
              providerSessionId: entry.runtime.providerSessionId,
              cause,
            }),
          ),
        ),
    { concurrency: "unbounded", discard: true },
  );
});

const reuseExistingOpenSession = Effect.fn("ProviderSessionManager.reuseExistingOpenSession")(
  function* (deps: RegistrationDeps, existing: LiveSessionEntry, input: OpenInput) {
    if (input.sessionIdleClass !== undefined) {
      const resolvedClass = yield* deps.resolveThreadIdleClass(
        input.threadId,
        input.sessionIdleClass,
      );
      yield* deps.updateSessionEntry(input.providerSessionId, (c) =>
        Pool.withIdleClass(c, resolvedClass, input.sessionIdleClass !== undefined),
      );
    }
    yield* deps.clearSkippedCompaction([input.threadId]);
    yield* deps.touchActivity(input.providerSessionId);
    yield* deps.reclaimIdleSessions({ preserveProviderSessionId: input.providerSessionId });
    return existing.exposedRuntime;
  },
);

// Internal open phase invoked under sessionOpen.withLock.
const validateAndPrepareOpen = Effect.fnUntraced(function* (
  deps: RegistrationDeps,
  input: OpenInput,
  key: ReturnType<typeof sessionKey>,
  openError: OpenErrorFactory,
) {
  const execution = input.execution?.identity;
  if (Option.isSome(deps.sourceAuthorization)) {
    const allowed = yield* deps.sourceAuthorization.value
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
  if (execution !== undefined && deps.options.configureMcp === false) {
    return yield* openError("Protected execution requires MCP configuration.");
  }
  const cwd = input.runtimePolicy.cwd;
  if (cwd !== null) {
    const workspaceIsDirectory = yield* deps.fileSystem.stat(cwd).pipe(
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
  const live = (yield* Ref.get(deps.sessions)).get(key);
  if (live !== undefined && live.threadId !== input.threadId) {
    return yield* openError("The provider session is exclusively bound to another app thread.");
  }
  if (live !== undefined && !matchesExecution(live, input.execution)) {
    if (live.busyTurns.size > 0)
      return yield* openError("An active turn still owns this provider session.");
    // Native sessions can resume on a fresh process. An older process or retry
    // must never acquire the successor Run's immutable credential.
    // Re-prepared native packages also need a new process: the old process
    // still mounts its original private tree, even within the same frozen Run.
    yield* deps.releaseEntry({
      providerSessionId: input.providerSessionId,
      reason: "manual_shutdown",
    });
  } else if (live !== undefined) {
    yield* deps.releaseForLinkedEnvironments(live);
  }
  return (yield* Ref.get(deps.sessions)).get(key);
});

// Internal open phase invoked under sessionOpen.withLock.
const openAdapterSession = Effect.fnUntraced(function* (
  deps: RegistrationDeps,
  sessionScopes: Scope.Closeable,
  input: OpenInput,
  key: ReturnType<typeof sessionKey>,
  openError: OpenErrorFactory,
) {
  const execution = input.execution?.identity;
  const adapter = yield* deps.registry
    .get(input.modelSelection.instanceId)
    .pipe(Effect.mapError(openError));
  const openedWithLinkedEnvironments = yield* deps.readLinkedEnvironments;
  const prepared = yield* deps.prepareMcpSession(
    input.threadId,
    input.modelSelection.instanceId,
    execution,
  );
  const mcpCredentialId = prepared.mcpCredentialId;
  const dropReservation = Effect.sync(
    deps.makeMcpReservationDropper(input.threadId, () => mcpCredentialId),
  );
  const sessionScope = yield* Scope.fork(sessionScopes);
  // Added before the adapter's finalizers so it runs after them: the pump drains shutdown events first.
  const sessionClosed = yield* Deferred.make<void>();
  yield* Scope.addFinalizer(sessionScope, Deferred.done(sessionClosed, Exit.void));
  yield* deps.agentScope.clear(input.threadId);
  const output = makeCommandOutputAdmission(
    {
      sessions: deps.sessions,
      shutdownSignal: deps.shutdownSignal,
      commandOutput: deps.commandOutput,
    },
    key,
  );
  const runtime = yield* deps.installationGate
    .execute(
      input.modelSelection.instanceId,
      adapter.openSession(
        {
          ...buildSessionOpenInput(input),
          onCommandOutput: output.onCommandOutput,
        },
        deps.idAllocator,
      ),
    )
    .pipe(
      Effect.provideService(Scope.Scope, sessionScope),
      // Bound scope close after cleanup; a wedged finalizer must not hold the open lock or interrupter.
      Effect.onError(() =>
        dropReservation.pipe(
          Effect.andThen(
            prepared.issued ? deps.clearMcpSession(input.threadId, mcpCredentialId) : Effect.void,
          ),
          Effect.ensuring(
            deps.closeScopeWithin(sessionScope, {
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
  return {
    runtime,
    sessionScope,
    sessionClosed,
    mcpCredentialId,
    dropReservation,
    openedWithLinkedEnvironments,
  };
});

// Internal open phase invoked under sessionOpen.withLock.
const registerOpenedSession = Effect.fnUntraced(function* (
  deps: RegistrationDeps,
  input: OpenInput,
  key: ReturnType<typeof sessionKey>,
  opened: Effect.Success<ReturnType<typeof openAdapterSession>>,
) {
  const execution = input.execution?.identity;
  const nowMs = yield* Clock.currentTimeMillis;
  const resolvedIdleClass = yield* deps.resolveThreadIdleClass(
    input.threadId,
    input.sessionIdleClass,
  );
  const eventSubscribers = yield* Ref.make<ReadonlyMap<number, ProviderSessionEventQueue>>(
    new Map(),
  );
  const exposedRuntime = deps.decorateRuntime(opened.runtime, eventSubscribers, input.threadId);
  const entry: LiveSessionEntry = {
    ...Pool.createInitialSessionEntryFields({
      threadId: input.threadId,
      idleClass: resolvedIdleClass,
      explicitIdleClass: input.sessionIdleClass !== undefined,
      nowMs,
      idleSeq: deps.nextIdleSeq(),
      mcpCredentialId: opened.mcpCredentialId,
    }),
    ...(execution === undefined ? {} : { execution }),
    executionSkills: input.execution?.skills.map(({ name, path }) => ({ name, path })) ?? [],
    openedWithLinkedEnvironments: opened.openedWithLinkedEnvironments,
    runtime: opened.runtime,
    exposedRuntime,
    eventSubscribers,
    requestEventPermit: yield* Semaphore.make(1),
    scope: opened.sessionScope,
  };
  yield* Ref.update(deps.sessions, (current) => new Map(current).set(key, entry));
  yield* opened.dropReservation;
  yield* deps
    .withActivityError(
      input.providerSessionId,
      writeProviderSessionEvents(deps.recordServices, {
        runtime: opened.runtime,
        threadId: input.threadId,
        type: "provider-session.attached",
        payload: opened.runtime.providerSession,
      }),
    )
    .pipe(
      // Release on interruption too; no event pump or idle timer exists to clean up yet.
      Effect.onError((cause) =>
        deps
          .releaseEntry({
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
          })
          .pipe(deps.logReleaseFailure(input.providerSessionId)),
      ),
    );
  yield* deps.startEventPump(entry, opened.sessionClosed);
  yield* deps.scheduleIdleRelease(input.providerSessionId);
  yield* deps.clearSkippedCompaction([input.threadId]);
  yield* deps.reclaimIdleSessions({ preserveProviderSessionId: input.providerSessionId });
  return exposedRuntime;
});

// Internal orchestration invoked under sessionOpen.withLock.
const openSessionWithLock = Effect.fnUntraced(function* (
  deps: RegistrationDeps,
  sessionScopes: Scope.Closeable,
  input: OpenInput,
) {
  const key = sessionKey(input.providerSessionId);
  const openError: OpenErrorFactory = (cause) =>
    openSessionError(input.modelSelection.instanceId, input.providerSessionId, cause);
  const existing = yield* validateAndPrepareOpen(deps, input, key, openError);
  if (existing !== undefined) return yield* reuseExistingOpenSession(deps, existing, input);
  const opened = yield* openAdapterSession(deps, sessionScopes, input, key, openError);
  return yield* registerOpenedSession(deps, input, key, opened);
});

export const makeProviderSessionRegistration = Effect.fnUntraced(function* (
  deps: RegistrationDeps,
) {
  // Shutdown must fit the launcher's 5 s deadline with up to 15 sessions.
  const sessionScopes = yield* Scope.make("parallel");
  const shutdown = shutdownAllSessions(deps);
  yield* Effect.addFinalizer(() =>
    shutdown.pipe(
      Effect.ensuring(deps.closeScopeWithin(sessionScopes, { reason: "server_shutdown" })),
    ),
  );
  const open: ProviderSessionManagerV2Shape["open"] = (input) =>
    deps.sessionOpen.withLock(
      input.providerSessionId,
      openSessionWithLock(deps, sessionScopes, input),
    );
  return { open, shutdown };
});
