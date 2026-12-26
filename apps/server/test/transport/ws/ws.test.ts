import { PolicyEngine } from "../../../src/access/policy/PolicyEngine.ts";
import { insertBot, insertConversation } from "../../access/session/Authorization.testkit.ts";
import { ConversationId } from "@exodus/contracts/protocol/identity";
import { EXODUS_WS_METHODS } from "@exodus/contracts/protocol/rpc";
import {
  BUILD_MIGRATION_HEAD,
  layerSqliteMigrator,
} from "../../../src/composition/startup/migrations/Migrations.ts";
import { createBackup, restoreBackup } from "../../../src/platform/sqlite/backup/BackupRestore.ts";
import { layerDatabaseOwnershipLock } from "../../../src/host/connection/service/serverOwnership.ts";
import { ThreadTitleWrites } from "../../../src/execution/commands/title/threadTitle.ts";
import {
  ProjectCommandPersistence,
  WorkspaceThreadCommands,
  WorkspaceThreadRecords,
} from "../../../src/workspace/project/store/workspaceThreadPorts.ts";
import {
  AssetFavicon,
  AssetTurnItems,
  AssetWorkspace,
} from "../../../src/content/media/assetWorkspace.ts";
import * as SecretResolver from "@exodus/secret-provider-core/server/SecretResolver";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeWS from "@effect/platform-node/NodeWS";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Bind an isolated WebSocket negotiation fixture.
import * as NodeHttp from "node:http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  AuthAccessReadScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  type AuthEnvironmentScope,
  type AuthAccessStreamEvent,
} from "@exodus/contracts/access";
import type { WorkflowRun, WorkflowStep } from "@exodus/contracts/workflow";
import {
  AuthSessionId,
  EnvironmentId,
  EventId,
  MessageId,
  BotId,
  ProjectId,
  ThreadId,
  TurnItemId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import {
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_SCHEMA_FINGERPRINT,
  SCHEMA_FINGERPRINT_QUERY_PARAM,
  SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM,
  SERVER_SELF_UPDATE_CHANNEL_VERSION,
  type ServerConfig,
  type ServerConfigStreamEvent,
  type ServerProvider,
} from "@exodus/contracts/host";
import {
  GitManagerError,
  VcsProcessSpawnError,
  SourceControlRepositoryError,
  type OrchestrationProjectShell,
} from "@exodus/contracts/workspace";
import {
  WS_METHODS,
  WsRpcGroup,
  WsServerRefreshProvidersRpc,
  WsSubscribeServerConfigRpc,
} from "@exodus/contracts/protocol/rpc";
import type { ExecutionStoredEvent, ExecutionThreadShell } from "@exodus/contracts/execution";
import { SOCKET_FRAME_PARTS_QUERY_PARAM } from "@exodus/shared/socketFrameParts";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Cause from "effect/Cause";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { Headers, HttpRouter, HttpServer } from "effect/http";
import * as Context from "effect/Context";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as VcsProcess from "../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import * as ProviderInstallationGate from "../../../src/execution/provider/installation/ProviderInstallationGate.ts";
import * as Ws from "../../../src/transport/ws/ws.ts";
import { RpcClient, RpcGroup, RpcMessage, RpcSerialization, RpcServer } from "effect/rpc";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Socket from "effect/socket/Socket";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as TestSourceControlHost from "@exodus/source-control-testing/TestSourceControlHost";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import { vi } from "vite-plus/test";

import * as AssetSigner from "../../../src/content/media/AssetSigner.ts";
import * as WorkspacePreviewRevisions from "../../../src/content/media/WorkspacePreviewRevisions.ts";
import * as PreviewAutomationBroker from "../../../src/workspace/preview/session/PreviewAutomationBroker.ts";
import * as ServerBrowser from "../../../src/workspace/preview/browser/ServerBrowser.ts";
import * as BackgroundPolicy from "../../../src/host/perception/BackgroundPolicy.ts";
import * as CheckpointDiffQuery from "../../../src/workspace/source-control/git/checkpoint/CheckpointDiffQuery.ts";
import { CommandDispatcher } from "../../../src/protocol/command/CommandDispatcher.ts";
import * as CommandOutputHub from "../../../src/execution/sessions/CommandOutputHub.ts";
import * as DeviceService from "../../../src/workspace/device/service/DeviceService.ts";
import * as DraftProposalStore from "../../../src/workspace/files/leases/draftProposalStore.ts";
import * as ResourceWriterLease from "../../../src/workspace/files/leases/resourceWriterLease.ts";
import * as SpaceLayoutStore from "../../../src/host/settings/spaceLayout.ts";
import * as DocumentText from "../../../src/content/attachment/DocumentText.ts";
import * as DirectEndpoints from "../../../src/host/connection/endpoints/DirectEndpoints.ts";
import * as EnvironmentAuth from "../../../src/access/session/EnvironmentAuth.ts";
import * as EnvironmentTheme from "../../../src/host/settings/environmentTheme.ts";
import * as GitWorkflowService from "../../../src/workspace/source-control/git/workflows/GitWorkflowService.ts";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import * as HostResources from "../../../src/host/perception/telemetry/HostResources.ts";
import * as ManagedProjectFolders from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as ModelManifest from "../../../src/execution/provider/catalog/ModelManifest.ts";
import { ThreadLinkWrites } from "../../../src/execution/commands/thread/threadLinks.ts";
import * as OtlpEndpointCheck from "../../../src/host/diagnostics/tracing/OtlpEndpointCheck.ts";
import * as PairingGrantStore from "../../../src/access/session/store/PairingGrantStore.ts";

import * as PeerLinkRequests from "../../../src/host/connection/peer/PeerLinkRequests.ts";
import * as PeerThreadRelay from "../../../src/host/connection/peer/PeerThreadRelay.ts";
import * as PeerClientPairing from "../../../src/host/connection/peer/PeerClientPairing.ts";
import * as PeerLinks from "../../../src/host/connection/peer/PeerLinks.ts";
import * as SshManagedPeer from "../../../src/host/connection/peer/SshManagedPeer.ts";
import * as ExecutionHostRegistry from "../../../src/host/connection/peer/ExecutionHostRegistry.ts";
import * as BotHostGrants from "../../../src/access/project-grants/BotHostGrants.ts";
import * as PortScanner from "../../../src/workspace/preview/session/PortScanner.ts";
import * as PreviewManager from "../../../src/workspace/preview/session/Manager.ts";
import * as ProcessDiagnostics from "../../../src/host/diagnostics/ProcessDiagnostics.ts";
import * as ProcessResourceMonitor from "../../../src/host/diagnostics/ProcessResourceMonitor.ts";
import * as ProjectCloneTracker from "../../../src/workspace/project/clone/ProjectCloneTracker.ts";
import * as ProjectSetupScriptRunner from "../../../src/workspace/project/worktrees/ProjectSetupScriptRunner.ts";
import * as ProviderAuthService from "../../../src/execution/provider/credentials/ProviderAuthService.ts";
import * as ProviderInstanceRegistry from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderLatestVersions from "@exodus/provider-core/server/ProviderLatestVersions";
import * as ProviderRegistry from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as ProviderSessionManager from "../../../src/execution/sessions/ProviderSessionManager.ts";
import * as PullRequestMutationCoordinator from "../../../src/workspace/source-control/pull-request/core/PullRequestMutationCoordinator.ts";
import * as PullRequestReviewGuideService from "../../../src/workspace/source-control/pull-request/review/PullRequestReviewGuideService.ts";
import * as IssueService from "../../../src/workspace/source-control/issue/IssueService.ts";
import * as ThreadIssueService from "../../../src/workspace/source-control/issue/ThreadIssueService.ts";
import * as IssueTrackerConnections from "../../../src/workspace/source-control/issue/IssueTrackerConnections.ts";
import * as PullRequestService from "../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import * as PullRequestSyncReactor from "../../../src/workspace/source-control/pull-request/sync/PullRequestSyncReactor.ts";
import * as RemoteOpenTargets from "../../../src/host/connection/endpoints/RemoteOpenTargets.ts";
import * as RepositoryIdentityResolver from "../../../src/workspace/project/store/RepositoryIdentityResolver.ts";
import * as ResourceTelemetry from "../../../src/host/perception/telemetry/ResourceTelemetry.ts";
import * as ReviewService from "../../../src/workspace/source-control/review/ReviewService.ts";
import * as Workflows from "../../../src/workflow/run/Workflows.ts";
import { HumanWorkflowStart } from "../../../src/workflow/run/humanWorkflowStart.ts";
import * as WorkflowRuntime from "../../../src/workflow/run/WorkflowRuntime.ts";
import * as SecretRequests from "../../../src/access/secrets/SecretRequests.ts";
import * as ServerEnvironment from "../../../src/host/connection/endpoints/ServerEnvironment.ts";
import * as ServerLifecycleEvents from "../../../src/platform/lifecycle/serverLifecycleEvents.ts";
import * as ServerRuntimeStartup from "../../../src/composition/startup/serverRuntimeStartup.ts";
import * as ServerSelfUpdate from "../../../src/host/connection/update/selfUpdate.ts";
import * as NpmRelease from "../../../src/host/connection/update/npmRelease.ts";
import * as SessionStore from "../../../src/access/session/store/SessionStore.ts";
import * as SourceControlDiscovery from "../../../src/workspace/source-control/forge/SourceControlDiscovery.ts";
import * as SourceControlDrivers from "../../../src/workspace/source-control/forge/SourceControlDrivers.ts";
import * as SourceControlRepositoryService from "../../../src/workspace/source-control/forge/SourceControlRepositoryService.ts";
import * as SourceControlSignIn from "../../../src/workspace/source-control/forge/SourceControlSignIn.ts";
import * as StorageCleanup from "../../../src/composition/runtime/maintenance/storageCleanup.ts";
import * as DatabaseStorage from "../../../src/composition/runtime/maintenance/DatabaseStorage.ts";
import * as TerminalManager from "../../../src/workspace/terminal/Manager.ts";
import * as ThreadLaunchService from "../../../src/execution/threads/ThreadLaunchService.ts";
import * as ThreadSearch from "../../../src/execution/streams/ThreadSearch.ts";
import * as UsageService from "../../../src/execution/usage/UsageService.ts";
import * as VcsProvisioningService from "../../../src/workspace/source-control/git/worktrees/VcsProvisioningService.ts";
import * as VcsStatusBroadcaster from "../../../src/workspace/source-control/git/status/VcsStatusBroadcaster.ts";
import * as WorkspaceEntries from "../../../src/workspace/files/fs/WorkspaceEntries.ts";
import * as WorkspaceFolders from "../../../src/workspace/files/fs/WorkspaceFolders.ts";
import * as TaskFolders from "../../../src/workspace/files/fs/TaskFolders.ts";
import * as WorkspaceFileSystem from "../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import * as WorktreeSetupTracker from "../../../src/workspace/project/worktrees/WorktreeSetupTracker.ts";
import * as ProjectFaviconResolver from "../../../src/workspace/project/store/ProjectFaviconResolver.ts";
import * as TraceDiagnostics from "../../../src/host/diagnostics/TraceDiagnostics.ts";
import * as TextGenerators from "../../../src/execution/provider/text-generation/TextGenerators.ts";
import * as WorkspacePaths from "../../../src/workspace/files/fs/WorkspacePaths.ts";
import { GoogleProfileAuth } from "../../../src/host/connection/auth/GoogleProfileAuth.ts";
import * as ServerSecretStore from "../../../src/access/secrets/ServerSecretStore.ts";
import * as SecretCheck from "../../../src/access/secrets/SecretCheck.ts";
import * as ServerConfigModule from "../../../src/platform/config/ServerConfig.ts";
import * as Keybindings from "../../../src/host/settings/keybindings.ts";
import { USAGE_LIMITS_COMMAND } from "@exodus/shared/usageLimits";
import * as FeatureFlags from "@exodus/shared/FeatureFlags";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";

import * as EventSink from "../../../src/execution/commit/EventSink.ts";
import * as ThreadManagement from "../../../src/execution/threads/ThreadManagementService.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import { projectIdentitiesDigest } from "../../../src/execution/streams/ShellStream.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import * as LifecycleService from "../../../src/bot/lifecycle/lifecycleService.ts";
import * as MilestoneDeepLink from "../../../src/observation/awareness/milestoneDeepLink.ts";
import { AutomationGrants } from "../../../src/automation/grant/automationGrants.ts";
import { ObservationQuery } from "../../../src/observation/awareness/observationQuery.ts";
import { RichContentService } from "../../../src/content/rich/richContentService.ts";
import { UsageAttribution } from "../../../src/execution/usage/UsageAttribution.ts";
import { PhysicalResourceAdmission } from "../../../src/host/admission/resourceAdmission.ts";
import { PhysicalResourceProjection } from "../../../src/host/admission/PhysicalResourceProjection.ts";
import { makeEmptyAdmissionSnapshot } from "../../host/admission/resourceAdmission.testkit.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import * as ExternalLauncher from "../../../src/platform/process/externalLauncher.ts";
import * as ProjectEnrichment from "../../../src/workspace/project/store/ProjectEnrichmentService.ts";
import * as ProjectService from "../../../src/workspace/project/store/ProjectService.ts";
import {
  layerWsRpc,
  resolveOpenDiscoveryForConfig,
  subscribeExecutionShell,
  subscribeExecutionThread,
  WS_RPC_SERVER_OPTIONS,
  withLateConfigDiscovery,
} from "../../../src/transport/ws/ws.ts";

const replaySnapshotProbe = (rejectReplay = false) =>
  Layer.mock(ProjectionStoreV2)({
    getThreadSnapshotWindow: () => Effect.die("snapshot"),
    getShellSnapshot: () => Effect.die("shell resume must not load a full snapshot"),
    listActiveShellIndex: () => Effect.die("snapshot"),
    readShellSnapshot: () => Effect.die("snapshot"),
    listActiveSubagentThreadIds: () => (rejectReplay ? Effect.die("replay") : Effect.succeed([])),
  });

const snapshotConfig = (fields: Partial<ServerConfig>) =>
  ({ availableEditors: [], settings: {}, ...fields }) as unknown as ServerConfig;

const settingsUpdated = (settings: object): ServerConfigStreamEvent => ({
  version: 1,
  type: "settingsUpdated",
  payload: { settings: settings as ServerConfig["settings"] },
});

it.effect("resends late editors without rolling back updates already sent", () =>
  Effect.gen(function* () {
    const settingsSent = yield* Deferred.make<void>();
    const events = yield* withLateConfigDiscovery(
      snapshotConfig({ settings: { enableProviderUpdateChecks: true } as never }),
      Stream.make(settingsUpdated({ enableProviderUpdateChecks: false })),
      {
        resolveAvailableEditors: () => Effect.succeed(["file-manager"]),
        resolveFileManagerRevealKind: () =>
          Deferred.await(settingsSent).pipe(Effect.as("file-explorer" as const)),
      },
      { resolveTargets: () => Effect.succeed([]) },
      { resolve: () => Effect.succeed([]) },
    ).pipe(
      Stream.tap((event) =>
        event.type === "settingsUpdated" ? Deferred.succeed(settingsSent, undefined) : Effect.void,
      ),
      Stream.runCollect,
    );

    const [first, second] = Array.from(events);
    assert.equal(events.length, 2);
    assert.equal(first?.type, "settingsUpdated");
    assert.equal(second?.type, "snapshot");
    if (second?.type === "snapshot") {
      assert.deepEqual(second.config.availableEditors, ["file-manager"]);
      assert.equal(second.config.shellRevealInFileManagerKind, "file-explorer");
      assert.deepEqual(second.config.settings, { enableProviderUpdateChecks: false } as never);
    }
  }),
);

it.effect("resends a reveal kind and remote targets that outlast the snapshot timeout", () =>
  Effect.gen(function* () {
    const targets = [{ kind: "mdns" as const, host: "test.local" }];
    const finishDiscovery = yield* Deferred.make<typeof targets>();
    const collecting = yield* withLateConfigDiscovery(
      snapshotConfig({ availableEditors: ["file-manager"] }),
      Stream.empty,
      {
        resolveAvailableEditors: () => Effect.succeed(["file-manager"]),
        resolveFileManagerRevealKind: () => Effect.succeed("file-explorer"),
      },
      { resolveTargets: () => Deferred.await(finishDiscovery) },
      { resolve: () => Effect.succeed([]) },
    ).pipe(Stream.runCollect, Effect.forkScoped({ startImmediately: true }));
    yield* TestClock.adjust("6 seconds");
    yield* Deferred.succeed(finishDiscovery, targets);
    const events = yield* Fiber.join(collecting);

    const [late, remote] = Array.from(events);
    assert.equal(events.length, 2);
    assert.equal(late?.type, "snapshot");
    if (late?.type === "snapshot") {
      assert.equal(late.config.shellRevealInFileManagerKind, "file-explorer");
    }
    assert.equal(remote?.type, "snapshot");
    if (remote?.type === "snapshot") {
      assert.deepEqual(remote.config.remoteOpenTargets, targets);
      assert.equal(remote.config.shellRevealInFileManagerKind, "file-explorer");
    }
  }),
);

it.effect("runs editor, remote open target and direct endpoint discovery side by side", () =>
  Effect.gen(function* () {
    // Each discovery finishes only once the other two have started, so a
    // config that ran them one after another would never resolve.
    const editorsStarted = yield* Deferred.make<void>();
    const targetsStarted = yield* Deferred.make<void>();
    const endpointsStarted = yield* Deferred.make<void>();
    const startThenAwait = <A>(started: Deferred.Deferred<void>, value: A) =>
      Deferred.succeed(started, undefined).pipe(
        Effect.andThen(
          Effect.forEach([editorsStarted, targetsStarted, endpointsStarted], Deferred.await),
        ),
        Effect.as(value),
      );

    const discovery = yield* resolveOpenDiscoveryForConfig({
      editors: startThenAwait(editorsStarted, ["file-manager" as const]),
      fileManagerRevealKind: Effect.succeed("finder" as const),
      remoteOpenTargets: startThenAwait(targetsStarted, []),
      directEndpoints: startThenAwait(endpointsStarted, []),
    });

    assert.deepEqual(discovery, {
      availableEditors: ["file-manager"],
      shellRevealInFileManager: true,
      shellRevealInFileManagerKind: "finder",
      remoteOpenTargets: [],
      directEndpoints: [],
    });
  }),
);

const ReplayTestLayer = OrchestrationEventStore.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const resumeSkipsUnknownTypes = (scope: "thread" | "shell") =>
  Effect.gen(function* () {
    const store = yield* OrchestrationEventStore.OrchestrationEventStore;
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-01-05T00:00:00.000Z";
    const threadId = ThreadId.make("thread:replay");
    const projectId = ProjectId.make("project:replay");
    const project = {
      id: projectId,
      title: "Replay",
      workspaceRoot: "/tmp/replay",
      defaultModelSelection: null,
      scripts: [],
      createdAt: now,
      updatedAt: now,
    } satisfies OrchestrationProjectShell;
    const insert = (version: number, unknown = false) => sql<{ sequence: number }>`
        INSERT INTO exodus_domain_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type,
          occurred_at, actor_kind, payload_json, metadata_json, application_event_version
        ) VALUES (
          ${`replay:${version}`}, ${scope === "thread" ? "thread" : "project"},
          ${scope === "thread" ? threadId : projectId}, ${version},
          ${unknown ? "future.event" : scope === "thread" ? "provider-session.detached" : "project.meta-updated"},
          ${now}, 'server', ${JSON.stringify(
            scope === "thread"
              ? { providerSessionId: "session:replay", detachedAt: now }
              : { projectId, updatedAt: now },
          )}, '{}', 2
        ) RETURNING sequence
      `;
    const [before] = yield* insert(0);
    yield* insert(1, true);
    const [after] = yield* insert(2);
    const [highWater] = yield* insert(3, true);
    const updates = yield* PubSub.unbounded();
    let liveSequence = 0;
    const consume = <A extends { readonly kind: string; readonly sequence?: number }, E, R>(
      stream: Stream.Stream<A, E, R>,
    ) =>
      stream.pipe(
        Stream.tap((item) =>
          Effect.gen(function* () {
            if (item.kind !== "synchronized") return;
            const [live] = yield* insert(4);
            liveSequence = live!.sequence;
            const events = yield* store
              .readApplicationEvents({
                afterSequence: highWater!.sequence,
                throughSequence: liveSequence,
              })
              .pipe(Stream.runCollect);
            yield* store.publishCommitted(events);
          }),
        ),
        Stream.takeUntil((item) => item.sequence === liveSequence),
        Stream.map((item) => ({ kind: item.kind as string, sequence: item.sequence })),
        Stream.runCollect,
      );
    const subscription = Effect.gen(function* () {
      return scope === "thread"
        ? yield* subscribeExecutionThread({
            threadId,
            afterSequence: before!.sequence,
          }).pipe(Effect.flatMap(consume))
        : yield* subscribeExecutionShell({
            afterSequence: before!.sequence,
            requestCompletionMarker: true,
          }).pipe(Effect.flatMap(consume));
    });
    const items = yield* subscription.pipe(
      Effect.provide(
        Layer.merge(
          replaySnapshotProbe(),
          Layer.mock(EventSink.EventSinkV2)({
            stream: (input) => {
              assert.deepEqual(input, {
                threadId,
                afterSequence: highWater!.sequence,
                bounded: true,
              });
              return store
                .streamApplicationEvents({ afterSequence: input?.afterSequence ?? 0 })
                .pipe(
                  Stream.filter((event): event is ExecutionStoredEvent => "event" in event),
                  Stream.orDie,
                );
            },
          }),
        ),
      ),
      Effect.provideService(ProjectStore.ProjectStoreV2, {
        listShells: () => Effect.succeed([]),
      } as unknown as ProjectStore.ProjectStoreV2["Service"]),
      Effect.provideService(ProjectService.ProjectService, {
        getShell: () => Effect.succeedSome(project),
      } as unknown as ProjectService.ProjectService["Service"]),
      Effect.provideService(ProjectEnrichment.ProjectEnrichmentService, {
        subscribeChanges: PubSub.subscribe(updates),
      } as ProjectEnrichment.ProjectEnrichmentService["Service"]),
    );
    assert.deepEqual(
      items.map((item) => item.kind),
      scope === "thread"
        ? ["event", "synchronized", "event"]
        : ["project.updated", "synchronized", "project.updated"],
    );
    assert.deepEqual(
      items.flatMap((item) => (item.sequence === undefined ? [] : [item.sequence])),
      [after!.sequence, liveSequence],
    );
  }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer));

it.effect("thread resume skips unknown types, synchronizes, and receives the live tail", () =>
  resumeSkipsUnknownTypes("thread"),
);

// Shell updates batch through `Stream.groupedWithin`, whose window needs real time to close.
it.live("shell resume skips unknown types, synchronizes, and receives the live tail", () =>
  resumeSkipsUnknownTypes("shell"),
);

it.effect("coalesces streaming replay before synchronization and the live tail", () =>
  Effect.gen(function* () {
    const store = yield* OrchestrationEventStore.OrchestrationEventStore;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:streaming-replay");
    const now = "2026-10-27T00:00:00.000Z";
    const insert = (version: number, text: string, streaming: boolean) => sql<{
      sequence: number;
    }>`
      INSERT INTO exodus_domain_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        ${`streaming-replay:${version}`}, 'thread', ${threadId}, ${version}, 'message.updated',
        ${now}, 'server', ${JSON.stringify({
          createdBy: "agent",
          creationSource: "web",
          id: "message:streaming-replay",
          threadId,
          runId: null,
          nodeId: null,
          role: "assistant",
          text,
          attachments: [],
          streaming,
          createdAt: now,
          updatedAt: now,
        })}, '{}', 2
      ) RETURNING sequence
    `;
    const [first] = yield* insert(0, "H", true);
    yield* insert(1, "He", true);
    const [latest] = yield* insert(2, "Hello", true);
    const [completed] = yield* insert(3, "Hello!", false);
    const items = yield* subscribeExecutionThread({
      threadId,
      afterSequence: 0,
    }).pipe(
      Effect.flatMap(Stream.runCollect),
      Effect.provide(
        Layer.merge(
          replaySnapshotProbe(),
          Layer.mock(EventSink.EventSinkV2)({
            stream: () => {
              return Stream.unwrap(
                insert(4, "Next", false).pipe(
                  Effect.map(() =>
                    store.readAgentEvents({ threadId, afterSequence: completed!.sequence }),
                  ),
                ),
              ).pipe(Stream.orDie);
            },
          }),
        ),
      ),
    );
    assert.deepEqual(
      items.map((item) =>
        item.kind === "event"
          ? [item.sequence, item.event.type === "message.updated" ? item.event.payload.text : null]
          : [item.kind],
      ),
      [
        [first!.sequence, "H"],
        [latest!.sequence, "Hello"],
        [completed!.sequence, "Hello!"],
        ["synchronized"],
        [completed!.sequence + 1, "Next"],
      ],
    );
  }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

it.effect("shell groups read distinct threads once and keep each event's own sequence", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-10-27T00:00:00.000Z";
    const insert = (aggregateKind: "thread" | "project", streamId: string, version: number) =>
      sql<{ sequence: number }>`
      INSERT INTO exodus_domain_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        ${`shell-group:${streamId}:${version}`}, ${aggregateKind}, ${streamId}, ${version},
        ${aggregateKind === "thread" ? "provider-session.detached" : "project.meta-updated"},
        ${now}, 'server', ${JSON.stringify(
          aggregateKind === "thread"
            ? { providerSessionId: "session:shell-group", detachedAt: now }
            : { projectId: streamId, updatedAt: now },
        )}, '{}', 2
      ) RETURNING sequence
    `.pipe(Effect.map(([row]) => row!.sequence));
    const shell = (id: string, archivedAt: string | null = null) =>
      ({ id: ThreadId.make(id), archivedAt }) as unknown as ExecutionThreadShell;
    const project = {
      id: ProjectId.make("project:group"),
    } as unknown as OrchestrationProjectShell;

    const after = yield* insert("project", "project:before", 0);
    yield* insert("thread", "thread:active", 0);
    const archived = yield* insert("thread", "thread:archived", 0);
    const projectUpdated = yield* insert("project", project.id, 0);
    const active = yield* insert("thread", "thread:active", 1);
    const missing = yield* insert("thread", "thread:missing", 0);

    const shellReads: Array<ReadonlyArray<string> | undefined> = [];
    let batchFails = false;
    const collect = (afterSequence: number) =>
      subscribeExecutionShell({ afterSequence, requestCompletionMarker: true }).pipe(
        Effect.flatMap((stream) =>
          stream.pipe(
            Stream.takeUntil((item) => item.kind === "synchronized"),
            Stream.runCollect,
          ),
        ),
        Effect.provideService(ProjectionStoreV2, {
          listActiveSubagentThreadIds: () => Effect.succeed([]),
          getShellSnapshot: (options?: { readonly threadIds?: ReadonlyArray<string> }) =>
            Effect.suspend(() => {
              shellReads.push(options?.threadIds);
              return batchFails
                ? Effect.fail("batch failed")
                : Effect.succeed({
                    schemaVersion: 1,
                    snapshotSequence: Number.MAX_SAFE_INTEGER,
                    threads: [shell("thread:active")],
                    archivedThreads: [shell("thread:archived", now)],
                  });
            }),
          getThreadShell: (threadId: string) =>
            Effect.sync(() => {
              shellReads.push([`scalar:${threadId}`]);
              return threadId === "thread:missing"
                ? null
                : shell(threadId, threadId === "thread:archived" ? now : null);
            }),
        } as unknown as ProjectionStoreV2["Service"]),
        Effect.provideService(ProjectStore.ProjectStoreV2, {
          listShells: () => Effect.succeed([]),
        } as unknown as ProjectStore.ProjectStoreV2["Service"]),
        Effect.provideService(ProjectService.ProjectService, {
          getShell: () => Effect.succeedSome(project),
        } as unknown as ProjectService.ProjectService["Service"]),
        Effect.provideServiceEffect(
          ProjectEnrichment.ProjectEnrichmentService,
          PubSub.unbounded().pipe(
            Effect.map(
              (changes) =>
                ({
                  subscribeChanges: PubSub.subscribe(changes),
                }) as unknown as ProjectEnrichment.ProjectEnrichmentService["Service"],
            ),
          ),
        ),
      );

    const collectSummary = (afterSequence: number) =>
      collect(afterSequence).pipe(
        Effect.map((items) =>
          items.flatMap((item): ReadonlyArray<ReadonlyArray<string | number>> =>
            item.kind === "thread.updated"
              ? [[item.kind, item.sequence, item.thread.id]]
              : item.kind === "thread.removed"
                ? [[item.kind, item.sequence, item.threadId]]
                : item.kind === "project.updated"
                  ? [[item.kind, item.sequence, item.project.id]]
                  : [],
          ),
        ),
      );
    const expectedGroup = [
      ["thread.removed", archived, "thread:archived"],
      ["project.updated", projectUpdated, project.id],
      ["thread.updated", active, "thread:active"],
      ["thread.removed", missing, "thread:missing"],
    ];

    assert.deepEqual(yield* collectSummary(after), expectedGroup);
    assert.deepEqual(shellReads, [["thread:archived", "thread:active", "thread:missing"]]);

    shellReads.length = 0;
    assert.deepEqual(yield* collectSummary(active), [
      ["thread.removed", missing, "thread:missing"],
    ]);
    assert.deepEqual(shellReads, [["scalar:thread:missing"]]);

    shellReads.length = 0;
    batchFails = true;
    assert.deepEqual(yield* collectSummary(after), expectedGroup);
    assert.deepEqual(shellReads, [
      ["thread:archived", "thread:active", "thread:missing"],
      ["scalar:thread:archived"],
      ["scalar:thread:active"],
      ["scalar:thread:missing"],
    ]);
  }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

it.effect("shares each live event item across subscribers and dedupes bodies per subscriber", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:shared-live");
    const messageId = MessageId.make("message:shared-live");
    const at = DateTime.makeUnsafe("2026-10-31T00:00:00.000Z");
    const owner = { threadId, runId: null, nodeId: null, createdAt: at, updatedAt: at };
    // DateTime memoizes its formatted parts, so only the plain records are frozen.
    const freeze = <A>(value: A): A => {
      if (typeof value === "object" && value !== null && !DateTime.isDateTime(value)) {
        for (const child of Object.values(value)) freeze(child);
        Object.freeze(value);
      }
      return value;
    };
    const live: ReadonlyArray<ExecutionStoredEvent> = freeze([
      {
        sequence: 1,
        commandId: null,
        event: {
          id: EventId.make("event:shared-live:message"),
          type: "message.updated",
          threadId,
          occurredAt: at,
          payload: {
            ...owner,
            id: messageId,
            role: "assistant",
            text: "Done",
            attachments: [],
            streaming: false,
            createdBy: "agent",
            creationSource: "provider",
          },
        },
      },
      {
        sequence: 2,
        commandId: null,
        event: {
          id: EventId.make("event:shared-live:reply"),
          type: "turn-item.updated",
          threadId,
          occurredAt: at,
          payload: {
            ...owner,
            id: TurnItemId.make("item:shared-live:reply"),
            type: "assistant_message",
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            title: null,
            status: "completed",
            messageId,
            text: "Done",
            streaming: false,
            startedAt: at,
            completedAt: at,
          },
        },
      },
    ] as ReadonlyArray<ExecutionStoredEvent>);
    const stringify = yield* Effect.acquireRelease(
      Effect.sync(() => vi.spyOn(JSON, "stringify")),
      (spy) => Effect.sync(() => spy.mockRestore()),
    );
    // The EventSink hands every subscriber the same projected objects.
    const subscribe = () =>
      subscribeExecutionThread({ threadId, afterSequence: 0 }).pipe(
        Effect.map(Stream.filter((item) => item.kind !== "synchronized")),
        Effect.flatMap(Stream.runCollect),
        Effect.map((items) => Array.from(items)),
        Effect.provide(
          Layer.merge(
            replaySnapshotProbe(),
            Layer.mock(EventSink.EventSinkV2)({
              stream: () => Stream.fromIterable(live),
            }),
          ),
        ),
      );
    const [first, second] = yield* Effect.all([subscribe(), subscribe()]);

    assert.lengthOf(first!, live.length);
    first!.forEach((item, index) => {
      assert.deepStrictEqual(item, second![index]);
    });
    const firstMessage = first![0];
    assert.strictEqual(firstMessage?.kind === "event" && firstMessage.event, live[0]!.event);
    const originalReply = live[1]!.event;
    assert.strictEqual(
      originalReply.type === "turn-item.updated" &&
        originalReply.payload.type === "assistant_message" &&
        originalReply.payload.text,
      "Done",
    );
    const reply = first![1];
    assert.deepInclude(reply?.kind === "event" ? reply.event.payload : undefined, {
      text: "",
      textOmitted: true,
    });
    // The subscription uses the existing bounded delivery, with no second sizing pass.
    assert.isEmpty(stringify.mock.calls.filter(([value]) => value?.kind === "event"));
  }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

it.effect("shell snapshots omit idle children and older settled threads only on request", () =>
  Effect.gen(function* () {
    const shell = (
      id: string,
      parent: string | null,
      activityRunStatus: "running" | null,
      settledDaysAgo: number | null = null,
    ) =>
      ({
        id: ThreadId.make(id),
        projectId: "project",
        archivedAt: null,
        status: activityRunStatus ?? "completed",
        activityRunStatus,
        pendingRuntimeRequest: null,
        pendingBackgroundTasks: [],
        settledOverride: settledDaysAgo === null ? null : "settled",
        settledAt:
          settledDaysAgo === null ? null : DateTime.makeUnsafe(-settledDaysAgo * 86_400_000),
        lineage: {
          parentThreadId: parent === null ? null : ThreadId.make(parent),
          relationshipToParent: parent === null ? null : "subagent",
          rootThreadId: ThreadId.make(parent ?? id),
        },
      }) as unknown as ExecutionThreadShell;
    const threads = [
      shell("parent", null, null),
      shell("idle", "parent", null),
      shell("live", "parent", "running"),
      ...Array.from({ length: 25 }, (_, index) => shell(`recent-${index}`, null, null, 1)),
      shell("old", null, null, 30),
      shell("remote-parent", null, null, 40),
      shell("remote-child-parent", "parent", null),
    ];
    const firstSnapshot = (input: {
      readonly omitIdleSubagents?: boolean;
      readonly omitOlderSettled?: boolean;
    }) =>
      subscribeExecutionShell(input).pipe(
        Effect.flatMap((stream) => stream.pipe(Stream.take(1), Stream.runCollect)),
        Effect.map(([item]) => (item?.kind === "snapshot" ? item.snapshot : null)),
        Effect.provideService(ProjectionStoreV2, {
          listActiveShellIndex: () =>
            Effect.succeed(
              threads.map((thread) => ({
                ...thread,
                pinnedAt: null,
                snoozedUntil: null,
                mayBeLive: thread.activityRunStatus !== null,
                hasRemoteTasks: thread.id.startsWith("remote-"),
              })),
            ),
          readShellSnapshot: (options?: { readonly threadIds?: ReadonlyArray<string> }) =>
            Effect.succeed(
              Effect.succeed({
                schemaVersion: 1,
                snapshotSequence: 0,
                threads: threads.filter(
                  (thread) => options?.threadIds?.includes(thread.id) ?? true,
                ),
                archivedThreads: [],
              }),
            ),
        } as unknown as ProjectionStoreV2["Service"]),
        Effect.provideService(ProjectStore.ProjectStoreV2, {
          listShells: () => Effect.succeed([]),
        } as unknown as ProjectStore.ProjectStoreV2["Service"]),
        Effect.provideService(ProjectService.ProjectService, {
          getShell: () => Effect.succeedNone,
        } as unknown as ProjectService.ProjectService["Service"]),
        Effect.provideServiceEffect(
          ProjectEnrichment.ProjectEnrichmentService,
          PubSub.unbounded().pipe(
            Effect.map(
              (changes) =>
                ({
                  subscribeChanges: PubSub.subscribe(changes),
                }) as unknown as ProjectEnrichment.ProjectEnrichmentService["Service"],
            ),
          ),
        ),
      );

    const recent = threads.slice(3, 28).map((thread) => thread.id);
    const full = yield* firstSnapshot({});
    assert.deepEqual(
      full?.threads.map((thread) => thread.id),
      threads.map((thread) => thread.id),
    );
    assert.isUndefined(full?.olderSettled);
    const withoutChildren = yield* firstSnapshot({ omitIdleSubagents: true });
    assert.deepEqual(
      withoutChildren?.threads.map((thread) => thread.id),
      ["parent", "live", ...recent, "old", "remote-parent", "remote-child-parent"],
    );
    // A linked environment's clients nest its task under its parent, so that parent stays: an
    // older settled thread or an idle subagent.
    const withoutOld = yield* firstSnapshot({ omitIdleSubagents: true, omitOlderSettled: true });
    assert.deepEqual(
      withoutOld?.threads.map((thread) => thread.id),
      ["parent", "live", ...recent, "remote-parent", "remote-child-parent"],
    );
    assert.deepEqual(withoutOld?.olderSettled?.counts, [
      { projectId: ProjectId.make("project"), count: 2 },
    ]);
  }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

// Build the production RPC layer; unrelated capabilities fail if this test calls them.
const layerUnusedConfigRpcServices = Layer.mergeAll(
  Layer.mock(GoogleProfileAuth)({}),
  Layer.mock(AssetFavicon)({}),
  Layer.mock(AssetTurnItems)({}),
  Layer.mock(AssetWorkspace)({}),
  Layer.mock(WorkspaceThreadCommands)({}),
  Layer.mock(DocumentText.DocumentText)({}),
  Layer.mock(ServerSecretStore.ServerSecretStore)({}),
  Layer.mock(SecretCheck.SecretCheck)({}),
  Layer.mock(WorkspacePaths.WorkspacePaths)({}),
  Layer.mock(TraceDiagnostics.TraceDiagnostics)({}),
  Layer.mock(TextGenerators.TextGenerators)({}),
  Layer.mock(ProjectFaviconResolver.ProjectFaviconResolver)({}),
  Layer.mock(ProjectEnrichment.ProjectEnrichmentService)({}),
  Layer.mock(BackgroundPolicy.BackgroundPolicy)({}),
  Layer.mock(CheckpointDiffQuery.CheckpointDiffQuery)({}),
  Layer.mock(CommandOutputHub.CommandOutputHub)({}),
  Layer.mock(CommandDispatcher)({}),
  Layer.mock(DeviceService.DeviceService)({ controlSnapshot: () => ({ devices: [] }) }),
  Layer.mock(ResourceWriterLease.ResourceWriterLease)({ snapshot: () => ({ leases: [] }) }),
  Layer.mock(DraftProposalStore.DraftProposalStore)({}),
  Layer.mock(SpaceLayoutStore.SpaceLayoutStore)({}),
  Layer.mock(EnvironmentTheme.EnvironmentThemeService)({}),
  Layer.mock(GitWorkflowService.GitWorkflowService)({}),
  Layer.mock(HostResources.HostResources)({}),
  Layer.mock(SourceAuthorization)({}),
  Layer.mock(ModelManifest.ModelManifest)({}),
  Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({}),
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
  Layer.succeed(ThreadLinkWrites, () => Effect.die(new Error("Unexpected link write"))),
  Layer.succeed(ThreadTitleWrites, () => Effect.die(new Error("Unexpected title completion"))),
  Layer.mock(OtlpEndpointCheck.OtlpEndpointCheck)({}),
  Layer.mock(PairingGrantStore.PairingGrantStore)({}),
  Layer.mock(PeerLinks.PeerLinks)({}),
  Layer.mock(SshManagedPeer.SshManagedPeer)({}),
  Layer.mock(ExecutionHostRegistry.ExecutionHostRegistry)({}),
  Layer.mock(BotHostGrants.BotHostGrants)({}),
  Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
  Layer.mock(PeerThreadRelay.PeerThreadRelay)({}),
  Layer.mock(PeerClientPairing.PeerClientPairing)({}),
  Layer.mock(PortScanner.PortDiscovery)({ trackAgent: () => () => undefined }),
  Layer.mock(PreviewManager.PreviewManager)({}),
  Layer.mock(ProcessDiagnostics.ProcessDiagnostics)({}),
  Layer.mock(ProcessResourceMonitor.ProcessResourceMonitor)({}),
  Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
  Layer.mock(ProjectService.ProjectService)({}),
  Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({}),
  Layer.mock(ProjectStore.ProjectStoreV2)({}),
  Layer.mock(ProviderAuthService.ProviderAuthService)({}),
  Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({}),
  Layer.mock(ProviderLatestVersions.ProviderLatestVersions)({}),
  Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
  Layer.mock(PullRequestMutationCoordinator.PullRequestMutationCoordinator)({}),
  Layer.mock(PullRequestMutationCoordinator.PullRequestMutationSync)({
    requestSync: () => Effect.void,
  }),
  Layer.mock(PullRequestReviewGuideService.PullRequestReviewGuideService)({}),
  Layer.mock(PullRequestService.PullRequestService)({}),
  Layer.mock(IssueService.IssueService)({}),
  Layer.mock(ThreadIssueService.ThreadIssueService)({}),
  Layer.mock(IssueTrackerConnections.IssueTrackerConnections)({}),
  Layer.mock(PullRequestSyncReactor.PullRequestSyncReactor)({}),
  Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
  Layer.mock(ResourceTelemetry.ResourceTelemetry)({}),
  Layer.mock(ReviewService.ReviewService)({}),
  Workflows.layerDisabled,
  Layer.mock(WorkflowRuntime.WorkflowDefinitions)({}),
  Layer.mock(SecretRequests.SecretRequests)({}),
  Layer.mock(SecretResolver.SecretResolver)({}),
  Layer.mock(ServerLifecycleEvents.ServerLifecycleEvents)({}),
  Layer.mock(ServerRuntimeStartup.ServerRuntimeStartup)({}),
  Layer.mock(ServerSelfUpdate.ServerSelfUpdate)({
    update: ({ targetVersion }) => Effect.succeed({ targetVersion, method: "boot-service" }),
  }),
  Layer.mock(NpmRelease.NpmRelease)({}),
  Layer.mock(SessionStore.SessionStore)({ cookieName: "config-test", legacyCookieName: undefined }),
  Layer.mock(SourceControlDiscovery.SourceControlDiscovery)({}),
  Layer.succeed(SourceControlDrivers.SourceControlDrivers, SourceControlDrivers.fromEntries([])),
  TestSourceControlHost.layer(),
  Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({}),
  Layer.mock(SourceControlSignIn.SourceControlSignIn)({}),
  Layer.mock(StorageCleanup.StorageCleanup)({}),
  Layer.mock(DatabaseStorage.DatabaseStorage)({}),
  Layer.mock(TerminalManager.TerminalManager)({}),
  Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
  Layer.mock(ThreadManagement.ThreadManagementService)({}),
  Layer.mock(EventSink.EventSinkV2)({}),
  Layer.mock(ProjectionStoreV2)({}),
  Layer.mock(ThreadSearch.ThreadSearch)({}),
  Layer.mock(UsageService.UsageService)({}),
  Layer.mock(VcsProvisioningService.VcsProvisioningService)({}),
  Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({}),
  Layer.mock(WorkspaceEntries.WorkspaceEntries)({}),
  Layer.mock(WorkspaceFolders.WorkspaceFolders)({}),
  Layer.mock(TaskFolders.TaskFolders)({}),
  Layer.mock(WorkspaceFileSystem.WorkspaceFileSystem)({}),
  Layer.mock(WorktreeSetupTracker.WorktreeSetupTracker)({}),
  FeatureFlags.layerTest(),
);

const layerConfigSources = Layer.mergeAll(
  Keybindings.layer,
  AssetSigner.layer.pipe(Layer.provide(ServerSecretStore.layer)),
  WorkspacePreviewRevisions.layer,
  ServerSettings.layer.pipe(Layer.provide(ServerSecretStore.layer)),
).pipe(
  Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
  Layer.provideMerge(
    Layer.fresh(
      ServerConfigModule.layerTest(process.cwd(), { prefix: "t3-config-subscription-test-" }),
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const socketTestServices = Layer.mergeAll(
  layerUnusedConfigRpcServices,
  Layer.mock(ServerBrowser.ServerBrowser)({
    profileReporter: Effect.succeed(() => Effect.void),
  }),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: process.cwd(),
  }),
  Layer.mock(ProviderRegistry.ProviderRegistry)({
    getProviders: Effect.succeed([]),
    streamChanges: Stream.empty,
  }),
  Layer.mock(ExternalLauncher.ExternalLauncher)({}),
  Layer.mock(RemoteOpenTargets.RemoteOpenTargets)({}),
  Layer.mock(DirectEndpoints.DirectEndpoints)({}),
  Layer.mock(ServerEnvironment.ServerEnvironment)({}),
  Layer.mock(VcsProcess.VcsProcess)({
    run: (input) =>
      Effect.fail(
        new VcsProcessSpawnError({
          operation: input.operation,
          command: input.command,
          cwd: input.cwd,
          cause: "No VCS commands in the compression fixture",
        }),
      ),
  }),
  ProviderInstallationGate.layer,
  FetchHttpClient.layer,
);
it.live.each([
  { subject: "desktop-bootstrap", extensions: "", framed: false },
  { subject: "desktop-bootstrap", extensions: "", framed: true },
  { subject: "one-time-token", extensions: "permessage-deflate", framed: false },
  { subject: "cloud-connect", extensions: "permessage-deflate", framed: false },
])(
  "negotiates compression for $subject sessions (framed=$framed)",
  ({ subject, extensions, framed }) =>
    Effect.gen(function* () {
      const services = Layer.mergeAll(
        socketTestServices,
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({
          authenticateWebSocketUpgrade: () =>
            Effect.succeed({
              sessionId: AuthSessionId.make("compression-test"),
              subject,
              method: "bearer-access-token",
              scopes: [AuthEnvironmentMaintainScope],
            }),
        }),
        Layer.mock(SessionStore.SessionStore)({
          cookieName: "compression-test",
          legacyCookieName: undefined,
          markConnected: () => Effect.void,
          markDisconnected: () => Effect.void,
          awaitInvalidation: () => Effect.never,
        }),
      );
      const context = yield* Layer.build(
        HttpRouter.serve(Ws.layer, { disableListenLog: true }).pipe(
          Layer.provideMerge(
            NodeHttpServer.layer(NodeHttp.createServer, {
              host: "127.0.0.1",
              port: 0,
              websocket: { perMessageDeflate: true },
            }),
          ),
          Layer.provide(services),
          Layer.provide(layerConfigSources),
        ),
      );
      const server = Context.get(context, HttpServer.HttpServer);
      const origin = HttpServer.formatAddress(server.address).replace(/^http/, "ws");
      const socket = yield* Effect.acquireRelease(
        Effect.sync(
          () =>
            new NodeWS.WebSocket(
              `${origin}/ws?${ORCHESTRATION_PROTOCOL_QUERY_PARAM}=${ORCHESTRATION_PROTOCOL_VERSION}&${SCHEMA_FINGERPRINT_QUERY_PARAM}=${encodeURIComponent(ORCHESTRATION_SCHEMA_FINGERPRINT)}${framed ? `&${SOCKET_FRAME_PARTS_QUERY_PARAM}=1` : ""}`,
              {
                origin: "exodus://app",
              },
            ),
        ),
        (socket) => Effect.sync(() => socket.terminate()),
      );
      yield* Effect.promise(
        () =>
          new Promise<void>((resolve, reject) => {
            socket.once("open", resolve);
            socket.once("error", reject);
          }),
      );
      assert.equal(socket.extensions, extensions);
      const httpOrigin = HttpServer.formatAddress(server.address);
      const httpGetJson = (url: string) =>
        new Promise<{ readonly status: number; readonly body: unknown }>((resolve, reject) => {
          NodeHttp.get(url, (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("end", () => {
              resolve({
                status: res.statusCode ?? 0,
                body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
              });
            });
          }).on("error", reject);
        });
      const missingRes = yield* Effect.promise(() =>
        httpGetJson(
          `${httpOrigin}/ws?${ORCHESTRATION_PROTOCOL_QUERY_PARAM}=${ORCHESTRATION_PROTOCOL_VERSION}`,
        ),
      );
      assert.equal(missingRes.status, 426);
      assert.deepEqual(missingRes.body, {
        code: "schema_fingerprint_missing",
        message: `Missing required ${SCHEMA_FINGERPRINT_QUERY_PARAM} handshake parameter (expected ${ORCHESTRATION_SCHEMA_FINGERPRINT}). Update this client to match the server RPC and stream schemas.`,
        orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
        expectedSchemaFingerprint: ORCHESTRATION_SCHEMA_FINGERPRINT,
        receivedSchemaFingerprint: null,
      });
      const mismatchRes = yield* Effect.promise(() =>
        httpGetJson(
          `${httpOrigin}/ws?${ORCHESTRATION_PROTOCOL_QUERY_PARAM}=${ORCHESTRATION_PROTOCOL_VERSION}&${SCHEMA_FINGERPRINT_QUERY_PARAM}=sf1:0000000000000000`,
        ),
      );
      assert.equal(mismatchRes.status, 426);
      const mismatchBody = mismatchRes.body as {
        readonly code: string;
        readonly expectedSchemaFingerprint: string;
        readonly receivedSchemaFingerprint: string | null;
      };
      assert.equal(mismatchBody.code, "schema_fingerprint_mismatch");
      assert.equal(mismatchBody.expectedSchemaFingerprint, ORCHESTRATION_SCHEMA_FINGERPRINT);
      assert.equal(mismatchBody.receivedSchemaFingerprint, "sf1:0000000000000000");

      // Bare /ws without protocol or self-update channel must still be rejected with 426.
      const bareRes = yield* Effect.promise(() => httpGetJson(`${httpOrigin}/ws`));
      assert.equal(bareRes.status, 426);
      assert.equal(
        (bareRes.body as { readonly code: string }).code,
        "orchestration_protocol_incompatible",
      );

      // Unsupported self-update channel version must be rejected with 426.
      const badChannelRes = yield* Effect.promise(() =>
        httpGetJson(
          `${httpOrigin}/ws?${SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM}=${SERVER_SELF_UPDATE_CHANNEL_VERSION + 1}`,
        ),
      );
      assert.equal(badChannelRes.status, 426);
      assert.equal(
        (badChannelRes.body as { readonly code: string }).code,
        "server_self_update_channel_incompatible",
      );

      // Valid self-update management channel opens without orchestrationProtocol/schemaFingerprint,
      // serves self-update RPCs, and does NOT expose normal business RPCs.
      const updateChannelProtocol = yield* Layer.build(
        Layer.effect(
          RpcClient.Protocol,
          RpcClient.makeProtocolSocket({ retryTransientErrors: false }),
        ).pipe(
          Layer.provide(
            Layer.mergeAll(
              Socket.layerWebSocket(
                `${origin}/ws?${SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM}=${SERVER_SELF_UPDATE_CHANNEL_VERSION}`,
              ).pipe(
                Layer.provide(
                  Layer.succeed(
                    Socket.WebSocketConstructor,
                    (url) =>
                      new NodeWS.WebSocket(url, {
                        origin: "exodus://app",
                      }) as unknown as globalThis.WebSocket,
                  ),
                ),
              ),
              RpcSerialization.layerJson,
            ),
          ),
        ),
      );
      const updateChannelClient = yield* RpcClient.make(WsRpcGroup).pipe(
        Effect.provide(updateChannelProtocol),
      );
      const updateResult = yield* updateChannelClient[WS_METHODS.serverUpdateServer]({
        targetVersion: "9.9.9",
      });
      assert.deepEqual(updateResult, {
        targetVersion: "9.9.9",
        method: "boot-service",
      });
      const probeExit = yield* Effect.exit(updateChannelClient[WS_METHODS.serverProbe]({}));
      assert.isTrue(Exit.isFailure(probeExit));
    }).pipe(Effect.scoped),
);

interface SelfUpdateChannelUpgradeRejection {
  readonly status: number;
  readonly body: unknown;
}

/** Opens a real WebSocket upgrade to the self-update channel and reports the HTTP rejection. */
const rejectSelfUpdateChannelUpgrade = (
  url: string,
  headers: Record<string, string>,
): Promise<SelfUpdateChannelUpgradeRejection> =>
  new Promise((resolve, reject) => {
    const socket = new NodeWS.WebSocket(url, { origin: "exodus://app", headers });
    socket.once("unexpected-response", (_request, response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        socket.terminate();
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({
          status: response.statusCode ?? 0,
          body: text.length > 0 ? JSON.parse(text) : null,
        });
      });
    });
    socket.once("open", () => {
      socket.terminate();
      reject(new Error("self-update channel upgrade was accepted without valid credentials"));
    });
    socket.once("error", () => undefined);
  });

const selfUpdateChannelCalls: string[] = [];

it.live(
  "self-update channel rejects missing and invalid credentials with 401 and denies all self-update RPCs without AuthEnvironmentMaintainScope",
  () =>
    Effect.gen(function* () {
      selfUpdateChannelCalls.length = 0;
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "self-update-channel-auth-" });
      const storage = Layer.mergeAll(
        SqlitePersistence.layerConfig.pipe(Layer.provide(layerSqliteMigrator)),
        ServerSecretStore.layer,
        ServerEnvironment.layerIdentity,
      ).pipe(
        Layer.provideMerge(ServerConfigModule.layerTest(process.cwd(), baseDir)),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );
      const live = Layer.mergeAll(
        EnvironmentAuth.layer,
        OrchestrationEventStore.layer,
        Keybindings.layer,
        AssetSigner.layer,
        WorkspacePreviewRevisions.layer,
        ServerSettings.layer,
      ).pipe(Layer.provideMerge(storage));
      const services = Layer.mergeAll(
        socketTestServices,
        live,
        // Record every self-update call so a denied RPC can be shown not to reach the service.
        Layer.mock(ServerSelfUpdate.ServerSelfUpdate)({
          update: ({ targetVersion }, reportProgress) =>
            Effect.sync(() => {
              selfUpdateChannelCalls.push(
                reportProgress === undefined ? "update" : "updateWithProgress",
              );
              return { targetVersion, method: "boot-service" as const };
            }),
          commitDesktopUpdate: () =>
            Effect.sync(() => {
              selfUpdateChannelCalls.push("commitDesktopUpdate");
              return undefined as never;
            }),
        }),
      );
      const context = yield* Layer.build(
        HttpRouter.serve(Ws.layer, { disableListenLog: true }).pipe(
          Layer.provideMerge(
            NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port: 0 }),
          ),
          Layer.provideMerge(services),
        ),
      );
      const address = HttpServer.formatAddress(Context.get(context, HttpServer.HttpServer).address);
      const channelUrl = `${address.replace(/^http/, "ws")}/ws?${SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM}=${SERVER_SELF_UPDATE_CHANNEL_VERSION}`;

      // 1. No credentials: rejected by authenticateWebSocketUpgrade during the real WS upgrade.
      const missing = yield* Effect.promise(() => rejectSelfUpdateChannelUpgrade(channelUrl, {}));
      assert.equal(missing.status, 401);
      assert.equal((missing.body as { readonly code: string }).code, "auth_invalid");
      assert.equal((missing.body as { readonly reason: string }).reason, "missing_credential");

      // 2. Invalid bearer credential: same 401 rejection.
      const invalid = yield* Effect.promise(() =>
        rejectSelfUpdateChannelUpgrade(channelUrl, {
          authorization: "Bearer invalid-self-update-token",
        }),
      );
      assert.equal(invalid.status, 401);
      assert.equal((invalid.body as { readonly code: string }).code, "auth_invalid");
      assert.equal((invalid.body as { readonly reason: string }).reason, "invalid_credential");

      // 3. Authenticated session without AuthEnvironmentMaintainScope.
      const auth = Context.get(context, EnvironmentAuth.EnvironmentAuth);
      const grant = yield* auth.issuePairingCredential({
        label: "self-update-channel-reader",
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      });
      const reader = yield* auth.exchangeBootstrapCredentialForAccessToken(
        grant.credential,
        undefined,
        { deviceType: "desktop" },
      );
      assert.isFalse((reader.scope ?? "").split(" ").includes(AuthEnvironmentMaintainScope));

      const protocol = yield* Layer.build(
        Layer.effect(
          RpcClient.Protocol,
          RpcClient.makeProtocolSocket({ retryTransientErrors: false }),
        ).pipe(
          Layer.provide(
            Layer.mergeAll(
              Socket.layerWebSocket(channelUrl).pipe(
                Layer.provide(
                  Layer.succeed(
                    Socket.WebSocketConstructor,
                    (url) =>
                      new NodeWS.WebSocket(url, {
                        origin: "exodus://app",
                        headers: { authorization: `Bearer ${reader.access_token}` },
                      }) as unknown as globalThis.WebSocket,
                  ),
                ),
              ),
              RpcSerialization.layerJson,
            ),
          ),
        ),
      );
      const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provide(protocol));
      const failureOf = <A, E>(exit: Exit.Exit<A, E>) =>
        Exit.isFailure(exit) ? Cause.squash(exit.cause) : exit;
      const expectedDenial = {
        _tag: "EnvironmentAuthorizationError",
        message: `The authenticated token is missing required scope: ${AuthEnvironmentMaintainScope}.`,
        // `requiredScope` carries the legacy parent scope; `requiredPermission` names the exact scope.
        requiredPermission: AuthEnvironmentMaintainScope,
      };

      const updateExit = yield* Effect.exit(
        client[WS_METHODS.serverUpdateServer]({ targetVersion: "9.9.9" }),
      );
      assert.include(failureOf(updateExit), expectedDenial);

      const progressExit = yield* Effect.exit(
        client[WS_METHODS.serverUpdateServerWithProgress]({ targetVersion: "9.9.9" }).pipe(
          Stream.runCollect,
        ),
      );
      assert.include(failureOf(progressExit), expectedDenial);

      const commitExit = yield* Effect.exit(
        client[WS_METHODS.serverCommitDesktopUpdate]({ requestId: "self-update-request" }),
      );
      assert.include(failureOf(commitExit), expectedDenial);

      assert.deepEqual(selfUpdateChannelCalls, []);

      // Positive control: a session holding AuthEnvironmentMaintainScope reaches the service.
      const owner = yield* auth.issueSession({ label: "self-update-channel-owner" });
      const ownerProtocol = yield* Layer.build(
        Layer.effect(
          RpcClient.Protocol,
          RpcClient.makeProtocolSocket({ retryTransientErrors: false }),
        ).pipe(
          Layer.provide(
            Layer.mergeAll(
              Socket.layerWebSocket(channelUrl).pipe(
                Layer.provide(
                  Layer.succeed(
                    Socket.WebSocketConstructor,
                    (url) =>
                      new NodeWS.WebSocket(url, {
                        origin: "exodus://app",
                        headers: { authorization: `Bearer ${owner.token}` },
                      }) as unknown as globalThis.WebSocket,
                  ),
                ),
              ),
              RpcSerialization.layerJson,
            ),
          ),
        ),
      );
      const ownerClient = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provide(ownerProtocol));
      assert.deepEqual(
        yield* ownerClient[WS_METHODS.serverUpdateServer]({ targetVersion: "9.9.9" }),
        {
          targetVersion: "9.9.9",
          method: "boot-service",
        },
      );
      assert.deepEqual(selfUpdateChannelCalls, ["update"]);
    }).pipe(Effect.timeout("30 seconds"), Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  "pending",
  "cached",
  "direct-pending",
  "direct-cached",
  "direct-failed",
  "direct-interrupted",
] as const)(
  "%s endpoint discovery preserves initial config and updates through discovery and ACK",
  (discovery) =>
    Effect.gen(function* () {
      const keybindings = yield* Keybindings.Keybindings;
      const settings = yield* ServerSettings.ServerSettingsService;
      const keybindingsSubscribed = yield* Deferred.make<void>();
      const settingsSubscribed = yield* Deferred.make<void>();
      const keybindingsChanges = keybindings.subscribeChanges.pipe(
        Effect.tap(() => Deferred.succeed(keybindingsSubscribed, undefined)),
      );
      const settingsChanges = settings.subscribeChanges.pipe(
        Effect.tap(() => Deferred.succeed(settingsSubscribed, undefined)),
      );
      const initialKeybindings = (yield* keybindings.getSnapshot).keybindings;
      const discoveryStarted = yield* Deferred.make<void>();
      const finishDiscovery = yield* Deferred.make<void>();
      const remoteDiscoveryStarted = yield* Deferred.make<void>();
      const finishRemoteDiscovery = yield* Deferred.make<void>();
      const targets = [{ kind: "mdns" as const, host: "test.local" }];
      const direct = discovery.startsWith("direct-");
      const bound = [{ kind: "lan" as const, httpBaseUrl: "http://192.168.1.10:3773/" }];
      const endpoints = [
        ...bound,
        { kind: "tailnet" as const, httpBaseUrl: "https://test.ts.net/" },
      ];
      const directStarted = yield* Deferred.make<void>();
      const finishDirect = yield* Deferred.make<void>();
      const directStopped = yield* Deferred.make<void>();
      const responses = yield* Queue.unbounded<ServerConfigStreamEvent>();
      const configRpcServices = Layer.mergeAll(
        layerUnusedConfigRpcServices,
        Layer.mock(ExternalLauncher.ExternalLauncher)({
          resolveAvailableEditors: () =>
            Deferred.succeed(discoveryStarted, undefined).pipe(
              Effect.andThen(Deferred.await(finishDiscovery)),
              Effect.as([]),
            ),
          resolveFileManagerRevealKind: () => Effect.undefined,
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
          streamChanges: Stream.never,
        }),
        Layer.mock(RemoteOpenTargets.RemoteOpenTargets)({
          resolveTargets: () =>
            Deferred.succeed(remoteDiscoveryStarted, undefined).pipe(
              Effect.andThen(
                discovery === "cached" || direct
                  ? Effect.void
                  : Deferred.await(finishRemoteDiscovery),
              ),
              Effect.as(targets),
            ),
        }),
        Layer.mock(DirectEndpoints.DirectEndpoints)({
          resolveAvailable: () => Effect.succeed(discovery === "direct-cached" ? endpoints : bound),
          resolve: () =>
            direct
              ? Deferred.succeed(directStarted, undefined).pipe(
                  Effect.andThen(
                    discovery === "direct-cached" ? Effect.void : Deferred.await(finishDirect),
                  ),
                  Effect.andThen(
                    discovery === "direct-failed"
                      ? Effect.die("probe failed")
                      : Effect.succeed(endpoints),
                  ),
                  Effect.onExit(() => Deferred.succeed(directStopped, undefined)),
                )
              : Effect.succeed(bound),
        }),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          scratchRoot: Effect.succeedNone,
          namedProjectsRoot: process.cwd(),
        }),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getDescriptor: Effect.succeed({
            environmentId: EnvironmentId.make("config-test"),
            label: "Config test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "0.0.0",
            capabilities: { repositoryIdentity: false },
          }),
        }),
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({
          getDescriptor: () =>
            Effect.succeed({
              policy: "loopback-browser",
              bootstrapMethods: [],
              sessionMethods: ["browser-session-cookie"],
              sessionCookieName: "config-test-session",
            }),
        }),
        // Signal subscription on either accessor so the test also fails, rather
        // than hangs, against a handler that subscribes after the snapshot.
        Layer.succeed(Keybindings.Keybindings, {
          ...keybindings,
          streamChanges: Stream.unwrap(keybindingsChanges),
          subscribeChanges: keybindingsChanges,
        }),
        Layer.succeed(ServerSettings.ServerSettingsService, {
          ...settings,
          streamChanges: Stream.unwrap(settingsChanges),
          subscribeChanges: settingsChanges,
        }),
      );
      const server = yield* RpcServer.makeNoSerialization(
        RpcGroup.make(WsSubscribeServerConfigRpc),
        {
          ...WS_RPC_SERVER_OPTIONS,
          onFromServer: (response) =>
            response._tag === "Chunk"
              ? Effect.forEach(response.values, (event) => Queue.offer(responses, event), {
                  discard: true,
                })
              : Effect.void,
        },
      ).pipe(
        Effect.provide(
          layerWsRpc(
            {
              sessionId: AuthSessionId.make("config-test"),
              subject: "config-test",
              method: "browser-session-cookie",
              scopes: [],
            },
            yield* ServerBrowser.ServerBrowser,
            () => Effect.void,
            { secretReferences: true },
          ).pipe(Layer.provide(configRpcServices)),
        ),
      );
      const requestId = RpcMessage.RequestId("config");
      const acknowledge = server.write(0, { _tag: "Ack", requestId });
      yield* server.write(0, {
        _tag: "Request",
        id: requestId,
        tag: WS_METHODS.subscribeServerConfig,
        payload: {},
        headers: Headers.empty,
      });
      yield* Deferred.await(discoveryStarted);
      assert.isTrue(yield* Deferred.isDone(remoteDiscoveryStarted));

      const duringDiscovery = yield* settings.updateSettings({ defaultAutoPull: true });
      yield* Deferred.succeed(finishDiscovery, undefined);
      const snapshot = yield* Queue.take(responses);
      assert.equal(snapshot.type, "snapshot");
      if (snapshot.type !== "snapshot") return yield* Effect.die("Missing initial snapshot");
      assert.deepEqual(
        snapshot.config.remoteOpenTargets,
        discovery === "cached" || direct ? targets : [],
      );
      assert.deepEqual(
        snapshot.config.directEndpoints,
        discovery === "direct-cached" ? endpoints : bound,
      );
      assert.isFalse(snapshot.config.settings.defaultAutoPull);
      assert.deepEqual(snapshot.config.keybindings, initialKeybindings);
      const duringAck = yield* keybindings.upsertKeybindingRule({
        key: "mod+alt+y",
        command: "terminal.toggle",
      });
      yield* acknowledge;
      yield* Deferred.await(keybindingsSubscribed);
      yield* Deferred.await(settingsSubscribed);

      // Later updates expose a dropped buffered event as a value mismatch, not a timeout.
      const latestSettings = yield* settings.updateSettings({ enableProviderUpdateChecks: false });
      const latestKeybindings = yield* keybindings.upsertKeybindingRule({
        key: "mod+alt+z",
        command: "terminal.split",
      });
      const expectedSettings = [duringDiscovery, latestSettings].map((value) =>
        ServerSettings.redactServerSettingsForClient(value, { secretReferences: true }),
      );
      const expectedKeybindings = [duringAck.keybindings, latestKeybindings.keybindings];
      // The two sources can interleave, but each must retain its own publication order.
      for (let i = 0; i < 4; i++) {
        const event = yield* Queue.take(responses);
        if (event.type === "settingsUpdated") {
          assert.deepEqual(event.payload.settings, expectedSettings.shift());
        } else {
          assert.equal(event.type, "keybindingsUpdated");
          if (event.type !== "keybindingsUpdated")
            return yield* Effect.die("Unexpected config event");
          assert.deepEqual(event.payload.keybindings, expectedKeybindings.shift());
          assert.deepEqual(event.payload.issues, []);
        }
        yield* acknowledge;
      }
      assert.isEmpty(expectedSettings);
      assert.isEmpty(expectedKeybindings);
      if (discovery === "pending") {
        yield* Deferred.await(remoteDiscoveryStarted);
        yield* Deferred.succeed(finishRemoteDiscovery, undefined);
        const resolved = yield* Queue.take(responses);
        assert.equal(resolved.type, "snapshot");
        if (resolved.type !== "snapshot") return yield* Effect.die("Missing remote targets");
        assert.deepEqual(resolved.config.remoteOpenTargets, targets);
        assert.deepEqual(
          resolved.config.settings,
          ServerSettings.redactServerSettingsForClient(latestSettings, { secretReferences: true }),
        );
        assert.deepEqual(resolved.config.keybindings, latestKeybindings.keybindings);
        yield* acknowledge;
      }
      if (direct) {
        yield* Deferred.await(directStarted);
        if (discovery === "direct-pending") {
          yield* Deferred.succeed(finishDirect, undefined);
          const resolved = yield* Queue.take(responses);
          assert.equal(resolved.type, "snapshot");
          if (resolved.type !== "snapshot") return yield* Effect.die("Missing direct endpoints");
          assert.deepEqual(resolved.config.directEndpoints, endpoints);
          assert.deepEqual(
            resolved.config.settings,
            ServerSettings.redactServerSettingsForClient(latestSettings, {
              secretReferences: true,
            }),
          );
          assert.deepEqual(resolved.config.keybindings, latestKeybindings.keybindings);
          yield* acknowledge;
        } else if (discovery === "direct-failed") {
          yield* Deferred.succeed(finishDirect, undefined);
          yield* Deferred.await(directStopped);
          yield* settings.updateSettings({ defaultAutoPull: false });
          const event = yield* Queue.take(responses);
          assert.equal(event.type, "settingsUpdated");
          yield* acknowledge;
        }
      }
      yield* server.write(0, { _tag: "Interrupt", requestId, interruptors: [] });
      if (direct) yield* Deferred.await(directStopped);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.fresh(layerConfigSources),
          Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
          Layer.mock(ServerBrowser.ServerBrowser)({}),
        ),
      ),
    ),
);

it.effect("access changes made while the snapshot loads reach the client after it", () =>
  Effect.gen(function* () {
    const pairingChanges = yield* PubSub.unbounded<PairingGrantStore.BootstrapCredentialChange>();
    const sessionChanges = yield* PubSub.unbounded<SessionStore.SessionCredentialChange>();
    const subscribed = yield* Queue.unbounded<void>();
    const subscribe = <A>(changes: PubSub.PubSub<A>) =>
      Stream.unwrap(
        PubSub.subscribe(changes).pipe(
          Effect.tap(() => Queue.offer(subscribed, undefined)),
          Effect.map(Stream.fromSubscription),
        ),
      );
    const revokedElsewhere = AuthSessionId.make("revoked-elsewhere");
    const responses = yield* Queue.unbounded<AuthAccessStreamEvent>();
    const server = yield* RpcServer.makeNoSerialization(WsRpcGroup, {
      ...WS_RPC_SERVER_OPTIONS,
      onFromServer: (response) =>
        response._tag === "Chunk"
          ? Effect.forEach(
              response.values,
              (event) => Queue.offer(responses, event as AuthAccessStreamEvent),
              {
                discard: true,
              },
            )
          : Effect.void,
    }).pipe(
      Effect.provide(
        layerWsRpc(
          {
            sessionId: AuthSessionId.make("current"),
            subject: "current",
            method: "browser-session-cookie",
            scopes: [],
          },
          yield* ServerBrowser.ServerBrowser,
          () => Effect.void,
          { secretReferences: true },
        ).pipe(
          Layer.merge(PolicyEngine.rpc.layer([AuthAccessReadScope])),
          Layer.provide(
            Layer.mergeAll(
              layerUnusedConfigRpcServices,
              Layer.mock(ExternalLauncher.ExternalLauncher)({}),
              Layer.mock(ProviderRegistry.ProviderRegistry)({}),
              Layer.mock(RemoteOpenTargets.RemoteOpenTargets)({}),
              Layer.mock(DirectEndpoints.DirectEndpoints)({}),
              Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
                namedProjectsRoot: "/unused",
              }),
              Layer.mock(ServerEnvironment.ServerEnvironment)({}),
              Layer.mock(EnvironmentAuth.EnvironmentAuth)({
                listPairingLinks: () => Effect.succeed([]),
                listConnectDevices: () => Effect.succeed([]),
                // Another client revokes a session after the snapshot read it.
                listClientSessions: () =>
                  PubSub.publish(sessionChanges, {
                    type: "clientRemoved",
                    sessionId: revokedElsewhere,
                  }).pipe(Effect.as([])),
              }),
              Layer.mock(PairingGrantStore.PairingGrantStore)({
                streamChanges: subscribe(pairingChanges),
              }),
              Layer.mock(SessionStore.SessionStore)({
                cookieName: "auth-access-test",
                legacyCookieName: undefined,
                streamChanges: subscribe(sessionChanges),
              }),
            ),
          ),
        ),
      ),
    );
    const requestId = RpcMessage.RequestId("auth-access");
    yield* server.write(0, {
      _tag: "Request",
      id: requestId,
      tag: WS_METHODS.subscribeAuthAccess,
      payload: {},
      headers: Headers.empty,
    });
    const snapshot = yield* Queue.take(responses);
    assert.equal(snapshot.type, "snapshot");
    yield* server.write(0, { _tag: "Ack", requestId });
    yield* Queue.take(subscribed);
    yield* Queue.take(subscribed);

    // A later change arrives either way, so a dropped revocation fails as a mismatch.
    yield* PubSub.publish(pairingChanges, { type: "pairingLinkRemoved", id: "later" });
    const next = yield* Queue.take(responses);
    assert.deepEqual(next, {
      version: 1,
      revision: 2,
      type: "clientRemoved",
      payload: { sessionId: revokedElsewhere },
    });
    yield* server.write(0, { _tag: "Ack", requestId });
    assert.equal((yield* Queue.take(responses)).type, "pairingLinkRemoved");
    yield* server.write(0, { _tag: "Ack", requestId });

    // Device trust has no incremental event, so a change re-sends the whole snapshot.
    yield* PubSub.publish(pairingChanges, { type: "connectDevicesChanged" });
    assert.deepEqual(yield* Queue.take(responses), {
      version: 1,
      revision: 4,
      type: "snapshot",
      payload: { pairingLinks: [], clientSessions: [], connectDevices: [] },
    });
    yield* server.write(0, { _tag: "Interrupt", requestId, interruptors: [] });
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.fresh(layerConfigSources),
        Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
        Layer.mock(ServerBrowser.ServerBrowser)({}),
      ),
    ),
  ),
);

it.effect("on-demand clients get provider config without workspace snapshots", () =>
  Effect.gen(function* () {
    const instanceId = ProviderInstanceId.make("claudeAgent");
    const snapshotFor = (cwd: string, checkedAt: string) => ({
      cwd,
      checkedAt,
      slashCommands: [{ name: `${cwd.slice(1)}-command` }],
      skills: [],
    });
    const provider: ServerProvider = {
      instanceId,
      driver: ProviderDriverKind.make("claudeAgent"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-10-25T00:00:00.000Z",
      models: [],
      slashCommands: [{ name: "machine-command", description: "A machine command" }],
      skills: [
        {
          name: "machine-skill",
          description: "Machine skill",
          path: "/skills/machine-skill",
          enabled: true,
        },
      ],
      workspaceSnapshots: [
        snapshotFor("/a", "2026-10-25T00:00:00.000Z"),
        snapshotFor("/b", "2026-10-25T00:00:00.000Z"),
      ],
    };
    let scansCwd = true;
    let registryProviders: ReadonlyArray<ServerProvider> = [provider];
    const providerChanges = yield* Queue.unbounded<ReadonlyArray<ServerProvider>>();
    const pulled = yield* Queue.unbounded<void>();
    const responses = yield* Queue.unbounded<unknown>();
    const configRpcServices = Layer.mergeAll(
      layerUnusedConfigRpcServices,
      Layer.mock(ExternalLauncher.ExternalLauncher)({
        resolveAvailableEditors: () => Effect.succeed([]),
        resolveFileManagerRevealKind: () => Effect.undefined,
      }),
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Effect.sync(() => registryProviders),
        streamChanges: Stream.fromQueue(providerChanges).pipe(
          Stream.tap(() => Queue.offer(pulled, undefined)),
        ),
        refresh: () => Effect.sync(() => registryProviders),
        refreshWorkspaceSnapshot: () => Effect.sync(() => registryProviders),
      }),
      Layer.mock(ProjectService.ProjectService)({
        workspaceScanDirectory: (cwd) => Effect.succeed(cwd),
      }),
      Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
        listInstances: Effect.sync(() => [
          (scansCwd
            ? { instanceId, snapshotForCwd: () => Effect.die("unused") }
            : { instanceId }) as never,
        ]),
        getInstance: () =>
          Effect.sync(
            () =>
              (scansCwd
                ? { instanceId, snapshotForCwd: () => Effect.die("unused") }
                : { instanceId }) as never,
          ),
      }),
      Layer.mock(RemoteOpenTargets.RemoteOpenTargets)({
        resolveTargets: () => Effect.succeed([]),
      }),
      Layer.mock(DirectEndpoints.DirectEndpoints)({
        resolve: () => Effect.succeed([]),
        resolveAvailable: () => Effect.succeed([]),
      }),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        scratchRoot: Effect.succeedNone,
        namedProjectsRoot: process.cwd(),
      }),
      Layer.mock(ServerEnvironment.ServerEnvironment)({
        getDescriptor: Effect.succeed({
          environmentId: EnvironmentId.make("config-test"),
          label: "Config test",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "0.0.0",
          capabilities: { repositoryIdentity: false },
        }),
      }),
      Layer.mock(EnvironmentAuth.EnvironmentAuth)({
        getDescriptor: () =>
          Effect.succeed({
            policy: "loopback-browser",
            bootstrapMethods: [],
            sessionMethods: ["browser-session-cookie"],
            sessionCookieName: "config-test-session",
          }),
      }),
    );
    const server = yield* RpcServer.makeNoSerialization(
      RpcGroup.make(WsSubscribeServerConfigRpc, WsServerRefreshProvidersRpc),
      {
        ...WS_RPC_SERVER_OPTIONS,
        onFromServer: (response) =>
          response._tag === "Chunk"
            ? Effect.forEach(response.values, (value) => Queue.offer(responses, value), {
                discard: true,
              })
            : response._tag === "Exit" && response.exit._tag === "Success"
              ? Queue.offer(responses, response.exit.value)
              : Effect.void,
      },
    ).pipe(
      Effect.provide(
        layerWsRpc(
          {
            sessionId: AuthSessionId.make("config-test"),
            subject: "config-test",
            method: "browser-session-cookie",
            scopes: [],
          },
          yield* ServerBrowser.ServerBrowser,
          () => Effect.void,
          { secretReferences: true },
        ).pipe(Layer.provide(configRpcServices)),
      ),
    );
    const configRequest = RpcMessage.RequestId("config");
    yield* server.write(0, {
      _tag: "Request",
      id: configRequest,
      tag: WS_METHODS.subscribeServerConfig,
      payload: { workspaceSnapshotsOnDemand: true, providerCatalogsOnDemand: true },
      headers: Headers.empty,
    });
    const snapshot = (yield* Queue.take(responses)) as ServerConfigStreamEvent;
    if (snapshot.type !== "snapshot") return yield* Effect.die("Missing initial snapshot");
    assert.isUndefined(snapshot.config.providers[0]?.workspaceSnapshots);
    // The cwd snapshot the client fetches carries the catalog, so only command names are sent.
    assert.deepEqual(snapshot.config.providers[0]?.slashCommands, [{ name: "machine-command" }]);
    assert.deepEqual(snapshot.config.providers[0]?.skills, [
      { name: "machine-skill", path: "/skills/machine-skill", enabled: true },
    ]);
    yield* server.write(0, { _tag: "Ack", requestId: configRequest });

    // A rescan that only touches a snapshot sends nothing; the next real change does.
    yield* Queue.offer(providerChanges, [
      { ...provider, workspaceSnapshots: [snapshotFor("/a", "2026-10-25T00:05:00.000Z")] },
    ]);
    yield* Queue.take(pulled);
    yield* TestClock.adjust("1 second");
    // Late /usage-limits discovery still reaches the client, so it refetches its cwd snapshot.
    yield* Queue.offer(providerChanges, [
      {
        ...provider,
        status: "warning",
        slashCommands: [...provider.slashCommands, USAGE_LIMITS_COMMAND],
      },
    ]);
    yield* Queue.take(pulled);
    yield* TestClock.adjust("1 second");
    const update = (yield* Queue.take(responses)) as ServerConfigStreamEvent;
    if (update.type !== "providerStatuses") return yield* Effect.die("Expected provider update");
    assert.equal(update.payload.providers[0]?.status, "warning");
    assert.isUndefined(update.payload.providers[0]?.workspaceSnapshots);
    assert.deepEqual(update.payload.providers[0]?.slashCommands, [
      { name: "machine-command" },
      { name: USAGE_LIMITS_COMMAND.name },
    ]);
    yield* server.write(0, { _tag: "Ack", requestId: configRequest });
    // A replacement that cannot scan a cwd sends its full machine catalog.
    scansCwd = false;
    yield* Queue.offer(providerChanges, [{ ...provider, status: "warning" }]);
    yield* Queue.take(pulled);
    yield* TestClock.adjust("1 second");
    const replaced = (yield* Queue.take(responses)) as ServerConfigStreamEvent;
    if (replaced.type !== "providerStatuses") return yield* Effect.die("Expected provider update");
    assert.deepEqual(replaced.payload.providers[0]?.slashCommands, provider.slashCommands);
    assert.deepEqual(replaced.payload.providers[0]?.skills, provider.skills);

    yield* server.write(0, {
      _tag: "Request",
      id: RpcMessage.RequestId("refresh"),
      tag: WS_METHODS.serverRefreshProviders,
      payload: { instanceId, cwd: "/b", workspaceSnapshotsOnDemand: true },
      headers: Headers.empty,
    });
    const refreshed = (yield* Queue.take(responses)) as {
      readonly providers: ReadonlyArray<ServerProvider>;
    };
    assert.deepEqual(
      refreshed.providers.map((entry) => [entry.workspaceSnapshots, entry.slashCommands]),
      [[[snapshotFor("/b", "2026-10-25T00:00:00.000Z")], []]],
    );
    // A failed scan still gives a client without the machine catalog its commands.
    scansCwd = true;
    yield* server.write(0, {
      _tag: "Request",
      id: RpcMessage.RequestId("refresh-failed-scan"),
      tag: WS_METHODS.serverRefreshProviders,
      payload: {
        instanceId,
        cwd: "/c",
        workspaceSnapshotsOnDemand: true,
        providerCatalogsOnDemand: true,
      },
      headers: Headers.empty,
    });
    const fallback = (yield* Queue.take(responses)) as {
      readonly providers: ReadonlyArray<ServerProvider>;
    };
    assert.deepEqual(fallback.providers[0]?.workspaceSnapshots, [
      {
        cwd: "/c",
        checkedAt: provider.checkedAt,
        slashCommands: provider.slashCommands,
        slashCommandsPending: true,
        skills: provider.skills,
      },
    ]);
    yield* server.write(0, { _tag: "Interrupt", requestId: configRequest, interruptors: [] });

    // A client that takes digests and deltas, against a catalog of over 200 KB.
    const heavy: ServerProvider = {
      ...provider,
      slashCommands: Array.from({ length: 250 }, (_, index) => ({
        name: `command-${index}`,
        description: "d".repeat(400),
      })),
      skills: Array.from({ length: 200 }, (_, index) => ({
        name: `skill-${index}`,
        description: "d".repeat(500),
        path: `/home/user/.claude/skills/skill-${index}/SKILL.md`,
        enabled: true,
      })),
    };
    registryProviders = [heavy];
    const lightRequest = RpcMessage.RequestId("light-config");
    yield* server.write(0, {
      _tag: "Request",
      id: lightRequest,
      tag: WS_METHODS.subscribeServerConfig,
      payload: {
        workspaceSnapshotsOnDemand: true,
        providerCatalogsOnDemand: true,
        providerCatalogDigests: true,
        providerStatusDeltas: true,
      },
      headers: Headers.empty,
    });
    const light = (yield* Queue.take(responses)) as ServerConfigStreamEvent;
    if (light.type !== "snapshot") return yield* Effect.die("Missing light snapshot");
    const digest = light.config.providers[0]?.catalogDigest;
    assert.isString(digest);
    assert.deepEqual(
      [light.config.providers[0]?.slashCommands, light.config.providers[0]?.skills],
      [[], []],
    );
    // Budget for the first config a phone decodes: the catalog stays out of it.
    assert.isBelow(JSON.stringify(light.config.providers).length, 1024);
    yield* server.write(0, { _tag: "Ack", requestId: lightRequest });

    // A health check sends the provider without the lists the client already holds.
    yield* Queue.offer(providerChanges, [{ ...heavy, checkedAt: "2026-10-25T00:10:00.000Z" }]);
    yield* Queue.take(pulled);
    yield* TestClock.adjust("1 second");
    const delta = (yield* Queue.take(responses)) as ServerConfigStreamEvent;
    if (delta.type !== "providerStatusDeltas") return yield* Effect.die("Expected provider deltas");
    assert.deepEqual(
      delta.payload.providers.map((entry) => [
        entry.checkedAt,
        entry.catalogDigest,
        entry.models,
        entry.slashCommands,
        entry.skills,
      ]),
      [["2026-10-25T00:10:00.000Z", digest, undefined, undefined, undefined]],
    );
    yield* server.write(0, { _tag: "Ack", requestId: lightRequest });

    // A changed description changes the digest, so the client loads the lists again.
    yield* Queue.offer(providerChanges, [
      {
        ...heavy,
        checkedAt: "2026-10-25T00:20:00.000Z",
        skills: heavy.skills.map((skill, index) =>
          index === 0 ? { ...skill, description: "changed" } : skill,
        ),
      },
    ]);
    yield* Queue.take(pulled);
    yield* TestClock.adjust("1 second");
    const redescribed = (yield* Queue.take(responses)) as ServerConfigStreamEvent;
    if (redescribed.type !== "providerStatusDeltas") {
      return yield* Effect.die("Expected provider deltas");
    }
    assert.notEqual(redescribed.payload.providers[0]?.catalogDigest, digest);
    yield* server.write(0, { _tag: "Ack", requestId: lightRequest });

    // A caller that only waits for a machine refresh gets no provider list back.
    yield* server.write(0, {
      _tag: "Request",
      id: RpcMessage.RequestId("refresh-omitted"),
      tag: WS_METHODS.serverRefreshProviders,
      payload: { workspaceSnapshotsOnDemand: true, omitProviders: true },
      headers: Headers.empty,
    });
    assert.deepEqual(yield* Queue.take(responses), { providers: [] });

    // The cwd snapshot brings the lists the digest stands for, under the same digest.
    yield* server.write(0, {
      _tag: "Request",
      id: RpcMessage.RequestId("refresh-machine-catalog"),
      tag: WS_METHODS.serverRefreshProviders,
      payload: {
        instanceId,
        cwd: "/b",
        workspaceSnapshotsOnDemand: true,
        providerCatalogsOnDemand: true,
        omitProviders: true,
        machineCatalog: true,
      },
      headers: Headers.empty,
    });
    const loaded = (yield* Queue.take(responses)) as {
      readonly providers: ReadonlyArray<ServerProvider>;
    };
    assert.equal(loaded.providers[0]?.catalogDigest, digest);
    assert.deepEqual(loaded.providers[0]?.slashCommands[0], { name: "command-0" });
    assert.deepEqual(loaded.providers[0]?.skills[0], {
      name: "skill-0",
      path: "/home/user/.claude/skills/skill-0/SKILL.md",
      enabled: true,
    });
    assert.lengthOf(loaded.providers[0]?.workspaceSnapshots ?? [], 1);
    yield* server.write(0, { _tag: "Interrupt", requestId: lightRequest, interruptors: [] });
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.fresh(layerConfigSources),
        Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
        Layer.mock(ServerBrowser.ServerBrowser)({}),
      ),
    ),
  ),
);

it.effect("a missing thread worktree gets its project's skills in the cwd snapshot", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const serverConfig = yield* ServerConfigModule.ServerConfig;
    const instanceId = ProviderInstanceId.make("claudeAgent");
    const projectId = ProjectId.make("project:skills");
    const workspaceRoot = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-missing-worktree-project-",
    });
    const skillPath = path.join(workspaceRoot, ".claude", "skills", "finalize", "SKILL.md");
    yield* fileSystem.makeDirectory(path.dirname(skillPath), { recursive: true });
    yield* fileSystem.writeFileString(skillPath, "---\nname: finalize\n---\n");
    // Removed with `git worktree remove`; only the next turn start recreates it.
    const worktreePath = path.join(serverConfig.worktreesDir, "proj", "t3-6f94fb95");
    const thread = {
      id: ThreadId.make("thread:worktree"),
      projectId,
      archivedAt: null,
      worktreePath,
      branch: "t3/reply-ok",
    } as unknown as ExecutionThreadShell;
    const project = {
      id: projectId,
      title: "proj",
      workspaceRoot,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-11-07T00:00:00.000Z",
      updatedAt: "2026-11-07T00:00:00.000Z",
    } satisfies OrchestrationProjectShell;
    const provider: ServerProvider = {
      instanceId,
      driver: ProviderDriverKind.make("claudeAgent"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-11-07T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    };
    // Like Claude's probe: project skills come from the scanned cwd, and a missing cwd is final.
    const scan = (cwd: string) =>
      fileSystem.exists(path.join(cwd, ".claude", "skills", "finalize", "SKILL.md")).pipe(
        Effect.orDie,
        Effect.map((found) => ({
          cwd,
          checkedAt: "2026-11-07T00:00:00.000Z",
          slashCommands: [],
          slashCommandsPending: false,
          skills: found
            ? [{ name: "finalize", path: path.join(cwd, ".claude/skills/finalize"), enabled: true }]
            : [],
        })),
      );
    const responses = yield* Queue.unbounded<unknown>();
    const services = Layer.mergeAll(
      layerUnusedConfigRpcServices,
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Effect.succeed([provider]),
        refreshWorkspaceSnapshot: (input) =>
          Effect.map(scan(input.scanCwd ?? input.cwd), (snapshot) => [
            { ...provider, workspaceSnapshots: [{ ...snapshot, cwd: input.cwd }] },
          ]),
      }),
      Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
        listInstances: Effect.succeed([]),
        getInstance: () => Effect.succeed({ instanceId, snapshotForCwd: scan } as never),
      }),
      Layer.effect(ProjectService.ProjectService, ProjectService.make).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(WorkspaceThreadRecords)({
              readShellSnapshot: (options) =>
                Effect.succeed(
                  Effect.succeed({
                    schemaVersion: 1,
                    snapshotSequence: 0,
                    threads: [thread].filter(
                      (candidate) =>
                        options?.worktreePath === undefined ||
                        candidate.worktreePath === options.worktreePath,
                    ),
                    archivedThreads: [],
                  } as never),
                ),
            }),
            Layer.mock(ProjectStore.ProjectStoreV2)({
              get: () => Effect.succeedSome(project as never),
            }),
            Layer.mock(ProjectEnrichment.ProjectEnrichmentService)({}),
            Layer.mock(WorkspacePaths.WorkspacePaths)({}),
            Layer.mock(ProjectCommandPersistence)({}),
            IdAllocator.layer,
          ),
        ),
      ),
      Layer.mock(ExternalLauncher.ExternalLauncher)({}),
      Layer.mock(RemoteOpenTargets.RemoteOpenTargets)({}),
      Layer.mock(DirectEndpoints.DirectEndpoints)({}),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        scratchRoot: Effect.succeedNone,
        namedProjectsRoot: process.cwd(),
      }),
      Layer.mock(ServerEnvironment.ServerEnvironment)({}),
      Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
    );
    const server = yield* RpcServer.makeNoSerialization(
      RpcGroup.make(WsServerRefreshProvidersRpc),
      {
        ...WS_RPC_SERVER_OPTIONS,
        onFromServer: (response) =>
          response._tag === "Exit" && response.exit._tag === "Success"
            ? Queue.offer(responses, response.exit.value)
            : response._tag === "Exit"
              ? Queue.offer(responses, response.exit)
              : Effect.void,
      },
    ).pipe(
      Effect.provide(
        layerWsRpc(
          {
            sessionId: AuthSessionId.make("worktree-skills-test"),
            subject: "worktree-skills-test",
            method: "browser-session-cookie",
            scopes: [],
          },
          yield* ServerBrowser.ServerBrowser,
          () => Effect.void,
          { secretReferences: true },
        ).pipe(Layer.provide(services)),
      ),
    );

    yield* server.write(0, {
      _tag: "Request",
      id: RpcMessage.RequestId("refresh"),
      tag: WS_METHODS.serverRefreshProviders,
      payload: { instanceId, cwd: worktreePath, workspaceSnapshotsOnDemand: true },
      headers: Headers.empty,
    });
    const refreshed = (yield* Queue.take(responses)) as {
      readonly providers: ReadonlyArray<ServerProvider>;
    };
    const snapshot = refreshed.providers[0]?.workspaceSnapshots?.find(
      (candidate) => candidate.cwd === worktreePath,
    );
    assert.deepEqual(
      snapshot?.skills?.map((skill) => skill.name),
      ["finalize"],
      "the thread's removed worktree should list the project's skills",
    );
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.fresh(layerConfigSources),
        Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
        Layer.mock(ServerBrowser.ServerBrowser)({}),
      ),
    ),
  ),
);

it.effect("a git action that fails partway still refreshes the repository status", () =>
  Effect.gen(function* () {
    const failure = new GitManagerError({ operation: "test", cwd: "/repo", detail: "push failed" });
    const refreshFailure = new GitManagerError({
      operation: "refresh",
      cwd: "/repo",
      detail: "refresh failed",
    });
    const refreshed = yield* Deferred.make<string>();
    const exits = yield* Queue.unbounded<Exit.Exit<unknown, unknown>>();
    const services = Layer.mergeAll(
      layerUnusedConfigRpcServices,
      Layer.mock(GitWorkflowService.GitWorkflowService)({
        runStackedAction: () => Effect.fail(failure),
      }),
      Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
        refreshStatus: (cwd) =>
          Deferred.succeed(refreshed, cwd).pipe(Effect.andThen(Effect.fail(refreshFailure))),
      }),
      Layer.mock(ExternalLauncher.ExternalLauncher)({}),
      Layer.mock(ProviderRegistry.ProviderRegistry)({}),
      Layer.mock(RemoteOpenTargets.RemoteOpenTargets)({}),
      Layer.mock(DirectEndpoints.DirectEndpoints)({}),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
      Layer.mock(ServerEnvironment.ServerEnvironment)({}),
      Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
    );
    const server = yield* RpcServer.makeNoSerialization(WsRpcGroup, {
      ...WS_RPC_SERVER_OPTIONS,
      onFromServer: (response) =>
        response._tag === "Exit" ? Queue.offer(exits, response.exit) : Effect.void,
    }).pipe(
      Effect.provide(
        layerWsRpc(
          {
            sessionId: AuthSessionId.make("git-test"),
            subject: "git-test",
            method: "browser-session-cookie",
            scopes: [AuthSourceControlWriteScope],
          },
          yield* ServerBrowser.ServerBrowser,
          () => Effect.void,
          { secretReferences: true },
        ).pipe(
          Layer.provide(services),
          Layer.merge(PolicyEngine.rpc.layer([AuthSourceControlWriteScope])),
        ),
      ),
    );
    yield* server.write(0, {
      _tag: "Request",
      id: RpcMessage.RequestId("git"),
      tag: WS_METHODS.gitRunStackedAction,
      payload: { actionId: "action", cwd: "/repo", action: "commit_push" },
      headers: Headers.empty,
    });
    const exit = yield* Queue.take(exits);
    assert.deepEqual(Exit.isFailure(exit) ? Cause.squash(exit.cause) : exit, failure);
    assert.equal(yield* Deferred.await(refreshed), "/repo");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.fresh(layerConfigSources),
        Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
        Layer.mock(ServerBrowser.ServerBrowser)({}),
      ),
    ),
  ),
);

it.effect("a publish whose push fails still refreshes the new remote", () =>
  Effect.gen(function* () {
    const refreshes = yield* Queue.unbounded<string>();
    const exits = yield* Queue.unbounded<string>();
    const services = Layer.mergeAll(
      layerUnusedConfigRpcServices,
      Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({
        publishRepository: (input) =>
          Effect.fail(
            new SourceControlRepositoryError({
              provider: input.provider,
              operation: "publishRepository",
              detail: 'Created owner/repo and added it as remote "origin", but the push failed.',
            }),
          ),
      }),
      Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
        resolve: (cwd, options) =>
          Queue.offer(refreshes, `identity ${cwd} refresh=${options?.refresh === true}`).pipe(
            Effect.as(null),
          ),
      }),
      Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
        refreshStatus: (cwd) =>
          Queue.offer(refreshes, `status ${cwd}`).pipe(Effect.andThen(Effect.die("unused"))),
      }),
      Layer.mock(ExternalLauncher.ExternalLauncher)({}),
      Layer.mock(ProviderRegistry.ProviderRegistry)({}),
      Layer.mock(RemoteOpenTargets.RemoteOpenTargets)({}),
      Layer.mock(DirectEndpoints.DirectEndpoints)({}),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
      Layer.mock(ServerEnvironment.ServerEnvironment)({}),
      Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
    );
    const server = yield* RpcServer.makeNoSerialization(WsRpcGroup, {
      ...WS_RPC_SERVER_OPTIONS,
      onFromServer: (response) =>
        response._tag === "Exit" ? Queue.offer(exits, response.exit._tag) : Effect.void,
    }).pipe(
      Effect.provide(
        layerWsRpc(
          {
            sessionId: AuthSessionId.make("publish-test"),
            subject: "publish-test",
            method: "browser-session-cookie",
            scopes: [AuthSourceControlWriteScope],
          },
          yield* ServerBrowser.ServerBrowser,
          () => Effect.void,
          { secretReferences: true },
        ).pipe(
          Layer.provide(services),
          Layer.merge(PolicyEngine.rpc.layer([AuthSourceControlWriteScope])),
        ),
      ),
    );
    yield* server.write(0, {
      _tag: "Request",
      id: RpcMessage.RequestId("publish"),
      tag: WS_METHODS.sourceControlPublishRepository,
      payload: {
        cwd: "/repo",
        provider: "github",
        repository: "owner/repo",
        visibility: "private",
      },
      headers: Headers.empty,
    });
    assert.equal(yield* Queue.take(exits), "Failure");
    assert.deepEqual(
      [yield* Queue.take(refreshes), yield* Queue.take(refreshes)],
      ["identity /repo refresh=true", "status /repo"],
    );
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.fresh(layerConfigSources),
        Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
        Layer.mock(ServerBrowser.ServerBrowser)({}),
      ),
    ),
  ),
);

// Pruned history cannot be replayed: a cursor below the boundary must resync from a snapshot,
// or, for a shell client that loads it over HTTP, be told to without the server building one.
it.effect.each([
  { scope: "thread", httpSnapshotFallback: false },
  { scope: "shell", httpSnapshotFallback: false },
  { scope: "shell", httpSnapshotFallback: true },
] as const)(
  "$scope resume from a cursor below the pruned boundary (HTTP fallback: $httpSnapshotFallback)",
  ({ scope, httpSnapshotFallback }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-10-13T00:00:00.000Z";
      const threadId = ThreadId.make("thread:pruned");
      const insert = (version: number) => sql<{ sequence: number }>`
        INSERT INTO exodus_domain_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type,
          occurred_at, actor_kind, payload_json, metadata_json, application_event_version
        ) VALUES (
          ${`pruned:${version}`}, 'thread', ${threadId}, ${version}, 'provider-session.detached',
          ${now}, 'server', ${JSON.stringify({ providerSessionId: "session:pruned", detachedAt: now })},
          '{}', 2
        ) RETURNING sequence
      `;
      const [first] = yield* insert(0);
      const [second] = yield* insert(1);
      yield* insert(2);
      yield* sql`
        UPDATE exodus_event_progress SET pruned_through = ${second!.sequence} WHERE singleton = 1
      `;
      const subscription = Effect.gen(function* () {
        const items: ReadonlyArray<unknown> =
          scope === "thread"
            ? yield* Stream.runCollect(
                yield* subscribeExecutionThread({ threadId, afterSequence: first!.sequence }),
              )
            : yield* Stream.runCollect(
                yield* subscribeExecutionShell({
                  afterSequence: first!.sequence,
                  ...(httpSnapshotFallback ? { httpSnapshotFallback: true as const } : {}),
                }),
              );
        return items;
      });
      const exit = yield* subscription.pipe(
        Effect.provide(
          Layer.merge(replaySnapshotProbe(true), Layer.mock(EventSink.EventSinkV2)({})),
        ),
        Effect.provideService(ProjectStore.ProjectStoreV2, {
          listShells: () => Effect.succeed([]),
        } as unknown as ProjectStore.ProjectStoreV2["Service"]),
        Effect.provideService(
          ProjectService.ProjectService,
          {} as ProjectService.ProjectService["Service"],
        ),
        Effect.provideService(ProjectEnrichment.ProjectEnrichmentService, {
          subscribeChanges: PubSub.subscribe(yield* PubSub.unbounded()),
        } as ProjectEnrichment.ProjectEnrichmentService["Service"]),
        Effect.exit,
      );
      assert.deepEqual(
        Exit.isFailure(exit) ? Cause.squash(exit.cause) : Array.from(exit.value),
        httpSnapshotFallback ? [{ kind: "snapshot-required" }] : "snapshot",
      );
    }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

// A prune pass can delete replayed rows after the boundary check; the read must not be trusted.
it.effect.each(["thread", "shell"] as const)(
  "%s resume loads a snapshot when pruning advances during the replay read",
  (scope) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-10-13T00:00:00.000Z";
      const threadId = ThreadId.make("thread:prune-race");
      const insert = (version: number) => sql<{ sequence: number }>`
        INSERT INTO exodus_domain_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type,
          occurred_at, actor_kind, payload_json, metadata_json, application_event_version
        ) VALUES (
          ${`prune-race:${version}`}, 'thread', ${threadId}, ${version}, 'provider-session.detached',
          ${now}, 'server', ${JSON.stringify({ providerSessionId: "session:race", detachedAt: now })},
          '{}', 2
        ) RETURNING sequence
      `;
      const [first] = yield* insert(0);
      const [second] = yield* insert(1);
      yield* insert(2);

      const readStarted = yield* Deferred.make<void>();
      const releaseRead = yield* Deferred.make<void>();
      let gated = false;
      const gateReplayRead: Statement.Transformer = (statement) => {
        const [query] = statement.compile();
        // The paged replay read (readApplicationRows), not the stats or high-water queries.
        if (!gated && /^\s*SELECT\s+sequence,\s+event_id,/.test(query)) {
          gated = true;
          return Deferred.succeed(readStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseRead)),
            Effect.as(statement),
          );
        }
        return Effect.succeed(statement);
      };
      const subscription = Effect.gen(function* () {
        const stream =
          scope === "thread"
            ? yield* subscribeExecutionThread({ threadId, afterSequence: first!.sequence })
            : yield* subscribeExecutionShell({ afterSequence: first!.sequence });
        return stream;
      }).pipe(
        Effect.provideService(Statement.CurrentTransformer, gateReplayRead),
        Effect.provide(Layer.merge(replaySnapshotProbe(), Layer.mock(EventSink.EventSinkV2)({}))),
        Effect.provideService(ProjectStore.ProjectStoreV2, {
          listShells: () => Effect.succeed([]),
        } as unknown as ProjectStore.ProjectStoreV2["Service"]),
        Effect.provideService(
          ProjectService.ProjectService,
          {} as ProjectService.ProjectService["Service"],
        ),
        Effect.provideService(ProjectEnrichment.ProjectEnrichmentService, {
          subscribeChanges: PubSub.subscribe(yield* PubSub.unbounded()),
        } as ProjectEnrichment.ProjectEnrichmentService["Service"]),
        Effect.exit,
        Effect.forkChild,
      );
      const fiber = yield* subscription;
      yield* Deferred.await(readStarted);
      // A pass publishes its boundary, then deletes the rows it covers.
      yield* sql`
        UPDATE exodus_event_progress SET pruned_through = ${second!.sequence} WHERE singleton = 1
      `;
      yield* sql`DELETE FROM exodus_domain_events WHERE sequence = ${second!.sequence}`;
      yield* Deferred.succeed(releaseRead, undefined);
      const exit = yield* Fiber.join(fiber);
      assert.deepEqual(Exit.isFailure(exit) ? Cause.squash(exit.cause) : exit, "snapshot");
    }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

// A cursor at the high-water missed nothing, even below the boundary; resuming must not resend
// a snapshot. The shell cases are a client that just loaded the HTTP snapshot of a pruned
// database: it gets the marker, and the project identities only when it does not name them.
it.effect.each([
  { scope: "thread", knowsIdentities: false, isRepository: true, kinds: [] },
  {
    scope: "shell",
    knowsIdentities: false,
    isRepository: true,
    kinds: ["snapshot", "synchronized"],
  },
  { scope: "shell", knowsIdentities: true, isRepository: true, kinds: ["synchronized"] },
  // The client keeps a cached identity over an absent one, so "resolved to none" still goes out.
  {
    scope: "shell",
    knowsIdentities: true,
    isRepository: false,
    kinds: ["snapshot", "synchronized"],
  },
] as const)(
  "$scope resume at its own high-water below the pruned boundary skips the snapshot (knows identities: $knowsIdentities, repository: $isRepository)",
  ({ scope, knowsIdentities, isRepository, kinds }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-10-13T00:00:00.000Z";
      const threadId = ThreadId.make("thread:idle");
      const [last] = yield* sql<{ sequence: number }>`
        INSERT INTO exodus_domain_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type,
          occurred_at, actor_kind, payload_json, metadata_json, application_event_version
        ) VALUES (
          'idle:0', 'thread', ${threadId}, 0, 'provider-session.detached',
          ${now}, 'server', ${JSON.stringify({ providerSessionId: "session:idle", detachedAt: now })},
          '{}', 2
        ) RETURNING sequence
      `;
      yield* sql`
        UPDATE exodus_event_progress SET pruned_through = ${last!.sequence + 10} WHERE singleton = 1
      `;
      const identity = isRepository
        ? ({
            canonicalKey: "github.com/t3/idle",
            locator: {
              source: "git-remote",
              remoteName: "origin",
              remoteUrl: "git@github.com:t3/idle",
            },
          } as const)
        : null;
      const project = {
        id: ProjectId.make("project:idle"),
        title: "Idle",
        workspaceRoot: "/tmp/idle",
        defaultModelSelection: null,
        scripts: [],
        createdAt: now,
        updatedAt: now,
      } satisfies OrchestrationProjectShell;
      const subscription = Effect.gen(function* () {
        if (scope === "thread") {
          return yield* subscribeExecutionThread({
            threadId,
            afterSequence: last!.sequence,
          }).pipe(Effect.as([]));
        }
        const stream = yield* subscribeExecutionShell({
          afterSequence: last!.sequence,
          requestCompletionMarker: true,
          ...(knowsIdentities
            ? {
                knownProjectIdentities: projectIdentitiesDigest([
                  { ...project, repositoryIdentity: identity },
                ]),
              }
            : {}),
        });
        return yield* stream.pipe(
          Stream.takeUntil((item) => item.kind === "synchronized"),
          Stream.map((item) => item.kind),
          Stream.runCollect,
        );
      });
      const exit = yield* subscription.pipe(
        Effect.provide(
          Layer.merge(
            replaySnapshotProbe(),
            Layer.mock(EventSink.EventSinkV2)({
              stream: () => Stream.empty,
            }),
          ),
        ),
        Effect.provideService(ProjectStore.ProjectStoreV2, {
          listShells: () => Effect.succeed([project]),
        } as unknown as ProjectStore.ProjectStoreV2["Service"]),
        Effect.provideService(
          ProjectService.ProjectService,
          {} as ProjectService.ProjectService["Service"],
        ),
        Effect.provideService(ProjectEnrichment.ProjectEnrichmentService, {
          subscribeChanges: PubSub.subscribe(yield* PubSub.unbounded()),
          getAvailable: () =>
            Effect.succeed({
              repositoryIdentity: identity,
              faviconPath: null,
              repositoryIdentityResolved: true,
            }),
        } as unknown as ProjectEnrichment.ProjectEnrichmentService["Service"]),
        Effect.exit,
      );
      // A snapshot load dies with "snapshot", so success means the resume replayed nothing.
      assert.deepEqual(
        Exit.isFailure(exit) ? Cause.squash(exit.cause) : Array.from(exit.value),
        kinds,
      );
    }).pipe(Effect.scoped, Effect.provide(ReplayTestLayer)),
);

const workflowTags = [
  WS_METHODS.workflowsGet,
  WS_METHODS.workflowsAnswer,
  WS_METHODS.workflowsResume,
  WS_METHODS.workflowsCancel,
  WS_METHODS.workflowsStart,
] as const;
const workflowRpcs = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<
      keyof typeof PolicyEngine.rpc.REQUIRED_SCOPES,
      (typeof workflowTags)[number]
    > => !(workflowTags as ReadonlyArray<string>).includes(tag),
  ),
);
const workflowRun: WorkflowRun = {
  runId: "run-1",
  workflow: "release",
  version: 1,
  title: "Release 1.2",
  status: "paused",
  detail: "build failed: exit 1",
  result: null,
  pauses: 1,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:01:00.000Z",
  endedAt: null,
};
const workflowStep: WorkflowStep = {
  name: "build",
  kind: "step",
  status: "failed",
  attempts: 2,
  detail: "exit 1",
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
  startedAt: "2026-11-01T00:00:10.000Z",
  endedAt: "2026-11-01T00:01:00.000Z",
};

/** A client for the workflow RPCs whose session holds `scopes`; `calls` records what reached the service. */
const makeWorkflowClient = Effect.fn("test.makeWorkflowClient")(function* (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  calls: Array<unknown>,
) {
  const services = Layer.mergeAll(
    layerUnusedConfigRpcServices,
    Layer.mock(ExternalLauncher.ExternalLauncher)({}),
    Layer.mock(ProviderRegistry.ProviderRegistry)({}),
    Layer.mock(RemoteOpenTargets.RemoteOpenTargets)({}),
    Layer.mock(DirectEndpoints.DirectEndpoints)({}),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
    Layer.mock(ServerEnvironment.ServerEnvironment)({}),
    Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
    Layer.mock(Workflows.Workflows)({
      get: (runId) =>
        runId === workflowRun.runId
          ? Effect.succeed({ run: workflowRun, steps: [workflowStep], references: [] })
          : Effect.fail(new Workflows.WorkflowRunNotFoundError({ runId })),
      answer: (runId, name, value) =>
        Effect.sync(() => calls.push({ answer: [runId, name], value })),
      resume: (runId) => Effect.sync(() => calls.push({ resume: runId })),
      cancel: (runId, reason) => Effect.sync(() => calls.push({ cancel: runId, reason })),
      start: (workflow, input, options) =>
        Effect.gen(function* () {
          const human = yield* HumanWorkflowStart;
          calls.push({
            start: workflow,
            input,
            options,
            botId: human?.responsibleBotId,
            projectId: human?.projectId,
          });
          return { runId: "run-started" };
        }),
    }),
  );
  return yield* RpcTest.makeClient(workflowRpcs).pipe(
    Effect.provide(
      layerWsRpc(
        {
          sessionId: AuthSessionId.make("workflow-test"),
          subject: "workflow-test",
          method: "browser-session-cookie",
          scopes: [...scopes],
        },
        yield* ServerBrowser.ServerBrowser,
        () => Effect.void,
        { secretReferences: true },
      ).pipe(Layer.provide(services), Layer.merge(PolicyEngine.rpc.layer(scopes))),
    ),
  );
});
const layerWorkflowRpcTest = Layer.mergeAll(
  Layer.fresh(layerConfigSources),
  Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
  Layer.mock(ServerBrowser.ServerBrowser)({}),
);

it.effect("workflow RPCs read a run and pass an answer, a resume and a cancel to the service", () =>
  Effect.gen(function* () {
    const calls: Array<unknown> = [];
    const client = yield* makeWorkflowClient(
      [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      calls,
    );

    assert.deepEqual(yield* client[WS_METHODS.workflowsGet]({ runId: "run-1" }), {
      run: workflowRun,
      steps: [workflowStep],
      references: [],
    });
    const missing = yield* client[WS_METHODS.workflowsGet]({ runId: "gone" }).pipe(Effect.flip);
    assert.deepEqual(
      [missing._tag, missing.message],
      ["WorkflowRequestError", "Workflow run gone was not found."],
    );

    yield* client[WS_METHODS.workflowsAnswer]({
      runId: "run-1",
      name: "approve",
      choice: "yes",
      reason: "Looks good",
    });
    yield* client[WS_METHODS.workflowsAnswer]({ runId: "run-1", name: "approve", choice: "no" });
    yield* client[WS_METHODS.workflowsResume]({ runId: "run-1" });
    yield* client[WS_METHODS.workflowsCancel]({ runId: "run-1" });
    yield* client[WS_METHODS.workflowsCancel]({ runId: "run-1", reason: "Wrong branch" });
    assert.deepEqual(
      yield* client[WS_METHODS.workflowsStart]({
        workflow: "release",
        idempotencyKey: "release-1",
        responsibleBotId: BotId.make("bot:release"),
        projectId: ProjectId.make("project:release"),
      }),
      { runId: "run-started" },
    );

    assert.deepEqual(calls, [
      { answer: ["run-1", "approve"], value: { choice: "yes", reason: "Looks good" } },
      { answer: ["run-1", "approve"], value: { choice: "no" } },
      { resume: "run-1" },
      { cancel: "run-1", reason: undefined },
      { cancel: "run-1", reason: "Wrong branch" },
      {
        start: "release",
        input: {},
        options: { idempotencyKey: "release-1" },
        botId: "bot:release",
        projectId: "project:release",
      },
    ]);
  }).pipe(Effect.provide(layerWorkflowRpcTest), Effect.scoped),
);

it.effect("a session that can only read sees a workflow run but cannot steer it", () =>
  Effect.gen(function* () {
    const calls: Array<unknown> = [];
    const client = yield* makeWorkflowClient([AuthOrchestrationReadScope], calls);

    assert.equal((yield* client[WS_METHODS.workflowsGet]({ runId: "run-1" })).run.runId, "run-1");
    const refused = yield* Effect.all([
      client[WS_METHODS.workflowsAnswer]({ runId: "run-1", name: "approve", choice: "yes" }).pipe(
        Effect.flip,
      ),
      client[WS_METHODS.workflowsResume]({ runId: "run-1" }).pipe(Effect.flip),
      client[WS_METHODS.workflowsCancel]({ runId: "run-1" }).pipe(Effect.flip),
      client[WS_METHODS.workflowsStart]({
        workflow: "release",
        idempotencyKey: "release-1",
        responsibleBotId: null,
        projectId: null,
      }).pipe(Effect.flip),
    ]);
    assert.deepEqual(
      refused.map((error) => error._tag),
      Array.from({ length: 4 }, () => "EnvironmentAuthorizationError"),
    );
    assert.deepEqual(calls, []);
  }).pipe(Effect.provide(layerWorkflowRpcTest), Effect.scoped),
);

it.live("Ws.layer routes PR and Git history RPCs after cancellation", () =>
  Effect.gen(function* () {
    const events: Array<unknown> = [];
    const refreshesClosed = yield* Deferred.make<void>();
    const projectId = ProjectId.make("pr-ws-project");
    const threadId = ThreadId.make("pr-ws-linked-thread");
    const now = "2026-11-01T00:00:00.000Z";
    const key = { host: "github.com", number: 42, repository: "acme/web" };
    const ref = { projectId, ...key };
    const services = Layer.mergeAll(
      layerUnusedConfigRpcServices,
      Layer.mock(ServerBrowser.ServerBrowser)({
        profileReporter: Effect.succeed(() => Effect.void),
      }),
      Layer.mock(EnvironmentAuth.EnvironmentAuth)({
        authenticateWebSocketUpgrade: () =>
          Effect.succeed({
            sessionId: AuthSessionId.make("pr-ws-session"),
            subject: "pr-ws-session",
            method: "browser-session-cookie",
            scopes: [
              AuthOrchestrationReadScope,
              AuthSourceControlWriteScope,
              AuthFilesystemReadScope,
            ],
          }),
      }),
      Layer.mock(SessionStore.SessionStore)({
        cookieName: "pr-ws-test",
        legacyCookieName: undefined,
        markConnected: () => Effect.void,
        markDisconnected: () => Effect.void,
        awaitInvalidation: () => Effect.never,
      }),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: process.cwd(),
      }),
      Layer.mock(ProviderRegistry.ProviderRegistry)({}),
      Layer.mock(ExternalLauncher.ExternalLauncher)({}),
      Layer.mock(RemoteOpenTargets.RemoteOpenTargets)({}),
      Layer.mock(DirectEndpoints.DirectEndpoints)({}),
      Layer.mock(ServerEnvironment.ServerEnvironment)({}),
      Layer.mock(VcsProcess.VcsProcess)({
        run: (input) =>
          Effect.fail(
            new VcsProcessSpawnError({
              operation: input.operation,
              command: input.command,
              cwd: input.cwd,
              cause: "No VCS commands in PR WS fixture",
            }),
          ),
      }),
      Layer.mock(ProjectService.ProjectService)({
        getShell: () => Effect.succeedNone,
      }),
      Layer.mock(ReviewService.ReviewService)({
        getBranchCommits: (input) =>
          Effect.sync(() => {
            events.push(["history", input]);
            return {
              commits: [
                {
                  sha: "tip",
                  parents: ["main", "docs"],
                  authorName: "Lin",
                  isHead: false,
                  subject: "Merge docs",
                  committedAt: now,
                },
              ],
              truncated: false,
            };
          }),
      }),
      Layer.mock(PullRequestSyncReactor.PullRequestSyncReactor)({
        requestSync: (syncKey) => Effect.sync(() => void events.push(["sync", syncKey])),
      }),
      Layer.mock(PullRequestMutationCoordinator.PullRequestMutationSync)({
        requestSync: (syncKey) => Effect.sync(() => void events.push(["sync", syncKey])),
      }),
      Layer.mock(PullRequestReviewGuideService.PullRequestReviewGuideService)({
        get: (input) =>
          Effect.sync(() => {
            events.push(["reviewGuide", input.number]);
            return { guide: null, run: null, currentHeadSha: null };
          }),
      }),
      Layer.mock(PullRequestService.PullRequestService)({
        subscribeRefreshes: Stream.concat(Stream.make(1), Stream.never).pipe(
          Stream.ensuring(Deferred.succeed(refreshesClosed, undefined)),
        ),
        withRoutingCredential: (input, effect) =>
          Effect.flatMap(SourceControlRateLimit.Interactive, (interactive) => {
            events.push(["viewer", input.number, interactive]);
            return effect;
          }),
        activity: (input) =>
          Effect.flatMap(SourceControlRateLimit.Interactive, (interactive) => {
            events.push(["activity", input.number, interactive]);
            return Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            });
          }),
        invalidate: (input, options) =>
          Effect.sync(
            () =>
              void events.push([
                "invalidate",
                input.reference?.number ?? null,
                options?.notifyReaders ?? false,
              ]),
          ),
      }),
      ProviderInstallationGate.layer,
      FetchHttpClient.layer,
    );
    const context = yield* Layer.build(
      HttpRouter.serve(Ws.layer, { disableListenLog: true }).pipe(
        Layer.provideMerge(
          NodeHttpServer.layer(NodeHttp.createServer, {
            host: "127.0.0.1",
            port: 0,
          }),
        ),
        Layer.provide(services),
        Layer.provideMerge(layerConfigSources),
      ),
    );
    const sql = Context.get(context, SqlClient.SqlClient);
    yield* sql`
      INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
        ${threadId}, json_set(${JSON.stringify({ pullRequests: [{ ...key, source: "manual", url: "https://github.com/acme/web/pull/42" }] })},
          '$.id', ${threadId},
          '$.projectId', ${projectId},
          '$.title', 'PR WS Linked',
          '$.runtimeMode', 'full-access',
          '$.interactionMode', 'default',
          '$.createdAt', ${now},
          '$.updatedAt', ${now}
        )
      )
    `;
    const server = Context.get(context, HttpServer.HttpServer);
    const origin = HttpServer.formatAddress(server.address).replace(/^http/, "ws");
    const clientProtocol = yield* Layer.build(
      RpcClient.layerProtocolSocket().pipe(
        Layer.provide(
          Socket.layerWebSocket(
            `${origin}/ws?${ORCHESTRATION_PROTOCOL_QUERY_PARAM}=${ORCHESTRATION_PROTOCOL_VERSION}&${SCHEMA_FINGERPRINT_QUERY_PARAM}=${encodeURIComponent(ORCHESTRATION_SCHEMA_FINGERPRINT)}`,
            { openTimeout: "5 seconds" },
          ).pipe(Layer.provide(NodeWS.layerWebSocketConstructor)),
        ),
        Layer.provide(RpcSerialization.layerJson),
      ),
    );
    const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provide(clientProtocol));

    const revisions = yield* client[WS_METHODS.pullRequestsSubscribeRefreshes]({}).pipe(
      Stream.take(1),
      Stream.runCollect,
      Effect.timeout("5 seconds"),
    );
    assert.deepEqual(Array.from(revisions), [1]);
    yield* Deferred.await(refreshesClosed).pipe(Effect.timeout("5 seconds"));
    const probe = yield* client[WS_METHODS.serverProbe]({});
    assert.isString(probe.serverTime);

    const activity = yield* client[WS_METHODS.pullRequestsActivity](ref);
    assert.equal(activity.commentCount, 0);
    const guide = yield* client[WS_METHODS.pullRequestsReviewGuide](ref);
    assert.equal(guide.guide, null);
    const linked = yield* client[WS_METHODS.pullRequestsLinkedThreads](ref);
    assert.equal(linked.threads.length, 1);
    assert.equal(linked.threads[0]?.id, threadId);
    yield* client[WS_METHODS.pullRequestsInvalidate]({ reference: ref });
    const historyRequest = {
      cwd: "/repo",
      history: { scope: "remote", branch: "origin/docs" },
    } as const;
    const history = yield* client[WS_METHODS.reviewGetBranchCommits](historyRequest);
    assert.deepStrictEqual(history.commits[0]?.parents, ["main", "docs"]);
    assert.strictEqual(history.commits[0]?.isHead, false);
    assert.deepStrictEqual(events.pop(), ["history", historyRequest]);

    assert.deepEqual(events, [
      ["viewer", 42, false],
      ["activity", 42, true],
      ["viewer", 42, false],
      ["reviewGuide", 42],
      ["invalidate", 42, true],
      ["sync", key],
    ]);
  }).pipe(Effect.scoped),
);

const pairedSocket = Effect.fn("PairedSocket.open")(function* (origin: string, token: string) {
  const socket = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new NodeWS.WebSocket(
          `${origin}/ws?${ORCHESTRATION_PROTOCOL_QUERY_PARAM}=${ORCHESTRATION_PROTOCOL_VERSION}&${SCHEMA_FINGERPRINT_QUERY_PARAM}=${encodeURIComponent(ORCHESTRATION_SCHEMA_FINGERPRINT)}`,
          { origin: "exodus://app", headers: { authorization: `Bearer ${token}` } },
        ),
    ),
    (s) => Effect.sync(() => s.terminate()),
  );
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  const opened = yield* Effect.promise(
    () =>
      new Promise<boolean>((resolve, reject) => {
        socket.once("open", () => resolve(true));
        socket.once("error", (error) => {
          if (/Unexpected server response: (401|403)/.test(error.message)) resolve(false);
          else reject(error);
        });
      }),
  );
  const request = (tag: string, payload: unknown) =>
    Effect.promise(
      () =>
        new Promise<string>((resolve, reject) => {
          let frames = "";
          const receive = (message: { toString(): string }) => {
            const frame = message.toString();
            frames += frame;
            if (frame.includes('"_tag":"Exit"')) {
              reject(new Error(frame));
              return;
            }
            socket.send('{"_tag":"Ack","requestId":"1"}');
            if (frame.includes('"last":true')) {
              socket.off("message", receive);
              resolve(frames);
            }
          };
          socket.on("message", receive);
          socket.once("error", reject);
          socket.send(JSON.stringify({ _tag: "Request", id: "1", tag, payload, headers: [] }));
        }),
    );
  return { opened, closed, request };
});

const startPairedHost = Effect.fn("PairedSocket.host")(function* (baseDir: string) {
  const storage = Layer.mergeAll(
    SqlitePersistence.layerConfig.pipe(Layer.provide(layerSqliteMigrator)),
    ServerSecretStore.layer,
    ServerEnvironment.layerIdentity,
  ).pipe(
    Layer.provideMerge(ServerConfigModule.layerTest(process.cwd(), baseDir)),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const live = Layer.mergeAll(
    EnvironmentAuth.layer,
    OrchestrationEventStore.layer,
    Keybindings.layer,
    AssetSigner.layer,
    WorkspacePreviewRevisions.layer,
    ServerSettings.layer,
  ).pipe(Layer.provideMerge(storage));
  const services = Layer.merge(socketTestServices, live);
  const context = yield* Layer.build(
    HttpRouter.serve(Ws.layer, { disableListenLog: true }).pipe(
      Layer.provideMerge(
        NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port: 0 }),
      ),
      Layer.provideMerge(services),
    ),
  );
  const origin = HttpServer.formatAddress(
    Context.get(context, HttpServer.HttpServer).address,
  ).replace(/^http/, "ws");
  return {
    origin,
    auth: Context.get(context, EnvironmentAuth.EnvironmentAuth),
    sql: Context.get(context, SqlClient.SqlClient),
  };
});

it.live(
  "two paired clients share Main and revocation closes a live projection and survives restart",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "paired-host-" });
      const path = yield* Path.Path;
      const baseDir = path.join(homeDir, "host");
      const archivePath = path.join(homeDir, "snapshot.exodus-backup.tar.gz");
      const backup = {
        homeDir,
        buildMigrationHead: BUILD_MIGRATION_HEAD,
        passphrase: "synthetic credential package",
      };
      const botId = BotId.make("paired-author");
      const main = ConversationId.make("paired-main");
      const first = yield* Effect.scoped(
        Effect.gen(function* () {
          const { origin, auth, sql } = yield* startPairedHost(baseDir);
          yield* insertBot(botId).pipe(Effect.provideService(SqlClient.SqlClient, sql));
          yield* insertConversation(main, "main", botId, null).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          );
          const owner = yield* auth.issueSession({ label: "host" });
          const grant = yield* auth.issuePairingCredential({
            label: "reader",
            scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
          });
          const exchange = auth.exchangeBootstrapCredentialForAccessToken(
            grant.credential,
            undefined,
            { deviceType: "desktop" },
          );
          const reader = yield* exchange;
          yield* Effect.flip(exchange);
          const a = yield* pairedSocket(origin, owner.token);
          const b = yield* pairedSocket(origin, reader.access_token);
          assert.isTrue(a.opened && b.opened);
          for (const client of [a, b]) {
            const frame = yield* client.request(EXODUS_WS_METHODS.subscribeProjection, {
              after: null,
            });
            assert.include(frame, botId);
            assert.include(frame, main);
          }
          const sessions = yield* auth.listClientSessions(owner.sessionId);
          const other = sessions.find((s) => !s.current);
          assert.isTrue(other?.connected);
          assert.deepEqual(other?.permissions, [
            AuthOrchestrationReadScope,
            AuthOrchestrationOperateScope,
          ]);
          const pending = yield* auth.issuePairingCredential({ label: "pending" });
          yield* createBackup({
            ...backup,
            baseDir,
            outputPath: archivePath,
            includeSecrets: true,
            purpose: "export",
          });
          yield* auth.revokeSession(other!.sessionId);
          yield* Effect.promise(() => b.closed).pipe(Effect.timeout("5 seconds"));
          assert.isFalse((yield* pairedSocket(origin, reader.access_token)).opened);
          return { host: owner.token, reader: reader.access_token, pending: pending.credential };
        }),
      );
      const restarted = yield* startPairedHost(baseDir);
      assert.isFalse((yield* pairedSocket(restarted.origin, first.reader)).opened);
      const active = yield* pairedSocket(restarted.origin, first.host);
      assert.isTrue(active.opened);
      assert.include(
        yield* active.request(EXODUS_WS_METHODS.subscribeProjection, { after: null }),
        main,
      );
      const destination = path.join(homeDir, "restored");
      yield* restoreBackup({ ...backup, archivePath, baseDir: destination }).pipe(
        Effect.provide(layerDatabaseOwnershipLock),
      );
      const restored = yield* startPairedHost(destination);
      for (const token of [first.reader, first.host])
        assert.isFalse((yield* pairedSocket(restored.origin, token)).opened);
      yield* Effect.flip(
        restored.auth.exchangeBootstrapCredentialForAccessToken(first.pending, undefined, {
          deviceType: "desktop",
        }),
      );
      const fresh = yield* restored.auth.issueSession({ label: "restored" });
      const reconnected = yield* pairedSocket(restored.origin, fresh.token);
      assert.isTrue(reconnected.opened);
      assert.include(
        yield* reconnected.request(EXODUS_WS_METHODS.subscribeProjection, { after: null }),
        main,
      );
    }).pipe(Effect.timeout("20 seconds"), Effect.scoped, Effect.provide(NodeServices.layer)),
);
