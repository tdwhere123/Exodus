import { ProviderDriverKind, type ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
} from "@exodus/contracts/execution";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Path from "effect/Path";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as Scope from "effect/Scope";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as ProviderHost from "@exodus/provider-core/server/ProviderHost";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import { PiSteerQueue } from "../../execution/steerQueue.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import type { PiSettings } from "../../../settings.ts";
import { type PiRpcConnection, type PiRpcRecord } from "../../protocol/rpc.ts";
import { preparePiSessionConnection } from "../../session/connection.ts";
import { INITIAL_PI_SESSION_TREE_CURSOR, type PiTurnTreeRefs } from "../../session/sessionTree.ts";
import {
  makePiIdleCompaction,
  type PiCompactionState,
  type PiProviderRetryState,
} from "../../execution/compaction.ts";
import { type PiSelectionState } from "../../execution/modelSelection.ts";
import { PiCompactionPromptQueue, type PiPromptSend } from "../../execution/promptLifecycle.ts";
import {
  settledPiMessageUsage,
  type PiMessageTokenUsage,
  type PiStreamItemState,
  type PiStreamProjectionContext,
  type PiTurnProjectionContext,
} from "../../execution/streamProjection.ts";
import {
  createPiAsyncSubagentState,
  type PiSubagentProjectionContext,
} from "../../execution/subagentProjection.ts";
import type { AgentScopeShape } from "@exodus/shared/AgentScope";
import type * as ProviderContinuationRequests from "@exodus/provider-core/server/ProviderContinuationRequests";

export const PI_PROVIDER = ProviderDriverKind.make("pi");

export const PI_REQUEST_TIMEOUT_MS = 15_000;
export const PI_SESSION_TIMEOUT_MS = 60_000;
export const PI_UNSOLICITED_ACTIVITY_ERROR =
  "Pi started agent work outside an active Exodus turn. The session was stopped to prevent invisible tool execution.";
export const SETTLE_PROBE_MAX_ATTEMPTS = 3;
export const SETTLE_PROBE_RETRY_DELAY = Duration.millis(100);

export interface ActivePiTurn {
  readonly turnInput: ProviderAdapter.ProviderAdapterV2TurnInput;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  readonly startedAt: DateTime.Utc;
  readonly itemOrdinals: Map<string, number>;
  nextItemOrdinal: number;
  messageOrdinal: number;
  readonly streamItems: Map<string, PiStreamItemState>;
  readonly toolArgs: Map<string, unknown>;
  readonly toolStartedAt: Map<string, DateTime.Utc>;
  readonly commandOutputBytes: Map<string, number>;
  interrupted: boolean;
  nativeAborted: boolean;
  sawAgentActivity: boolean;
  adoptedWake: boolean;
  promptMayBeCommandOnly: boolean;
  latestCompactionAfterTokens: number | null;
  lastLiveUsedTokens: number | null;
  lastMessageUsage: PiMessageTokenUsage | undefined;
  readonly settledMessageUsage: Map<number, ReturnType<typeof settledPiMessageUsage>>;
  hasSubagents: boolean;
  settleProbeGeneration: number;
  /** An extension may start compaction immediately after Pi emits agent_settled. */
  settleWhenIdle: boolean;
  /** Pi fails a cancelled compact's response too; that is a stop, not a turn failure. */
  compactionCancelled: boolean;
  manualCompactInFlight: boolean;
  activeCompaction: PiCompactionState | null;
  activeProviderRetry: PiProviderRetryState | null;
  failure: ReturnType<typeof makeProviderFailure> | null;
  rejectedPromptFailure: ReturnType<typeof makeProviderFailure> | null;
  readonly steerQueue: PiSteerQueue;
  stopTreeRefs?: PiTurnTreeRefs | null;
  /** The provider/model Pi reported on its latest assistant message. */
  reportedModel?: string;
}

export interface PiThreadState {
  providerThread: OrchestrationV2ProviderThread;
  activeTurn: ActivePiTurn | null;
  /** Files an extension moved this thread off (ctx.newSession); queued turns may still name them. */
  readonly supersededSessionFiles: Set<string>;
}

export const isLiveSessionOf = (state: PiThreadState, nativeId: string | null | undefined) =>
  nativeId === state.providerThread.nativeThreadRef?.nativeId ||
  (nativeId != null && state.supersededSessionFiles.has(nativeId));

export interface PiWake {
  readonly state: PiThreadState;
  readonly events: Array<PiRpcRecord>;
}

type ProtocolBarrier = Deferred.Deferred<void, ProviderAdapter.ProviderAdapterProtocolError>;

interface PiSessionState {
  started: Effect.Success<
    ReturnType<Effect.Success<ReturnType<typeof preparePiSessionConnection>>["startConnection"]>
  >;
  connection: PiRpcConnection;
  sessionEntity: OrchestrationV2ProviderSession;
  threadState: PiThreadState | null;
  clearingTurn: ActivePiTurn | null;
  pendingWake: PiWake | null;
  extensionStatusReset: {
    previous: NonNullable<OrchestrationV2ProviderSession["extensionStatuses"]>;
    readonly touched: Set<string>;
    readonly ready: ProtocolBarrier;
  } | null;
  rollbackBarrier: ProtocolBarrier | null;
  pendingPromptResponsesDrained: ProtocolBarrier | null;
  initialActivationPending: boolean;
  initialRequestStarted: boolean;
  registrationAttempted: boolean;
  registrationInProgress: boolean;
  lastNativeThreadId: string | null;
  stopRequested: boolean;
  unsolicitedActivityDetected: boolean;
  runtimeRetired: boolean;
  closed: boolean;
  appliedSessionName: string | null;
  sessionTreeCursor: typeof INITIAL_PI_SESSION_TREE_CURSOR;
  releasedPromptTurnId: OrchestrationV2ProviderTurn["id"] | null;
}

export interface PiAdapterV2Options {
  readonly instanceId: ProviderInstanceId;
  readonly settings: PiSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly continuationRequests?: {
    readonly offer: (
      request: ProviderContinuationRequests.ProviderContinuationRequest,
    ) => Effect.Effect<void>;
  };
}

interface PiSessionDependencies {
  readonly options: PiAdapterV2Options;
  readonly capabilities: OrchestrationV2ProviderCapabilities;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly agentScope: AgentScopeShape;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly host: ProviderHost.ProviderHost["Service"];
  readonly mcpSessions: McpProviderSessions.McpProviderSessions["Service"];
  readonly protocolError: (
    detail: string,
    payload?: unknown,
  ) => ProviderAdapter.ProviderAdapterProtocolError;
}

const openPiConnection = Effect.fn("PiAdapter.openConnection")(function* (
  input: ProviderAdapter.ProviderAdapterV2OpenSessionInput,
  deps: PiSessionDependencies,
  scope: Scope.Scope,
) {
  const { options, spawner, agentScope, fileSystem, path, host, mcpSessions, protocolError } = deps;
  const cwd = input.runtimePolicy.cwd ?? host.paths.cwd;
  const mcpSession = yield* mcpSessions.read(input.threadId);
  const execution = input.execution;
  const credential = mcpSession?.execution;
  if (
    execution !== undefined &&
    (credential?.runId !== execution.identity.runId ||
      credential.bindingId !== execution.identity.bindingId ||
      credential.bindingGeneration !== execution.identity.bindingGeneration)
  )
    return yield* protocolError("Protected Pi execution has no matching Run authorization");
  if (execution === undefined && credential !== undefined) {
    return yield* protocolError("A Run-bound Pi credential requires a protected execution");
  }
  const { initialSessionPath, startConnection, forkSessionIntoCwd, sessionFileInCwd } =
    yield* preparePiSessionConnection({
      input,
      settings: options.settings,
      environment: options.environment,
      cwd,
      mcpSession,
      scope,
      fileSystem,
      path,
      spawner,
      agentScope,
      host,
      protocolError,
    });
  const started = yield* startConnection(initialSessionPath).pipe(
    Effect.mapError(
      (cause) =>
        new ProviderAdapter.ProviderAdapterOpenSessionError({
          driver: PI_PROVIDER,
          providerSessionId: input.providerSessionId,
          cause,
        }),
    ),
  );
  return {
    cwd,
    execution,
    credential,
    started,
    startConnection,
    initialSessionPath,
    forkSessionIntoCwd,
    sessionFileInCwd,
  };
});

const initializeSessionState = Effect.fnUntraced(function* (
  input: ProviderAdapter.ProviderAdapterV2OpenSessionInput,
  deps: PiSessionDependencies,
  scope: Scope.Scope,
  connection: Effect.Success<ReturnType<typeof openPiConnection>>,
) {
  const { options, fileSystem, path, idAllocator, host, protocolError } = deps;
  const { continuationRequests } = options;
  const {
    cwd,
    execution,
    credential,
    started,
    startConnection,
    initialSessionPath,
    forkSessionIntoCwd,
    sessionFileInCwd,
  } = connection;
  const initialActivationDone = yield* Deferred.make<void>();
  const now = yield* DateTime.now;
  const sessionEntity: OrchestrationV2ProviderSession = {
    id: input.providerSessionId,
    driver: PI_PROVIDER,
    providerInstanceId: options.instanceId,
    status: "ready",
    cwd,
    model: input.modelSelection.model,
    capabilities: deps.capabilities,
    extensionStatuses: [],
    createdAt: now,
    updatedAt: now,
    lastError: null,
  };
  const events = yield* Queue.unbounded<
    ProviderAdapter.ProviderAdapterV2Event,
    ProviderAdapter.ProviderAdapterV2Error | Cause.Done
  >();
  // Pi can settle immediately after dialog response; serialize so terminal cannot overtake request resolution.
  const sessionEventPermit = yield* Semaphore.make(1);
  const selectionState: PiSelectionState = {
    appliedModel: null,
    appliedThinking: null,
    baselineModel: null,
    baselineThinking: null,
    contextWindow: null,
    modelContextWindows: new Map(),
    discoveredModels: null,
    serviceTierMayBeSet: false,
  };
  const outOfTurnExtensionErrors: Array<PiRpcRecord> = [];
  const pendingPromptResponses: Array<PiPromptSend & { readonly id: string }> = [];
  const pendingCompactResponses: Array<{
    readonly providerTurnId: OrchestrationV2ProviderTurn["id"];
    readonly kind: "turn_start" | "steer";
    readonly assemblyId?: string;
  }> = [];
  const compactionPrompts = new PiCompactionPromptQueue();
  const state: PiSessionState = {
    started,
    connection: started.connection,
    sessionEntity,
    threadState: null,
    clearingTurn: null,
    pendingWake: null,
    extensionStatusReset: null,
    rollbackBarrier: null,
    pendingPromptResponsesDrained: null,
    initialActivationPending: initialSessionPath !== undefined,
    initialRequestStarted: false,
    registrationAttempted: initialSessionPath !== undefined,
    registrationInProgress: false,
    lastNativeThreadId: initialSessionPath ?? null,
    stopRequested: false,
    unsolicitedActivityDetected: false,
    // Turn failures can leave Pi alive; pump termination retires the runtime.
    runtimeRetired: false,
    closed: false,
    appliedSessionName: null,
    sessionTreeCursor: INITIAL_PI_SESSION_TREE_CURSOR,
    // Pi may appear idle just after releasing a queued prompt. Its ACK re-arms the settle probe.
    releasedPromptTurnId: null,
  };
  const runtimeState = {
    ...state,
    compactionPrompts,
    outOfTurnExtensionErrors,
    pendingCompactResponses,
    pendingPromptResponses,
    selectionState,
  };
  const sessionDeps = {
    input,
    instanceId: options.instanceId,
    fileSystem,
    path,
    idAllocator,
    host,
    protocolError,
    continuationRequests,
    credential,
    cwd,
    events,
    execution,
    forkSessionIntoCwd,
    initialActivationDone,
    scope,
    sessionEventPermit,
    sessionFileInCwd,
    startConnection,
  } as const;
  return { state: runtimeState, deps: sessionDeps };
});

type SessionState = Effect.Success<ReturnType<typeof initializeSessionState>>;

const closeSessionState = Effect.fn("PiAdapter.closeSessionState")(function* (core: SessionState) {
  const { protocolError } = core.deps;
  core.state.closed = true;
  core.state.sessionEntity = { ...core.state.sessionEntity, extensionStatuses: [] };
  core.state.pendingWake = null;
  if (core.state.pendingPromptResponsesDrained !== null)
    yield* Deferred.fail(
      core.state.pendingPromptResponsesDrained,
      protocolError("Pi session closed while awaiting prompt acknowledgment"),
    );
  if (core.state.extensionStatusReset !== null)
    yield* Deferred.fail(
      core.state.extensionStatusReset.ready,
      protocolError("Pi session closed during status reset"),
    );
  if (core.state.rollbackBarrier !== null)
    yield* Deferred.fail(
      core.state.rollbackBarrier,
      protocolError("Pi session closed during rollback"),
    );
});

function makeSessionProjection(core: SessionState) {
  const { events, idAllocator, scope, instanceId } = core.deps;
  // Async pi-subagents runs launched in this session, by async id, until they settle.
  const asyncSubagents = createPiAsyncSubagentState();
  const emit = (event: ProviderAdapter.ProviderAdapterV2Event) =>
    Queue.offer(events, event).pipe(Effect.asVoid);

  const projectionCtx: PiTurnProjectionContext = {
    derive: idAllocator.derive,
    emit,
  };
  const streamProjectionCtx: PiStreamProjectionContext = {
    ...projectionCtx,
    scope,
  };
  const toolProjectionCtx: PiSubagentProjectionContext = {
    ...projectionCtx,
    instanceId,
    asyncSubagents,
  };

  const updateProviderSession =
    /* Provider events include streaming deltas; avoid a span for each update. */
    Effect.fnUntraced(function* (
      status: OrchestrationV2ProviderSession["status"],
      lastError: string | null = core.state.sessionEntity.lastError,
    ) {
      const updatedAt = yield* DateTime.now;
      core.state.sessionEntity = {
        ...core.state.sessionEntity,
        status,
        lastError,
        updatedAt,
        ...(status === "stopped" ||
        core.state.runtimeRetired ||
        core.state.unsolicitedActivityDetected
          ? { extensionStatuses: [] }
          : {}),
      };
      yield* emit({
        type: "provider_session.updated",
        driver: PI_PROVIDER,
        providerSession: core.state.sessionEntity,
      });
    });

  const updateProviderThread =
    /* Provider events include streaming deltas; avoid a span for each update. */
    Effect.fnUntraced(function* (
      state: PiThreadState,
      patch: Partial<OrchestrationV2ProviderThread>,
      retainedNativeTurnIds?: ReadonlyArray<string>,
    ) {
      const updatedAt = yield* DateTime.now;
      state.providerThread = { ...state.providerThread, ...patch, updatedAt };
      yield* emit({
        type: "provider_thread.updated",
        driver: PI_PROVIDER,
        providerThread: state.providerThread,
        ...(retainedNativeTurnIds === undefined ? {} : { retainedNativeTurnIds }),
      });
    });

  return {
    emit,
    projectionCtx,
    streamProjectionCtx,
    toolProjectionCtx,
    updateProviderSession,
    updateProviderThread,
  };
}

function makePromptCorrelation(core: SessionState) {
  let nextPromptId = 0;
  const sendPrompt = Effect.fnUntraced(function* (prompt: PiPromptSend) {
    if (core.state.compactionPrompts.hold(prompt)) return;
    const id = `exodus-prompt-${nextPromptId++}`;
    yield* core.state.connection.send({
      ...prompt.record,
      id,
      ...(prompt.assemblyId === undefined ? {} : { assemblyId: prompt.assemblyId }),
    });
    core.state.pendingPromptResponsesDrained ??= yield* Deferred.make<
      void,
      ProviderAdapter.ProviderAdapterProtocolError
    >();
    core.state.pendingPromptResponses.push({ ...prompt, id });
  });
  const takePromptResponse = Effect.fn("PiAdapter.takePromptResponse")(function* (
    responseId: string | undefined,
  ) {
    const index =
      responseId === undefined
        ? 0
        : core.state.pendingPromptResponses.findIndex((pending) => pending.id === responseId);
    if (index < 0) return;
    const prompt = core.state.pendingPromptResponses.splice(index, 1)[0];
    if (
      prompt !== undefined &&
      core.state.pendingPromptResponses.length === 0 &&
      core.state.pendingPromptResponsesDrained !== null
    ) {
      yield* Deferred.succeed(core.state.pendingPromptResponsesDrained, undefined);
      core.state.pendingPromptResponsesDrained = null;
    }
    return prompt;
  });

  return { sendPrompt, takePromptResponse };
}

export const makePiSessionCore = Effect.fn("PiAdapter.makeSessionCore")(function* (
  input: ProviderAdapter.ProviderAdapterV2OpenSessionInput,
  deps: PiSessionDependencies,
) {
  const scope = yield* Effect.scope;
  const connection = yield* openPiConnection(input, deps, scope);
  const core = yield* initializeSessionState(input, deps, scope, connection);
  yield* Effect.addFinalizer(() => closeSessionState(core));
  const idleCompaction = makePiIdleCompaction({
    getConnection: () => core.state.connection,
    isIdle: (providerThread) =>
      core.state.threadState?.providerThread.id === providerThread.id &&
      core.state.threadState.providerThread.nativeThreadRef?.nativeId ===
        providerThread.nativeThreadRef?.nativeId &&
      core.state.threadState.activeTurn === null &&
      core.state.pendingWake === null &&
      core.state.pendingPromptResponsesDrained === null &&
      !core.state.compactionPrompts.compacting &&
      !core.state.registrationInProgress &&
      core.state.rollbackBarrier === null &&
      !core.state.closed &&
      !core.state.stopRequested,
    eventPermit: core.deps.sessionEventPermit,
    fileSystem: core.deps.fileSystem,
    settledRunId: core.deps.execution?.identity.runId,
  });
  const sessionTransitionInProgress = () =>
    core.state.registrationInProgress || idleCompaction.isActive();

  const state = core.state;
  const lifecycle = {
    installConnection(started: PiSessionState["started"]) {
      state.started = started;
      state.connection = started.connection;
    },
    register(thread: PiThreadState | null) {
      state.threadState = thread;
    },
    beginRegistration() {
      if (state.closed || state.registrationInProgress) return false;
      state.registrationInProgress = true;
      return true;
    },
    endRegistration() {
      state.registrationInProgress = false;
    },
    installTurn(thread: PiThreadState, turn: ActivePiTurn) {
      state.pendingWake = null;
      thread.activeTurn = turn;
    },
    settleTurn(thread: PiThreadState, turn: ActivePiTurn) {
      if (thread.activeTurn === turn) thread.activeTurn = null;
    },
    interrupt(turn: ActivePiTurn) {
      turn.interrupted = true;
      state.clearingTurn = turn;
    },
    finishInterrupt(turn: ActivePiTurn) {
      if (state.clearingTurn === turn) state.clearingTurn = null;
    },
    requestStop() {
      state.stopRequested = true;
    },
    retire: Effect.suspend(() => {
      state.runtimeRetired = true;
      return closeSessionState(core);
    }),
  };
  type LifecycleField =
    | "started"
    | "connection"
    | "threadState"
    | "registrationInProgress"
    | "closed"
    | "runtimeRetired"
    | "clearingTurn"
    | "stopRequested";
  const view: Omit<typeof state, LifecycleField> & Readonly<Pick<PiSessionState, LifecycleField>> =
    state;
  return {
    deps: core.deps,
    state: view,
    lifecycle,
    // Public adapter observations. Session mutation stays in the runtime.
    execution: core.deps.execution,
    events: core.deps.events,
    selectionState: core.state.selectionState,
    get pendingWake() {
      return state.pendingWake;
    },
    get threadState() {
      return state.threadState;
    },
    get sessionEntity() {
      return state.sessionEntity;
    },
    ...makeSessionProjection(core),
    ...makePromptCorrelation(core),
    idleCompaction,
    sessionTransitionInProgress,
  };
});

export type PiSessionCore = Effect.Success<ReturnType<typeof makePiSessionCore>>;
