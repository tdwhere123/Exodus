import { EventSinkV2 } from "../../../src/execution/engine/commit/EventSink.ts";
import { WorkspaceTextGeneration } from "../../../src/workspace/source-control/forge/workspaceTextGeneration.ts";
import { TextGeneration } from "../../../src/execution/provider/text-generation/TextGeneration.ts";
// @effect-diagnostics globalFetchInEffect:off nodeBuiltinImport:off - verify real boundary isolation with pinned Pi and workspace search index.
import * as NodeFS from "node:fs";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import {
  CheckpointScopeId,
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  type ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import type { PullRequestRef } from "@exodus/contracts/workspace";
import { ExecutionSnapshot, ExecutionSnapshotId } from "@exodus/contracts/execution";
import * as FeatureFlags from "@exodus/shared/FeatureFlags";
import * as SecretResolver from "@exodus/secret-provider-core/server/SecretResolver";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpRouter } from "effect/http";
import * as Layer from "effect/Layer";
import * as LayerMap from "effect/LayerMap";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as DocumentText from "../../../src/content/attachment/DocumentText.ts";
import * as ServerSecretStore from "../../../src/access/secrets/ServerSecretStore.ts";
import * as BackgroundPolicy from "../../../src/host/perception/BackgroundPolicy.ts";
import * as CheckpointStore from "../../../src/workspace/source-control/git/checkpoint/CheckpointStore.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as Device from "../../../src/workspace/device/service/DeviceService.ts";
import * as ServerEnvironment from "../../../src/host/connection/endpoints/ServerEnvironment.ts";
import * as GitManager from "../../../src/workspace/source-control/git/workflows/GitManager.ts";
import * as GitWorkflowService from "../../../src/workspace/source-control/git/workflows/GitWorkflowService.ts";
import * as ServerActivation from "../../../src/platform/lifecycle/serverActivation.ts";
import * as McpHttpServer from "../../../src/transport/mcp/server/McpHttpServer.ts";
import * as McpSessionRegistry from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import * as CheckpointCapture from "../../../src/execution/engine/checkpoints/CheckpointCaptureService.ts";
import * as GitTurnCheckpointService from "../../../src/workspace/source-control/git/GitTurnCheckpointService.ts";
import * as Orchestrator from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as EffectWorker from "../../../src/execution/engine/effects/EffectWorker.ts";
import * as RunFinalizationService from "../../../src/execution/engine/execution/RunFinalizationService.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import { NON_REPOSITORY_LOCAL_STATUS } from "../../../src/workspace/project/store/WorkspaceRuntimePolicy.ts";
import * as RuntimePolicy from "../../../src/execution/engine/projects/RuntimePolicy.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as PullRequestSyncReactor from "../../../src/execution/engine/reactions/PullRequestSyncReactor.ts";
import * as RuntimeLayer from "../../../src/composition/runtime/runtimeLayer.ts";
import { layerWorkspaceThreadRecords } from "../../../src/composition/runtime/runtimePorts.ts";
import { layerReaderDatabase } from "../sqlite/SqliteRouting.ts";
import * as Preview from "../../../src/workspace/preview/session/Manager.ts";
import * as ManagedProjectFolders from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../../../src/workspace/project/clone/ProjectCloneTracker.ts";
import * as ProjectEnrichment from "../../../src/workspace/project/store/ProjectEnrichmentService.ts";
import * as ProjectService from "../../../src/workspace/project/store/ProjectService.ts";
import * as WorktreeSetupTracker from "../../../src/workspace/project/worktrees/WorktreeSetupTracker.ts";
import * as ModelManifest from "../../../src/execution/provider/catalog/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as PullRequestService from "../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import * as DesktopTelemetryReceiver from "../../../src/host/perception/telemetry/DesktopTelemetryReceiver.ts";
import * as NativeTelemetryClient from "../../../src/host/perception/telemetry/NativeTelemetryClient.ts";
import * as ResourceAttribution from "../../../src/host/perception/telemetry/ResourceAttribution.ts";
import * as ResourceTelemetry from "../../../src/host/perception/telemetry/ResourceTelemetry.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import * as SourceControlBuiltInDrivers from "../../../src/composition/drivers/sourceControlBuiltInDrivers.ts";
import * as SourceControlProviderRegistry from "../../../src/workspace/source-control/forge/SourceControlProviderRegistry.ts";
import * as Terminals from "../../../src/workspace/terminal/Manager.ts";
import * as GitVcsDriver from "../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import * as VcsAutomaticFetchInterval from "../../../src/workspace/source-control/git/status/VcsAutomaticFetchInterval.ts";
import * as VcsDriverRegistry from "../../../src/workspace/source-control/git/driver/VcsDriverRegistry.ts";
import * as VcsProcess from "../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import * as VcsProjectConfig from "../../../src/workspace/source-control/git/driver/VcsProjectConfig.ts";
import * as VcsStatusBroadcaster from "../../../src/workspace/source-control/git/status/VcsStatusBroadcaster.ts";
import * as WorkflowForge from "../../../src/workflow/observation/WorkflowForge.ts";
import * as TaskFolders from "../../../src/workspace/files/fs/TaskFolders.ts";
import * as TaskFolderStore from "../../../src/workspace/files/fs/TaskFolderStore.ts";
import * as WorkspaceEntries from "../../../src/workspace/files/fs/WorkspaceEntries.ts";
import * as WorkspaceFolders from "../../../src/workspace/files/fs/WorkspaceFolders.ts";
import * as WorkspacePaths from "../../../src/workspace/files/fs/WorkspacePaths.ts";
import * as WorkspaceSearchIndex from "../../../src/workspace/files/fs/WorkspaceSearchIndex.ts";
import {
  grantProject,
  mainCaller,
  seedMainBot,
  threadId,
} from "../../access/session/Authorization.testkit.ts";
import * as ExecutionPermitHttp from "../../../src/transport/http/auth/ExecutionPermitHttp.ts";
import { executionDispatchSelection } from "../../../src/execution/binding/executionStart.ts";
import {
  DispatchExecutionSnapshot,
  freezeExecutionSnapshot,
  readExecutionSnapshot,
} from "../../../src/execution/binding/executionSnapshots.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";

const decodeSnapshot = Schema.decodeSync(
  ExecutionSnapshot.mapFields(({ personaVersionRefs: _refs, ...fields }) => fields),
);

requirePinnedPiExecutable(NodeFS.existsSync);

afterEach(() => {
  vi.restoreAllMocks();
});

const wrapTrackedServices = Effect.fn("ProjectlessDeAde.makeInstrumentedRuntime")(function* (
  pi: Effect.Success<ReturnType<typeof makePiTestHarness>>,
) {
  const vcsExecuteCalls = yield* Ref.make<Array<string>>([]);
  const vcsRemoteCalls = yield* Ref.make<Array<string>>([]);
  const vcsDetectCalls = yield* Ref.make<Array<string>>([]);
  const broadcastProbes = yield* Ref.make<Array<string>>([]);
  const prRefreshAfterTurnCalls = yield* Ref.make<Array<ProjectId>>([]);
  const prSummaryCalls = yield* Ref.make<Array<string>>([]);
  const prStackCalls = yield* Ref.make<Array<string>>([]);
  const enrichmentCalls = yield* Ref.make<Array<string>>([]);
  const enrichmentRefreshed = yield* Deferred.make<string>();
  const telemetrySampleCalls = yield* Ref.make(0);
  const searchIndexCreates = yield* Ref.make(0);

  const layerSpyProjectEnrichment = Layer.mock(ProjectEnrichment.ProjectEnrichmentService)({
    getAvailable: () =>
      Effect.succeed({
        repositoryIdentity: null,
        repositoryIdentityResolved: false,
        faviconPath: null,
      }),
    readRepositoryIdentity: (root) =>
      Ref.update(enrichmentCalls, (all) => [...all, `read:${root}`]).pipe(Effect.as(null)),
    refreshRepositoryIdentity: (root) =>
      Ref.update(enrichmentCalls, (all) => [...all, `refresh:${root}`]).pipe(
        Effect.andThen(Deferred.succeed(enrichmentRefreshed, root).pipe(Effect.ignore)),
        Effect.as(null),
      ),
    invalidate: () => Effect.void,
  });

  const layerBaseInfra = Layer.mergeAll(
    ModelManifest.layerTest,
    ServerSettings.layerTest({
      providerInstances: { [pi.instanceId]: { driver: "pi", enabled: true } },
    }),
    ServerConfig.layerTest(process.cwd(), { prefix: "exodus-projectless-deade-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
    FeatureFlags.layer,
    Layer.mock(BackgroundPolicy.BackgroundPolicy)({
      shouldRunScopeWork: () => Effect.succeed(true),
      shouldRunOpportunisticWork: Effect.succeed(true),
    }),
    Layer.succeed(ServerActivation.ServerActivation, Effect.void),
    Layer.mock(Device.DeviceService)({ controlSnapshot: () => ({ devices: [] }) }),
    Layer.mock(DocumentText.DocumentText)({}),
    Layer.mock(Preview.PreviewManager)({}),
    Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
    Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
    Layer.mock(SecretResolver.SecretResolver)({}),
    Layer.mock(ServerEnvironment.ServerEnvironment)({
      getEnvironmentId: Effect.succeed(EnvironmentId.make("projectless-deade-test")),
    }),
    Layer.mock(Terminals.TerminalManager)({}),
    Layer.succeed(WorkflowForge.WorkflowForge, WorkflowForge.unavailable),
    layerSpyProjectEnrichment,
    Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
      getInstance: (id: ProviderInstanceId) =>
        Effect.succeed(id === pi.instanceId ? pi.instance : undefined),
      listInstances: Effect.succeed([pi.instance]),
      listUnavailable: Effect.succeed([]),
      streamChanges: Stream.empty,
      subscribeChanges: Effect.never,
    }),
  ).pipe(Layer.provideMerge(Layer.merge(NodeCrypto.layer, layerReaderDatabase)));

  const layerPersistenceAndPaths = Layer.mergeAll(
    ProjectStore.layer,
    ProjectionStore.layer,
    ServerSecretStore.layer,
    WorkspacePaths.layer,
    TaskFolderStore.layer,
    VcsProcess.layer,
    RuntimeLayer.layerEventSink,
  ).pipe(Layer.provideMerge(layerBaseInfra));

  const layerSpyGitVcsDriver = Layer.effect(
    GitVcsDriver.GitVcsDriver,
    Effect.gen(function* () {
      const base = yield* GitVcsDriver.GitVcsDriver;
      return {
        ...base,
        execute: (input) =>
          Ref.update(vcsExecuteCalls, (all) => [...all, `${input.operation}:${input.cwd}`]).pipe(
            Effect.andThen(base.execute(input)),
          ),
        statusDetailsRemote: (cwd, options) =>
          Ref.update(vcsRemoteCalls, (all) => [
            ...all,
            `${cwd}:${options?.refreshUpstream ?? true}`,
          ]).pipe(Effect.andThen(base.statusDetailsRemote(cwd, options))),
        readLocalStatusRefSnapshot: (cwd) =>
          Ref.update(vcsExecuteCalls, (all) => [...all, `readLocalStatusRefSnapshot:${cwd}`]).pipe(
            Effect.andThen(base.readLocalStatusRefSnapshot(cwd)),
          ),
        readRefSnapshot: (cwd, refs) =>
          Ref.update(vcsExecuteCalls, (all) => [...all, `readRefSnapshot:${cwd}`]).pipe(
            Effect.andThen(base.readRefSnapshot(cwd, refs)),
          ),
      };
    }),
  ).pipe(
    Layer.provide(
      GitVcsDriver.layer.pipe(
        Layer.provide(VcsProcess.layer),
        Layer.provide(VcsAutomaticFetchInterval.layer),
      ),
    ),
  );

  const layerSpyVcsDriverRegistry = Layer.effect(
    VcsDriverRegistry.VcsDriverRegistry,
    Effect.gen(function* () {
      const base = yield* VcsDriverRegistry.VcsDriverRegistry;
      return VcsDriverRegistry.VcsDriverRegistry.of({
        ...base,
        detect: (input) =>
          (input.requestedKind === undefined
            ? Ref.update(vcsDetectCalls, (all) => [...all, input.cwd])
            : Effect.void
          ).pipe(Effect.andThen(base.detect(input))),
      });
    }),
  ).pipe(
    Layer.provide(
      VcsDriverRegistry.layer.pipe(
        Layer.provide(VcsProjectConfig.layer),
        Layer.provide(layerSpyGitVcsDriver),
      ),
    ),
  );

  const layerSourceControl = SourceControlProviderRegistry.layer.pipe(
    Layer.provideMerge(SourceControlBuiltInDrivers.layer),
    Layer.provideMerge(layerSpyGitVcsDriver),
    Layer.provideMerge(layerSpyVcsDriverRegistry),
    Layer.provideMerge(SourceControlRateLimit.layer),
  );

  const layerSpyPullRequestService = Layer.succeed(
    PullRequestService.PullRequestService,
    PullRequestService.PullRequestService.of({
      withSharedProjectReads: <A, E, R>(effect: Effect.Effect<A, E, R>) => effect,
      batchesReads: () => Effect.succeed(true),
      servesProject: () => Effect.succeed(false),
      subscribeStateChanges: Effect.succeed(Stream.empty),
      invalidate: () => Effect.void,
      summary: (input: PullRequestRef) =>
        Ref.update(prSummaryCalls, (all) => [...all, `${input.projectId}:${input.number}`]).pipe(
          Effect.andThen(
            Effect.die(`Unexpected PullRequestService.summary for ${input.projectId}`),
          ),
        ),
      stack: (input: PullRequestRef) =>
        Ref.update(prStackCalls, (all) => [...all, `${input.projectId}:${input.number}`]).pipe(
          Effect.andThen(Effect.succeed(null)),
        ),
      refreshAfterTurn: (projectId: ProjectId) =>
        Ref.update(prRefreshAfterTurnCalls, (all) => [...all, projectId]),
    } as unknown as PullRequestService.PullRequestService["Service"]),
  );

  const layerSpySearchIndexMap = Layer.effect(
    WorkspaceSearchIndex.WorkspaceSearchIndexMap,
    LayerMap.make(
      (key: string) => {
        const sep = key.indexOf("\n");
        return Layer.effect(
          WorkspaceSearchIndex.WorkspaceSearchIndex,
          Ref.update(searchIndexCreates, (count) => count + 1).pipe(
            Effect.andThen(
              WorkspaceSearchIndex.make(
                key.slice(sep + 1),
                key.slice(0, sep) as WorkspaceSearchIndex.WorkspaceSearchIndexVariant,
              ),
            ),
          ),
        );
      },
      { idleTimeToLive: WorkspaceSearchIndex.WORKSPACE_INDEX_IDLE_TTL },
    ),
  );

  const layerVcsCore = Layer.mergeAll(
    layerSpyGitVcsDriver,
    layerSpyVcsDriverRegistry,
    layerSourceControl,
    layerSpyPullRequestService,
    Layer.effect(WorkspaceEntries.WorkspaceEntries, WorkspaceEntries.make).pipe(
      Layer.provide(layerSpySearchIndexMap),
      Layer.provide(layerSpyVcsDriverRegistry),
    ),
    CheckpointStore.layer.pipe(Layer.provide(layerSpyVcsDriverRegistry)),
    GitTurnCheckpointService.layerCheckpointPortFromVcsRegistry.pipe(
      Layer.provide(layerSpyVcsDriverRegistry),
    ),
    RuntimeLayer.layerProjectService,
  ).pipe(Layer.provideMerge(layerPersistenceAndPaths));

  const layerGitManagerReal = GitManager.layer.pipe(
    Layer.provideMerge(RuntimeLayer.layerProjectSetupScriptRunner),
    Layer.provideMerge(WorktreeSetupTracker.layer),
    Layer.provideMerge(Layer.mock(TextGeneration)({})),
    Layer.provideMerge(Layer.mock(WorkspaceTextGeneration)({ getProviders: Effect.succeed([]) })),
    Layer.provideMerge(layerWorkspaceThreadRecords),
    Layer.provideMerge(layerVcsCore),
  );

  const layerGitWorkflowReal = GitWorkflowService.layer.pipe(
    Layer.provideMerge(layerGitManagerReal),
  );

  const layerFoldersAndVcs = Layer.mergeAll(WorkspaceFolders.layer, TaskFolders.layer).pipe(
    Layer.provideMerge(layerGitWorkflowReal),
  );

  const layerVcsBroadcasterBase = VcsStatusBroadcaster.layer.pipe(
    Layer.provide(layerFoldersAndVcs),
    Layer.provide(VcsStatusBroadcaster.layerAutoPullPolicy.pipe(Layer.provide(layerFoldersAndVcs))),
  );

  const layerSpyVcsBroadcaster = Layer.effect(
    VcsStatusBroadcaster.VcsStatusBroadcaster,
    Effect.gen(function* () {
      const base = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      return VcsStatusBroadcaster.VcsStatusBroadcaster.of({
        ...base,
        refreshLocalStatus: (cwd) =>
          Ref.update(broadcastProbes, (all) => [...all, `refreshLocalStatus:${cwd}`]).pipe(
            Effect.andThen(base.refreshLocalStatus(cwd)),
          ),
        refreshStatus: (cwd, options) =>
          Ref.update(broadcastProbes, (all) => [...all, `refreshStatus:${cwd}`]).pipe(
            Effect.andThen(base.refreshStatus(cwd, options)),
          ),
        refreshPullRequestStatus: (cwd) =>
          Ref.update(broadcastProbes, (all) => [...all, `refreshPullRequestStatus:${cwd}`]).pipe(
            Effect.andThen(base.refreshPullRequestStatus(cwd)),
          ),
      });
    }),
  ).pipe(Layer.provide(layerVcsBroadcasterBase));

  const layerObserverReal = RunFinalizationService.layerObserver.pipe(
    Layer.provideMerge(layerSpyVcsBroadcaster),
    Layer.provideMerge(layerFoldersAndVcs),
    Layer.provideMerge(RuntimePolicy.layerFromProjectStore.pipe(Layer.provide(layerFoldersAndVcs))),
  );

  const layerResourceTelemetry = ResourceTelemetry.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        NativeTelemetryClient.layerTest({
          sampleNow: Ref.updateAndGet(telemetrySampleCalls, (count) => count + 1).pipe(
            Effect.map((sequence) => ({
              generation: 1,
              snapshot: {
                version: 3,
                type: "snapshot",
                sequence,
                sampledAtUnixMs: 1_700_000_000_000 + sequence * 1_000,
                collectionDurationMicros: 300,
                scannedProcessCount: 1,
                retainedProcessCount: 0,
                inaccessibleProcessCount: 0,
                processes: [],
              },
            })),
          ),
          health: Effect.succeed({
            status: "healthy",
            hello: Option.none(),
            lastSampleAt: Option.none(),
            lastError: Option.none(),
            restartCount: 0,
            sampleIntervalMs: 1_000,
          }),
        }),
        DesktopTelemetryReceiver.layerTest({ changes: Stream.empty }),
        Layer.succeed(
          ResourceAttribution.ResourceAttribution,
          ResourceAttribution.ResourceAttribution.of({
            record: () => Effect.void,
            snapshot: Effect.map(DateTime.now, (readAt) => ({
              readAt,
              entries: [],
            })),
          }),
        ),
      ),
    ),
  );

  const layerRuntimeServices = HttpRouter.serve(
    Layer.merge(McpHttpServer.layerMcpTransport(Layer.empty), ExecutionPermitHttp.layer),
    { disableListenLog: true, disableLogger: true },
  ).pipe(
    Layer.provideMerge(Layer.merge(RuntimeLayer.layerProduction, RuntimeLayer.layerEventSink)),
    Layer.provideMerge(McpSessionRegistry.layer),
    Layer.provide(NodeHttpServer.layerTest),
    Layer.provideMerge(layerObserverReal),
  );

  const layerFull = Layer.mergeAll(
    RunFinalizationService.layer.pipe(
      Layer.provide(
        CheckpointCapture.layer.pipe(
          Layer.provide(GitTurnCheckpointService.layer),
          Layer.provide(layerObserverReal),
        ),
      ),
    ),
    PullRequestSyncReactor.layer,
    layerResourceTelemetry,
  ).pipe(Layer.provideMerge(layerRuntimeServices));

  return {
    layer: layerFull,
    counters: {
      vcsExecuteCalls,
      vcsRemoteCalls,
      vcsDetectCalls,
      broadcastProbes,
      prRefreshAfterTurnCalls,
      prSummaryCalls,
      prStackCalls,
      enrichmentCalls,
      enrichmentRefreshed,
      telemetrySampleCalls,
      searchIndexCreates,
    },
  };
});

describe("projectless Main de-ADE runtime behavior", () => {
  it.live(
    "runs projectless Main turn and settlement with zero VCS/PR probes, zero search index, and dormant telemetry, while running real-project flows on demand",
    () =>
      Effect.gen(function* () {
        const pi = yield* makePiTestHarness({
          replies: [
            { chunks: [{ text: "Main reply complete." }] },
            { chunks: [{ text: "Real project reply complete." }] },
          ],
        });
        const runtime = yield* wrapTrackedServices(pi);

        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const path = yield* Path.Path;
          const fs = yield* FileSystem.FileSystem;
          const sql = yield* SqlClient.SqlClient;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const projectionReads = yield* ProjectionStore.ProjectionStoreV2;
          const projects = yield* ProjectService.ProjectService;
          const policy = yield* RuntimePolicy.RuntimePolicyV2;
          const finalization = yield* RunFinalizationService.RunFinalizationService;
          const prSync = yield* PullRequestSyncReactor.PullRequestSyncReactor;
          const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
          const gitManager = yield* GitManager.GitManager;
          const vcsBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
          const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
          const telemetry = yield* ResourceTelemetry.ResourceTelemetry;
          const driver = yield* GitVcsDriver.GitVcsDriver;

          yield* prSync.start();
          yield* EffectWorker.runDaemon.pipe(Effect.forkScoped);

          // Telemetry stays completely dormant with zero background polling when zero subscribers exist.
          expect(yield* telemetry.retainCount!).toBe(0);
          expect(yield* Ref.get(runtime.counters.telemetrySampleCalls)).toBe(0);

          // 1. Negative control: projectless Main on managed scratch
          const scratchRoot = ManagedProjectFolders.scratchFolderRoot(config.baseDir, path);
          yield* fs.makeDirectory(scratchRoot, { recursive: true });
          const scratchProjectId = ProjectId.make("project:managed-scratch-main");
          yield* projects.create({
            commandId: CommandId.make("create-managed-scratch"),
            projectId: scratchProjectId,
            workspaceRoot: scratchRoot,
            title: "Scratch",
          });

          yield* seedMainBot();
          const selection = { instanceId: pi.instanceId, model: pi.model, effort: "high" } as const;
          const modelSelection = executionDispatchSelection(selection);
          const caller = { ...mainCaller, projectId: null };
          yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL WHERE binding_id = ${caller.bindingId}`;

          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-main-scratch-thread"),
            threadId,
            projectId: scratchProjectId,
            title: "Main",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });

          const threadShell = yield* projectionReads.getThreadShell(threadId);
          expect(threadShell).not.toBeNull();

          const mainAppThread = {
            createdBy: "user" as const,
            creationSource: "web" as const,
            id: threadId,
            projectId: scratchProjectId,
            title: "Main",
            providerInstanceId: pi.instanceId,
            modelSelection,
            runtimeMode: "full-access" as const,
            interactionMode: "default" as const,
            branch: null,
            worktreePath: null,
            activeProviderThreadId: null,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: threadShell!.createdAt,
            updatedAt: threadShell!.updatedAt,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          };

          const resolvedMainPolicy = yield* policy.resolve({
            thread: mainAppThread,
            modelSelection,
          });
          expect(resolvedMainPolicy.cwd).toBe(scratchRoot);
          expect(resolvedMainPolicy.workspace).toBeUndefined();
          expect(resolvedMainPolicy.workspaceResolution?.multiRootDegraded).toBe(false);

          const workspaceIdentity =
            yield* RuntimePolicy.resolveWorkspaceIdentity(resolvedMainPolicy);
          expect(workspaceIdentity).toBeDefined();

          const now = DateTime.formatIso(yield* DateTime.now);
          const snapshot = decodeSnapshot({
            snapshotId: ExecutionSnapshotId.make("snapshot-projectless-main"),
            bindingId: caller.bindingId,
            bindingGeneration: caller.generation,
            conversationId: caller.conversationId,
            projectId: null,
            t3ThreadId: threadId,
            workspaceIdentity: workspaceIdentity!,
            modelSelection: selection,
            allowedToolIds: [],
            allowedSkillIds: [],
            toolPolicyRevision: 1,
            createdAt: now,
          });
          expect(yield* freezeExecutionSnapshot(snapshot)).toBe(true);

          // Prime the server's one-time baseDir repository safety check before timing turn probes.
          const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
          expect(yield* managedFolders.isScratchProject(scratchProjectId)).toBe(true);

          // Reset probe counters cleanly before executing the turn and post-turn settlement.
          yield* Ref.set(runtime.counters.vcsExecuteCalls, []);
          yield* Ref.set(runtime.counters.vcsRemoteCalls, []);
          yield* Ref.set(runtime.counters.vcsDetectCalls, []);
          yield* Ref.set(runtime.counters.broadcastProbes, []);
          yield* Ref.set(runtime.counters.prRefreshAfterTurnCalls, []);
          yield* Ref.set(runtime.counters.prSummaryCalls, []);
          yield* Ref.set(runtime.counters.prStackCalls, []);
          yield* Ref.set(runtime.counters.enrichmentCalls, []);

          const branchBroadcastEvents = yield* Ref.make<
            Array<{ readonly cwd: string; readonly refName: string | null }>
          >([]);
          const branchSubFiber = yield* vcsBroadcaster.streamBranchChanges.pipe(
            Stream.runForEach((event) =>
              Ref.update(branchBroadcastEvents, (all) => [...all, event]),
            ),
            Effect.forkScoped,
          );
          void branchSubFiber;

          const dispatched = yield* orchestrator
            .dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("dispatch-projectless-main"),
              threadId,
              messageId: MessageId.make("msg-projectless-main"),
              text: "Say hello",
              attachments: [],
              createdBy: "user",
              creationSource: "web",
              dispatchMode: { type: "start_immediately" },
            })
            .pipe(Effect.provideService(DispatchExecutionSnapshot, snapshot.snapshotId));

          const createdRunEvent = dispatched.storedEvents.find(
            ({ event }) => event.type === "run.created",
          )?.event;
          if (createdRunEvent?.type !== "run.created") {
            return yield* Effect.die("Expected run.created event for projectless Main dispatch");
          }
          const mainRunId: RunId = createdRunEvent.payload.id;

          yield* (yield* EventSinkV2)
            .stream({ bounded: true, threadId, afterSequence: 0, eventType: "run.updated" })
            .pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.id === mainRunId &&
                  event.payload.status === "completed",
              ),
              Stream.runHead,
              Effect.timeout("20 seconds"),
            );

          const frozenMain = yield* readExecutionSnapshot({ runId: mainRunId });
          expect(frozenMain?.projectId).toBeNull();

          const scopeRows = yield* sql<{ readonly scopeId: string }>`
            SELECT scope_id AS scopeId
            FROM orchestration_v2_projection_checkpoint_scopes
            WHERE run_id = ${mainRunId}
            LIMIT 1
          `;
          expect(scopeRows.length).toBeGreaterThan(0);
          const scopeId = CheckpointScopeId.make(scopeRows[0]!.scopeId);

          const observer = yield* RunFinalizationService.RunFinalizationObserver;
          yield* observer.refreshAfterTurn(scratchProjectId);
          yield* observer.refresh({
            threadId,
            runId: mainRunId,
            cwd: scratchRoot,
          });
          yield* finalization.finalize({ threadId, runId: mainRunId, scopeId });
          yield* prSync.drain;
          expect((yield* gitWorkflow.localStatus({ cwd: scratchRoot })).isRepo).toBe(false);
          expect(yield* gitWorkflow.remoteStatus({ cwd: scratchRoot })).toBeNull();
          expect(yield* gitWorkflow.repositoryRoot(scratchRoot)).toBeNull();
          expect(
            yield* gitManager.branchPullRequest({ cwd: scratchRoot, branch: "main" }),
          ).toBeNull();
          expect(
            yield* gitManager.checkedOutPullRequest({
              cwd: scratchRoot,
              branch: "main",
              url: "https://github.com/owner/repository/pull/1",
            }),
          ).toBe(false);
          // Assert zero negative-control probes/instantiations and dormant telemetry from turn & settlement!
          expect(yield* Ref.get(branchBroadcastEvents)).toEqual([]);
          expect(yield* Ref.get(runtime.counters.vcsExecuteCalls)).toEqual([]);
          expect(yield* Ref.get(runtime.counters.vcsRemoteCalls)).toEqual([]);
          expect(yield* Ref.get(runtime.counters.vcsDetectCalls)).toEqual([]);
          expect(yield* Ref.get(runtime.counters.prRefreshAfterTurnCalls)).toEqual([]);
          expect(yield* Ref.get(runtime.counters.prSummaryCalls)).toEqual([]);
          expect(yield* Ref.get(runtime.counters.prStackCalls)).toEqual([]);
          expect(yield* Ref.get(runtime.counters.enrichmentCalls)).toEqual([]);
          expect(yield* Ref.get(runtime.counters.broadcastProbes)).toEqual([]);
          expect(yield* Ref.get(runtime.counters.searchIndexCreates)).toBe(0);
          expect(yield* telemetry.retainCount!).toBe(0);
          expect(yield* Ref.get(runtime.counters.telemetrySampleCalls)).toBe(0);
          expect(frozenMain).toBeDefined();
          expect(frozenMain!.projectId).toBeNull();

          // Direct VcsStatusBroadcaster subscriptions/refreshes on projectless scratch cwds must also
          // stay dormant (zero broadcasts, zero Git/detect/remote probes, zero workspace search).
          expect((yield* vcsBroadcaster.getStatus({ cwd: scratchRoot })).isRepo).toBe(false);
          const scratchThreadDir = path.join(scratchRoot, threadId);
          yield* fs.makeDirectory(scratchThreadDir, { recursive: true });
          const scratchStatusEvents = yield* Stream.runCollect(
            vcsBroadcaster.streamStatus({ cwd: scratchThreadDir, includeRemote: true }),
          );
          expect(Array.from(scratchStatusEvents)).toEqual([
            {
              _tag: "snapshot",
              local: NON_REPOSITORY_LOCAL_STATUS,
              remote: null,
            },
          ]);
          const scratchBranchEvents = yield* Stream.runCollect(
            vcsBroadcaster.streamBranchStatus({ cwd: scratchThreadDir }),
          );
          expect(Array.from(scratchBranchEvents)).toEqual([{ refName: null, isRepo: false }]);
          expect(yield* vcsBroadcaster.refreshBranchStatus({ cwd: scratchThreadDir })).toEqual({
            refName: null,
            isRepo: false,
          });
          expect(yield* vcsBroadcaster.refreshLocalStatus(scratchThreadDir)).toEqual(
            NON_REPOSITORY_LOCAL_STATUS,
          );
          expect((yield* vcsBroadcaster.refreshStatus(scratchThreadDir)).isRepo).toBe(false);
          yield* vcsBroadcaster.refreshAfterCheckout(scratchThreadDir);
          expect(yield* vcsBroadcaster.refreshPullRequestStatus(scratchThreadDir)).toBeNull();
          yield* workspaceEntries.refresh(scratchRoot);
          const scratchSearchError = yield* Effect.flip(WorkspaceSearchIndex.make(scratchRoot));
          expect(scratchSearchError._tag).toBe("WorkspaceSearchIndexCreateFailed");
          expect(yield* Ref.get(branchBroadcastEvents)).toEqual([]);
          expect(yield* Ref.get(runtime.counters.vcsExecuteCalls)).toEqual([]);
          expect(yield* Ref.get(runtime.counters.vcsRemoteCalls)).toEqual([]);
          expect(yield* Ref.get(runtime.counters.vcsDetectCalls)).toEqual([]);

          // 2. Positive control: real authorized project git repo executes VCS/PR refresh, opens WorkspaceSearchIndex on demand, and retains telemetry cleanly
          const realProjectDir = yield* fs.makeTempDirectoryScoped({
            prefix: "exodus-real-project-",
          });
          for (const args of [
            ["init", "-b", "main"],
            [
              "-c",
              "user.email=test@example.com",
              "-c",
              "user.name=Test",
              "commit",
              "--allow-empty",
              "-m",
              "init",
            ],
          ]) {
            yield* driver.execute({ operation: "test.initRealRepo", cwd: realProjectDir, args });
          }
          yield* fs.makeDirectory(path.join(realProjectDir, "src"), { recursive: true });
          yield* fs.writeFileString(
            path.join(realProjectDir, "src", "index.ts"),
            "export const ok = true;\n",
          );

          const realProjectId = ProjectId.make("project:authorized-real-repo");
          yield* projects.create({
            commandId: CommandId.make("create-real-project"),
            projectId: realProjectId,
            workspaceRoot: realProjectDir,
            title: "RealRepo",
          });
          yield* grantProject("grant-authorized-real-project", { projectId: realProjectId });

          const realThreadId = ThreadId.make("thread:real-repo");
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-real-thread"),
            threadId: realThreadId,
            projectId: realProjectId,
            title: "Real Repo Thread",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: "main",
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });

          expect(yield* Ref.get(runtime.counters.searchIndexCreates)).toBe(0);

          const repoStatus = yield* gitWorkflow.status({ cwd: realProjectDir });
          expect(repoStatus.isRepo).toBe(true);
          expect(repoStatus.refName).toBe("main");
          expect(
            (yield* Ref.get(runtime.counters.vcsDetectCalls)).some((cwd) => cwd === realProjectDir),
          ).toBe(true);

          yield* observer.refreshAfterTurn(realProjectId);
          expect(yield* Ref.get(runtime.counters.prRefreshAfterTurnCalls)).toContain(realProjectId);

          yield* observer.refresh({
            threadId: realThreadId,
            runId: RunId.make("run:real-repo"),
            cwd: realProjectDir,
          });
          expect(
            yield* Deferred.await(runtime.counters.enrichmentRefreshed).pipe(
              Effect.timeout("5 seconds"),
            ),
          ).toBe(realProjectDir);
          expect(
            (yield* Ref.get(runtime.counters.broadcastProbes)).some((probe) =>
              probe.includes(realProjectDir),
            ),
          ).toBe(true);
          expect(
            (yield* Ref.get(runtime.counters.enrichmentCalls)).some((call) =>
              call.includes(realProjectDir),
            ),
          ).toBe(true);
          const realProjectRealDir = yield* fs.realPath(realProjectDir);
          const realStatusSnap = yield* Stream.runHead(
            vcsBroadcaster.streamStatus({ cwd: realProjectDir, includeRemote: true }),
          );
          expect(Option.isSome(realStatusSnap)).toBe(true);
          if (Option.isSome(realStatusSnap)) {
            expect(realStatusSnap.value._tag).toBe("snapshot");
            if (realStatusSnap.value._tag === "snapshot") {
              expect(realStatusSnap.value.local.isRepo).toBe(true);
              expect(realStatusSnap.value.local.refName).toBe("main");
            }
          }
          expect(
            (yield* Ref.get(branchBroadcastEvents)).some(
              (event) => event.cwd === realProjectRealDir && event.refName === "main",
            ),
          ).toBe(true);

          const searchResult = yield* workspaceEntries.search({
            cwd: realProjectDir,
            query: "index",
            limit: 10,
          });
          expect(searchResult.entries.some((entry) => entry.path === "src/index.ts")).toBe(true);
          expect(yield* Ref.get(runtime.counters.searchIndexCreates)).toBe(1);

          yield* Effect.gen(function* () {
            yield* telemetry.subscribe;
            expect(yield* telemetry.retainCount!).toBe(1);
          }).pipe(Effect.scoped);
          expect(yield* telemetry.retainCount!).toBe(0);
        }).pipe(Effect.provide(runtime.layer));
      }).pipe(Effect.provide(piTestServices), Effect.scoped),
  );
});
