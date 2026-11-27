import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import {
  AuthSessionId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import {
  DeviceHostId,
  TaskFolderError,
  type DeviceServiceState,
} from "@exodus/contracts/workspace";
import { ORCHESTRATION_V2_WS_METHODS } from "@exodus/contracts/execution";
import {
  RpcScopeAuthorization,
  WS_DOMAIN_RPC_GROUPS,
  WS_METHODS,
  WsRpcGroup,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_WS_METHODS,
  ExodusCommandRpcGroup,
  ExodusQueryRpcGroup,
  ExodusRpcGroup,
} from "@exodus/contracts/protocol/rpc";
import type { ScheduledTaskListResult } from "@exodus/contracts/legacy-ade";
import * as SecretResolver from "@exodus/secret-provider-core/server/SecretResolver";
import * as FeatureFlags from "@exodus/shared/FeatureFlags";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as RelayClient from "@exodus/shared/relayClient";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import { Rpc, RpcGroup } from "effect/rpc";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Stream from "effect/Stream";

import * as AssetSigner from "../../../src/assets/AssetSigner.ts";
import * as WorkspacePreviewRevisions from "../../../src/assets/WorkspacePreviewRevisions.ts";
import * as EnvironmentAuth from "../../../src/auth/EnvironmentAuth.ts";
import * as PairingGrantStore from "../../../src/auth/PairingGrantStore.ts";
import * as RpcAuthorization from "../../../src/auth/RpcAuthorization.ts";
import * as ServerSecretStore from "../../../src/auth/ServerSecretStore.ts";
import * as SessionStore from "../../../src/auth/SessionStore.ts";
import * as BackgroundPolicy from "../../../src/background/BackgroundPolicy.ts";
import * as CheckpointDiffQuery from "../../../src/checkpointing/CheckpointDiffQuery.ts";
import * as NpmRelease from "../../../src/cloud/npmRelease.ts";
import * as ServerSelfUpdate from "../../../src/cloud/selfUpdate.ts";
import * as ServerConfigModule from "../../../src/config.ts";
import * as DeviceService from "../../../src/device/DeviceService.ts";
import * as ProcessDiagnostics from "../../../src/diagnostics/ProcessDiagnostics.ts";
import * as ProcessResourceMonitor from "../../../src/diagnostics/ProcessResourceMonitor.ts";
import * as TraceDiagnostics from "../../../src/diagnostics/TraceDiagnostics.ts";
import * as DirectEndpoints from "../../../src/environment/DirectEndpoints.ts";
import * as RemoteOpenTargets from "../../../src/environment/RemoteOpenTargets.ts";
import * as ServerEnvironment from "../../../src/environment/ServerEnvironment.ts";
import * as EnvironmentTheme from "../../../src/settings/environmentTheme.ts";
import { CommandAdmission } from "../../../src/exodus/admission/CommandAdmission.ts";
import * as LifecycleService from "../../../src/exodus/lifecycle/lifecycleService.ts";
import * as MilestoneDeepLink from "../../../src/exodus/notifications/milestoneDeepLink.ts";
import { AutomationGrants } from "../../../src/exodus/observation/automationGrants.ts";
import { ObservationQuery } from "../../../src/exodus/observation/observationQuery.ts";
import { RichContentService } from "../../../src/exodus/rich-content/richContentService.ts";
import { UsageAttribution } from "../../../src/exodus/usage/UsageAttribution.ts";
import { PhysicalResourceAdmission } from "../../../src/host/process/resourceAdmission.ts";
import { PhysicalResourceProjection } from "../../../src/host/process/PhysicalResourceProjection.ts";
import { makeEmptyAdmissionSnapshot } from "../../host/process/resourceAdmission.testkit.ts";
import * as GitWorkflowService from "../../../src/git/GitWorkflowService.ts";
import * as IssueService from "../../../src/issue/IssueService.ts";
import * as IssueTrackerConnections from "../../../src/issue/IssueTrackerConnections.ts";
import * as Keybindings from "../../../src/settings/keybindings.ts";
import * as EventLoopMonitor from "../../../src/observability/EventLoopMonitor.ts";
import * as OtlpEndpointCheck from "../../../src/observability/OtlpEndpointCheck.ts";
import { rpcRequestsTotal } from "../../../src/observability/Metrics.ts";
import {
  RpcInstrumentation,
  rpcInstrumentationLayer,
} from "../../../src/observability/RpcInstrumentation.ts";
import * as CommandOutputHub from "../../../src/orchestration-v2/sessions/CommandOutputHub.ts";
import * as Orchestrator from "../../../src/orchestration-v2/commands/Orchestrator.ts";
import * as ProjectStore from "../../../src/orchestration-v2/projects/ProjectStore.ts";
import * as ProviderSessionManager from "../../../src/orchestration-v2/sessions/ProviderSessionManager.ts";
import * as ThreadIssueService from "../../../src/orchestration-v2/threads/ThreadIssueService.ts";
import * as ThreadLaunchService from "../../../src/orchestration-v2/threads/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../src/orchestration-v2/threads/ThreadManagementService.ts";
import * as ThreadSearch from "../../../src/orchestration-v2/streams/ThreadSearch.ts";
import * as ThreadViewers from "../../../src/orchestration-v2/live/ThreadViewers.ts";
import * as PeerClientPairing from "../../../src/peer/PeerClientPairing.ts";
import * as PeerLinkRequests from "../../../src/peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../../src/peer/PeerLinks.ts";
import * as PeerThreadRelay from "../../../src/peer/PeerThreadRelay.ts";
import * as DatabaseStorage from "../../../src/persistence/DatabaseStorage.ts";
import * as OrchestrationEventStore from "../../../src/persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../../../src/persistence/Sqlite.ts";
import * as PreviewManager from "../../../src/preview/Manager.ts";
import * as PortScanner from "../../../src/preview/PortScanner.ts";
import * as ServerBrowser from "../../../src/preview/ServerBrowser.ts";
import * as ExternalLauncher from "../../../src/host/process/externalLauncher.ts";
import * as ManagedProjectFolders from "../../../src/project/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../../../src/project/ProjectCloneTracker.ts";
import * as ProjectEnrichmentService from "../../../src/project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../../../src/project/ProjectFaviconResolver.ts";
import * as ProjectService from "../../../src/project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../src/project/RepositoryIdentityResolver.ts";
import * as ScratchThreadPromotion from "../../../src/project/ScratchThreadPromotion.ts";
import * as WorktreeSetupTracker from "../../../src/project/WorktreeSetupTracker.ts";
import * as DocumentText from "../../../src/attachments/DocumentText.ts";
import * as ProviderAuthService from "../../../src/provider/credentials/ProviderAuthService.ts";
import * as ProviderInstanceRegistry from "../../../src/provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../../../src/provider/registry/ProviderRegistry.ts";
import * as ProviderMaintenanceRunner from "../../../src/provider/installation/providerMaintenanceRunner.ts";
import * as PullRequestMutationCoordinator from "../../../src/pullRequest/PullRequestMutationCoordinator.ts";
import * as PullRequestService from "../../../src/pullRequest/PullRequestService.ts";
import * as HostResources from "../../../src/resourceTelemetry/HostResources.ts";
import * as ResourceTelemetry from "../../../src/resourceTelemetry/ResourceTelemetry.ts";
import * as ReviewService from "../../../src/review/ReviewService.ts";
import * as ScheduledTasks from "../../../src/scheduledTasks/ScheduledTaskService.ts";
import * as SecretCheck from "../../../src/secrets/SecretCheck.ts";
import * as SecretRequests from "../../../src/secrets/SecretRequests.ts";
import * as ServerLifecycleEvents from "../../../src/host/startup/serverLifecycleEvents.ts";
import * as ServerRuntimeStartup from "../../../src/host/startup/serverRuntimeStartup.ts";
import * as ServerSettings from "../../../src/settings/serverSettings.ts";
import * as SourceControlDiscovery from "../../../src/sourceControl/SourceControlDiscovery.ts";
import * as SourceControlRepositoryService from "../../../src/sourceControl/SourceControlRepositoryService.ts";
import * as SourceControlSignIn from "../../../src/sourceControl/SourceControlSignIn.ts";
import * as StorageCleanup from "../../../src/persistence/maintenance/storageCleanup.ts";
import * as TerminalManager from "../../../src/terminal/Manager.ts";
import * as TextGenerators from "../../../src/textGeneration/TextGenerators.ts";
import * as UsageService from "../../../src/usage/UsageService.ts";
import * as VcsProvisioningService from "../../../src/vcs/VcsProvisioningService.ts";
import * as VcsStatusBroadcaster from "../../../src/vcs/VcsStatusBroadcaster.ts";
import * as TaskFolders from "../../../src/workspace/TaskFolders.ts";
import * as WorkspaceEntries from "../../../src/workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../../src/workspace/WorkspaceFileSystem.ts";
import * as WorkspaceFolders from "../../../src/workspace/WorkspaceFolders.ts";
import * as WorkspacePaths from "../../../src/workspace/WorkspacePaths.ts";
import * as Workflows from "../../../src/workflows/Workflows.ts";
import * as WorkflowRuntime from "../../../src/workflows/WorkflowRuntime.ts";
import {
  SERVER_WS_DOMAIN_RPC_GROUPS,
  ServerWsRpcGroup,
  assembleServerWsRpcGroup,
  assembleWsRpcHandlers,
  bindWsRpcHandlers,
} from "../../../src/ws/rpcSessionSetup.ts";
import { makeGitTerminalHandlers } from "../../../src/ws/handlers/gitTerminalHandlers.ts";
import { layerWsRpc } from "../../../src/ws/ws.ts";

const layerBaseMocks = Layer.mergeAll(
  Layer.mock(CommandAdmission)({}),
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
  Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
  Layer.mock(DocumentText.DocumentText)({}),
  Layer.mock(ProjectStore.ProjectStoreV2)({}),
  Layer.mock(ThreadSearch.ThreadSearch)({}),
  Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
  Layer.mock(CommandOutputHub.CommandOutputHub)({}),
  ThreadViewers.layer,
  Layer.mock(SecretRequests.SecretRequests)({}),
  Layer.mock(CheckpointDiffQuery.CheckpointDiffQuery)({}),
  Layer.mock(ServerRuntimeStartup.ServerRuntimeStartup)({}),
  Layer.mock(ProjectService.ProjectService)({}),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
  Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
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
  Layer.mock(Orchestrator.OrchestratorV2)({}),
  Layer.mock(WorktreeSetupTracker.WorktreeSetupTracker)({}),
  Layer.mock(GitWorkflowService.GitWorkflowService)({}),
  Layer.mock(ReviewService.ReviewService)({}),
  Layer.mock(VcsProvisioningService.VcsProvisioningService)({}),
  Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({}),
  Layer.mock(TerminalManager.TerminalManager)({}),
  Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
  Workflows.layerDisabled,
  Layer.mock(WorkflowRuntime.WorkflowDefinitions)({}),
  Layer.mock(IssueService.IssueService)({}),
  Layer.mock(ThreadIssueService.ThreadIssueService)({}),
  Layer.mock(IssueTrackerConnections.IssueTrackerConnections)({}),
  Layer.mock(PeerLinks.PeerLinks)({}),
  Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
  Layer.mock(PeerThreadRelay.PeerThreadRelay)({}),
  Layer.mock(PeerClientPairing.PeerClientPairing)({}),
  Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({}),
  Layer.mock(SourceControlSignIn.SourceControlSignIn)({}),
  Layer.mock(EventLoopMonitor.EventLoopMonitor)({}),
  Layer.mock(DeviceService.DeviceService)({}),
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
  Layer.mock(ProviderMaintenanceRunner.ProviderMaintenanceRunner)({}),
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
  Layer.mock(ProcessResourceMonitor.ProcessResourceMonitor)({}),
  Layer.mock(ResourceTelemetry.ResourceTelemetry)({}),
  Layer.mock(RelayClient.RelayClient)({}),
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
  const Tags extends ReadonlyArray<keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES>,
>(
  keep: Tags,
) =>
  ServerWsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (tag): tag is Exclude<keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES, Tags[number]> =>
        !(keep as ReadonlyArray<string>).includes(tag),
    ),
  );

const makeComposedHandlersLayer = (session: EnvironmentAuth.AuthenticatedSession) =>
  layerWsRpc(
    session,
    {} as ServerBrowser.ServerBrowser["Service"],
    () => Effect.void,
    { secretReferences: true },
  );

it("partitions WebSocket RPCs and applies both middleware services per domain", () => {
  const contractTags = WS_DOMAIN_RPC_GROUPS.flatMap((group) => [...group.requests.keys()]);
  const serverTags = SERVER_WS_DOMAIN_RPC_GROUPS.flatMap((group) => [...group.requests.keys()]);
  const expected = new Set(Object.keys(RpcAuthorization.RPC_REQUIRED_SCOPES));

  assert.lengthOf(contractTags, expected.size);
  assert.lengthOf(serverTags, expected.size);
  assert.deepEqual(new Set(contractTags), expected);
  assert.deepEqual(new Set(serverTags), expected);
  assert.deepEqual(new Set(ServerWsRpcGroup.requests.keys()), new Set(WsRpcGroup.requests.keys()));
  assert.deepEqual([...ExodusCommandRpcGroup.requests.keys()], [EXODUS_WS_METHODS.dispatchCommand]);
  assert.deepEqual(
    new Set(ExodusQueryRpcGroup.requests.keys()),
    new Set(
      [...ExodusRpcGroup.requests.keys()].filter((tag) => tag !== EXODUS_WS_METHODS.dispatchCommand),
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
          Layer.merge(RpcAuthorization.layer([AuthFilesystemReadScope])),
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
  "orchestrationHandlers, gitTerminalHandlers, collaborationHandlers, and systemDevicePreviewHandlers preserve domain error, auth, and scoping contracts",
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
      const now = DateTime.formatIso(yield* DateTime.now);
      const taskResult: ScheduledTaskListResult = {
        tasks: [
          {
            id: ScheduledTaskId.make("task-1"),
            title: "Nightly",
            prompt: "Check status",
            enabled: true,
            schedule: { type: "interval", everyMs: 60_000 },
            projectId: ProjectId.make("proj-1"),
            threadId: null,
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: ProviderInstanceId.make("pi"), model: "default" },
            runtimeMode: "full-access",
            interactionMode: "default",
            createdBy: "user",
            creationSource: "web",
            createdAt: now,
            updatedAt: now,
            nextRunAt: null,
            lastRunAt: null,
            lastRunStatus: "never",
            lastRunError: null,
            runCount: 0,
            webhook: {
              url: "https://relay.example.test/hook",
              token: "secret-token",
            } as unknown as ScheduledTaskListResult["tasks"][number]["webhook"],
          },
        ],
      };

      const services = Layer.mergeAll(
        layerBaseMocks,
        Layer.mock(ThreadManagementService.ThreadManagementService)({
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
        Layer.mock(ScheduledTasks.ScheduledTaskService)({
          subscribeList: () => Stream.make(taskResult),
        }),
        Layer.mock(DeviceService.DeviceService)({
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
        ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
        WS_METHODS.secretsAnswerRequest,
        WS_METHODS.scheduledTasksSubscribe,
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
              Layer.merge(RpcAuthorization.layer(scopes)),
              Layer.merge(rpcInstrumentationLayer),
            ),
          ),
        );

      const reader = yield* connect([AuthOrchestrationReadScope]);
      const personaMissing = yield* reader[EXODUS_PERSONA_QUERY_METHODS.current]({
        selector: { kind: "about_me" },
      }).pipe(Effect.flip);
      assert.deepEqual(personaMissing, { _tag: "internal_fault" });

      const archivedSnapshotError = yield* reader[
        ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot
      ]({}).pipe(Effect.flip);
      assert.equal(archivedSnapshotError._tag, "OrchestrationV2GetShellSnapshotError");

      const redactedTasks = yield* Stream.runCollect(
        reader[WS_METHODS.scheduledTasksSubscribe]({}),
      );
      assert.equal("webhook" in (Array.from(redactedTasks)[0]?.tasks[0] ?? {}), false);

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

      const visibleTasks = yield* Stream.runCollect(
        operator[WS_METHODS.scheduledTasksSubscribe]({}),
      );
      assert.equal(
        Array.from(visibleTasks)[0]?.tasks[0]?.webhook?.url,
        "https://relay.example.test/hook",
      );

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
