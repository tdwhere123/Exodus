import { AgentScope } from "@exodus/shared/AgentScope";
import type { OrchestrationV2ProviderCapabilities } from "@exodus/contracts/execution";
import { PiSettings } from "../settings.ts";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as ProviderHost from "@exodus/provider-core/server/ProviderHost";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import { parsePiCompactCommand } from "./protocol/commands.ts";
import { resolvePiInstanceEnvironment } from "./execution/usage.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@exodus/provider-core/server/ProviderContinuationRequests";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@exodus/provider-core/server/adapterDriver";
import { turnScopedSelectionTransition } from "@exodus/provider-core/server/selectionTransition";
import { provePiStrictForkCut } from "./session/sessionTree.ts";
import { applySelection, getModelContextWindow } from "./execution/modelSelection.ts";
import { readPiExecutionAdoption } from "./session/modelCapabilities.ts";
import {
  makePiSessionCore,
  PI_PROVIDER,
  type PiAdapterV2Options,
} from "./session/runtime/sessionCore.ts";
import { PiExtensionUiBridge } from "./session/runtime/extensionUiBridge.ts";
import { PiSessionRpc } from "./session/runtime/sessionRpc.ts";
import { makePiExecutionContext } from "./session/runtime/executionContext.ts";
import { PiTurnSettlement } from "./session/runtime/turnSettlement.ts";
import { PiTurnResponses } from "./session/runtime/turnResponses.ts";
import { PiSessionEventPump } from "./session/runtime/sessionEventPump.ts";
import { PiThreadRegistration } from "./session/runtime/threadRegistration.ts";
import { PiThreadOperations } from "./session/runtime/threadOperations.ts";
import { PiTurnLifecycle } from "./session/runtime/turnLifecycle.ts";

export { PI_PROVIDER, type PiAdapterV2Options };

const PI_DRIVER_KIND = PI_PROVIDER;
const DEFAULT_PI_SETTINGS = Schema.decodeSync(PiSettings)({});

const PiProviderCapabilitiesV2 = {
  runtimePolicy: { enforcement: "client-boundary" },
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,
    // Restart on mode changes so the permission hook retains one immutable lifetime policy.
    supportsRuntimeModeSwitchInSession: false,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: true,
    canRollbackThread: true,
    canForkThread: true,
    canForkFromTurn: true,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: false,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsNativeResume: false,
    supportsActiveSteering: true,
    supportsSteeringByInterruptRestart: false,
    supportsQueuedMessages: true,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: true,
    streamsReasoning: true,
    streamsToolOutput: true,
    streamsPlanText: false,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: true,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: true,
    supportsMcpTools: true,
    supportsDynamicToolCallbacks: false,
  },
  approvals: {
    supportsCommandApproval: true,
    supportsFileReadApproval: false,
    supportsFileChangeApproval: true,
    supportsApplyPatchApproval: false,
    approvalsHaveNativeRequestIds: true,
    approvalCallbacksAreLiveOnly: true,
    approvalsCanOriginateFromSubagents: false,
  },
  planning: {
    emitsPlanUpdated: false,
    emitsTodoList: false,
    emitsProposedPlan: false,
    supportsStructuredQuestions: true,
    planDeltasHaveItemIds: false,
  },
  subagents: {
    supportsSubagents: true,
    exposesSubagentThreadIds: false,
    emitsSubagentLifecycle: true,
    canWaitForSubagents: false,
    canCloseSubagents: false,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: false,
    acceptsDeveloperContext: false,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: false,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
    maxRecommendedHandoffChars: null,
  },
  checkpointing: {
    appCanCheckpointFilesystem: true,
    supportsNestedCheckpointScopes: false,
    providerCanRollbackConversation: true,
    // CommandPolicy requires a snapshot for rollback; rollbackThread returns the updated provider thread.
    providerRollbackReturnsSnapshot: true,
    providerCanReadConversationSnapshot: true,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "weak",
    nativeItemIds: "strong",
    nativeRequestIds: "strong",
  },
} satisfies OrchestrationV2ProviderCapabilities;

const openPiSession = Effect.fn("PiAdapterV2.openSession")(function* (
  dependencies: Parameters<typeof makePiSessionCore>[1],
  input: ProviderAdapter.ProviderAdapterV2OpenSessionInput,
) {
  const core = yield* makePiSessionCore(input, dependencies);
  const { options, protocolError } = dependencies;
  const bridge = new PiExtensionUiBridge(core);
  const rpc = new PiSessionRpc(core, {
    cancelPendingPrompts: bridge.cancelPendingPrompts,
  });
  const credential = makePiExecutionContext(core);
  yield* Effect.addFinalizer(credential.finishExodusContext);
  const settlement = new PiTurnSettlement(core, {
    request: rpc.request,
    cancelPendingPrompts: bridge.cancelPendingPrompts,
    finishExodusContext: credential.finishExodusContext,
  });
  const responses = new PiTurnResponses(core, {
    finalizeTurn: settlement.finalizeTurn,
    scheduleSettleProbe: settlement.scheduleSettleProbe,
    adoptLiveSessionFile: settlement.adoptLiveSessionFile,
    finishExodusSteer: credential.finishExodusSteer,
  });
  const pump = new PiSessionEventPump(core, {
    request: rpc.request,
    finalizeTurn: settlement.finalizeTurn,
    scheduleSettleProbe: settlement.scheduleSettleProbe,
    adoptLiveSessionFile: settlement.adoptLiveSessionFile,
    finishExodusSteer: credential.finishExodusSteer,
    cancelPendingPrompts: bridge.cancelPendingPrompts,
    updateExtensionStatus: bridge.updateExtensionStatus,
    clearExtensionStatuses: bridge.clearExtensionStatuses,
    handleExtensionUiRequest: bridge.handleExtensionUiRequest,
    emitExtensionError: bridge.emitExtensionError,
    expirePrompt: bridge.expirePrompt,
    handleRpcResponse: responses.handleRpcResponse,
    handleSettleProbe: responses.handleSettleProbe,
  });
  yield* pump.runEventPump();
  const registration = new PiThreadRegistration(core, {
    request: rpc.request,
    lifecycleRequest: rpc.lifecycleRequest,
  });
  const threads = new PiThreadOperations(core, {
    request: rpc.request,
    lifecycleRequest: rpc.lifecycleRequest,
    registerThread: registration.registerThread,
    stopPendingWake: pump.stopPendingWake,
  });
  const turn = new PiTurnLifecycle(core, {
    request: rpc.request,
    selectionCtx: rpc.selectionCtx,
    finalizeTurn: settlement.finalizeTurn,
    captureTurnTreeRefs: settlement.captureTurnTreeRefs,
    adoptLiveSessionFile: settlement.adoptLiveSessionFile,
    armExodusContext: credential.armExodusContext,
    registerExodusSteer: credential.registerExodusSteer,
    finishExodusContext: credential.finishExodusContext,
    finishExodusSteer: credential.finishExodusSteer,
    handleSessionEvent: pump.handleSessionEvent,
    stopPendingWake: pump.stopPendingWake,
  });
  const { execution, selectionState, events } = core;
  const { selectionCtx, request } = rpc;
  const { startTurn, steerTurn, interruptTurn } = turn;
  const { ensureThread, resumeThread } = registration;
  const runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime = {
    instanceId: options.instanceId,
    driver: PI_PROVIDER,
    providerSessionId: input.providerSessionId,
    get providerSession() {
      return core.sessionEntity;
    },
    events: Stream.fromQueue(events),
    backgroundTasksEndWithProcess: true,
    ...(execution === undefined
      ? {}
      : {
          observeExecution: readPiExecutionAdoption(
            applySelection(selectionCtx, selectionState, input.modelSelection),
            request,
          ).pipe(Effect.mapError(() => protocolError("Pi did not report execution adoption"))),
        }),
    hasPendingBackgroundWork: Effect.sync(() => core.pendingWake !== null),
    hasPendingBackgroundWorkForThread: (providerThread) =>
      Effect.sync(
        () =>
          core.pendingWake !== null &&
          core.pendingWake.state.providerThread.id === providerThread.id,
      ),
    getModelContextWindow: (selection) => {
      if (selection.instanceId !== options.instanceId) return undefined;
      return getModelContextWindow(selectionState, selection.model);
    },
    ensureThread,
    resumeThread,
    compactThread: (turnInput) =>
      startTurn({
        ...turnInput,
        message: {
          ...turnInput.message,
          text:
            parsePiCompactCommand(turnInput.message.text) === null
              ? "/compact"
              : turnInput.message.text,
        },
      }),
    ...(execution === undefined ? {} : { compactIdle: core.idleCompaction.compact }),
    startTurn,
    steerTurn,
    interruptTurn,
    respondToRuntimeRequest: bridge.respondToRuntimeRequest,
    readThreadSnapshot: threads.readThreadSnapshot,
    rollbackThread: threads.rollbackThread,
    forkThread: threads.forkThread,
  };
  return runtime;
});

export const makePiAdapterV2 = Effect.fn("makePiAdapterV2")(function* (
  options: PiAdapterV2Options,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const agentScope = yield* AgentScope;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const host = yield* ProviderHost.ProviderHost;
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;

  const protocolError = (detail: string, payload?: unknown) =>
    new ProviderAdapter.ProviderAdapterProtocolError({
      driver: PI_PROVIDER,
      detail,
      ...(payload === undefined ? {} : { payload }),
    });

  const dependencies = {
    options,
    spawner,
    agentScope,
    fileSystem,
    path,
    idAllocator,
    host,
    mcpSessions,
    protocolError,
    capabilities: PiProviderCapabilitiesV2,
  };
  return ProviderAdapter.ProviderAdapterV2.of({
    instanceId: options.instanceId,
    driver: PI_PROVIDER,
    getCapabilities: Effect.fn("PiAdapter.getCapabilities")(function () {
      return Effect.succeed(PiProviderCapabilitiesV2);
    }),
    planSelectionTransition: Effect.fn("PiAdapter.planSelectionTransition")(function () {
      return Effect.succeed(turnScopedSelectionTransition());
    }),
    openSession: openPiSession.bind(undefined, dependencies),
  });
});

export type PiAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | ProviderHost.ProviderHost;

export const PiAdapterV2Driver = {
  driverKind: PI_DRIVER_KIND,
  proveStrictForkCut: provePiStrictForkCut,
  configSchema: PiSettings,
  defaultConfig: (): PiSettings => DEFAULT_PI_SETTINGS,
  create: Effect.fn("PiAdapterV2Driver.create")(
    function* (input: ProviderAdapterDriverCreateInput<PiSettings>) {
      const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
      const host = yield* ProviderHost.ProviderHost;
      const path = yield* Path.Path;
      return yield* makePiAdapterV2({
        instanceId: input.instanceId,
        settings: { ...input.config, enabled: input.enabled },
        environment: yield* resolvePiInstanceEnvironment(
          input.environment,
          host.paths.baseDir,
          path,
        ),
        continuationRequests,
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterDriverCreateError({
              driver: PI_DRIVER_KIND,
              instanceId: input.instanceId,
              detail: "Failed to create Pi adapter.",
              cause,
            }),
        ),
      ),
  ),
} satisfies ProviderAdapterDriver<PiSettings, PiAdapterV2DriverEnv> & {
  readonly proveStrictForkCut: typeof provePiStrictForkCut;
};
