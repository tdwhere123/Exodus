import * as HostProcess from "@exodus/shared/HostProcess";
import * as Path from "effect/Path";
import { resolveRootCliCommand } from "../../platform/lifecycle/invocation.ts";
import * as PreviewBrowserHost from "../../workspace/preview/browser/PreviewBrowserHost.ts";
import * as ManagedProjectFolders from "../../workspace/project/store/ManagedProjectFolders.ts";
import { WorkspaceTextGeneration } from "../../workspace/source-control/forge/workspaceTextGeneration.ts";
import { PullRequestMutationSync } from "../../workspace/source-control/pull-request/core/PullRequestMutationCoordinator.ts";
import { OrchestratorV2 } from "../../execution/engine/commands/router/Orchestrator.ts";
import { AssetFavicon, AssetTurnItems, AssetWorkspace } from "../../content/media/assetWorkspace.ts";
import { HtmlPreviewBrowser } from "../../content/artifact/HtmlRender.ts";
import { HtmlProjectFiles } from "../../content/artifact/projectFiles.ts";
import { SpeechTextGeneration } from "../../content/media/speech/lexicon/postProcessing.ts";
import type { RepositoryIdentity } from "@exodus/contracts/host";
import * as ProviderLatestVersions from "@exodus/provider-core/server/ProviderLatestVersions";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import * as NetService from "@exodus/shared/Net";
import * as RelayClient from "@exodus/shared/relayClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SecretCheck from "../../access/secrets/SecretCheck.ts";
import * as SecretResolver from "../../access/secrets/SecretResolver.ts";
import * as ServerSecretStore from "../../access/secrets/ServerSecretStore.ts";
import * as EnvironmentAuth from "../../access/session/EnvironmentAuth.ts";
import * as ReplayMarkers from "../../access/session/crypto/replayMarkers.ts";
import * as AssetSigner from "../../content/media/AssetSigner.ts";
import * as NativeAppIconResolver from "../../content/media/NativeAppIconResolver.ts";
import * as WorkspacePreviewRevisions from "../../content/media/WorkspacePreviewRevisions.ts";
import * as CloudSpeech from "../../content/media/speech/engine/CloudSpeech.ts";
import * as SpeechModelStore from "../../content/media/speech/engine/SpeechModelStore.ts";
import * as SpeechService from "../../content/media/speech/engine/SpeechService.ts";
import { speechStreamRouteLayer } from "../../content/media/speech/audio/stream.ts";
import * as CheckpointDiffQuery from "../../execution/engine/checkpoint-diff/CheckpointDiffQuery.ts";
import * as CheckpointStore from "../../execution/engine/checkpoint-diff/CheckpointStore.ts";
import * as RunFinalizationService from "../../execution/engine/execution/RunFinalizationService.ts";
import * as DelegatedTaskQuestionReactor from "../../execution/engine/reactions/DelegatedTaskQuestionReactor.ts";
import * as PullRequestSyncReactor from "../../execution/engine/reactions/PullRequestSyncReactor.ts";
import * as MilestoneHub from "../../execution/engine/milestones/MilestoneHub.ts";
import * as OrchestrationMilestones from "../../execution/engine/milestones/OrchestrationMilestones.ts";
import * as ProjectionMaintenance from "../../execution/engine/projection/ProjectionMaintenance.ts";
import * as ProjectionStoreV2 from "../../execution/engine/projection/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as ThreadIssueService from "../../execution/engine/threads/ThreadIssueService.ts";
import * as ThreadSearch from "../../execution/engine/streams/ThreadSearch.ts";
import * as IdleCompactionService from "../../execution/engine/reactions/IdleCompactionService.ts";
import * as PullRequestService from "../../workspace/source-control/pull-request/core/PullRequestService.ts";
import * as ThreadPullRequestService from "../../execution/engine/threads/ThreadPullRequestService.ts";
import * as ThreadSettlementService from "../../execution/engine/reactions/ThreadSettlementService.ts";
import * as ThreadViewers from "../../execution/engine/live/ThreadViewers.ts";
import * as ModelManifest from "../../execution/provider/catalog/ModelManifest.ts";
import * as ProviderUsageLimitsIngestion from "../../execution/provider/catalog/ProviderUsageLimitsIngestion.ts";
import * as ProviderHostLive from "../../execution/provider/host/ProviderHostLive.ts";
import * as ProjectSettingsOverrideSweep from "../../execution/provider/installation/ProjectSettingsOverrideSweep.ts";
import * as ProviderInstallationGate from "../../execution/provider/installation/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistryHydration from "../../execution/provider/registry/ProviderInstanceRegistryHydration.ts";
import * as ProviderRegistry from "../../execution/provider/registry/ProviderRegistry.ts";
import * as TextGeneration from "../../execution/provider/text-generation/TextGeneration.ts";
import * as UsageService from "../../execution/usage/UsageService.ts";
import * as CloudCliTokenManager from "../../host/connection/auth/CliTokenManager.ts";
import * as EnvironmentKeys from "../../host/connection/auth/environmentKeys.ts";
import * as DirectEndpoints from "../../host/connection/endpoints/DirectEndpoints.ts";
import * as RemoteOpenTargets from "../../host/connection/endpoints/RemoteOpenTargets.ts";
import * as ServerEnvironment from "../../host/connection/endpoints/ServerEnvironment.ts";
import * as PeerClientPairing from "../../host/connection/peer/PeerClientPairing.ts";
import * as PeerForwarding from "../../host/connection/peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../../host/connection/peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../host/connection/peer/PeerLinks.ts";
import * as PeerMcpClient from "../../host/connection/peer/PeerMcpClient.ts";
import * as PeerThreadRelay from "../../host/connection/peer/PeerThreadRelay.ts";
import * as RemoteDelegation from "../../host/connection/peer/RemoteDelegation.ts";
import * as AgentAwarenessRelay from "../../host/connection/relay/AgentAwarenessRelay.ts";
import * as HeldHooksWaker from "../../host/connection/relay/HeldHooksWaker.ts";
import * as CloudManagedEndpointRuntime from "../../host/connection/relay/ManagedEndpointRuntime.ts";
import * as RelayClientLedger from "../../host/connection/relay/RelayClientLedger.ts";
import * as ServerSelfUpdate from "../../host/connection/update/selfUpdate.ts";
import * as ProcessDiagnostics from "../../host/diagnostics/ProcessDiagnostics.ts";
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
import * as ServerConfig from "../../platform/config/ServerConfig.ts";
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
import * as OrchestrationHttp from "../../transport/http/routes/orchestrationHttp.ts";
import * as ProjectHttp from "../../transport/http/routes/projectHttp.ts";
import * as PullRequestHttp from "../../transport/http/routes/pullRequestHttp.ts";
import { speechHttpApiLayer } from "../../transport/http/routes/speechHttp.ts";
import * as McpHttpServer from "../../transport/mcp/server/McpHttpServer.ts";
import * as Ws from "../../transport/ws/ws.ts";
import * as WorkflowForge from "../../workflow/observation/WorkflowForge.ts";
import * as DeviceService from "../../workspace/device/service/DeviceService.ts";
import * as KnownWorkspaces from "../../workspace/files/fs/KnownWorkspaces.ts";
import * as TaskFolderStore from "../../workspace/files/fs/TaskFolderStore.ts";
import * as TaskFolders from "../../workspace/files/fs/TaskFolders.ts";
import * as WorkspaceEntries from "../../workspace/files/fs/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../workspace/files/fs/WorkspaceFileSystem.ts";
import * as WorkspaceFolders from "../../workspace/files/fs/WorkspaceFolders.ts";
import * as WorkspacePaths from "../../workspace/files/fs/WorkspacePaths.ts";
import * as DesktopBrowserChannel from "../../workspace/preview/browser/DesktopBrowserChannel.ts";
import * as PreviewBrowser from "../../workspace/preview/browser/PreviewBrowser.ts";
import * as ServerBrowser from "../../workspace/preview/browser/ServerBrowser.ts";
import * as PortScanner from "../../workspace/preview/session/PortScanner.ts";
import * as PreviewAgentActivity from "../../workspace/preview/session/PreviewAgentActivity.ts";
import * as PreviewAutomationBroker from "../../workspace/preview/session/PreviewAutomationBroker.ts";
import * as PreviewManager from "../../workspace/preview/session/Manager.ts";
import * as ProjectCloneTracker from "../../workspace/project/clone/ProjectCloneTracker.ts";
import * as ExodusProjectFileLoader from "../../workspace/project/store/ExodusProjectFileLoader.ts";
import * as ProjectEnrichmentService from "../../workspace/project/store/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../../workspace/project/store/ProjectFaviconResolver.ts";
import * as ProjectStore from "../../workspace/project/store/ProjectStore.ts";
import * as RepositoryIdentityResolver from "../../workspace/project/store/RepositoryIdentityResolver.ts";
import * as WorktreeSetupTracker from "../../workspace/project/worktrees/WorktreeSetupTracker.ts";
import * as SourceControlProviderRegistry from "../../workspace/source-control/forge/SourceControlProviderRegistry.ts";
import * as SourceControlRepositoryService from "../../workspace/source-control/forge/SourceControlRepositoryService.ts";
import * as SourceControlSignIn from "../../workspace/source-control/forge/SourceControlSignIn.ts";
import * as GitVcsDriver from "../../workspace/source-control/git/driver/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../../workspace/source-control/git/driver/VcsDriverRegistry.ts";
import * as VcsProcess from "../../workspace/source-control/git/driver/VcsProcess.ts";
import * as VcsProjectConfig from "../../workspace/source-control/git/driver/VcsProjectConfig.ts";
import * as VcsAutomaticFetchInterval from "../../workspace/source-control/git/status/VcsAutomaticFetchInterval.ts";
import * as VcsStatusBroadcaster from "../../workspace/source-control/git/status/VcsStatusBroadcaster.ts";
import * as GitManager from "../../workspace/source-control/git/workflows/GitManager.ts";
import * as GitWorkflowService from "../../workspace/source-control/git/workflows/GitWorkflowService.ts";
import * as VcsProvisioningService from "../../workspace/source-control/git/worktrees/VcsProvisioningService.ts";
import * as IssueService from "../../workspace/source-control/issue/IssueService.ts";
import * as IssueTrackerBindings from "../../workspace/source-control/issue/IssueTrackerBindings.ts";
import * as IssueTrackerConnections from "../../workspace/source-control/issue/IssueTrackerConnections.ts";
import * as PullRequestProviderRegistry from "../../workspace/source-control/pull-request/core/PullRequestProviderRegistry.ts";
import * as PullRequestReadCache from "../../workspace/source-control/pull-request/core/PullRequestReadCache.ts";
import * as PullRequestFilesViewed from "../../workspace/source-control/pull-request/review/PullRequestFilesViewed.ts";
import * as PullRequestReviewGuideService from "../../workspace/source-control/pull-request/review/PullRequestReviewGuideService.ts";
import * as PullRequestReviewGuides from "../../workspace/source-control/pull-request/review/PullRequestReviewGuides.ts";
import * as ReviewService from "../../workspace/source-control/review/ReviewService.ts";
import * as NodePtyAdapter from "../../workspace/terminal/NodePtyAdapter.ts";
import * as TerminalManager from "../../workspace/terminal/Manager.ts";
import * as IssueTrackerRegistry from "../drivers/IssueTrackerRegistry.ts";
import { layerSettingsDriverMetadata } from "../drivers/driverMetadata.ts";
import { layerProviderDrivers } from "../drivers/providerBuiltInDrivers.ts";
import { terminalProviderEnvironment } from "../drivers/providerTerminalEnvironment.ts";
import { layerSecretProviderDrivers } from "../drivers/secretProviderDefinitions.ts";
import * as SourceControlBuiltInDrivers from "../drivers/sourceControlBuiltInDrivers.ts";
import { BUILT_IN_SOURCE_CONTROL_DRIVER_LIST } from "../drivers/sourceControlDefinitions.ts";
import type * as LegacyLayers from "../legacy/legacyLayers.ts";
import type * as LegacyRoutes from "../legacy/legacyRoutes.ts";
import * as AccessHostPorts from "../runtime/accessHostPorts.ts";
import * as DatabaseStorage from "../runtime/maintenance/DatabaseStorage.ts";
import * as StorageCleanup from "../runtime/maintenance/storageCleanup.ts";
import * as RuntimeLayer from "../runtime/runtimeLayer.ts";
import * as ExodusRecoveryService from "./exodusRecoveryService.ts";
import * as Migrations from "./migrations/Migrations.ts";
import * as ServerRuntimeOrchestration from "./serverRuntimeOrchestration.ts";
import * as StartupBarrierRegistry from "../../execution/recovery/startupBarriers.ts";
import { EnvironmentHttpApi } from "@exodus/contracts/host";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

const layerPtyAdapter = NodePtyAdapter.layer;

export const layerPersistence = SqlitePersistence.layerConfig.pipe(
  Layer.provideMerge(
    Layer.merge(Migrations.layerSqliteMigrator, ServerOwnership.layerDatabaseOwnershipLock),
  ),
);

const layerServerSettings = ServerSettings.layer.pipe(
  Layer.provide(Layer.merge(ServerSecretStore.layer, layerSettingsDriverMetadata)),
  Layer.provideMerge(layerPersistence),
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

const layerRelayClient = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return RelayClient.layerCloudflared({ baseDir: config.baseDir });
  }),
);

const layerVcsDriverRegistry = VcsDriverRegistry.layer.pipe(Layer.provide(VcsProjectConfig.layer));

const layerSourceControlProviderRegistry = SourceControlProviderRegistry.layer.pipe(
  Layer.provideMerge(SourceControlBuiltInDrivers.layer),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(layerVcsDriverRegistry),
);

const layerRepositoryIdentityResolver = Layer.effect(
  RepositoryIdentityResolver.RepositoryIdentityResolver,
  Effect.gen(function* () {
    const registry = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
    return yield* RepositoryIdentityResolver.make({
      refine: Effect.fn(function* (identity: RepositoryIdentity) {
        for (const { kind } of BUILT_IN_SOURCE_CONTROL_DRIVER_LIST) {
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
).pipe(Layer.provide(layerSourceControlProviderRegistry), Layer.provide(ProcessRunner.layer));

export const layerPullRequestService = PullRequestService.layer.pipe(
  Layer.provide(
    PullRequestProviderRegistry.layer.pipe(Layer.provide(SourceControlBuiltInDrivers.layer)),
  ),
  Layer.provide(PullRequestFilesViewed.layer),
  Layer.provide(PullRequestReadCache.layer),
  Layer.provide(layerSourceControlProviderRegistry),
  Layer.provide(SourceControlRateLimit.layer),
);

// Both read the one registry, so a standalone tracker connected in Settings is the same
// instance the listing reads through.
const layerIssueService = Layer.merge(IssueService.layer, IssueTrackerConnections.layer).pipe(
  Layer.provide(Layer.merge(IssueTrackerRegistry.layer, IssueTrackerBindings.layer)),
);

const layerTextGeneration = TextGeneration.layer.pipe(
  Layer.provide(layerSourceControlProviderRegistry),
);

export const layerWorkspaceTextGeneration = Layer.effect(
  WorkspaceTextGeneration,
  Effect.gen(function* () {
    const text = yield* TextGeneration.TextGeneration;
    const providers = yield* ProviderRegistry.ProviderRegistry;
    return {
      getProviders: providers.getProviders,
      generateCommitMessage: text.generateCommitMessage,
      generatePrContent: text.generatePrContent,
      generateReviewGuide: text.generateReviewGuide,
    };
  }),
);

export const layerSpeechTextGeneration = Layer.effect(
  SpeechTextGeneration,
  Effect.gen(function* () {
    const text = yield* TextGeneration.TextGeneration;
    const providers = yield* ProviderRegistry.ProviderRegistry;
    return {
      getProviders: providers.getProviders,
      generateTranscriptionPostProcessing: text.generateTranscriptionPostProcessing,
    };
  }),
);

const layerGitManager = GitManager.layer.pipe(
  Layer.provide(Layer.merge(RuntimeLayer.layerWorkspaceThreadRecords, ProjectStore.layer)),
  Layer.provide(layerWorkspaceTextGeneration),
  Layer.provide(layerPullRequestService.pipe(Layer.provide(RuntimeLayer.layerProjectService))),
  Layer.provideMerge(RuntimeLayer.layerProjectSetupScriptRunner),
  Layer.provideMerge(WorktreeSetupTracker.layer),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(layerSourceControlProviderRegistry),
  Layer.provideMerge(layerTextGeneration),
);

const layerGit = Layer.empty.pipe(
  Layer.provideMerge(layerGitManager),
  Layer.provideMerge(GitVcsDriver.layer),
);

const layerGitWorkflow = GitWorkflowService.layer.pipe(
  Layer.provideMerge(layerVcsDriverRegistry),
  Layer.provideMerge(layerGit),
);

const layerSourceControlRepositoryService = SourceControlRepositoryService.layer.pipe(
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(layerSourceControlProviderRegistry),
);

const layerProjectCloneTracker = ProjectCloneTracker.layer.pipe(
  Layer.provide(layerSourceControlRepositoryService),
);

const layerKnownWorkspaces = KnownWorkspaces.layer.pipe(
  Layer.provide(ProjectStore.layer),
  Layer.provide(GitVcsDriver.layer),
);

const layerReview = ReviewService.layer.pipe(
  Layer.provideMerge(layerKnownWorkspaces),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(layerVcsDriverRegistry),
);

const layerVcs = Layer.empty.pipe(
  Layer.provideMerge(VcsProjectConfig.layer),
  Layer.provideMerge(layerVcsDriverRegistry),
  Layer.provideMerge(VcsProvisioningService.layer.pipe(Layer.provide(layerVcsDriverRegistry))),
  Layer.provideMerge(layerGitWorkflow),
  Layer.provideMerge(layerReview),
  Layer.provideMerge(layerSourceControlRepositoryService),
  Layer.provideMerge(
    SourceControlSignIn.layer.pipe(Layer.provide(layerSourceControlProviderRegistry)),
  ),
  Layer.provideMerge(layerProjectCloneTracker),
  Layer.provideMerge(
    VcsStatusBroadcaster.layer.pipe(
      Layer.provide(layerGitWorkflow),
      // The orchestration runtime also consumes the broadcaster (run
      // finalization), so the policy cannot read the store from the runtime's
      // output.
      Layer.provide(
        VcsStatusBroadcaster.layerAutoPullPolicy.pipe(Layer.provide(ProjectStore.layer)),
      ),
    ),
  ),
);

const layerCheckpointStore = CheckpointStore.layer.pipe(Layer.provide(layerVcsDriverRegistry));

const layerPortScanner = PortScanner.layer.pipe(
  Layer.provide(ProcessRunner.layer),
  Layer.provide(layerBackground),
);

const layerTerminal = TerminalManager.layer(terminalProviderEnvironment).pipe(
  Layer.provide(layerPtyAdapter),
  Layer.provide(layerPortScanner),
  Layer.provide(layerNativeTelemetry),
);

const layerPreview = Layer.empty.pipe(
  Layer.provideMerge(PreviewTunnel.layer),
  Layer.provideMerge(PreviewManager.layer),
  Layer.provideMerge(layerPortScanner),
);

const layerDevice = DeviceService.layer.pipe(
  Layer.provide(layerServerSettings),
  Layer.provide(ProcessRunner.layer),
  Layer.provide(NetService.layer),
);

const layerWorkspaceEntries = WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer));

const layerWorkspaceFileSystem = WorkspaceFileSystem.layer.pipe(
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(layerWorkspaceEntries),
  Layer.provide(layerKnownWorkspaces),
);

const layerWorkspace = Layer.mergeAll(
  WorkspacePaths.layer,
  layerWorkspaceEntries,
  layerWorkspaceFileSystem,
  WorkspaceFolders.layer.pipe(
    Layer.provide(Layer.merge(ProjectStore.layer, TaskFolderStore.layer)),
  ),
);

const layerProjectFaviconResolver = ProjectFaviconResolver.layer.pipe(
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(ExodusProjectFileLoader.layer),
);

// Supply optional MCP app model context at the outer runtime so the descriptor,
// turn services, and WebSocket requests all see the same service.
export const layerServerEnvironment = ServerEnvironment.layer.pipe(
  Layer.provide(ServerSecretStore.layer),
);

const layerAuth = EnvironmentAuth.layer.pipe(
  Layer.provideMerge(layerPersistence),
  Layer.provide(layerServerEnvironment),
  Layer.provide(ServerSecretStore.layer),
);

const layerCloudManagedEndpointRuntime = Layer.mergeAll(
  layerRelayClient,
  CloudManagedEndpointRuntime.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(layerRelayClient),
    Layer.provide(
      Layer.unwrap(
        Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          return RelayClientLedger.layer({ stateDir: config.stateDir });
        }),
      ),
    ),
  ),
);

export const layerAssetTurnItems = Layer.effect(AssetTurnItems, OrchestratorV2);

export const layerAssetFavicon = Layer.effect(
  AssetFavicon,
  ProjectFaviconResolver.ProjectFaviconResolver,
);

export const layerAssetWorkspace = Layer.effect(
  AssetWorkspace,
  Effect.gen(function* () {
    const paths = yield* WorkspacePaths.WorkspacePaths;
    return {
      normalizeWorkspaceRoot: paths.normalizeWorkspaceRoot,
      resolveRelativePathWithinRoot: paths.resolveRelativePathWithinRoot,
      optionOnNotFound: ProjectFaviconResolver.optionOnNotFound,
    };
  }),
);

export const layerHtmlPreviewBrowser = Layer.effect(
  HtmlPreviewBrowser,
  Effect.gen(function* () {
    const browser = yield* PreviewBrowser.PreviewBrowser;
    const config = yield* ServerConfig.ServerConfig;
    // Keep Chrome sandboxed unless explicitly disabled; sudo resets environment variables.
    const noSandbox = PreviewBrowserHost.sandboxDisabled(yield* HostProcess.Environment);
    const setupCommand = yield* resolveRootCliCommand(PreviewBrowserHost.SETUP_SUBCOMMAND, [
      "--base-dir",
      config.baseDir,
    ]);
    const services = yield* Effect.context<
      Effect.Services<ReturnType<typeof PreviewBrowserHost.diagnoseLaunchFailure>>
    >();
    const diagnoseLaunchFailure = Effect.fn("HtmlPreviewBrowser.diagnoseLaunchFailure")(
      (input: { readonly executable: string; readonly output: string }) =>
        PreviewBrowserHost.diagnoseLaunchFailure({ ...input, setupCommand }).pipe(
          Effect.provideContext(services),
        ),
    );
    return {
      installed: browser.installed,
      executable: browser.executable,
      noSandbox,
      diagnoseLaunchFailure,
    };
  }),
);

export const layerHtmlProjectFiles = Layer.effect(
  HtmlProjectFiles,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
    return {
      scratchRoot: ManagedProjectFolders.scratchFolderRoot(config.baseDir, path),
      isScratchProject: folders.isScratchProject,
      getProject: projects.get,
    };
  }),
);

const layerTaskFolders = TaskFolders.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      TaskFolderStore.layer,
      ProjectStore.layer,
      RuntimeLayer.layerWorkspaceThreadRecords,
      VcsProcess.layer,
    ),
  ),
  Layer.provide(layerGitWorkflow),
);

const layerThreadSettlementWorker = Layer.effectDiscard(
  ThreadSettlementService.make.pipe(Effect.flatMap((service) => service.start())),
).pipe(Layer.provide(layerPullRequestService), Layer.provide(ProjectionStoreV2.layer));

const layerIdleCompactionWorker = Layer.effectDiscard(
  IdleCompactionService.make.pipe(Effect.flatMap((service) => service.start())),
).pipe(Layer.provide(ProjectionStoreV2.layer));

const layerThreadPullRequestWorker = Layer.effectDiscard(
  ThreadPullRequestService.make.pipe(Effect.flatMap((service) => service.start())),
).pipe(Layer.provide(layerPullRequestService));

export const makeRuntimeDependencies = (input: {
  readonly layerProduction: typeof LegacyLayers.layerProductionWithLegacy;
  readonly layerPullRequestWatchReactor: typeof LegacyLayers.layerPullRequestWatchReactor;
}) => {
  const layerOrchestrationV2Runtime = input.layerProduction.pipe(
    Layer.provide(
      WorkflowForge.layer.pipe(
        Layer.provide(layerIssueService),
        Layer.provide(layerPullRequestService),
        Layer.provide(RuntimeLayer.layerProjectService),
      ),
    ),
    Layer.provide(layerTaskFolders),
    Layer.provide(layerCheckpointStore),
    Layer.provide(layerGitWorkflow),
    Layer.provide(
      RunFinalizationService.layerObserver.pipe(
        Layer.provide(ProjectionStoreV2.layer),
        Layer.provide(layerPullRequestService),
        Layer.provide(RuntimeLayer.layerProjectService),
      ),
    ),
  );

  const layerOrchestrationApplication = CheckpointDiffQuery.layer.pipe(
    Layer.provideMerge(layerCheckpointStore),
    Layer.provideMerge(layerOrchestrationV2Runtime),
  );

  const layerRuntimeCoreDependenciesBase = Layer.mergeAll(
    AgentAwarenessRelay.layer.pipe(
      Layer.provide(AccessHostPorts.layerAgentAwarenessRuntimePort),
    ),
    HeldHooksWaker.layer,
    layerThreadSettlementWorker,
    layerIdleCompactionWorker,
    StorageCleanup.layer.pipe(Layer.provide(ProjectionStoreV2.layer)),
    DatabaseStorage.layer.pipe(
      Layer.provide(ProjectionMaintenance.layer),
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
      Layer.provideMerge(PullRequestSyncReactor.layer),
      Layer.provide(layerPullRequestService),
      Layer.provide(ProjectionStoreV2.layer),
    ),
    input.layerPullRequestWatchReactor.pipe(
      Layer.provide(layerPullRequestService),
      Layer.provide(ProjectionStoreV2.layer),
    ),
    Layer.effectDiscard(
      Effect.gen(function* () {
        const service = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor;
        yield* service.start();
      }),
    ).pipe(Layer.provide(DelegatedTaskQuestionReactor.layer), Layer.provide(ProjectionStoreV2.layer)),
    Layer.effectDiscard(
      Effect.gen(function* () {
        yield* (yield* OrchestrationMilestones.OrchestrationMilestones).start();
      }),
    ).pipe(Layer.provide(OrchestrationMilestones.layer), Layer.provide(ProjectionStoreV2.layer)),
    ProviderUsageLimitsIngestion.layer,
    ReplayMarkers.layer,
    Layer.effectDiscard(ProjectSettingsOverrideSweep.sweep),
  ).pipe(
    Layer.provideMerge(
      ExodusRecoveryService.layer.pipe(Layer.provideMerge(layerOrchestrationApplication)),
    ),
    Layer.provideMerge(Layer.merge(StartupBarrierRegistry.layer, HostResources.layer)),
    // One hub, which the feeders above and the workflow store inside the runtime publish to.
    Layer.provideMerge(MilestoneHub.layer),
    Layer.provideMerge(layerTaskFolders),
    Layer.provideMerge(RuntimeLayer.layerEventInfrastructure),
    Layer.provideMerge(Layer.merge(ProjectStore.layer, ThreadSearch.layer)),
    Layer.provideMerge(
      SecretCheck.layer.pipe(Layer.provide(AccessHostPorts.layerSecretCheckProviderPort)),
    ),
    Layer.provideMerge(layerSecretResolverProvided),
    // Above the settings it writes when a theme is applied.
    Layer.provideMerge(EnvironmentTheme.layer),
    Layer.provideMerge(layerServerSettings),
    Layer.provideMerge(layerSourceControlProviderRegistry),
  ).pipe(
    Layer.provideMerge(layerGit),
    Layer.provideMerge(layerVcs),
    Layer.provideMerge(Layer.mergeAll(layerTerminal, layerPreview, layerDevice)),
    Layer.provideMerge(layerPersistence),
    Layer.provideMerge(Keybindings.layer),
    Layer.provideMerge(ProviderRegistry.layer),
    Layer.provideMerge(
      ProviderInstanceRegistryHydration.layer.pipe(
        Layer.provide(layerPersistence),
        Layer.provide(layerProviderDrivers),
      ),
    ),
    Layer.provideMerge(layerProviderDrivers),
    // One gate for the server, below hydration so the Claude adapter sees it: layers memoize by
    // reference, so the runtime layer shares it.
    Layer.provideMerge(ProviderInstallationGate.layer),
    Layer.provideMerge(layerPortScanner),
  );

  const layerRuntimeCoreDependencies = layerRuntimeCoreDependenciesBase.pipe(
    Layer.provideMerge(layerPtyAdapter),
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
    Layer.provideMerge(
      Layer.mergeAll(AssetSigner.layer, EnvironmentKeys.layer, WorkspacePreviewRevisions.layer),
    ),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        CloudCliTokenManager.layer.pipe(
          Layer.provide(ServerSecretStore.layer),
          Layer.provide(ExternalLauncher.layer),
        ),
        layerCloudManagedEndpointRuntime,
      ),
    ),
  );

  // HTTP request handlers and WebSocket RPCs use the same asset services.
  return Layer.mergeAll(layerAssetWorkspace, layerAssetFavicon, layerAssetTurnItems).pipe(
    Layer.provideMerge(layerRuntimeCoreDependencies),
    Layer.provideMerge(layerUsage),
    Layer.provideMerge(layerBackground),
    // The same layer the event sink uses; memoized, subscriptions and batch ranking share it.
    Layer.provideMerge(ThreadViewers.layer),
    Layer.provideMerge(layerResourceDiagnostics),
    Layer.provideMerge(TraceDiagnostics.layer),
    Layer.provideMerge(ExternalLauncher.layer),
    Layer.provideMerge(RemoteOpenTargets.layer),
    Layer.provideMerge(DirectEndpoints.layer.pipe(Layer.provide(layerServerEnvironment))),
    Layer.provideMerge(ServerLifecycleEvents.layer),
    // GitVcsDriver.layer is memoized and some of its build sites live outside this file, so the
    // fetch interval goes in context here, before the first build captures it.
    Layer.provideMerge(VcsAutomaticFetchInterval.layer.pipe(Layer.provide(layerServerSettings))),
    Layer.provide(NetService.layer),
  );
};

export const makeServerRoutes = (input: {
  readonly layerWebhookApiGroup: typeof LegacyRoutes.layerWebhookApiGroup;
}) =>
  Layer.mergeAll(
    Layer.mergeAll(
      HttpApiBuilder.layer(EnvironmentHttpApi).pipe(
        Layer.provide(AuthHttp.layer),
        Layer.provide(McpOAuthHttp.layer.pipe(Layer.provide(McpOAuth.layer))),
        Layer.provide(PeerClientPairingHttp.layer.pipe(Layer.provide(PeerClientPairing.layerIssuer))),
        Layer.provide(CloudHttp.layer),
        Layer.provide(OrchestrationHttp.layer),
        Layer.provide(PullRequestHttp.layer),
        Layer.provide(ProjectHttp.layer),
        Layer.provide(speechHttpApiLayer),
        Layer.provide(ServerHttp.layerServerEnvironmentHttpApi),
        Layer.provide(input.layerWebhookApiGroup),
        Layer.provide(AuthHttp.layerAuthenticatedAuth),
      ),
      ServerHttp.layerOtlpTracesProxyRoute,
      ServerHttp.layerAssetRoute,
      ServerHttp.layerAttachmentUploadRoute,
      LinkThreadHttp.layer,
      DeviceHubProxy.layer,
      ServerBrowserStream.routeLayer,
      PreviewTunnel.routeLayer,
      ServerHttp.layerStaticAndDevRoute,
      Ws.layer,
      speechStreamRouteLayer,
    ),
    McpHttpServer.layer.pipe(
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
  ).pipe(
    Layer.provide(
      PullRequestReviewGuideService.layer.pipe(Layer.provide(PullRequestReviewGuides.layer)),
    ),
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
    // Share the service so HTTP/WS clients single-flight reads and invalidate each other's cached patches.
    Layer.provide(layerPullRequestService),
    Layer.provide(ThreadIssueService.layer),
    Layer.provide(layerIssueService),
    // The same activity instance RunExecutionService reports to, by layer memoization.
    Layer.provide(
      ServerBrowser.layer.pipe(
        Layer.provide(Layer.merge(DesktopBrowserChannel.layer, PreviewAgentActivity.layer)),
      ),
    ),
    Layer.provide(layerSpeechTextGeneration),
    Layer.provide(layerWorkspaceTextGeneration),
    Layer.provide(layerHtmlProjectFiles),
    Layer.provide(layerHtmlPreviewBrowser),
    Layer.provide(PreviewBrowser.layer),
  ).pipe(
    Layer.provide(Layer.effect(PullRequestMutationSync, PullRequestSyncReactor.PullRequestSyncReactor)),
    // Links to other environments, shared by clients (WebSocket) and agents (/mcp).
    Layer.provide(
      Layer.mergeAll(
        PeerForwarding.layer.pipe(Layer.provide(AccessHostPorts.layerPeerForwardingCallerPort)),
        PeerThreadRelay.layer,
        PeerClientPairing.layer,
      ).pipe(
        Layer.provideMerge(PeerMcpClient.layer),
        Layer.provideMerge(PeerLinks.layer),
      ),
    ),
    Layer.provide(
      SpeechService.layer.pipe(
        Layer.provide(layerServerSettings),
        Layer.provide(SpeechModelStore.layer),
      ),
    ),
    Layer.provide(CloudSpeech.layer.pipe(Layer.provide(layerSecretResolverProvided))),
    Layer.provide(layerServerSettings),
    Layer.provide(PreviewAutomationBroker.layer),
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
