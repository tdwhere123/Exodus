import { layerWorkLocationRoute } from "../../transport/http/routes/workLocationHttp.ts";
import * as WorkerTaskQuery from "../../work/item/workerTaskQuery.ts";
import { PullRequestMutationSync } from "../../workspace/source-control/pull-request/core/PullRequestMutationCoordinator.ts";
import * as HostKeyPair from "../../platform/identity/HostKeyPair.ts";
import * as UserProfileStore from "../../host/profile/UserProfileStore.ts";
import type { RepositoryIdentity } from "@exodus/contracts/host";
import * as ProviderLatestVersions from "@exodus/provider-core/server/ProviderLatestVersions";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as NetService from "@exodus/shared/Net";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecretCheck from "../../access/secrets/SecretCheck.ts";
import * as SecretResolver from "../../access/secrets/SecretResolver.ts";
import * as ServerSecretStore from "../../access/secrets/ServerSecretStore.ts";
import {
  CodeGraphManagedLaunchPort,
  type CodeGraphManagedLaunch,
  type PrepareCodeGraphLaunch,
} from "../../access/external-mcp/codeGraph.ts";
import { layer as layerExternalMcp } from "../../access/external-mcp/registry.ts";
import {
  ManagedLaunchError,
  prepareManagedLaunch,
  type ManagedLaunch,
} from "../../host/admission/managedLaunch.ts";
import * as PhysicalResourceAdmission from "../../host/admission/resourceAdmission.ts";
import { layerConnected as layerExternalAccounts } from "../../access/secrets/externalAccountRegistry.ts";
import { makeGmailLabelsExchange } from "../connectors/gmailObservationExchange.ts";
import * as EnvironmentAuth from "../../access/session/EnvironmentAuth.ts";
import * as ReplayMarkers from "../../access/session/crypto/replayMarkers.ts";
import * as AssetSigner from "../../content/media/AssetSigner.ts";
import * as NativeAppIconResolver from "../../content/media/NativeAppIconResolver.ts";
import * as WorkspacePreviewRevisions from "../../content/media/WorkspacePreviewRevisions.ts";
import { speechStreamRouteLayer } from "../../content/media/speech/audio/stream.ts";
import { CheckpointContextPort } from "../../workspace/source-control/git/checkpoint/CheckpointContextPort.ts";
import * as CheckpointDiffQuery from "../../workspace/source-control/git/checkpoint/CheckpointDiffQuery.ts";
import * as PullRequestMcpService from "../../workspace/source-control/pull-request/toolkit/PullRequestMcpService.ts";
import * as CheckpointStore from "../../workspace/source-control/git/checkpoint/CheckpointStore.ts";
import * as GitTurnCheckpointService from "../../workspace/source-control/git/GitTurnCheckpointService.ts";
import * as RunFinalizationService from "../../execution/runs/RunFinalizationService.ts";
import * as DelegatedTaskQuestionReactor from "../../execution/reactions/DelegatedTaskQuestionReactor.ts";
import * as PullRequestSyncReactor from "../../workspace/source-control/pull-request/sync/PullRequestSyncReactor.ts";
import * as MilestoneHub from "../../workflow/observation/MilestoneHub.ts";
import * as EventRetention from "../../platform/sqlite/EventRetention.ts";
import * as ProjectionStoreV2 from "../../execution/projection/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../execution/sessions/ProviderAdapterRegistry.ts";
import * as PeerThreadReadPort from "../../execution/threads/PeerThreadReadPort.ts";
import {
  sourceControlThreadPortLayer,
  pullRequestPorts,
} from "../../execution/threads/sourceControlThreadPortLive.ts";
import * as ThreadIssueService from "../../workspace/source-control/issue/ThreadIssueService.ts";
import * as ThreadSearch from "../../execution/streams/ThreadSearch.ts";
import * as IdleCompactionService from "../../execution/reactions/IdleCompactionService.ts";
import * as ThreadPullRequestService from "../../workspace/source-control/pull-request/sync/ThreadPullRequestService.ts";
import * as ThreadSettlementService from "../../execution/reactions/ThreadSettlementService.ts";
import * as ModelManifest from "../../execution/provider/catalog/ModelManifest.ts";
import * as ProviderHostLive from "../../execution/provider/host/ProviderHostLive.ts";
import * as ProjectSettingsOverrideSweep from "../../execution/provider/installation/ProjectSettingsOverrideSweep.ts";
import * as ProviderInstallationGate from "../../execution/provider/installation/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistryHydration from "../../execution/provider/registry/ProviderInstanceRegistryHydration.ts";
import * as ProviderRegistry from "../../execution/provider/registry/ProviderRegistry.ts";
import * as TextGeneration from "../../execution/provider/text-generation/TextGeneration.ts";
import * as UsageService from "../../execution/usage/UsageService.ts";
import * as DirectEndpoints from "../../host/connection/endpoints/DirectEndpoints.ts";
import * as CloudflaredTunnelManager from "../../host/connection/tunnel/CloudflaredTunnelManager.ts";
import * as RemoteOpenTargets from "../../host/connection/endpoints/RemoteOpenTargets.ts";
import * as ServerEnvironment from "../../host/connection/endpoints/ServerEnvironment.ts";
import * as BotHostGrants from "../../access/project-grants/BotHostGrants.ts";
import * as PeerClientPairing from "../../host/connection/peer/PeerClientPairing.ts";
import * as ExecutionHostRegistry from "../../host/connection/peer/ExecutionHostRegistry.ts";
import * as SshManagedPeer from "../../host/connection/peer/SshManagedPeer.ts";
import * as PeerForwarding from "../../host/connection/peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../../host/connection/peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../host/connection/peer/PeerLinks.ts";
import * as PeerMcpClient from "../../host/connection/peer/PeerMcpClient.ts";
import * as PeerThreadRelay from "../../host/connection/peer/PeerThreadRelay.ts";
import * as RemoteDelegation from "../../host/connection/peer/RemoteDelegation.ts";
import * as RelayTransportPort from "../../host/connection/relay/RelayTransportPort.ts";
import * as ServerSelfUpdate from "../../host/connection/update/selfUpdate.ts";
import * as ProcessDiagnostics from "../../host/diagnostics/ProcessDiagnostics.ts";
import * as LocalPiProcessResources from "../../host/diagnostics/LocalPiProcessResources.ts";
import * as ProcessResourceMonitor from "../../host/diagnostics/ProcessResourceMonitor.ts";
import * as TraceDiagnostics from "../../host/diagnostics/TraceDiagnostics.ts";
import * as DesktopAppUpdate from "../../host/identity/DesktopAppUpdate.ts";
import * as BackgroundPolicy from "../../host/perception/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../../host/perception/HostPowerMonitor.ts";
import * as KeepAwake from "../../host/perception/KeepAwake.ts";
import * as DesktopTelemetryReceiver from "../../host/perception/telemetry/DesktopTelemetryReceiver.ts";
import * as HostResources from "../../host/perception/telemetry/HostResources.ts";
import * as NativeTelemetryClient from "../../host/perception/telemetry/NativeTelemetryClient.ts";
import * as ProcessGroupMetrics from "../../host/perception/telemetry/ProcessGroupMetrics.ts";
import * as ResourceMonitorBinary from "../../host/perception/telemetry/ResourceMonitorBinary.ts";
import * as ResourceTelemetry from "../../host/perception/telemetry/ResourceTelemetry.ts";
import * as ServerOwnership from "../../host/connection/service/serverOwnership.ts";
import * as EnvironmentTheme from "../../host/settings/environmentTheme.ts";
import * as Keybindings from "../../host/settings/keybindings.ts";
import * as ServerSettings from "../../host/settings/serverSettings.ts";
import * as ServerLifecycleEvents from "../../platform/lifecycle/serverLifecycleEvents.ts";
import * as ExternalLauncher from "../../platform/process/externalLauncher.ts";
import * as ProcessRunner from "../../platform/process/processRunner.ts";
import * as SqlitePersistence from "../../platform/sqlite/Sqlite.ts";
import * as AuthHttp from "../../transport/http/auth/authHttp.ts";
import * as McpOAuth from "../../transport/http/auth/McpOAuth.ts";
import * as McpOAuthHttp from "../../transport/http/auth/mcpOAuthHttp.ts";
import * as LinkThreadHttp from "../../transport/http/peer/linkThreadHttp.ts";
import * as PeerClientPairingHttp from "../../transport/http/peer/peerHttp.ts";
import * as PreviewTunnel from "../../transport/http/preview/PreviewTunnel.ts";
import * as ServerBrowserStream from "../../transport/http/preview/ServerBrowserStream.ts";
import * as DeviceHubProxy from "../../transport/http/routes/DeviceHubProxy.ts";
import * as CloudHttp from "../../transport/http/routes/cloudHttp.ts";
import * as ServerHttp from "../../transport/http/routes/http.ts";
import * as ExecutionHttp from "../../transport/http/routes/executionHttp.ts";
import * as ProjectHttp from "../../transport/http/routes/projectHttp.ts";
import * as PullRequestHttp from "../../transport/http/routes/pullRequestHttp.ts";
import { speechHttpApiLayer } from "../../transport/http/routes/speechHttp.ts";
import * as WebhookRoute from "../../transport/http/routes/webhookRoute.ts";
import * as McpHttpServer from "../../transport/mcp/server/McpHttpServer.ts";
import * as Ws from "../../transport/ws/ws.ts";
import * as TaskFolderStore from "../../workspace/files/fs/TaskFolderStore.ts";
import * as DesktopBrowserChannel from "../../workspace/preview/browser/DesktopBrowserChannel.ts";
import * as TaskFolders from "../../workspace/files/fs/TaskFolders.ts";
import * as DraftProposalStore from "../../workspace/files/leases/draftProposalStore.ts";
import * as ResourceWriterLease from "../../workspace/files/leases/resourceWriterLease.ts";
import { setStopWriterRun } from "../../workspace/files/leases/resourceWriterLease.ts";
import * as SpaceLayoutStore from "../../host/settings/spaceLayout.ts";
import { makeFileToolLeaseBridge } from "../drivers/fileToolLeaseBridge.ts";
import { makeStopWriterRun } from "../drivers/writerTakeoverStop.ts";
import * as WorkspaceFolders from "../../workspace/files/fs/WorkspaceFolders.ts";
import * as WorkspacePaths from "../../workspace/files/fs/WorkspacePaths.ts";
import * as ExodusProjectFileLoader from "../../workspace/project/store/ExodusProjectFileLoader.ts";
import * as ProjectEnrichmentService from "../../workspace/project/store/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../../workspace/project/store/ProjectFaviconResolver.ts";
import * as ProjectStore from "../../workspace/project/store/ProjectStore.ts";
import * as RepositoryIdentityResolver from "../../workspace/project/store/RepositoryIdentityResolver.ts";
import * as WorktreeSetupTracker from "../../workspace/project/worktrees/WorktreeSetupTracker.ts";
import * as ServerSourceControlHost from "../../workspace/source-control/forge/ServerSourceControlHost.ts";
import * as GitVcsDriver from "../../workspace/source-control/git/driver/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../../workspace/source-control/git/driver/VcsDriverRegistry.ts";
import * as VcsProcess from "../../workspace/source-control/git/driver/VcsProcess.ts";
import * as VcsProjectConfig from "../../workspace/source-control/git/driver/VcsProjectConfig.ts";
import * as VcsAutomaticFetchInterval from "../../workspace/source-control/git/status/VcsAutomaticFetchInterval.ts";
import { layerSettingsDriverMetadata } from "../drivers/driverMetadata.ts";
import { layerProviderDrivers } from "../drivers/providerBuiltInDrivers.ts";
import { layerSecretProviderDrivers } from "../drivers/secretProviderDefinitions.ts";
import { BUILT_IN_SOURCE_CONTROL_DRIVER_KINDS } from "../drivers/sourceControlDefinitions.ts";
import * as AccessHostPorts from "../runtime/accessHostPorts.ts";
import { layerBuiltInAppRegistry } from "../runtime/builtInApps/descriptors.ts";
import { layerRegisterHostContext } from "../runtime/builtInApps/facadesSupport.ts";
import {
  layerLazyDeviceService,
  layerLazyPreview,
  layerLazySpeechRoutes,
  layerLazyTerminalManager,
  layerLazyWorkflowForge,
  layerLazyWorkspaceFiles,
} from "../runtime/builtInApps/lazyFacades.ts";
import {
  layerLazySourceControl,
  OnDemandAutoPullHook,
  SourceControlProviderRegistryTag,
} from "../runtime/builtInApps/sourceControlFacades.ts";
import * as DatabaseStorage from "../runtime/maintenance/DatabaseStorage.ts";
import * as StorageCleanup from "../runtime/maintenance/storageCleanup.ts";
import * as RuntimeLayer from "../runtime/runtimeLayer.ts";
import * as ExodusRecoveryService from "./exodusRecoveryService.ts";
import * as Migrations from "./migrations/Migrations.ts";
import * as ServerRuntimeOrchestration from "./serverRuntimeOrchestration.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";
import * as StartupBarrierRegistry from "../../execution/recovery/startupBarriers.ts";
import { EnvironmentHttpApi } from "@exodus/contracts/host";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { layerWorkspaceThreadRecords } from "../runtime/runtimePorts.ts";
import {
  layerAssetFavicon,
  layerAssetTurnItems,
  layerAssetWorkspace,
  layerHtmlPreviewBrowser,
  layerHtmlProjectFiles,
  layerSpeechTextGeneration,
  layerWorkspaceTextGeneration,
} from "./startupPorts.ts";

const isManagedLaunchError = Schema.is(ManagedLaunchError);

const adaptCodeGraphLaunch = (launch: ManagedLaunch): CodeGraphManagedLaunch => {
  return {
    command: launch.command,
    confirm: (expectedPid) =>
      launch.confirm(expectedPid).pipe(Effect.mapError(() => "unavailable" as const)),
    supervise: (work) =>
      launch
        .supervise(work)
        .pipe(
          Effect.mapError((cause) =>
            isManagedLaunchError(cause) ? ("unavailable" as const) : cause,
          ),
        ),
  };
};

const layerCodeGraphManagedLaunch = Layer.effect(
  CodeGraphManagedLaunchPort,
  Effect.gen(function* () {
    const admission = yield* PhysicalResourceAdmission.PhysicalResourceAdmission;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const prepare: PrepareCodeGraphLaunch = (input) =>
      prepareManagedLaunch(admission, fs, path, input).pipe(
        Effect.map(adaptCodeGraphLaunch),
        Effect.mapError(() => "unavailable" as const),
      );
    return prepare;
  }),
).pipe(Layer.provide(RuntimeLayer.layerPhysicalAdmission));

const threadIssueLayer = ThreadIssueService.layer.pipe(
  Layer.provideMerge(sourceControlThreadPortLayer),
  Layer.provide(ProjectionStoreV2.layer),
);

export const layerPersistence = SqlitePersistence.layerConfig.pipe(
  Layer.provideMerge(
    Layer.merge(Migrations.layerSqliteMigrator, ServerOwnership.layerDatabaseOwnershipLock),
  ),
);

const layerServerSettings = ServerSettings.layer.pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provideMerge(layerSettingsDriverMetadata),
  Layer.provideMerge(layerPersistence),
);

// VCS captures admission when its memoized layer first builds, before routes exist.
// Construct the same broker here for the Git drivers, runtime and HTTP permits.
export const layerManagedProcesses = VcsProcess.layer.pipe(
  Layer.provideMerge(RuntimeLayer.layerPhysicalAdmission),
  Layer.provide(layerServerSettings),
);

const layerSecretProviderSettings = Layer.effect(
  SecretResolver.SecretProviderSettingsRef,
  Effect.map(ServerSettings.ServerSettingsService, (settings) =>
    Effect.map(settings.getSettings, (current) => current.secretProviders).pipe(
      Effect.orElseSucceed(() => ({})),
    ),
  ),
);

const layerSecretResolverProvided = SecretResolver.layer.pipe(
  Layer.provide(layerSecretProviderDrivers),
  Layer.provide(layerSecretProviderSettings),
  Layer.provide(layerServerSettings),
);

const layerNativeTelemetry = NativeTelemetryClient.layer.pipe(
  Layer.provide(ResourceMonitorBinary.layer),
);
const layerDesktopTelemetryReceiver = DesktopTelemetryReceiver.layer.pipe(
  Layer.provideMerge(layerServerSettings),
);
const layerResourceTelemetry = ResourceTelemetry.layer.pipe(
  Layer.provideMerge(layerNativeTelemetry),
  Layer.provideMerge(layerDesktopTelemetryReceiver),
);
const layerHostPowerMonitor = HostPowerMonitor.layer.pipe(
  Layer.provide(layerDesktopTelemetryReceiver),
);
// A fresh receiver layer would open a second reader on the desktop telemetry fd.
const layerDesktopAppUpdate = DesktopAppUpdate.layer.pipe(
  Layer.provide(layerDesktopTelemetryReceiver),
);

const layerBackground = BackgroundPolicy.layer.pipe(
  Layer.provide(layerHostPowerMonitor),
  Layer.provideMerge(layerServerSettings),
);

const layerUsage = UsageService.layer.pipe(
  Layer.provide(ProviderHostLive.layer.pipe(Layer.provide(ServerSecretStore.layer))),
  Layer.provide(layerServerSettings),
);

const layerResourceDiagnostics = Layer.mergeAll(
  layerResourceTelemetry,
  ProcessDiagnostics.layer.pipe(Layer.provide(layerResourceTelemetry)),
  ProcessResourceMonitor.layer.pipe(Layer.provide(layerResourceTelemetry)),
  ProcessGroupMetrics.layer.pipe(Layer.provide(layerResourceTelemetry)),
);

const layerVcsDriverRegistry = VcsDriverRegistry.layer.pipe(Layer.provide(VcsProjectConfig.layer));

// Supply optional MCP app model context at the outer runtime so the descriptor,
// turn services, and WebSocket requests all see the same service.
const layerHostKeyPair = HostKeyPair.layer.pipe(Layer.provide(ServerSecretStore.layer));

export const layerServerEnvironment = ServerEnvironment.layer.pipe(
  Layer.provide(layerHostKeyPair),
  Layer.provide(ServerSecretStore.layer),
);

const layerOnDemandAutoPullHook = Layer.effect(
  OnDemandAutoPullHook,
  ServerRuntimeStartup.makeOnDemandProjectAutoPull(),
).pipe(
  Layer.provide(
    Layer.mergeAll(ProjectStore.layer, GitVcsDriver.layer).pipe(
      Layer.provideMerge(layerServerSettings),
    ),
  ),
);

// Process-lifetime owner of desktopBrowserFd/desktopBrowserControlFd; must not be closed by preview idle eviction.
const layerDesktopBrowserChannel = DesktopBrowserChannel.layer;

const layerBuiltInApps = Layer.mergeAll(
  layerLazyDeviceService,
  layerLazyTerminalManager,
  layerLazyPreview,
  layerLazyWorkspaceFiles,
  layerLazySourceControl,
  layerLazySpeechRoutes,
).pipe(
  Layer.provideMerge(layerBuiltInAppRegistry),
  Layer.provideMerge(layerDesktopBrowserChannel),
  Layer.provide(layerOnDemandAutoPullHook),
  Layer.provide(
    Layer.mergeAll(
      layerSecretResolverProvided,
      layerNativeTelemetry,
      layerVcsDriverRegistry,
      GitVcsDriver.layer,
      ProjectStore.layer,
      layerServerEnvironment,
      ProcessRunner.layer,
      NetService.layer,
      WorkspacePaths.layer,
      TaskFolderStore.layer,
      WorktreeSetupTracker.layer,
      VcsAutomaticFetchInterval.layer.pipe(Layer.provide(layerServerSettings)),
      layerWorkspaceThreadRecords,
    ).pipe(Layer.provideMerge(VcsProcess.layer), Layer.provideMerge(layerBackground)),
  ),
);

const layerRepositoryIdentityResolver = Layer.effect(
  RepositoryIdentityResolver.RepositoryIdentityResolver,
  Effect.gen(function* () {
    const registry = yield* SourceControlProviderRegistryTag;
    return yield* RepositoryIdentityResolver.make({
      refine: Effect.fn(function* (identity: RepositoryIdentity) {
        for (const kind of BUILT_IN_SOURCE_CONTROL_DRIVER_KINDS) {
          const provider = yield* registry.get(kind);
          if (provider.refineRepositoryIdentity === undefined) continue;
          const refined = yield* provider.refineRepositoryIdentity({
            identity,
            resolveContext: (input) =>
              registry.resolveHandle(input).pipe(Effect.map((handle) => handle.context)),
          });
          if (refined !== identity) return refined;
        }
        return identity;
      }),
    });
  }),
).pipe(Layer.provide(layerBuiltInApps), Layer.provide(ProcessRunner.layer));

const layerTextGeneration = TextGeneration.layer.pipe(Layer.provide(layerBuiltInApps));

const layerCheckpointStore = CheckpointStore.layer.pipe(Layer.provide(layerVcsDriverRegistry));
const layerCheckpointContextPort = Layer.effect(
  CheckpointContextPort,
  Effect.gen(function* () {
    const projections = yield* ProjectionStoreV2.ProjectionStoreV2;
    return CheckpointContextPort.of({
      getCheckpointContext: projections.getCheckpointContext,
    });
  }),
);
const layerGitCheckpointPort = GitTurnCheckpointService.layerCheckpointPortFromVcsRegistry.pipe(
  Layer.provide(layerVcsDriverRegistry),
);
const layerGitTurnCheckpoints = Layer.mergeAll(layerGitCheckpointPort, layerVcsDriverRegistry);

const layerWorkspace = Layer.mergeAll(
  WorkspacePaths.layer,
  WorkspaceFolders.layer.pipe(
    Layer.provide(Layer.merge(ProjectStore.layer, TaskFolderStore.layer)),
  ),
);

const layerProjectFaviconResolver = ProjectFaviconResolver.layer.pipe(
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(ExodusProjectFileLoader.layer),
);

const layerWorkspaceCollaboration = Layer.mergeAll(
  ResourceWriterLease.layer.pipe(Layer.provide(layerBuiltInApps)),
  DraftProposalStore.layerOwnedStartup.pipe(Layer.provide(layerBuiltInApps)),
  SpaceLayoutStore.layer,
).pipe(Layer.provide(layerServerEnvironment), Layer.provide(layerPersistence));

const layerFileToolLeaseBridge = makeFileToolLeaseBridge(layerWorkspaceCollaboration);

const layerAuth = EnvironmentAuth.layer.pipe(
  Layer.provideMerge(layerPersistence),
  Layer.provide(layerServerEnvironment),
  Layer.provide(ServerSecretStore.layer),
);

const layerTaskFolders = TaskFolders.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      TaskFolderStore.layer,
      ProjectStore.layer,
      layerWorkspaceThreadRecords,
      VcsProcess.layer,
    ),
  ),
  Layer.provide(layerBuiltInApps),
);

const layerThreadSettlementWorker = Layer.effectDiscard(
  ThreadSettlementService.make.pipe(Effect.flatMap((service) => service.start())),
).pipe(Layer.provide(layerBuiltInApps), Layer.provide(ProjectionStoreV2.layer));

const layerIdleCompactionWorker = Layer.effectDiscard(
  IdleCompactionService.make.pipe(Effect.flatMap((service) => service.start())),
).pipe(Layer.provide(ProjectionStoreV2.layer));

const layerThreadPullRequestWorker = Layer.effectDiscard(
  ThreadPullRequestService.make.pipe(
    Effect.provide(pullRequestPorts),
    Effect.flatMap((service) => service.start()),
  ),
).pipe(Layer.provide(layerBuiltInApps), Layer.provide(ProjectionStoreV2.layer));

export const makeRuntimeDependencies = (input: {
  readonly layerProduction: typeof RuntimeLayer.layerProduction;
}) => {
  const layerExecutionRuntime = input.layerProduction.pipe(
    Layer.provide(
      layerLazyWorkflowForge.pipe(
        Layer.provide(
          Layer.mergeAll(layerBuiltInApps, RuntimeLayer.layerProjectService).pipe(
            Layer.provideMerge(layerPersistence),
          ),
        ),
      ),
    ),
    Layer.provide(layerTaskFolders),
    Layer.provide(layerCheckpointStore),
    Layer.provide(layerGitTurnCheckpoints),
    Layer.provide(layerBuiltInApps),
    Layer.provide(
      RunFinalizationService.layerObserver.pipe(
        Layer.provide(ProjectionStoreV2.layer),
        Layer.provide(layerBuiltInApps),
        Layer.provide(RuntimeLayer.layerProjectService),
      ),
    ),
  );

  const layerWriterStopBridge = Layer.effectDiscard(
    Effect.gen(function* () {
      setStopWriterRun(yield* makeStopWriterRun);
      yield* Effect.addFinalizer(() => Effect.sync(() => setStopWriterRun(undefined)));
    }),
  ).pipe(Layer.provide(layerExecutionRuntime));

  const layerOrchestrationApplication = CheckpointDiffQuery.layer.pipe(
    Layer.provide(layerCheckpointContextPort),
    Layer.provideMerge(PeerThreadReadPort.layer),
    Layer.provideMerge(ProjectionStoreV2.layer),
    Layer.provideMerge(
      GitTurnCheckpointService.layer.pipe(Layer.provideMerge(layerGitTurnCheckpoints)),
    ),
    Layer.provideMerge(layerCheckpointStore),
    Layer.provideMerge(Layer.mergeAll(layerExecutionRuntime, layerWriterStopBridge)),
  );

  const layerRuntimeCoreDependenciesBase = Layer.mergeAll(
    RelayTransportPort.layerDisabled,
    layerThreadSettlementWorker,
    layerIdleCompactionWorker,
    StorageCleanup.layer.pipe(
      Layer.provide(ProjectionStoreV2.layer),
      Layer.provide(ServerRuntimeOrchestration.layerServerRestart),
    ),
    DatabaseStorage.layer.pipe(
      Layer.provide(EventRetention.layer),
      Layer.provide(ServerRuntimeOrchestration.layerServerRestart),
    ),
    layerThreadPullRequestWorker,
    KeepAwake.layer,
    Layer.effectDiscard(
      Effect.gen(function* () {
        const service = yield* PullRequestSyncReactor.PullRequestSyncReactor;
        yield* service.start();
      }),
    ).pipe(
      Layer.provideMerge(PullRequestSyncReactor.layer.pipe(Layer.provide(pullRequestPorts))),
      Layer.provide(layerBuiltInApps),
      Layer.provide(ProjectionStoreV2.layer),
    ),
    Layer.effectDiscard(
      Effect.gen(function* () {
        const service = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor;
        yield* service.start();
      }),
    ).pipe(
      Layer.provide(DelegatedTaskQuestionReactor.layer),
      Layer.provide(ProjectionStoreV2.layer),
    ),
    RuntimeLayer.layerThreadMilestones,
    ReplayMarkers.layer,
    Layer.effectDiscard(ProjectSettingsOverrideSweep.sweep),
  )
    .pipe(
      Layer.provideMerge(
        ExodusRecoveryService.layer.pipe(Layer.provideMerge(layerOrchestrationApplication)),
      ),
      Layer.provideMerge(RuntimeLayer.layerProjectSetupScriptRunner),
      Layer.provideMerge(ServerSourceControlHost.layer),
      Layer.provideMerge(Layer.merge(StartupBarrierRegistry.layer, HostResources.layer)),
      // One hub, which the feeders above and the workflow store inside the runtime publish to.
      Layer.provideMerge(MilestoneHub.layer),
      Layer.provideMerge(layerTaskFolders),
      Layer.provideMerge(RuntimeLayer.layerEventInfrastructure),
      Layer.provideMerge(Layer.merge(ProjectStore.layer, ThreadSearch.layer)),
      Layer.provideMerge(
        SecretCheck.layer.pipe(Layer.provide(AccessHostPorts.layerSecretCheckProviderPort)),
      ),
      Layer.provideMerge(layerExternalMcp.pipe(Layer.provide(layerCodeGraphManagedLaunch))),
      Layer.provideMerge(layerSecretResolverProvided),
      // Above the settings it writes when a theme is applied.
      Layer.provideMerge(EnvironmentTheme.layer),
      Layer.provideMerge(layerServerSettings),
    )
    .pipe(
      Layer.provideMerge(layerBuiltInApps),
      Layer.provideMerge(VcsProjectConfig.layer),
      Layer.provideMerge(layerVcsDriverRegistry),
      Layer.provideMerge(GitVcsDriver.layer),
      Layer.provideMerge(WorktreeSetupTracker.layer),
      Layer.provideMerge(layerTextGeneration),
      Layer.provideMerge(layerWorkspaceTextGeneration.pipe(Layer.provide(layerTextGeneration))),
      Layer.provideMerge(layerPersistence),
      Layer.provideMerge(Keybindings.layer),
      Layer.provideMerge(ProviderRegistry.layer),
      Layer.provideMerge(
        ProviderInstanceRegistryHydration.layer.pipe(
          Layer.provide(layerPersistence),
          Layer.provide(layerProviderDrivers),
          Layer.provide(layerSecretResolverProvided),
        ),
      ),
      Layer.provideMerge(layerProviderDrivers),
      // One gate for the server, below hydration so the Claude adapter sees it: layers memoize by
      // reference, so the runtime layer shares it.
      Layer.provideMerge(ProviderInstallationGate.layer),
    );

  const layerRuntimeCoreDependencies = layerRuntimeCoreDependenciesBase.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ModelManifest.layerModelCatalog.pipe(Layer.provideMerge(ModelManifest.layer)),
        ProviderLatestVersions.layer,
        McpProviderSessions.layer,
      ),
    ),
    Layer.provideMerge(layerWorkspace),
    Layer.provideMerge(ProjectEnrichmentService.layer),
    Layer.provideMerge(Layer.mergeAll(NativeAppIconResolver.layer, layerProjectFaviconResolver)),
    Layer.provideMerge(layerRepositoryIdentityResolver),
    Layer.provideMerge(layerServerEnvironment),
    Layer.provideMerge(layerAuth),
    Layer.provideMerge(Layer.mergeAll(AssetSigner.layer, WorkspacePreviewRevisions.layer)),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        UserProfileStore.layer,
        layerHostKeyPair,
        layerExternalAccounts(makeGmailLabelsExchange()).pipe(
          Layer.provide(ServerSecretStore.layer),
        ),
      ),
    ),
  );

  // HTTP request handlers and WebSocket RPCs use the same asset services.
  return Layer.mergeAll(layerAssetWorkspace, layerAssetFavicon, layerAssetTurnItems).pipe(
    Layer.provideMerge(layerRuntimeCoreDependencies),
    Layer.provideMerge(layerWorkspaceCollaboration),
    Layer.provideMerge(layerFileToolLeaseBridge),
    Layer.provideMerge(layerUsage),
    Layer.provideMerge(layerBackground),
    // The same layer the event sink uses; memoized, subscriptions and batch ranking share it.
    Layer.provideMerge(layerResourceDiagnostics),
    Layer.provideMerge(LocalPiProcessResources.layer.pipe(Layer.provide(layerPersistence))),
    Layer.provideMerge(TraceDiagnostics.layer),
    Layer.provideMerge(ExternalLauncher.layer),
    Layer.provideMerge(RemoteOpenTargets.layer),
    Layer.provideMerge(
      DirectEndpoints.layer.pipe(
        Layer.provide(layerServerEnvironment),
        Layer.provideMerge(
          CloudflaredTunnelManager.layer.pipe(
            Layer.provide(layerServerEnvironment),
            Layer.provide(ServerSecretStore.layer),
          ),
        ),
      ),
    ),
    Layer.provideMerge(ServerLifecycleEvents.layer),
    // GitVcsDriver.layer is memoized and some of its build sites live outside this file, so the
    // fetch interval goes in context here, before the first build captures it.
    Layer.provideMerge(VcsAutomaticFetchInterval.layer.pipe(Layer.provide(layerServerSettings))),
    Layer.provideMerge(layerRegisterHostContext),
    Layer.provide(NetService.layer),
  );
};

export const makeServerRoutes = () =>
  Layer.mergeAll(
    Layer.mergeAll(
      HttpApiBuilder.layer(EnvironmentHttpApi).pipe(
        Layer.provide(AuthHttp.layer),
        Layer.provide(McpOAuthHttp.layer.pipe(Layer.provide(McpOAuth.layer))),
        Layer.provide(
          PeerClientPairingHttp.layer.pipe(
            Layer.provide(PeerClientPairing.layerIssuer),
            Layer.provide(RuntimeLayer.layerPhysicalAdmission),
          ),
        ),
        Layer.provide(CloudHttp.layer),
        Layer.provide(ExecutionHttp.layer),
        Layer.provide(PullRequestHttp.layer),
        Layer.provide(ProjectHttp.layer),
        Layer.provide(speechHttpApiLayer),
        Layer.provide(ServerHttp.layerServerEnvironmentHttpApi),
        Layer.provide(WebhookRoute.layerWebhookApiGroup),
        Layer.provide(AuthHttp.layerAuthenticatedAuth),
      ),
      ServerHttp.layerOtlpTracesProxyRoute,
      ServerHttp.layerAssetRoute,
      ServerHttp.layerAttachmentUploadRoute,
      layerWorkLocationRoute,
      LinkThreadHttp.layer,
      DeviceHubProxy.layer,
      ServerBrowserStream.routeLayer,
      PreviewTunnel.routeLayer,
      ServerHttp.layerStaticAndDevRoute,
      Ws.layer,
      speechStreamRouteLayer,
    ),
    McpHttpServer.layer.pipe(
      Layer.provide(WorkerTaskQuery.layer),
      Layer.provide(PullRequestMcpService.layer),
      Layer.provide(threadIssueLayer),
      Layer.provide(RuntimeLayer.layerPersonaDocuments),
      Layer.provide(RuntimeLayer.layerSourceAuthorization),
      Layer.provide(AccessHostPorts.layerMcpObservationRuleAuthorizer),
      Layer.provide(ProviderAdapterRegistry.layerFromProviderInstanceRegistry),
      Layer.provide(McpOAuth.layerMcpClientAuthenticator),
      Layer.provide(ProjectionStoreV2.layer),
    ),
    // Follows delegated tasks running in linked environments, including after a restart.
    Layer.effectDiscard(
      RemoteDelegation.RemoteDelegation.pipe(Effect.flatMap((remote) => remote.start())),
    ),
    layerRegisterHostContext,
  ).pipe(
    // delegate_task to a linked environment, from /mcp and the follower above.
    Layer.provide(
      RemoteDelegation.layer.pipe(
        Layer.provide(
          AccessHostPorts.layerRemoteDelegationRuntimePort.pipe(
            Layer.provide(ProjectionStoreV2.layer),
          ),
        ),
      ),
    ),
    // Links agents ask for: shown in a thread from /mcp, answered over WebSocket.
    Layer.provide(
      PeerLinkRequests.layer.pipe(Layer.provide(AccessHostPorts.layerPeerLinkThreadPort)),
    ),
    Layer.provide(threadIssueLayer),
    Layer.provide(layerSpeechTextGeneration),
    Layer.provide(layerWorkspaceTextGeneration),
    Layer.provide(layerHtmlProjectFiles),
    Layer.provide(layerHtmlPreviewBrowser),
    Layer.provide(
      Layer.effect(PullRequestMutationSync, PullRequestSyncReactor.PullRequestSyncReactor),
    ),
    // Links to other environments, shared by clients (WebSocket) and agents (/mcp).
    Layer.provide(
      Layer.mergeAll(
        PeerForwarding.layer.pipe(Layer.provide(AccessHostPorts.layerPeerForwardingCallerPort)),
        PeerThreadRelay.layer,
        PeerClientPairing.layer,
      ).pipe(Layer.provideMerge(PeerMcpClient.layer), Layer.provideMerge(PeerLinks.layer)),
    ),
    Layer.provide(
      Layer.mergeAll(
        SshManagedPeer.layer,
        ExecutionHostRegistry.layer.pipe(Layer.provide(SshManagedPeer.layer)),
        BotHostGrants.layer,
      ).pipe(Layer.provide(PeerLinks.layer)),
    ),
    Layer.provide(layerCodeGraphManagedLaunch),
    Layer.provide(RuntimeLayer.layerPhysicalAdmission),
    Layer.provide(layerServerSettings),
    Layer.provide(
      ServerSelfUpdate.layer.pipe(
        Layer.provide(layerDesktopAppUpdate),
        Layer.provide(layerServerSettings),
      ),
    ),
    Layer.provide(ServerRuntimeOrchestration.layerCommandReadiness),
    Layer.provide(ServerHttp.layerBrowserApiCors),
    Layer.provide(ServerHttp.layerHttpCompression),
  );
