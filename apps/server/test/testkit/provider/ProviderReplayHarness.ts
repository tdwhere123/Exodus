import {
  InternalCommandWrites,
  DelegatedTaskRequests,
  RemoteTaskWrites,
  AccessRequestWrites,
  QueueRecoveryWrites,
} from "../../../src/execution/engine/commands/router/commandWrites.ts";
import { DelegationRecovery } from "../../../src/execution/recovery/DelegationRecovery.ts";
import {
  BindingExecution,
  WorkOriginNoticeWrites,
} from "../../../src/execution/kernel/BindingExecution.ts";
import type { ThreadRetentionWrites } from "../../../src/execution/engine/commands/thread/retention/ThreadRetention.ts";
import type { ThreadTitleWrites } from "../../../src/execution/engine/commands/title/threadTitle.ts";
import type { ThreadOrganizationWrites } from "../../../src/execution/engine/commands/thread/threadOrganization.ts";
import { RoomContextProvider } from "../../../src/conversation/room/context/roomContextProvider.ts";
import {
  layerContextHandoffPort,
  layerOutboxEffectHandlers,
  layerTurnStartContext,
  layerTurnStartSettlement,
  layerWorkerSnapshotAccess,
} from "../../../src/composition/runtime/runtimePorts.ts";
import { layerStrictForkCutProvider } from "../../../src/composition/drivers/providerBuiltInDrivers.ts";
import * as OtelEnvironment from "@exodus/shared/otelEnvironment";
import { DEFAULT_SIGNAL_EXPORT } from "@exodus/shared/observability";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ProviderDriverKind } from "@exodus/contracts/protocol/identity";
import type { ProviderReplayTranscript } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import type { MigrationError } from "effect/sql/Migrator";
import type { SqlError } from "effect/sql/SqlError";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import * as ThreadManagementService from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as ProviderMcpCredentialsTestkit from "./ProviderMcpCredentials.testkit.ts";
import * as McpSessionRegistry from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import * as ContextAssembler from "../../../src/execution/context/ContextAssembler.ts";
import * as PersonaLoader from "../../../src/bot/persona/service/personaLoader.ts";
import * as PersonaDocuments from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  layerNoScratchProjects,
  layerSourceAuthorizationWithFolders,
} from "../../access/session/Authorization.testkit.ts";
import * as VcsDriverRegistry from "../../../src/workspace/source-control/git/driver/VcsDriverRegistry.ts";
import * as VcsProcess from "../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import * as GitTurnCheckpointService from "../../../src/workspace/source-control/git/GitTurnCheckpointService.ts";
import * as CheckpointCaptureService from "../../../src/execution/engine/checkpoints/CheckpointCaptureService.ts";
import * as CheckpointRollbackService from "../../../src/execution/engine/checkpoints/CheckpointRollbackService.ts";
import * as CommandPolicy from "../../../src/execution/engine/policy/CommandPolicy.ts";
import * as CommandReceiptStore from "../../../src/execution/kernel/CommandReceiptStore.ts";
import * as ContextHandoffService from "../../../src/execution/engine/continuity/ContextHandoffService.ts";
import * as EffectOutbox from "../../../src/execution/outbox/EffectOutbox.ts";
import * as EffectWorker from "../../../src/execution/engine/effects/EffectWorker.ts";
import * as EventSink from "../../../src/execution/engine/commit/EventSink.ts";
import { EventSinkTransactionParticipants } from "../../../src/execution/engine/commit/EventSinkParticipants.ts";
import { associateExecutionRun } from "../../../src/execution/binding/executionSnapshots.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import type { BindingSend } from "../../../src/execution/engine/commands/dispatch/bindingSend.ts";
import * as Orchestrator from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as CommandErrors from "../../../src/execution/kernel/commandErrors.ts";
import { type ThreadLinkWrites } from "../../../src/execution/engine/commands/thread/threadLinks.ts";
import { mapProjectionError } from "../../../src/execution/kernel/commandErrors.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as ProviderAuthService from "../../../src/execution/provider/credentials/ProviderAuthService.ts";
import * as ProviderContinuationService from "../../../src/execution/engine/reactions/ProviderContinuationService.ts";
import * as ProviderEventIngestor from "../../../src/execution/engine/commit/ProviderEventIngestor.ts";
import * as ProviderInstallationGate from "../../../src/execution/provider/installation/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderRuntimeRecoveryService from "../../../src/execution/engine/reactions/ProviderRuntimeRecoveryService.ts";
import * as ProviderSessionManager from "../../../src/execution/engine/sessions/ProviderSessionManager.ts";
import * as CommandOutputRecorder from "../execution/CommandOutputRecorder.ts";
import * as ProviderSwitchService from "../../../src/execution/engine/sessions/ProviderSwitchService.ts";
import * as ProviderTurnControlService from "../../../src/execution/engine/execution/ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "../../../src/execution/engine/execution/ProviderTurnStartService.ts";
import * as ProviderTurnStartServiceTestkit from "../execution/ProviderTurnStartService.testkit.ts";
import * as PreviewAgentActivity from "../../../src/workspace/preview/session/PreviewAgentActivity.ts";
import * as RunExecutionService from "../../../src/execution/engine/execution/RunExecutionService.ts";
import * as RunFinalizationService from "../../../src/execution/engine/execution/RunFinalizationService.ts";
import * as ThreadTitleRegenerationService from "../../../src/execution/engine/reactions/ThreadTitleRegenerationService.ts";
import * as RuntimePolicy from "../../../src/execution/binding/executionStart.ts";
import * as WorkspaceFolders from "../../../src/workspace/files/fs/WorkspaceFolders.ts";
import * as TaskFolderStore from "../../../src/workspace/files/fs/TaskFolderStore.ts";
import * as TurnItemPositionStore from "../../../src/execution/kernel/TurnItemPositionStore.ts";
import * as RuntimeRequestService from "../../../src/execution/engine/execution/RuntimeRequestService.ts";
import * as ThreadCommandExecutor from "../../../src/execution/kernel/ThreadCommandExecutor.ts";
import * as ThreadForkService from "../../../src/execution/engine/continuity/ThreadForkService.ts";
import {
  runOrchestratorV2Scenario,
  type OrchestratorV2ScenarioStepError,
  type OrchestratorV2Scenario,
  type OrchestratorV2ScenarioResult,
} from "../execution/OrchestratorScenario.ts";
import {
  makeProviderReplayGate,
  type ProviderReplayGate,
} from "@exodus/provider-testing/replayGate";

export function makeReplayServerConfig(
  scenario: string,
): Effect.Effect<
  ServerConfig.ServerConfig["Service"],
  PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path | Scope.Scope
> {
  const safeScenario = scenario.replace(/[^a-z0-9_-]+/gi, "-");
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({
      prefix: `t3-orchestration-v2-replay-${safeScenario}-`,
    });
    const stateDir = path.join(baseDir, "userdata");
    const logsDir = path.join(stateDir, "logs");
    const terminalLogsDir = path.join(logsDir, "terminals");
    const attachmentsDir = path.join(stateDir, "attachments");
    const environmentThemesDir = path.join(stateDir, "themes");
    const worktreesDir = path.join(baseDir, "worktrees");
    const providerStatusCacheDir = path.join(baseDir, "caches");

    for (const directory of [
      stateDir,
      logsDir,
      terminalLogsDir,
      attachmentsDir,
      environmentThemesDir,
      worktreesDir,
      providerStatusCacheDir,
    ]) {
      yield* fs.makeDirectory(directory, { recursive: true });
    }

    return {
      logLevel: "Error",
      traceMinLevel: "Info",
      traceTimingEnabled: true,
      traceBatchWindowMs: 200,
      traceMaxBytes: 10 * 1024 * 1024,
      traceMaxFiles: 10,
      otelEnvironment: OtelEnvironment.none,
      otlpTracesUrl: undefined,
      otlpMetricsUrl: undefined,
      otlpLogsUrl: undefined,
      otlpTracesExport: DEFAULT_SIGNAL_EXPORT,
      otlpMetricsExport: DEFAULT_SIGNAL_EXPORT,
      otlpLogsExport: DEFAULT_SIGNAL_EXPORT,
      mode: "web",
      port: 0,
      host: undefined,
      cwd: process.cwd(),
      baseDir,
      staticDir: undefined,
      devUrl: undefined,
      devAllowedOrigins: [],
      noBrowser: false,
      startupPresentation: "browser",
      tailscaleServeEnabled: false,
      tailscaleServePort: 443,
      desktopBootstrapToken: undefined,
      autoBootstrapProjectFromCwd: false,
      logWebSocketEvents: false,
      stateDir,
      dbPath: path.join(stateDir, "state.sqlite"),
      keybindingsConfigPath: path.join(stateDir, "keybindings.json"),
      settingsPath: path.join(stateDir, "settings.json"),
      providerStatusCacheDir,
      worktreesDir,
      worktreeCheckoutCacheDir: path.join(providerStatusCacheDir, "worktree-checkouts"),
      workflowsDir: path.join(baseDir, "workflows"),
      attachmentsDir,
      browserArtifactsDir: path.join(stateDir, "browser-artifacts"),
      environmentThemesDir,
      logsDir,
      serverLogPath: path.join(logsDir, "server.log"),
      serverTracePath: path.join(logsDir, "server.trace.ndjson"),
      terminalLogsDir,
      anonymousIdPath: path.join(stateDir, "anonymous-id"),
      environmentIdPath: path.join(stateDir, "environment-id"),
      serverRuntimeStatePath: path.join(stateDir, "server-runtime.json"),
      secretsDir: path.join(stateDir, "secrets"),
    };
  });
}

export interface ReplayPolicyOverride {
  readonly cwd?: string;
  readonly approvalPolicy?: unknown;
  readonly sandboxPolicy?: unknown;
}

export interface OrchestratorV2ProviderReplayScenario<
  Transcript extends ProviderReplayTranscript = ProviderReplayTranscript,
> extends OrchestratorV2Scenario {
  readonly transcript: Transcript;
  readonly runtimePolicyOverride?: ReplayPolicyOverride;
}

export interface OrchestratorV2ProviderReplayHarness<
  Transcript extends ProviderReplayTranscript = ProviderReplayTranscript,
  Error = never,
> {
  readonly driver: ProviderDriverKind;
  readonly decodeTranscript: (
    transcript: ProviderReplayTranscript,
  ) => Effect.Effect<Transcript, Error>;
  readonly makeProviderAdapterRegistryLayer: (
    transcript: Transcript,
    options?: { readonly replayGate?: ProviderReplayGate },
  ) => Layer.Layer<
    ProviderAdapterRegistry.ProviderAdapterRegistryV2,
    Error,
    McpProviderSessions.McpProviderSessions
  >;
}

export function runOrchestratorV2ProviderReplayScenario<
  Transcript extends ProviderReplayTranscript,
  Error,
>(
  scenario: OrchestratorV2ProviderReplayScenario<Transcript>,
  harness: OrchestratorV2ProviderReplayHarness<Transcript, Error>,
  options: {
    readonly databaseLayer?: Layer.Layer<
      SqlClient.SqlClient,
      MigrationError | PlatformError.PlatformError | SqlError
    >;
    readonly runEffectWorker?: boolean;
    readonly runContinuationWorker?: boolean;
    readonly recoverOnStartup?: boolean;
    readonly continueThreadsAfterServerUpdate?: boolean;
    readonly providerInstances?: Partial<
      ProviderInstanceRegistry.ProviderInstanceRegistry["Service"]
    >;
  } = {},
): Effect.Effect<
  OrchestratorV2ScenarioResult,
  | CommandErrors.OrchestratorV2Error
  | OrchestratorV2ScenarioStepError
  | Error
  | MigrationError
  | PlatformError.PlatformError
  | SqlError,
  never
> {
  const replayGate = makeProviderReplayGate(
    scenario.steps?.flatMap((step) =>
      step.type === "release_replay_gate" || step.type === "release_replay_gate_after_waiting"
        ? [step.label]
        : [],
    ) ?? [],
  );
  const layer = layerProviderReplay(scenario, harness, {
    ...options,
    replayGate,
  });

  return Effect.gen(function* () {
    const result = yield* runOrchestratorV2Scenario(scenario, { replayGate });
    const recorder = yield* CommandOutputRecorder.CommandOutputRecorder;
    return { ...result, commandOutput: yield* recorder.snapshot };
  }).pipe(Effect.provide(layer));
}

function layerProviderReplay<Transcript extends ProviderReplayTranscript, Error>(
  scenario: OrchestratorV2ProviderReplayScenario<Transcript>,
  harness: OrchestratorV2ProviderReplayHarness<Transcript, Error>,
  options: {
    readonly databaseLayer?: Layer.Layer<
      SqlClient.SqlClient,
      MigrationError | PlatformError.PlatformError | SqlError
    >;
    readonly runEffectWorker?: boolean;
    readonly runContinuationWorker?: boolean;
    readonly recoverOnStartup?: boolean;
    readonly continueThreadsAfterServerUpdate?: boolean;
    readonly replayGate?: ProviderReplayGate;
    readonly providerInstances?: Partial<
      ProviderInstanceRegistry.ProviderInstanceRegistry["Service"]
    >;
  } = {},
): Layer.Layer<
  | InternalCommandWrites
  | DelegatedTaskRequests
  | RemoteTaskWrites
  | AccessRequestWrites
  | QueueRecoveryWrites
  | DelegationRecovery
  | WorkOriginNoticeWrites
  | BindingExecution
  | ThreadLinkWrites
  | ThreadOrganizationWrites
  | ThreadTitleWrites
  | ThreadRetentionWrites
  | EffectWorker.OrchestrationEffectWorkerV2
  | EventSink.EventSinkV2
  | ProjectionStore.ProjectionStoreV2
  | CommandOutputRecorder.CommandOutputRecorder
  | ProviderSessionManager.ProviderSessionManagerV2,
  Error | MigrationError | PlatformError.PlatformError | SqlError
> {
  const layerRegistry = harness.makeProviderAdapterRegistryLayer(
    scenario.transcript,
    options.replayGate === undefined ? {} : { replayGate: options.replayGate },
  );
  return layerWithRegistry(scenario, layerRegistry, options);
}

export function layerWithRegistry<Error>(
  scenario: Pick<OrchestratorV2ProviderReplayScenario, "name" | "runtimePolicyOverride">,
  registryLayer: Layer.Layer<
    ProviderAdapterRegistry.ProviderAdapterRegistryV2,
    Error,
    McpProviderSessions.McpProviderSessions
  >,
  options: {
    readonly databaseLayer?: Layer.Layer<
      SqlClient.SqlClient,
      MigrationError | PlatformError.PlatformError | SqlError
    >;
    readonly runEffectWorker?: boolean;
    readonly runContinuationWorker?: boolean;
    readonly recoverOnStartup?: boolean;
    readonly continueThreadsAfterServerUpdate?: boolean;
    readonly executionMcp?: {
      readonly registry: McpSessionRegistry.McpSessionRegistry["Service"];
      readonly sessions: McpProviderSessions.McpProviderSessions["Service"];
      readonly documents: PersonaDocuments.PersonaDocuments["Service"];
    };
    /** Lets a test hold a projection read open to order concurrent dispatches. */
    readonly wrapProjectionStore?: (
      store: ProjectionStore.ProjectionStoreV2Shape,
    ) => ProjectionStore.ProjectionStoreV2Shape;
    /** Replaces project-store policy so a test can fail one lookup and then recover. */
    readonly runtimePolicyLayer?: Layer.Layer<RuntimePolicy.ExecutionPolicy>;
    /** The instances the ingestor reads snapshots from, such as an endpoint behind a hub. */
    readonly providerInstances?: Partial<
      ProviderInstanceRegistry.ProviderInstanceRegistry["Service"]
    >;
  } = {},
): Layer.Layer<
  | InternalCommandWrites
  | DelegatedTaskRequests
  | RemoteTaskWrites
  | AccessRequestWrites
  | QueueRecoveryWrites
  | DelegationRecovery
  | WorkOriginNoticeWrites
  | BindingExecution
  | ThreadLinkWrites
  | ThreadOrganizationWrites
  | ThreadTitleWrites
  | ThreadRetentionWrites
  | BindingSend
  | EffectOutbox.ExecutionOutbox
  | EffectWorker.OrchestrationEffectWorkerV2
  | EventSink.EventSinkV2
  | ProjectionStore.ProjectionStoreV2
  | ProviderSessionManager.ProviderSessionManagerV2
  | CommandOutputRecorder.CommandOutputRecorder
  | ThreadCommandExecutor.ThreadCommandExecutor,
  Error | MigrationError | PlatformError.PlatformError | SqlError
> {
  const layerServerConfig = Layer.effect(
    ServerConfig.ServerConfig,
    makeReplayServerConfig(scenario.name).pipe(Effect.orDie),
  ).pipe(Layer.provide(NodeServices.layer));
  const layerDatabase = options.databaseLayer ?? SqlitePersistence.layerMemory;
  const layerBoundAuthorization = layerSourceAuthorizationWithFolders(layerNoScratchProjects).pipe(
    Layer.provide(layerDatabase),
  );
  const layerAuthorization =
    options.executionMcp === undefined ? Layer.empty : layerBoundAuthorization;
  const layerTurnBoundPorts =
    options.executionMcp === undefined
      ? Layer.empty
      : Layer.mergeAll(
          layerContextHandoffPort,
          layerTurnStartContext.pipe(Layer.provide(RoomContextProvider.layer)),
          layerWorkerSnapshotAccess,
        ).pipe(Layer.provide(Layer.merge(layerBoundAuthorization, layerDatabase)));
  const layerExodusEventsProvided = EventStore.layer.pipe(Layer.provide(layerDatabase));
  const layerExodusTurn =
    options.executionMcp === undefined
      ? Layer.empty
      : ContextAssembler.layer.pipe(
          Layer.provide(PersonaLoader.layer),
          Layer.provide(
            Layer.mergeAll(
              layerAuthorization,
              layerDatabase,
              SecureRandom.layerWebCrypto,
              Layer.succeed(PersonaDocuments.PersonaDocuments, options.executionMcp.documents),
            ),
          ),
        );
  const layerMcpSessions =
    options.executionMcp === undefined
      ? McpProviderSessions.layer
      : Layer.succeed(McpProviderSessions.McpProviderSessions, options.executionMcp.sessions);
  const layerMcpCredentials =
    options.executionMcp === undefined
      ? ProviderMcpCredentialsTestkit.layer
      : McpSessionRegistry.layerProviderMcpCredentialPort.pipe(
          Layer.provide(
            Layer.succeed(McpSessionRegistry.McpSessionRegistry, options.executionMcp.registry),
          ),
        );
  // Persist completion delivery directly in the same Outbox as all other effects.
  const layerContinuationRequests =
    options.runContinuationWorker === true
      ? ProviderContinuationService.layer.pipe(
          Layer.provide(
            Layer.merge(EffectOutbox.layer, ProjectionStore.layer).pipe(
              Layer.provide(layerDatabase),
            ),
          ),
        )
      : Layer.empty;
  const layerProvidedRegistry = registryLayer.pipe(
    Layer.provide(Layer.merge(layerContinuationRequests, layerMcpSessions)),
  );
  const layerServerSettings = Layer.unwrap(
    Effect.gen(function* () {
      const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
      const instances = yield* registry.list();
      return ServerSettings.layerTest({
        providerInstances: Object.fromEntries(
          instances.map((id) => [id, { driver: "pi", enabled: true }]),
        ),
        responseStreamingMode: "turn",
        ...(options.continueThreadsAfterServerUpdate === undefined
          ? {}
          : { continueThreadsAfterServerUpdate: options.continueThreadsAfterServerUpdate }),
      }).pipe(Layer.orDie);
    }),
  ).pipe(Layer.provide(layerProvidedRegistry));
  const layerEffectOutboxProvided = EffectOutbox.layer.pipe(Layer.provide(layerDatabase));
  const wrapProjectionStore = options.wrapProjectionStore;
  const layerProjectionStore =
    wrapProjectionStore === undefined
      ? ProjectionStore.layer
      : Layer.effect(
          ProjectionStore.ProjectionStoreV2,
          Effect.gen(function* () {
            return wrapProjectionStore(yield* ProjectionStore.ProjectionStoreV2);
          }),
        ).pipe(Layer.provide(ProjectionStore.layer));
  const layerProjectionsProvided = layerProjectionStore.pipe(Layer.provide(layerDatabase));
  const layerStores = Layer.mergeAll(
    layerExodusEventsProvided,
    layerProjectionsProvided,
    ProjectStore.layer,
    CommandReceiptStore.layer,
    layerEffectOutboxProvided,
    TurnItemPositionStore.layer,
  ).pipe(Layer.provide(layerDatabase));
  const layerProviderInstances = Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)(
    options.providerInstances ?? { getInstance: () => Effect.undefined },
  );
  const layerTaskFolderStore = TaskFolderStore.layer.pipe(Layer.provide(layerDatabase));
  const layerWorkspaceFolders = WorkspaceFolders.layer.pipe(
    Layer.provide(Layer.merge(layerStores, layerTaskFolderStore)),
  );
  const layerRuntimeBase =
    options.executionMcp === undefined
      ? Layer.succeed(RuntimePolicy.ExecutionPolicy, {
          resolve: ({ thread }) =>
            Effect.succeed({
              runtimeMode: thread.runtimeMode,
              interactionMode: thread.interactionMode,
              cwd: thread.worktreePath,
            }),
        })
      : RuntimePolicy.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              layerStores,
              layerWorkspaceFolders,
              layerProviderInstances,
              layerServerSettings,
            ),
          ),
        );
  const override = scenario.runtimePolicyOverride;
  const layerResolvedRuntime =
    options.runtimePolicyLayer ??
    (override === undefined
      ? layerRuntimeBase
      : Layer.effect(
          RuntimePolicy.ExecutionPolicy,
          Effect.map(RuntimePolicy.ExecutionPolicy, (base) =>
            RuntimePolicy.ExecutionPolicy.of({
              resolve: (input) =>
                base.resolve(input).pipe(
                  Effect.map((policy) => ({
                    ...policy,
                    ...override,
                    ...(override.cwd === undefined || policy.workspaceResolution === undefined
                      ? {}
                      : {
                          workspaceResolution: {
                            ...policy.workspaceResolution,
                            cwdSource: "override" as const,
                          },
                        }),
                  })),
                ),
            }),
          ),
        ).pipe(Layer.provide(layerRuntimeBase)));
  const layerEventSinkProvided = EventSink.layerFromStores.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerStores,
        layerDatabase,
        Layer.succeed(EventSinkTransactionParticipants, {
          onEventApplied: () => Effect.void,
          onCommandExecutionAssociate: (sql, execution) =>
            associateExecutionRun(execution).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
          onProjectPromoted: () => Effect.succeed([]),
        }),
      ),
    ),
  );
  const layerRuntime = layerResolvedRuntime;
  const layerCommandReceiptStoreProvided = CommandReceiptStore.layer.pipe(
    Layer.provide(layerDatabase),
  );
  const layerProviderEventIngestorProvided = ProviderEventIngestor.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerProviderInstances,
        layerStores,
        layerEventSinkProvided,
        IdAllocator.layer,
      ),
    ),
  );
  const layerVcsDriverRegistry = VcsDriverRegistry.layer.pipe(
    Layer.provide(VcsProcess.layer),
    Layer.provide(layerServerConfig),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const layerGitCheckpointPort = GitTurnCheckpointService.layerCheckpointPortFromVcsRegistry.pipe(
    Layer.provide(layerVcsDriverRegistry),
  );
  const layerGitTurnCheckpointService = GitTurnCheckpointService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerGitCheckpointPort,
        layerVcsDriverRegistry,
        NodeServices.layer,
        NodeCrypto.layer,
      ),
    ),
  );
  const layerContextHandoffServiceProvided = ContextHandoffService.layer.pipe(
    Layer.provide(IdAllocator.layer),
  );
  const layerPersistence = Layer.mergeAll(
    layerStores,
    layerEventSinkProvided,
    layerCommandReceiptStoreProvided,
    IdAllocator.layer,
    layerProviderEventIngestorProvided,
  );
  const layerCommandOutputHubProvided = CommandOutputRecorder.layer.pipe(
    Layer.provide(Layer.merge(layerEventSinkProvided, layerStores)),
  );
  const layerProviderSessionManagerProvided = ProviderSessionManager.layerWithOptions({
    configureMcp: options.executionMcp !== undefined,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        layerCommandOutputHubProvided,
        layerProvidedRegistry,
        layerEventSinkProvided,
        IdAllocator.layer,
        layerMcpSessions,
        layerMcpCredentials,
        layerAuthorization,
        layerProviderEventIngestorProvided,
        layerStores,
        ProviderInstallationGate.layer,
      ),
    ),
  );
  const layerProviderSwitchServiceProvided = ProviderSwitchService.layer.pipe(
    Layer.provide(layerProvidedRegistry),
  );
  const layerRunExecutionServiceProvided = RunExecutionService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerMcpCredentials,
        PreviewAgentActivity.layer,
        layerGitTurnCheckpointService,
        layerWorkspaceFolders,
        layerEventSinkProvided,
        IdAllocator.layer,
        layerProviderEventIngestorProvided,
        layerServerSettings,
        layerStores,
        ThreadCommandExecutor.layer,
      ),
    ),
  );
  const layerProviderTurnStartServiceProvided = ProviderTurnStartService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerDatabase,
        layerContextHandoffServiceProvided,
        layerEventSinkProvided,
        layerTurnBoundPorts,
        layerTurnStartSettlement.pipe(
          Layer.provide(
            Layer.mergeAll(layerDatabase, layerEventSinkProvided, layerExodusEventsProvided),
          ),
        ),
        layerAuthorization,
        layerExodusTurn,
        IdAllocator.layer,
        layerStores,
        layerProviderSessionManagerProvided,
        layerProviderInstances,
        Layer.mock(ProviderAuthService.ProviderAuthService)({
          tryHandlePromptCommand: () => Effect.succeed(false),
        }),
        layerRunExecutionServiceProvided,
        layerRuntime,
        layerServerConfig,
        layerServerSettings,
      ),
    ),
  );
  const layerProviderTurnControlServiceProvided = ProviderTurnControlService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerEventSinkProvided,
        layerAuthorization,
        layerExodusTurn,
        layerWorkerSnapshotAccess,
        layerDatabase,
        layerStores,
        layerProviderSessionManagerProvided,
      ),
    ),
  );
  const layerRuntimeRequestServiceProvided = RuntimeRequestService.layer.pipe(
    Layer.provide(Layer.merge(layerStores, layerProviderSessionManagerProvided)),
  );
  const layerCheckpointRollbackServiceProvided = CheckpointRollbackService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerGitTurnCheckpointService,
        layerWorkspaceFolders,
        layerEventSinkProvided,
        IdAllocator.layer,
        layerStores,
        layerProviderSessionManagerProvided,
        ThreadCommandExecutor.layer,
        layerRuntime,
        layerServerConfig,
        layerServerSettings,
      ),
    ),
  );
  const layerCheckpointCaptureServiceProvided = CheckpointCaptureService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerGitTurnCheckpointService,
        layerWorkspaceFolders,
        layerEventSinkProvided,
        IdAllocator.layer,
        layerStores,
        ThreadCommandExecutor.layer,
      ),
    ),
  );
  const layerRunFinalizationServiceProvided = RunFinalizationService.layer.pipe(
    Layer.provide(Layer.merge(layerCheckpointCaptureServiceProvided, layerStores)),
  );
  const layerThreadTitleRegenerationTest = Layer.succeed(
    ThreadTitleRegenerationService.ThreadTitleRegenerationService,
    ThreadTitleRegenerationService.ThreadTitleRegenerationService.of({
      execute: Effect.fn("ThreadTitleRegenerationService.execute")(function () {
        return Effect.void;
      }),
    }),
  );
  const layerOrchestratorProvided = Orchestrator.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerDatabase,
        layerAuthorization,
        CommandPolicy.layer,
        layerContextHandoffServiceProvided,
        layerPersistence,
        layerProvidedRegistry,
        layerContinuationRequests,
        layerRuntime,
        layerProviderSessionManagerProvided,
        layerProviderSwitchServiceProvided,
        layerRunExecutionServiceProvided,
        layerServerSettings,
        layerTaskFolderStore,
        ThreadForkService.layer.pipe(Layer.provide(layerStrictForkCutProvider)),
      ),
    ),
  );
  const layerThreadManagementProvided = Layer.unwrap(
    Effect.gen(function* () {
      const orchestrator = yield* InternalCommandWrites;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      return Layer.mock(ThreadManagementService.ThreadManagementService)({
        dispatch: orchestrator,
        getThreadRecords: (threadId, fields, filter) =>
          projections.getThreadRecords(threadId, fields, filter).pipe(mapProjectionError(threadId)),
      });
    }),
  ).pipe(Layer.provide(Layer.merge(layerOrchestratorProvided, layerProjectionsProvided)));
  const layerEffectExecutorProvided = EffectWorker.layerExecutor.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerOrchestratorProvided,
        layerRunFinalizationServiceProvided,
        layerCheckpointRollbackServiceProvided,
        layerProviderSessionManagerProvided,
        layerProviderTurnControlServiceProvided,
        layerProviderTurnStartServiceProvided,
        layerRuntimeRequestServiceProvided,
        layerThreadTitleRegenerationTest,
        layerServerSettings,
        layerThreadManagementProvided,
        layerOutboxEffectHandlers.pipe(
          Layer.provide(
            Layer.mergeAll(layerDatabase, layerExodusEventsProvided, layerThreadManagementProvided),
          ),
        ),
        layerStores,
      ),
    ),
  );
  const layerEffectWorkerProvided = EffectWorker.layer.pipe(
    Layer.provide(Layer.merge(layerStores, layerEffectExecutorProvided)),
  );
  const layerReplayRuntime = Layer.mergeAll(
    layerEffectOutboxProvided,
    layerOrchestratorProvided,
    layerProviderSessionManagerProvided,
    layerEffectWorkerProvided,
    layerEventSinkProvided,
    layerProjectionsProvided,
    layerCommandOutputHubProvided,
    ThreadCommandExecutor.layer,
  ).pipe(
    Layer.provide(ProviderTurnStartServiceTestkit.layer),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  if (options.runEffectWorker === false) {
    return layerReplayRuntime;
  }
  // Build recovery before runtime so it commits before the effect worker claims work.
  const layerStartupRecovery: Layer.Layer<
    never,
    Error | MigrationError | PlatformError.PlatformError | SqlError
  > =
    options.recoverOnStartup === true
      ? Layer.effectDiscard(
          ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService.use(
            (recovery) => recovery.recover,
          ).pipe(Effect.orDie),
        ).pipe(
          Layer.provide(ProviderRuntimeRecoveryService.layer),
          Layer.provide(
            Layer.mergeAll(
              layerStores,
              layerEventSinkProvided,
              IdAllocator.layer,
              layerServerSettings,
            ),
          ),
        )
      : Layer.empty;
  return Layer.effect(
    InternalCommandWrites,
    Effect.gen(function* () {
      const orchestrator = yield* InternalCommandWrites;
      yield* (yield* DelegationRecovery).recoverDelegatedTasks;
      yield* EffectWorker.runDaemon.pipe(Effect.forkScoped);
      return orchestrator;
    }),
  ).pipe(Layer.provideMerge(layerReplayRuntime), Layer.provide(layerStartupRecovery));
}
