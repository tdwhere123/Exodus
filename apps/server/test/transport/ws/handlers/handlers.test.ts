import { ThreadTitleWrites } from "../../../../src/execution/commands/title/threadTitle.ts";
import { admissionLayer } from "../../../execution/binding/Admission.testkit.ts";
import { WorkspaceThreadCommands } from "../../../../src/workspace/project/store/workspaceThreadPorts.ts";
import {
  AssetFavicon,
  AssetTurnItems,
  AssetWorkspace,
} from "../../../../src/content/media/assetWorkspace.ts";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import {
  AuthSessionId,
  RequestId,
  ProviderDriverKind,
  ProviderInstanceId,
  CommandId,
  ProjectId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import {
  DeviceHostId,
  TaskFolderError,
  type DeviceServiceState,
} from "@exodus/contracts/workspace";
import { EXECUTION_WS_METHODS } from "@exodus/contracts/execution";
import {
  RpcScopeAuthorization,
  WS_DOMAIN_RPC_GROUPS,
  WS_METHODS,
  WsRpcGroup,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_MATTER_METHODS,
  EXODUS_WS_METHODS,
  ExodusCommandRpcGroup,
  ExodusQueryRpcGroup,
  ExodusRpcGroup,
} from "@exodus/contracts/protocol/rpc";
import * as SecretResolver from "@exodus/secret-provider-core/server/SecretResolver";
import * as FeatureFlags from "@exodus/shared/FeatureFlags";
import * as HostProcess from "@exodus/shared/HostProcess";
import { resolveProjectSettings, resolveWorktreeCleanup } from "@exodus/shared/projectSettings";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import { Rpc, RpcGroup } from "effect/rpc";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";

import * as AssetSigner from "../../../../src/content/media/AssetSigner.ts";
import * as WorkspacePreviewRevisions from "../../../../src/content/media/WorkspacePreviewRevisions.ts";
import * as EnvironmentAuth from "../../../../src/access/session/EnvironmentAuth.ts";
import * as PairingGrantStore from "../../../../src/access/session/store/PairingGrantStore.ts";
import { PolicyEngine } from "../../../../src/access/policy/PolicyEngine.ts";
import { GoogleProfileAuth } from "../../../../src/host/connection/auth/GoogleProfileAuth.ts";
import * as ServerSecretStore from "../../../../src/access/secrets/ServerSecretStore.ts";
import * as SessionStore from "../../../../src/access/session/store/SessionStore.ts";
import * as BackgroundPolicy from "../../../../src/host/perception/BackgroundPolicy.ts";
import * as CheckpointDiffQuery from "../../../../src/workspace/source-control/git/checkpoint/CheckpointDiffQuery.ts";
import * as NpmRelease from "../../../../src/host/connection/update/npmRelease.ts";
import * as ServerSelfUpdate from "../../../../src/host/connection/update/selfUpdate.ts";
import * as ServerConfigModule from "../../../../src/platform/config/ServerConfig.ts";
import * as DeviceService from "../../../../src/workspace/device/service/DeviceService.ts";
import * as ProcessDiagnostics from "../../../../src/host/diagnostics/ProcessDiagnostics.ts";
import * as ProcessResourceMonitor from "../../../../src/host/diagnostics/ProcessResourceMonitor.ts";
import * as TraceDiagnostics from "../../../../src/host/diagnostics/TraceDiagnostics.ts";
import * as DirectEndpoints from "../../../../src/host/connection/endpoints/DirectEndpoints.ts";
import * as RemoteOpenTargets from "../../../../src/host/connection/endpoints/RemoteOpenTargets.ts";
import * as ServerEnvironment from "../../../../src/host/connection/endpoints/ServerEnvironment.ts";
import * as EnvironmentTheme from "../../../../src/host/settings/environmentTheme.ts";
import { CommandAdmission } from "../../../../src/execution/binding/CommandAdmission.ts";
import { CommandDispatcher } from "../../../../src/protocol/command/CommandDispatcher.ts";
import * as LifecycleService from "../../../../src/bot/lifecycle/lifecycleService.ts";
import * as MilestoneDeepLink from "../../../../src/observation/awareness/milestoneDeepLink.ts";
import { AutomationGrants } from "../../../../src/automation/grant/automationGrants.ts";
import { ObservationQuery } from "../../../../src/observation/awareness/observationQuery.ts";
import { layerObservationSources } from "../../../../src/composition/connectors/observationCollectors.ts";
import { makeNewsSource } from "../../../../src/composition/connectors/newsObservationCollector.ts";
import * as ObservationFactSinkLive from "../../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import { NewsSource } from "../../../../src/observation/subscription/newsSource.ts";
import { RichContentService } from "../../../../src/content/rich/richContentService.ts";
import { UsageAttribution } from "../../../../src/execution/usage/UsageAttribution.ts";
import { PhysicalResourceAdmission } from "../../../../src/host/admission/resourceAdmission.ts";
import { PhysicalResourceProjection } from "../../../../src/host/admission/PhysicalResourceProjection.ts";
import { makeEmptyAdmissionSnapshot } from "../../../host/admission/resourceAdmission.testkit.ts";
import * as GitWorkflowService from "../../../../src/workspace/source-control/git/workflows/GitWorkflowService.ts";
import * as IssueService from "../../../../src/workspace/source-control/issue/IssueService.ts";
import * as IssueTrackerConnections from "../../../../src/workspace/source-control/issue/IssueTrackerConnections.ts";
import * as Keybindings from "../../../../src/host/settings/keybindings.ts";
import * as EventLoopMonitor from "../../../../src/host/diagnostics/metrics/EventLoopMonitor.ts";
import * as OtlpEndpointCheck from "../../../../src/host/diagnostics/tracing/OtlpEndpointCheck.ts";
import { rpcRequestsTotal } from "../../../../src/platform/observability/Metrics.ts";
import {
  RpcInstrumentation,
  rpcInstrumentationLayer,
} from "../../../../src/host/diagnostics/tracing/RpcInstrumentation.ts";
import * as CommandOutputHub from "../../../../src/execution/sessions/CommandOutputHub.ts";
import { ThreadLinkWrites } from "../../../../src/execution/commands/thread/threadLinks.ts";
import * as ProjectStore from "../../../../src/workspace/project/store/ProjectStore.ts";
import * as ProviderSessionManager from "../../../../src/execution/sessions/ProviderSessionManager.ts";
import * as ThreadIssueService from "../../../../src/workspace/source-control/issue/ThreadIssueService.ts";
import * as ThreadLaunchService from "../../../../src/execution/threads/ThreadLaunchService.ts";
import { EventSinkV2 } from "../../../../src/execution/commit/EventSink.ts";
import * as ThreadManagementService from "../../../../src/execution/threads/ThreadManagementService.ts";
import { ProjectionStoreV2 } from "../../../../src/execution/projection/ProjectionStore.ts";
import * as ThreadSearch from "../../../../src/execution/streams/ThreadSearch.ts";
import * as PeerClientPairing from "../../../../src/host/connection/peer/PeerClientPairing.ts";
import * as PeerLinkRequests from "../../../../src/host/connection/peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../../../src/host/connection/peer/PeerLinks.ts";
import * as SshManagedPeer from "../../../../src/host/connection/peer/SshManagedPeer.ts";
import * as ExecutionHostRegistry from "../../../../src/host/connection/peer/ExecutionHostRegistry.ts";
import * as BotHostGrants from "../../../../src/access/project-grants/BotHostGrants.ts";
import * as PeerThreadRelay from "../../../../src/host/connection/peer/PeerThreadRelay.ts";
import * as DatabaseStorage from "../../../../src/composition/runtime/maintenance/DatabaseStorage.ts";
import * as OrchestrationEventStore from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../../../../src/platform/sqlite/Sqlite.ts";
import * as PreviewManager from "../../../../src/workspace/preview/session/Manager.ts";
import * as PortScanner from "../../../../src/workspace/preview/session/PortScanner.ts";
import * as ServerBrowser from "../../../../src/workspace/preview/browser/ServerBrowser.ts";
import * as ExternalLauncher from "../../../../src/platform/process/externalLauncher.ts";
import * as ManagedProjectFolders from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../../../../src/workspace/project/clone/ProjectCloneTracker.ts";
import * as ProjectEnrichmentService from "../../../../src/workspace/project/store/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../../../../src/workspace/project/store/ProjectFaviconResolver.ts";
import * as ProjectService from "../../../../src/workspace/project/store/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../../src/workspace/project/store/RepositoryIdentityResolver.ts";
import * as WorktreeSetupTracker from "../../../../src/workspace/project/worktrees/WorktreeSetupTracker.ts";
import * as DocumentText from "../../../../src/content/attachment/DocumentText.ts";
import * as ProviderAuthService from "../../../../src/execution/provider/credentials/ProviderAuthService.ts";
import * as ProviderInstanceRegistry from "../../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as PullRequestMutationCoordinator from "../../../../src/workspace/source-control/pull-request/core/PullRequestMutationCoordinator.ts";
import * as PullRequestService from "../../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import { SourceAuthorization } from "../../../../src/access/disclosure/SourceAuthorization.ts";
import * as HostResources from "../../../../src/host/perception/telemetry/HostResources.ts";
import * as ResourceTelemetry from "../../../../src/host/perception/telemetry/ResourceTelemetry.ts";
import * as ReviewService from "../../../../src/workspace/source-control/review/ReviewService.ts";
import * as SecretCheck from "../../../../src/access/secrets/SecretCheck.ts";
import * as SecretRequests from "../../../../src/access/secrets/SecretRequests.ts";
import * as ServerLifecycleEvents from "../../../../src/platform/lifecycle/serverLifecycleEvents.ts";
import * as ServerRuntimeStartup from "../../../../src/composition/startup/serverRuntimeStartup.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as SourceControlDiscovery from "../../../../src/workspace/source-control/forge/SourceControlDiscovery.ts";
import * as SourceControlRepositoryService from "../../../../src/workspace/source-control/forge/SourceControlRepositoryService.ts";
import * as SourceControlSignIn from "../../../../src/workspace/source-control/forge/SourceControlSignIn.ts";
import * as StorageCleanup from "../../../../src/composition/runtime/maintenance/storageCleanup.ts";
import * as TerminalManager from "../../../../src/workspace/terminal/Manager.ts";
import * as TextGenerators from "../../../../src/execution/provider/text-generation/TextGenerators.ts";
import * as UsageService from "../../../../src/execution/usage/UsageService.ts";
import * as VcsProvisioningService from "../../../../src/workspace/source-control/git/worktrees/VcsProvisioningService.ts";
import * as VcsStatusBroadcaster from "../../../../src/workspace/source-control/git/status/VcsStatusBroadcaster.ts";
import * as TaskFolders from "../../../../src/workspace/files/fs/TaskFolders.ts";
import * as WorkspaceEntries from "../../../../src/workspace/files/fs/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import * as WorkspaceFolders from "../../../../src/workspace/files/fs/WorkspaceFolders.ts";
import * as WorkspacePaths from "../../../../src/workspace/files/fs/WorkspacePaths.ts";
import * as Workflows from "../../../../src/workflow/run/Workflows.ts";
import * as WorkflowRuntime from "../../../../src/workflow/run/WorkflowRuntime.ts";
import {
  SERVER_WS_DOMAIN_RPC_GROUPS,
  ServerWsRpcGroup,
  assembleServerWsRpcGroup,
  assembleWsRpcHandlers,
  bindWsRpcHandlers,
} from "../../../../src/transport/ws/session/rpcSessionSetup.ts";
import { makeGitTerminalHandlers } from "../../../../src/transport/ws/handlers/gitTerminalHandlers.ts";
import { layerWsRpc } from "../../../../src/transport/ws/ws.ts";
import { layerSourceAuthorizationFromContext } from "../../../access/session/Authorization.testkit.ts";
import {
  draft as evidenceDraft,
  seedFeed,
  sideEffects as evidenceSideEffects,
  subscriptionId as evidenceSubscriptionId,
} from "../../../work/matter/evidenceFeed.testkit.ts";

const layerBaseMocks = Layer.mergeAll(
  Layer.mock(GoogleProfileAuth)({}),
  Layer.mock(AssetFavicon)({}),
  Layer.mock(AssetTurnItems)({}),
  Layer.mock(AssetWorkspace)({}),
  Layer.mock(WorkspaceThreadCommands)({}),
  Layer.mock(CommandAdmission)({}),
  Layer.mock(CommandDispatcher)({}),
  Layer.mock(AutomationGrants)({}),
  Layer.mock(LifecycleService.LifecycleService)({}),
  Layer.mock(MilestoneDeepLink.MilestoneDeepLink)({}),
  Layer.mock(ObservationQuery)({}),
  Layer.mock(RichContentService)({}),
  Layer.mock(UsageAttribution)({}),
  Layer.unwrap(
    Effect.map(makeEmptyAdmissionSnapshot(), (snapshot) =>
      Layer.mock(PhysicalResourceAdmission)({ snapshot }),
    ),
  ),
  Layer.mock(PhysicalResourceProjection)({}),
  Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({}),
  Layer.mock(ThreadManagementService.ThreadManagementService)({}),
  Layer.mock(EventSinkV2)({}),
  Layer.mock(ProjectionStoreV2)({}),
  Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
  Layer.mock(DocumentText.DocumentText)({}),
  Layer.mock(ProjectStore.ProjectStoreV2)({}),
  Layer.mock(ThreadSearch.ThreadSearch)({}),
  Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
  Layer.mock(CommandOutputHub.CommandOutputHub)({}),
  Layer.mock(SecretRequests.SecretRequests)({}),
  Layer.mock(CheckpointDiffQuery.CheckpointDiffQuery)({}),
  Layer.mock(ServerRuntimeStartup.ServerRuntimeStartup)({}),
  Layer.mock(ProjectService.ProjectService)({}),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
  Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
  Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
  Layer.mock(ProjectEnrichmentService.ProjectEnrichmentService)({}),
  Layer.mock(ProjectFaviconResolver.ProjectFaviconResolver)({}),
  Layer.mock(ExternalLauncher.ExternalLauncher)({}),
  Layer.mock(WorkspaceEntries.WorkspaceEntries)({}),
  Layer.mock(WorkspaceFolders.WorkspaceFolders)({}),
  Layer.mock(TaskFolders.TaskFolders)({}),
  Layer.mock(WorkspaceFileSystem.WorkspaceFileSystem)({}),
  Layer.mock(WorkspacePaths.WorkspacePaths)({}),
  Layer.mock(PullRequestService.PullRequestService)({}),
  Layer.mock(PullRequestMutationCoordinator.PullRequestMutationCoordinator)({}),
  Layer.succeed(ThreadLinkWrites, () => Effect.die(new Error("Unexpected link write"))),
  Layer.succeed(ThreadTitleWrites, () => Effect.die(new Error("Unexpected title completion"))),
  Layer.mock(WorktreeSetupTracker.WorktreeSetupTracker)({}),
  Layer.mock(GitWorkflowService.GitWorkflowService)({}),
  Layer.mock(ReviewService.ReviewService)({}),
  Layer.mock(VcsProvisioningService.VcsProvisioningService)({}),
  Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({}),
  Layer.mock(TerminalManager.TerminalManager)({}),
  Workflows.layerDisabled,
  Layer.mock(WorkflowRuntime.WorkflowDefinitions)({}),
  Layer.mock(IssueService.IssueService)({}),
  Layer.mock(ThreadIssueService.ThreadIssueService)({}),
  Layer.mock(IssueTrackerConnections.IssueTrackerConnections)({}),
  Layer.mock(PeerLinks.PeerLinks)({}),
  Layer.mock(SshManagedPeer.SshManagedPeer)({}),
  Layer.mock(ExecutionHostRegistry.ExecutionHostRegistry)({}),
  Layer.mock(BotHostGrants.BotHostGrants)({}),
  Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
  Layer.mock(PeerThreadRelay.PeerThreadRelay)({}),
  Layer.mock(PeerClientPairing.PeerClientPairing)({}),
  Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({}),
  Layer.mock(SourceControlSignIn.SourceControlSignIn)({}),
  Layer.mock(EventLoopMonitor.EventLoopMonitor)({}),
  Layer.mock(DeviceService.DeviceService)({ controlSnapshot: () => ({ devices: [] }) }),
  Layer.mock(UsageService.UsageService)({}),
  Layer.mock(Keybindings.Keybindings)({}),
  FeatureFlags.layerTest(),
  Layer.mock(EnvironmentTheme.EnvironmentThemeService)({}),
  Layer.mock(RemoteOpenTargets.RemoteOpenTargets)({}),
  Layer.mock(DirectEndpoints.DirectEndpoints)({}),
  Layer.mock(PreviewManager.PreviewManager)({}),
  Layer.mock(PortScanner.PortDiscovery)({ trackAgent: () => () => undefined }),
  Layer.mock(ProviderRegistry.ProviderRegistry)({}),
  Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({}),
  Layer.mock(ProviderAuthService.ProviderAuthService)({}),
  Layer.mock(ServerSelfUpdate.ServerSelfUpdate)({}),
  Layer.mock(NpmRelease.NpmRelease)({}),
  Layer.mock(ServerLifecycleEvents.ServerLifecycleEvents)({}),
  Layer.mock(StorageCleanup.StorageCleanup)({}),
  Layer.mock(DatabaseStorage.DatabaseStorage)({}),
  Layer.mock(SecretResolver.SecretResolver)({}),
  Layer.mock(ServerEnvironment.ServerEnvironment)({}),
  Layer.mock(BackgroundPolicy.BackgroundPolicy)({}),
  Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
  Layer.mock(SourceControlDiscovery.SourceControlDiscovery)({}),
  Layer.mock(SecretCheck.SecretCheck)({}),
  Layer.mock(OtlpEndpointCheck.OtlpEndpointCheck)({}),
  Layer.mock(TraceDiagnostics.TraceDiagnostics)({}),
  Layer.mock(TextGenerators.TextGenerators)({}),
  Layer.mock(PairingGrantStore.PairingGrantStore)({}),
  Layer.mock(SessionStore.SessionStore)({
    cookieName: "handlers-test",
    legacyCookieName: undefined,
  }),
  Layer.mock(ProcessDiagnostics.ProcessDiagnostics)({}),
  Layer.mock(HostResources.HostResources)({}),
  Layer.mock(SourceAuthorization)({}),
  Layer.mock(ProcessResourceMonitor.ProcessResourceMonitor)({}),
  Layer.mock(ResourceTelemetry.ResourceTelemetry)({}),
);

const layerRuntimeInfra = Layer.mergeAll(
  AssetSigner.layer.pipe(Layer.provide(ServerSecretStore.layer)),
  WorkspacePreviewRevisions.layer,
  ServerSettings.layer.pipe(Layer.provide(ServerSecretStore.layer)),
  Layer.succeed(HostProcess.Hostname, "test-host"),
).pipe(
  Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
  Layer.provideMerge(
    Layer.fresh(ServerConfigModule.layerTest(process.cwd(), { prefix: "t3-ws-handlers-test-" })),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const testSession: EnvironmentAuth.AuthenticatedSession = {
  sessionId: AuthSessionId.make("ws-handlers-test"),
  subject: "ws-handlers-test",
  method: "browser-session-cookie",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
};

const omitAllExcept = <
  const Tags extends ReadonlyArray<keyof typeof PolicyEngine.rpc.REQUIRED_SCOPES>,
>(
  keep: Tags,
) =>
  ServerWsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (tag): tag is Exclude<keyof typeof PolicyEngine.rpc.REQUIRED_SCOPES, Tags[number]> =>
        !(keep as ReadonlyArray<string>).includes(tag),
    ),
  );

const makeComposedHandlersLayer = (session: EnvironmentAuth.AuthenticatedSession) =>
  layerWsRpc(session, {} as ServerBrowser.ServerBrowser["Service"], () => Effect.void, {
    secretReferences: true,
  });

// Reuse the composition scaffold while replacing its authorization and fact sink with real services.
const layerMatterEvidence = Layer.mergeAll(
  layerBaseMocks,
  layerSourceAuthorizationFromContext,
  Layer.succeed(NewsSource, makeNewsSource()),
  ObservationFactSinkLive.layer.pipe(
    Layer.provide(admissionLayer),
    Layer.provide(layerObservationSources),
  ),
).pipe(Layer.provideMerge(layerRuntimeInfra));

it.live("links, reads and unlinks Feed evidence through the composed WS handlers with session scope enforcement", () =>
  Effect.gen(function* () {
    const feed = yield* seedFeed();
    const { source, eventId } = yield* feed.add("ws-evidence");
    const { query, change } = EXODUS_MATTER_METHODS;
    const connect = (scopes: typeof testSession.scopes) =>
      RpcTest.makeClient(omitAllExcept([query, change])).pipe(
        Effect.provide(
          makeComposedHandlersLayer({ ...testSession, scopes }).pipe(
            Layer.provide(admissionLayer),
            Layer.merge(PolicyEngine.rpc.layer(scopes)),
            Layer.merge(rpcInstrumentationLayer),
          ),
        ),
      );
    const operator = yield* connect(testSession.scopes);
    const reader = yield* connect([AuthOrchestrationReadScope]);
    const created = yield* operator[change]({
      action: "organize",
      requestId: RequestId.make("ws-evidence-create"),
      draft: evidenceDraft,
    });
    const before = yield* evidenceSideEffects;
    const reverse = { action: "evidenceMatters", source } as const;
    assert.deepEqual(yield* reader[query](reverse), { kind: "evidenceMatters", items: [] });
    const link = {
      action: "linkEvidence",
      requestId: RequestId.make("ws-evidence-link"),
      matterId: created.matterId,
      expectedVersion: created.version,
      source,
    } as const;
    assert.equal((yield* reader[change](link).pipe(Effect.flip))._tag, "EnvironmentAuthorizationError");
    const linked = yield* operator[change](link);
    assert.deepEqual(yield* operator[change](link), linked);
    assert.deepEqual(yield* reader[query](reverse), {
      kind: "evidenceMatters",
      items: [{ matterId: created.matterId, title: evidenceDraft.text.title, version: linked.version }],
    });
    const opened = yield* reader[query]({ action: "open", matterId: created.matterId });
    if (opened.kind !== "open") return yield* Effect.die(opened);
    assert.deepEqual(opened.evidence, [{ source, subscriptionId: evidenceSubscriptionId, eventId }]);
    assert.deepEqual(opened.sources, []);
    assert.deepEqual(opened.text, evidenceDraft.text);
    const unlink = {
      action: "unlinkEvidence",
      requestId: RequestId.make("ws-evidence-unlink"),
      matterId: created.matterId,
      expectedVersion: linked.version,
      source,
    } as const;
    assert.equal((yield* reader[change](unlink).pipe(Effect.flip))._tag, "EnvironmentAuthorizationError");
    assert.deepEqual(yield* reader[query](reverse), {
      kind: "evidenceMatters",
      items: [{ matterId: created.matterId, title: evidenceDraft.text.title, version: linked.version }],
    });
    const removed = yield* operator[change](unlink);
    assert.deepEqual(yield* operator[change](unlink), removed);
    assert.deepEqual(yield* operator[change](link), linked);
    assert.deepEqual(yield* reader[query](reverse), { kind: "evidenceMatters", items: [] });
    const current = yield* reader[query]({ action: "open", matterId: created.matterId });
    if (current.kind !== "open") return yield* Effect.die(current);
    assert.equal(current.card.version, removed.version);
    assert.deepEqual(current.evidence, []);
    assert.deepEqual(current.text, evidenceDraft.text);
    assert.deepEqual(yield* evidenceSideEffects, before);
    assert.equal(feed.requests(), 2);
  }).pipe(Effect.scoped, Effect.provide(layerMatterEvidence)),
);

it.live("hides revoked Feed identities through WS reads and permits only the operator to clear the unavailable slot", () =>
  Effect.gen(function* () {
    const feed = yield* seedFeed();
    const { source, eventId } = yield* feed.add("ws-revoked");
    const { query, change } = EXODUS_MATTER_METHODS;
    const connect = (scopes: typeof testSession.scopes) =>
      RpcTest.makeClient(omitAllExcept([query, change])).pipe(
        Effect.provide(
          makeComposedHandlersLayer({ ...testSession, scopes }).pipe(
            Layer.provide(admissionLayer),
            Layer.merge(PolicyEngine.rpc.layer(scopes)),
            Layer.merge(rpcInstrumentationLayer),
          ),
        ),
      );
    const operator = yield* connect(testSession.scopes);
    const reader = yield* connect([AuthOrchestrationReadScope]);
    const created = yield* operator[change]({
      action: "organize", requestId: RequestId.make("ws-hidden-create"), draft: evidenceDraft,
    });
    const linked = yield* operator[change]({
      action: "linkEvidence", requestId: RequestId.make("ws-hidden-link"),
      matterId: created.matterId, expectedVersion: created.version, source,
    });
    const open = { action: "open", matterId: created.matterId } as const;
    const visible = yield* reader[query](open);
    if (visible.kind !== "open") return yield* Effect.die(visible);
    assert.deepEqual(visible.evidence, [{ source, subscriptionId: evidenceSubscriptionId, eventId }]);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_observation_subscriptions SET status='revoked', version=version+1
      WHERE subscription_id=${evidenceSubscriptionId}`;
    const before = yield* evidenceSideEffects;
    const reverse = { action: "evidenceMatters", source } as const;
    for (const client of [operator, reader]) {
      const hidden = yield* client[query](open);
      if (hidden.kind !== "open") return yield* Effect.die(hidden);
      assert.equal(hidden.card.version, linked.version);
      assert.deepEqual(hidden.evidence, [{ unavailableIndex: 0 }]);
      assert.deepEqual(hidden.sources, []);
      assert.notInclude(JSON.stringify(hidden), source.sourceId);
      assert.notInclude(JSON.stringify(hidden), eventId);
      assert.notInclude(JSON.stringify(hidden), "New timetable ws-revoked");
      assert.deepEqual(yield* client[query](reverse), { kind: "unavailable" });
    }
    const cleanup = {
      action: "unlinkEvidence", requestId: RequestId.make("ws-hidden-cleanup"),
      matterId: created.matterId, expectedVersion: linked.version, unavailableIndex: 0,
    } as const;
    assert.equal((yield* reader[change](cleanup).pipe(Effect.flip))._tag, "EnvironmentAuthorizationError");
    const denied = yield* operator[change]({
      action: "linkEvidence", requestId: RequestId.make("ws-hidden-relink"),
      matterId: created.matterId, expectedVersion: linked.version, source,
    }).pipe(Effect.flip);
    assert.equal(denied._tag, "target_invalidated");
    const removed = yield* operator[change](cleanup);
    const current = yield* reader[query](open);
    if (current.kind !== "open") return yield* Effect.die(current);
    assert.equal(current.card.version, removed.version);
    assert.deepEqual(current.evidence, []);
    assert.deepEqual(yield* reader[query](reverse), { kind: "unavailable" });
    assert.deepEqual(yield* evidenceSideEffects, before);
    assert.equal(feed.requests(), 2);
  }).pipe(Effect.scoped, Effect.provide(layerMatterEvidence)),
);

it.effect(
  "separates matter writes from document reads and folder creation on the same session",
  () =>
    Effect.gen(function* () {
      const { query, change } = EXODUS_MATTER_METHODS;
      const { workbenchDocuments, workbenchFolder } = WS_METHODS;
      const connect = (scopes: typeof testSession.scopes) =>
        RpcTest.makeClient(
          omitAllExcept([query, change, workbenchDocuments, workbenchFolder]),
        ).pipe(
          Effect.provide(
            makeComposedHandlersLayer({ ...testSession, scopes }).pipe(
              Layer.provide(admissionLayer),
              Layer.merge(PolicyEngine.rpc.layer(scopes)),
              Layer.merge(rpcInstrumentationLayer),
            ),
          ),
        );
      const reader = yield* connect([AuthOrchestrationReadScope]);
      const organize = {
        action: "organize",
        requestId: RequestId.make("matter-wire"),
        draft: {
          text: {
            title: "Book club",
            goal: "Read",
            decisions: "",
            progress: "",
            next: "Meet",
            questions: ["When?"],
          },
          sources: [],
          documentIds: [],
        },
      } as const;
      assert.equal(
        (yield* reader[change](organize).pipe(Effect.flip))._tag,
        "EnvironmentAuthorizationError",
      );
      assert.equal(
        (yield* reader[workbenchDocuments]({ action: "list" }).pipe(Effect.flip))._tag,
        "EnvironmentAuthorizationError",
      );
      const list = { action: "list", history: false } as const;
      assert.deepEqual(yield* reader[query](list), { kind: "list", items: [] });
      const operator = yield* connect([...testSession.scopes, AuthFilesystemReadScope]);
      assert.equal(
        (yield* operator[workbenchFolder]({
          action: "confirm",
          path: "/unused",
          childName: "new",
          identity: "unused",
        }).pipe(Effect.flip))._tag,
        "EnvironmentAuthorizationError",
      );
      const created = yield* operator[change](organize);
      assert.deepEqual(yield* operator[change](organize), created);
      const result = yield* reader[query](list);
      if (result.kind !== "list") return yield* Effect.die(result);
      assert.deepEqual(
        result.items.map((item) => item.matterId),
        [created.matterId],
      );
      assert.deepEqual(result.items[0]?.questions, ["When?"]);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerRuntimeInfra, layerBaseMocks))),
);

it("partitions WebSocket RPCs and applies both middleware services per domain", () => {
  const contractTags = WS_DOMAIN_RPC_GROUPS.flatMap((group) => [...group.requests.keys()]);
  const serverTags = SERVER_WS_DOMAIN_RPC_GROUPS.flatMap((group) => [...group.requests.keys()]);
  const expected = new Set(Object.keys(PolicyEngine.rpc.REQUIRED_SCOPES));

  assert.lengthOf(contractTags, expected.size);
  assert.lengthOf(serverTags, expected.size);
  assert.deepEqual(new Set(contractTags), expected);
  assert.deepEqual(new Set(serverTags), expected);
  assert.deepEqual(new Set(ServerWsRpcGroup.requests.keys()), new Set(WsRpcGroup.requests.keys()));
  assert.deepEqual([...ExodusCommandRpcGroup.requests.keys()], [EXODUS_WS_METHODS.dispatchCommand]);
  assert.deepEqual(
    new Set(ExodusQueryRpcGroup.requests.keys()),
    new Set(
      [...ExodusRpcGroup.requests.keys()].filter(
        (tag) => tag !== EXODUS_WS_METHODS.dispatchCommand,
      ),
    ),
  );

  for (const group of WS_DOMAIN_RPC_GROUPS) {
    for (const rpc of group.requests.values()) {
      assert.deepEqual([...rpc.middlewares], [RpcScopeAuthorization]);
    }
  }
  for (const group of SERVER_WS_DOMAIN_RPC_GROUPS) {
    for (const rpc of group.requests.values()) {
      assert.deepEqual([...rpc.middlewares], [RpcScopeAuthorization, RpcInstrumentation]);
    }
  }
});

it("rejects duplicate method and handler tags during WebSocket assembly", () => {
  const rpc = Rpc.make("test.ping");
  const group = RpcGroup.make(rpc);
  const binding = bindWsRpcHandlers(group, { "test.ping": () => Effect.void });

  assert.throws(
    () => assembleServerWsRpcGroup([group, RpcGroup.make(rpc)]),
    /Duplicate WebSocket RPC methods: test\.ping/,
  );
  assert.throws(
    () => assembleWsRpcHandlers(group, [binding, binding]),
    /Duplicate WebSocket RPC handlers: test\.ping/,
  );
});

it("rejects missing, unbound, and unexpected handlers during WebSocket assembly", () => {
  const group = RpcGroup.make(Rpc.make("test.ping"));
  const binding = bindWsRpcHandlers(group, {
    "test.ping": () => Effect.void,
    "test.extra": () => Effect.void,
  });

  assert.throws(
    () => assembleWsRpcHandlers(group, []),
    /Missing WebSocket RPC handlers: test\.ping/,
  );
  assert.throws(
    () => assembleWsRpcHandlers(group, [{ ...binding, handlers: { "test.ping": undefined } }]),
    /Unbound WebSocket RPC handlers: test\.ping/,
  );
  assert.throws(
    () => assembleWsRpcHandlers(group, [binding]),
    /Unexpected WebSocket RPC handlers: test\.extra/,
  );
});

it.effect("projectWorkspaceHandlers maps workspace entry, file, and browse errors", () =>
  Effect.gen(function* () {
    const handlers = Layer.mergeAll(
      layerBaseMocks,
      Layer.mock(WorkspaceEntries.WorkspaceEntries)({
        list: () =>
          Effect.fail(
            new WorkspacePaths.WorkspaceRootNotExistsError({
              workspaceRoot: "/missing",
              normalizedWorkspaceRoot: "/missing",
            }),
          ),
        browse: () =>
          Effect.fail(
            new WorkspaceEntries.WorkspaceEntriesReadDirectoryError({
              partialPath: "missing/",
              parentPath: "/missing",
              cause: Object.assign(new Error("missing"), { code: "ENOENT" }),
            }),
          ),
      }),
      Layer.mock(WorkspaceFileSystem.WorkspaceFileSystem)({
        readFile: () =>
          Effect.fail(
            new WorkspacePaths.WorkspacePathOutsideRootError({
              workspaceRoot: "/repo",
              relativePath: "../secret",
            }),
          ),
      }),
    );

    const client = yield* RpcTest.makeClient(
      omitAllExcept([
        WS_METHODS.projectsListEntries,
        WS_METHODS.projectsReadFile,
        WS_METHODS.filesystemBrowse,
      ]),
    ).pipe(
      Effect.provide(
        makeComposedHandlersLayer(testSession).pipe(
          Layer.provide(handlers),
          Layer.merge(PolicyEngine.rpc.layer([AuthFilesystemReadScope])),
          Layer.merge(rpcInstrumentationLayer),
        ),
      ),
    );

    const entriesError = yield* client[WS_METHODS.projectsListEntries]({ cwd: "/missing" }).pipe(
      Effect.flip,
    );
    if (entriesError._tag !== "ProjectListEntriesError") {
      return yield* Effect.die(`Unexpected error tag: ${entriesError._tag}`);
    }
    assert.equal(entriesError.failure, "workspace_root_not_found");

    const fileError = yield* client[WS_METHODS.projectsReadFile]({
      cwd: "/repo",
      relativePath: "../secret",
    }).pipe(Effect.flip);
    if (fileError._tag !== "ProjectReadFileError") {
      return yield* Effect.die(`Unexpected error tag: ${fileError._tag}`);
    }
    assert.equal(fileError.failure, "workspace_path_outside_root");

    const browseError = yield* client[WS_METHODS.filesystemBrowse]({
      partialPath: "missing/",
    }).pipe(Effect.flip);
    if (browseError._tag !== "FilesystemBrowseError") {
      return yield* Effect.die(`Unexpected error tag: ${browseError._tag}`);
    }
    assert.equal(browseError.failure, "read_directory_failed");
    assert.equal(browseError.pathMissing, true);
  }).pipe(Effect.provide(layerRuntimeInfra), Effect.scoped),
);

it.effect(
  "executionHandlers, gitTerminalHandlers, collaborationHandlers, and systemDevicePreviewHandlers preserve domain error, auth, and scoping contracts",
  () =>
    Effect.gen(function* () {
      const answeredSecrets: Array<string> = [];
      const deviceCalls: Array<string> = [];
      const deviceState: DeviceServiceState = {
        hostStatus: "ready",
        hostStatuses: {},
        hosts: [],
        devices: [],
        sessions: [],
        onboardingCompleted: true,
        agentAccessEnabled: false,
        hubBasePath: "/tmp/hub",
        revision: 1,
      };

      const services = Layer.mergeAll(
        layerBaseMocks,
        Layer.mock(ProjectionStoreV2)({
          readShellSnapshot: () => Effect.fail(new Error("db unavailable") as never),
        }),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          listShells: () => Effect.succeed([]),
        }),
        Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
          latestApplicationSequence: Effect.succeed(1),
        }),
        Layer.mock(SecretRequests.SecretRequests)({
          answer: (input) => Effect.sync(() => void answeredSecrets.push(input.turnItemId)),
        }),
        Layer.mock(TaskFolders.TaskFolders)({
          createForProjectFolder: () =>
            Effect.fail(new TaskFolderError({ operation: "create", detail: "create failed" })),
          removeIfTaskFolder: () =>
            Effect.fail(new TaskFolderError({ operation: "remove", detail: "remove failed" })),
        }),
        Layer.mock(DeviceService.DeviceService)({
          controlSnapshot: () => ({ devices: [] }),
          inspect: Effect.sync(() => {
            deviceCalls.push("inspect");
            return deviceState;
          }),
          list: Effect.sync(() => {
            deviceCalls.push("list");
            return deviceState;
          }),
          updateTool: () => Effect.die("must require operate scope"),
          retryHost: () => Effect.die("must require operate scope"),
        }),
      );

      const subsetGroup = omitAllExcept([
        EXODUS_PERSONA_QUERY_METHODS.current,
        EXECUTION_WS_METHODS.getArchivedShellSnapshot,
        WS_METHODS.secretsAnswerRequest,
        WS_METHODS.deviceList,
      ]);

      const connect = (
        scopes: ReadonlyArray<
          typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope
        >,
      ) =>
        RpcTest.makeClient(subsetGroup).pipe(
          Effect.provide(
            makeComposedHandlersLayer({ ...testSession, scopes: [...scopes] }).pipe(
              Layer.provide(services),
              Layer.merge(PolicyEngine.rpc.layer(scopes)),
              Layer.merge(rpcInstrumentationLayer),
            ),
          ),
        );

      const reader = yield* connect([AuthOrchestrationReadScope]);
      const personaMissing = yield* reader[EXODUS_PERSONA_QUERY_METHODS.current]({
        selector: { kind: "about_me" },
      }).pipe(Effect.flip);
      assert.deepEqual(personaMissing, { _tag: "internal_fault" });

      const archivedSnapshotError = yield* reader[EXECUTION_WS_METHODS.getArchivedShellSnapshot](
        {},
      ).pipe(Effect.flip);
      assert.equal(archivedSnapshotError._tag, "ExecutionGetShellSnapshotError");

      yield* reader[WS_METHODS.deviceList]({ inspectOnly: true });
      yield* reader[WS_METHODS.deviceList]({});
      const deniedToolUpdate = yield* reader[WS_METHODS.deviceList]({
        inspectOnly: true,
        updateTool: "hub",
      }).pipe(Effect.flip);
      assert.equal(deniedToolUpdate._tag, "EnvironmentAuthorizationError");
      const deniedRetryHost = yield* reader[WS_METHODS.deviceList]({
        retryHostId: DeviceHostId.make("host-1"),
      }).pipe(Effect.flip);
      assert.equal(deniedRetryHost._tag, "EnvironmentAuthorizationError");
      const deniedDevelopment = yield* reader[WS_METHODS.deviceList]({
        inspectOnly: true,
        development: { type: "probe", hostId: DeviceHostId.make("local") },
      }).pipe(Effect.flip);
      assert.equal(deniedDevelopment._tag, "EnvironmentAuthorizationError");
      assert.deepEqual(deviceCalls, ["inspect", "list"]);

      const secretAnswer = {
        threadId: ThreadId.make("thread-1"),
        turnItemId: TurnItemId.make("item-1"),
        answer: { type: "decline" },
      } as const;
      const countSecretAnswers = (outcome: "failure" | "success") =>
        Metric.value(
          Metric.withAttributes(rpcRequestsTotal, {
            method: WS_METHODS.secretsAnswerRequest,
            outcome,
          }),
        ).pipe(Effect.map((state) => state.count));

      const failuresBefore = yield* countSecretAnswers("failure");
      const deniedAnswer = yield* reader[WS_METHODS.secretsAnswerRequest](secretAnswer).pipe(
        Effect.flip,
      );
      assert.equal(deniedAnswer._tag, "EnvironmentAuthorizationError");
      assert.deepEqual(answeredSecrets, []);
      assert.equal(yield* countSecretAnswers("failure"), failuresBefore + 1);

      const operator = yield* connect([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
      const successesBefore = yield* countSecretAnswers("success");
      yield* operator[WS_METHODS.secretsAnswerRequest](secretAnswer);
      assert.deepEqual(answeredSecrets, ["item-1"]);
      assert.equal(yield* countSecretAnswers("success"), successesBefore + 1);

      const handlers = yield* makeGitTerminalHandlers({
        refreshGitStatus: () => Effect.void,
      }).pipe(Effect.provide(services));
      const createErr = yield* handlers[WS_METHODS.vcsCreateWorktree]({
        cwd: "/repo",
        refName: "feat/test",
        path: null,
      }).pipe(Effect.flip);
      assert.equal(createErr._tag, "GitCommandError");
      assert.equal(createErr.operation, "TaskFolders.create");

      const removeErr = yield* handlers[WS_METHODS.vcsRemoveWorktree]({
        cwd: "/repo",
        path: "/repo/.worktree",
      }).pipe(Effect.flip);
      assert.equal(removeErr._tag, "GitCommandError");
      assert.equal(removeErr.operation, "TaskFolders.remove");
    }).pipe(Effect.provide(layerRuntimeInfra), Effect.scoped),
);

it.effect("legacy wire title completion requires operate and reaches the typed writer", () =>
  Effect.gen(function* () {
    const command = {
      type: "thread.title.regeneration.complete",
      commandId: CommandId.make("title:wire-completion"),
      threadId: ThreadId.make("thread:wire-title"),
      requestId: CommandId.make("title:wire-request"),
      title: "Generated title",
      outcome: { status: "renamed" },
    } as const;
    const calls: Array<unknown> = [];
    const services = Layer.mergeAll(
      Layer.succeed(ThreadTitleWrites, (input) =>
        Effect.sync(() => {
          calls.push(input);
          return { sequence: 23, storedEvents: [] };
        }),
      ),
      Layer.mock(ServerRuntimeStartup.ServerRuntimeStartup)({
        enqueueCommand: (effect) => effect,
      }),
    );
    const method = EXECUTION_WS_METHODS.dispatchCommand;
    const connect = (scopes: typeof testSession.scopes) =>
      RpcTest.makeClient(omitAllExcept([method])).pipe(
        Effect.provide(
          makeComposedHandlersLayer({ ...testSession, scopes }).pipe(
            Layer.provide(services),
            Layer.merge(PolicyEngine.rpc.layer(scopes)),
            Layer.merge(rpcInstrumentationLayer),
          ),
        ),
      );
    const reader = yield* connect([AuthOrchestrationReadScope]);
    const denied = yield* reader[method](command).pipe(Effect.flip);
    assert.equal(denied._tag, "EnvironmentAuthorizationError");
    assert.deepEqual(calls, []);

    const operator = yield* connect([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    assert.deepEqual(yield* operator[method](command), { sequence: 23 });
    assert.deepEqual(calls, [command]);
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerRuntimeInfra, layerBaseMocks))),
);

it.effect("legacy wire organization dispatch requires operate and calls the typed writer", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:wire-organization");
    const command = {
      type: "thread.pin",
      commandId: CommandId.make("pin:wire-organization"),
      threadId,
      orderKey: "g",
    } as const;
    const calls: Array<unknown> = [];
    const services = Layer.mergeAll(
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        writeThreadOrganization: (input) =>
          Effect.sync(() => {
            calls.push(input);
            return { sequence: 19, storedEvents: [] };
          }),
      }),
      Layer.mock(ServerRuntimeStartup.ServerRuntimeStartup)({
        enqueueCommand: (effect) => effect,
      }),
    );
    const method = EXECUTION_WS_METHODS.dispatchCommand;
    const connect = (scopes: typeof testSession.scopes) =>
      RpcTest.makeClient(omitAllExcept([method])).pipe(
        Effect.provide(
          makeComposedHandlersLayer({ ...testSession, scopes }).pipe(
            Layer.provide(services),
            Layer.merge(PolicyEngine.rpc.layer(scopes)),
            Layer.merge(rpcInstrumentationLayer),
          ),
        ),
      );
    const reader = yield* connect([AuthOrchestrationReadScope]);
    const denied = yield* reader[method](command).pipe(Effect.flip);
    assert.equal(denied._tag, "EnvironmentAuthorizationError");
    assert.deepEqual(calls, []);

    const operator = yield* connect([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    assert.deepEqual(yield* operator[method](command), { sequence: 19 });
    assert.deepEqual(calls, [command]);
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerRuntimeInfra, layerBaseMocks))),
);

it.effect("legacy wire thread retention requires operate and enters the typed writer", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:wire-retention");
    const command = {
      type: "thread.archive",
      commandId: CommandId.make("archive:wire-retention"),
      threadId,
    } as const;
    const calls: Array<unknown> = [];
    const services = Layer.mergeAll(
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        writeThreadRetention: (input) =>
          Effect.sync(() => {
            calls.push(input);
            return { sequence: 19, storedEvents: [] };
          }),
      }),
      Layer.mock(ServerRuntimeStartup.ServerRuntimeStartup)({
        enqueueCommand: (effect) => effect,
      }),
    );
    const method = EXECUTION_WS_METHODS.dispatchCommand;
    const connect = (scopes: typeof testSession.scopes) =>
      RpcTest.makeClient(omitAllExcept([method])).pipe(
        Effect.provide(
          makeComposedHandlersLayer({ ...testSession, scopes }).pipe(
            Layer.provide(services),
            Layer.merge(PolicyEngine.rpc.layer(scopes)),
            Layer.merge(rpcInstrumentationLayer),
          ),
        ),
      );
    const reader = yield* connect([AuthOrchestrationReadScope]);
    const denied = yield* reader[method](command).pipe(Effect.flip);
    assert.equal(denied._tag, "EnvironmentAuthorizationError");
    assert.deepEqual(calls, []);

    const operator = yield* connect([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    assert.deepEqual(yield* operator[method](command), { sequence: 19 });
    assert.deepEqual(calls, [command]);
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerRuntimeInfra, layerBaseMocks))),
);

it.effect(
  "two settings clients edit and reset separate project preferences without lost updates",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("shared-project");
      const write = WS_METHODS.serverUpdateSettings;
      const read = WS_METHODS.serverGetSettings;
      const connect = (scopes: typeof testSession.scopes) =>
        RpcTest.makeClient(omitAllExcept([read, write])).pipe(
          Effect.provide(
            makeComposedHandlersLayer({ ...testSession, scopes }).pipe(
              Layer.merge(PolicyEngine.rpc.layer(scopes)),
              Layer.merge(rpcInstrumentationLayer),
            ),
          ),
        );
      const editor = yield* connect([AuthOrchestrationReadScope, AuthSettingsWriteScope]);
      const cleanup = yield* connect([AuthOrchestrationReadScope, AuthSettingsWriteScope]);
      const viewer = yield* connect([AuthOrchestrationReadScope]);
      const response = { projectId, key: "responseStreamingMode" } as const;
      const policy = { projectId, key: "worktreeCleanup" } as const;
      const message = { patch: { setProjectPreference: { ...response, value: "turn" } } } as const;
      const denied = yield* viewer[write](message).pipe(Effect.flip);
      assert.equal(denied._tag, "EnvironmentAuthorizationError");
      yield* editor[write]({
        patch: {
          worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 9 } },
          projectSettingsOverrides: { [projectId]: { defaultAutoPull: true } },
        },
      });
      const before = yield* editor[read]({});
      assert.deepEqual(
        (yield* cleanup[read]({})).projectSettingsOverrides,
        before.projectSettingsOverrides,
      );
      yield* Effect.all(
        [
          editor[write](message),
          cleanup[write]({
            patch: { setProjectPreference: { ...policy, value: { mode: "off" } } },
          }),
        ],
        { concurrency: 2 },
      );
      const saved = yield* viewer[read]({});
      assert.equal(resolveProjectSettings(saved, projectId).settings.responseStreamingMode, "turn");
      assert.equal(resolveWorktreeCleanup(saved, projectId).worktreeAfterDays, null);
      assert.equal(saved.projectSettingsOverrides[projectId]?.defaultAutoPull, true);
      const reset = yield* editor[write]({
        patch: { setProjectPreference: { ...response, value: "inherit" } },
      });
      assert.equal(
        resolveProjectSettings(reset, projectId).sources.responseStreamingMode,
        "environment",
      );
      assert.equal(resolveWorktreeCleanup(reset, projectId).worktreeAfterDays, null);
      yield* cleanup[write]({ patch: { setProjectPreference: { ...policy, value: "inherit" } } });
      const restored = yield* viewer[read]({});
      assert.equal(resolveWorktreeCleanup(restored, projectId).worktreeAfterDays, 9);
      assert.deepEqual(restored.projectSettingsOverrides, before.projectSettingsOverrides);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerRuntimeInfra, layerBaseMocks))),
);

it.effect(
  "saves independent advertised Pi thinking levels through the settings RPC and rejects stale writes atomically",
  () =>
    Effect.gen(function* () {
      const write = WS_METHODS.serverUpdateSettings;
      const read = WS_METHODS.serverGetSettings;
      const scopes = [AuthOrchestrationReadScope, AuthSettingsWriteScope];
      const instanceId = ProviderInstanceId.make("pi");
      const catalog = Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Effect.succeed([
          {
            instanceId,
            driver: ProviderDriverKind.make("pi"),
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            version: "1.4.0",
            checkedAt: "2026-12-14T00:00:00Z",
            slashCommands: [],
            skills: [],
            models: [
              {
                slug: "demo/a",
                name: "A",
                isCustom: false,
                capabilities: {
                  optionDescriptors: [
                    {
                      id: "thinking",
                      type: "select",
                      label: "Thinking",
                      options: [
                        { id: "off", label: "Off" },
                        { id: "high", label: "High" },
                      ],
                    },
                  ],
                },
              },
              { slug: "demo/b", name: "B", isCustom: false, capabilities: null },
            ],
          },
        ]),
      });
      const client = yield* RpcTest.makeClient(omitAllExcept([read, write])).pipe(
        Effect.provide(
          makeComposedHandlersLayer({ ...testSession, scopes }).pipe(
            Layer.provide(catalog),
            Layer.merge(PolicyEngine.rpc.layer(scopes)),
            Layer.merge(rpcInstrumentationLayer),
          ),
        ),
      );
      const other = { id: "serviceTier", value: "default" };
      const target = { instanceId, model: "demo/a" };
      const high = { ...target, options: [other, { id: "thinking", value: "high" }] };
      const off = { ...target, options: [{ id: "thinking", value: "off" }] };
      yield* client[write]({
        patch: {
          textGenerationModelSelection: {
            ...target,
            options: [other, { id: "reasoningEffort", value: "high" }],
          },
          fallbackModelSelection: off,
        },
      });
      const saved = yield* client[read]({});
      assert.deepEqual(saved.textGenerationModelSelection, high);
      assert.deepEqual(saved.fallbackModelSelection, off);
      for (const invalid of [
        { ...high, model: "demo/b" },
        { ...target, options: [{ id: "thinking", value: "max" }] },
        { ...high, instanceId: ProviderInstanceId.make("pi-other") },
      ]) {
        const failure = yield* client[write]({
          patch: { textGenerationModelSelection: invalid, fallbackModelSelection: null },
        }).pipe(Effect.flip);
        assert.equal(failure._tag, "ServerSettingsError");
      }
      assert.deepEqual((yield* client[read]({})).fallbackModelSelection, off);
      const switched = yield* client[write]({
        patch: { textGenerationModelSelection: { instanceId, model: "demo/b" } },
      });
      assert.deepEqual(switched.textGenerationModelSelection, { instanceId, model: "demo/b" });
      assert.deepEqual(switched.fallbackModelSelection, off);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerRuntimeInfra, layerBaseMocks))),
);
