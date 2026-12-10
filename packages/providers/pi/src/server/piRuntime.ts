import type { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  ExecutionPermitPort,
  McpEndpointPort,
  ResourceTrackerPort,
  type AgentRuntimeAuthController,
  type AgentRuntimeCatalogSnapshot,
  type AgentRuntimeDriver,
  type AgentRuntimeError,
  type AgentRuntimeEvent,
  type AgentRuntimeOpenSessionInput,
  type ExecutionPermitBarrier,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as ProviderHost from "@exodus/provider-core/server/ProviderHost";
import type { McpProviderSessionConfig } from "@exodus/provider-core/server/mcpSession";
import { AgentScope } from "@exodus/shared/AgentScope";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { PiSettings } from "../settings.ts";
import {
  applySelection,
  captureSelectionBaseline,
  createPiSelectionState,
} from "./execution/modelSelection.ts";
import { PiCompactionPromptQueue } from "./execution/promptLifecycle.ts";
import { PiSteerQueue } from "./execution/steerQueue.ts";
import { piRecordString as recordString } from "./protocol/rpc.ts";
import { preparePiSessionConnection, type PiSessionConnectionInput } from "./session/connection.ts";
import {
  dispatchRpcEvent,
  isSessionError,
  isUnavailableError,
  PI_DRIVER,
  PI_REQUEST_TIMEOUT_MS,
  piSessionErr,
  settleActiveTurn,
  type PiRuntimeSessionCtx,
} from "./session/runtimeEvents.ts";
import { createPiSessionOps } from "./session/runtimeOperations.ts";
import { piSessionTreeCursor } from "./session/sessionTree.ts";
import { discoverPiCommandsForCwd } from "./session/status.ts";

const resolveSessionMcpConfig = Effect.fn("PiRuntime.resolveMcpConfig")(function* (
  openInput: AgentRuntimeOpenSessionInput,
) {
  if (openInput.mcpConfig !== undefined) return openInput.mcpConfig;
  const endpointOpt = yield* Effect.serviceOption(McpEndpointPort);
  const storeOpt = yield* Effect.serviceOption(McpProviderSessions.McpProviderSessions);
  const stored = Option.isSome(storeOpt)
    ? yield* storeOpt.value.read(openInput.threadId)
    : undefined;
  if (stored !== undefined) return stored;
  if (Option.isSome(endpointOpt) && openInput.executionIdentity) {
    const issued = yield* endpointOpt.value.issue({
      threadId: openInput.threadId,
      providerInstanceId: openInput.instanceId,
      execution: openInput.executionIdentity,
      ...(openInput.maintenanceOperationId
        ? { maintenanceOperationId: openInput.maintenanceOperationId }
        : {}),
    });
    yield* endpointOpt.value.setActive(issued);
    return issued;
  }
  return undefined;
});

const resolveExecutionPermit = (
  permitPort: Option.Option<ExecutionPermitPort["Service"]>,
  mcpSession: McpProviderSessionConfig | undefined,
): ExecutionPermitBarrier | undefined => {
  if (Option.isSome(permitPort)) return permitPort.value.fromSessionConfig(mcpSession);
  if (!mcpSession?.execution) return undefined;
  return {
    runIdentity: {
      runId: mcpSession.execution.runId,
      bindingId: mcpSession.execution.bindingId,
      bindingGeneration: mcpSession.execution.bindingGeneration,
    },
    barrierEndpoint: mcpSession.execution.barrierEndpoint,
    barrierToken: mcpSession.execution.barrierToken,
    armContext: mcpSession.execution.armContext ?? (() => Effect.undefined),
    finishContext: mcpSession.execution.finishContext ?? (() => Effect.void),
    ...(mcpSession.execution.registerSteerContext
      ? { registerSteerContext: mcpSession.execution.registerSteerContext }
      : {}),
    ...(mcpSession.execution.finishSteerContext
      ? { finishSteerContext: mcpSession.execution.finishSteerContext }
      : {}),
  };
};

const initializePiSessionState = Effect.fn("PiRuntimeDriver.initSelection")(function* (
  connection: PiRuntimeSessionCtx["connection"],
  modelSelection: AgentRuntimeOpenSessionInput["modelSelection"],
) {
  const stateData = yield* connection
    .request({ type: "get_state" }, PI_REQUEST_TIMEOUT_MS)
    .pipe(
      Effect.mapError((cause) =>
        piSessionErr("openSession", "Failed to initialize Pi state", cause),
      ),
    );
  const baselineEntries = yield* connection
    .request({ type: "get_entries" }, PI_REQUEST_TIMEOUT_MS)
    .pipe(Effect.orElseSucceed(() => undefined));
  const selectionState = createPiSelectionState();
  yield* captureSelectionBaseline(
    (rec) => connection.request(rec, PI_REQUEST_TIMEOUT_MS),
    selectionState,
    stateData,
  ).pipe(
    Effect.mapError((cause) =>
      isSessionError(cause)
        ? cause
        : piSessionErr("openSession", "Failed to query Pi models", cause),
    ),
  );
  let initialActiveModel = modelSelection.model;
  if (modelSelection.model !== "default" || modelSelection.options !== undefined) {
    yield* applySelection(
      {
        request: (rec) => connection.request(rec, PI_REQUEST_TIMEOUT_MS),
        protocolError: (detail) => piSessionErr("openSession", detail),
        publishModel: (model) =>
          Effect.sync(() => {
            initialActiveModel = model;
          }),
      },
      selectionState,
      modelSelection,
    ).pipe(
      Effect.mapError((cause) =>
        isSessionError(cause) ? cause : piSessionErr("openSession", String(cause), cause),
      ),
    );
  }
  return { stateData, baselineEntries, selectionState, initialActiveModel };
});

const forkPiSessionEventPump = Effect.fn("PiRuntimeDriver.forkEventPump")(function* (
  ctx: PiRuntimeSessionCtx,
  scope: Scope.Scope,
) {
  yield* Stream.runForEach(Stream.fromQueue(ctx.connection.events), (rec) =>
    dispatchRpcEvent(ctx, rec),
  ).pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        if (ctx.activeTurn && !ctx.activeTurn.settled) {
          ctx.activeTurn.errorMessage = "Pi connection closed unexpectedly";
          yield* settleActiveTurn(ctx, ctx.activeTurn, yield* DateTime.now);
        }
        yield* Queue.failCause(ctx.events, cause as never);
      }),
    ),
    Effect.forkIn(scope),
  );
});

const buildPiConnectionInput = (
  openInput: AgentRuntimeOpenSessionInput,
): PiSessionConnectionInput => ({
  threadId: openInput.threadId,
  providerSessionId: openInput.sessionId,
  initialNativeThreadId: openInput.resumeNativeSessionId,
  modelSelection: openInput.modelSelection,
  maintenanceOperationId: openInput.maintenanceOperationId,
  runtimePolicy: {
    environmentId: openInput.environmentId,
    cwd: openInput.cwd,
    runtimeMode: openInput.runtimeMode,
    interactionMode: openInput.interactionMode,
  },
  ...(openInput.executionIdentity
    ? {
        execution: {
          identity: openInput.executionIdentity,
          allowedToolIds: openInput.toolCeiling?.allowedToolIds ?? [],
          skills: openInput.allowedSkills ?? [],
        },
      }
    : {}),
});

const openPiRuntimeSession = Effect.fn("PiRuntimeDriver.openSession")(function* (
  input: {
    readonly settings: PiSettings;
    readonly processEnv: NodeJS.ProcessEnv;
    readonly host: ProviderHost.ProviderHost["Service"];
  },
  openInput: AgentRuntimeOpenSessionInput,
): Effect.fn.Return<
  ReturnType<typeof createPiSessionOps>,
  AgentRuntimeError,
  Scope.Scope | ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> {
  const scope = yield* Effect.scope;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const hostOpt = yield* Effect.serviceOption(ProviderHost.ProviderHost);
  const sessionHost = Option.isSome(hostOpt) ? hostOpt.value : input.host;
  const tracker = Option.getOrElse(
    yield* Effect.serviceOption(ResourceTrackerPort),
    () => sessionHost,
  );
  const mcpSession = yield* resolveSessionMcpConfig(openInput);
  const permit = resolveExecutionPermit(
    yield* Effect.serviceOption(ExecutionPermitPort),
    mcpSession,
  );
  const agentScope = yield* AgentScope;
  const prepared = yield* preparePiSessionConnection({
    input: buildPiConnectionInput(openInput),
    settings: input.settings,
    environment: input.processEnv,
    cwd: openInput.cwd,
    mcpSession,
    scope,
    fileSystem,
    path,
    spawner,
    agentScope,
    host: {
      paths: sessionHost.paths,
      ...(tracker.trackAgent ? { trackAgent: tracker.trackAgent } : {}),
      ...(tracker.trackLocalPiRoot ? { trackLocalPiRoot: tracker.trackLocalPiRoot } : {}),
    },
    protocolError: (detail) => piSessionErr("openSession", detail),
  });
  const resumePath =
    openInput.resumeNativeSessionId === undefined
      ? undefined
      : (prepared.initialSessionPath ??
        (yield* prepared
          .sessionFileInCwd(openInput.resumeNativeSessionId, yield* DateTime.now)
          .pipe(
            Effect.mapError((cause) =>
              isSessionError(cause) ? cause : piSessionErr("openSession", String(cause), cause),
            ),
          )));
  const started = yield* prepared
    .startConnection(resumePath)
    .pipe(
      Effect.mapError((cause) =>
        isSessionError(cause) || isUnavailableError(cause)
          ? cause
          : piSessionErr("openSession", "Failed to start Pi RPC connection", cause),
      ),
    );
  const { stateData, baselineEntries, selectionState, initialActiveModel } =
    yield* initializePiSessionState(started.connection, openInput.modelSelection);
  const events = yield* Queue.unbounded<AgentRuntimeEvent, AgentRuntimeError>();
  yield* Effect.addFinalizer(() => Queue.shutdown(events).pipe(Effect.ignore));
  const ctx: PiRuntimeSessionCtx = {
    openInput,
    host: sessionHost,
    connection: started.connection,
    events,
    permit,
    fileSystem,
    selectionState,
    compactionPrompts: new PiCompactionPromptQueue(),
    steerQueue: new PiSteerQueue(),
    pendingPrompts: [],
    pendingCompacts: [],
    pendingInteractions: new Map(),
    treeCursor: { current: piSessionTreeCursor(baselineEntries) },
    forkSessionIntoCwd: (sourceFile, boundary, createdAt, strict) =>
      prepared
        .forkSessionIntoCwd(sourceFile, boundary, createdAt, strict)
        .pipe(
          Effect.mapError((cause) =>
            isSessionError(cause) ? cause : piSessionErr("forkSession", "Pi fork failed", cause),
          ),
        ),
    activeTurn: null,
    idleMaintenance: null,
    nativeSessionId: recordString(stateData, "sessionId") ?? null,
    nativeSessionFile: recordString(stateData, "sessionFile") ?? null,
    activeModelSlug: initialActiveModel,
    notifySeq: 0,
    promptSeq: 0,
  };
  yield* forkPiSessionEventPump(ctx, scope);
  return createPiSessionOps(ctx);
});

export const makePiRuntimeDriver = (input: {
  readonly instanceId: ProviderInstanceId;
  readonly settings: PiSettings;
  readonly processEnv: NodeJS.ProcessEnv;
  readonly host: ProviderHost.ProviderHost["Service"];
  readonly listCatalogSnapshot: Effect.Effect<ServerProvider>;
  readonly completeText: AgentRuntimeDriver["completeText"];
  readonly auth?: AgentRuntimeAuthController | undefined;
}): AgentRuntimeDriver<
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> => ({
  driverKind: PI_DRIVER,
  instanceId: input.instanceId,
  auth: input.auth,
  completeText: input.completeText,
  listCatalog: (catalogInput) =>
    input.listCatalogSnapshot.pipe(
      Effect.flatMap((provider) =>
        !catalogInput?.cwd || !input.settings.enabled
          ? Effect.succeed({
              provider,
              models: provider.models,
              slashCommands: provider.slashCommands,
              skills: provider.skills,
            } satisfies AgentRuntimeCatalogSnapshot)
          : discoverPiCommandsForCwd(input.settings, input.processEnv, catalogInput.cwd).pipe(
              Effect.map(
                (commands) =>
                  ({
                    provider,
                    models: provider.models,
                    slashCommands: commands.slashCommands,
                    skills: commands.skills,
                  }) satisfies AgentRuntimeCatalogSnapshot,
              ),
              Effect.mapError((cause) =>
                piSessionErr("listCatalog", "Failed to discover Pi commands", cause),
              ),
            ),
      ),
    ),
  openSession: (openInput) => openPiRuntimeSession(input, openInput),
});
