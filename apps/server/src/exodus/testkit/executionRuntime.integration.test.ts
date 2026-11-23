// @effect-diagnostics globalFetchInEffect:off nodeBuiltinImport:off - verify the real loopback permit and pinned artifact.
import * as NodeFS from "node:fs";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import { CommandId, EnvironmentId, ProjectId, ProviderSessionId, RunId } from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpRouter } from "effect/http";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as CheckpointStore from "../../checkpointing/CheckpointStore.ts";
import { CloudManagedEndpointRuntime } from "../../cloud/ManagedEndpointRuntime.ts";
import * as ServerConfig from "../../config.ts";
import * as Device from "../../device/DeviceService.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as GitWorkflow from "../../git/GitWorkflowService.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProviderSessionManager from "../../orchestration-v2/ProviderSessionManager.ts";
import * as RuntimeLayer from "../../orchestration-v2/runtimeLayer.ts";
import { layerReaderDatabase } from "../../persistence/testkit/SqliteRouting.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as Preview from "../../preview/Manager.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../../project/ProjectCloneTracker.ts";
import * as ProjectEnrichment from "../../project/ProjectEnrichmentService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as WorktreeSetupTracker from "../../project/WorktreeSetupTracker.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as ModelManifest from "../../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as SourceControl from "../../sourceControl/SourceControlProviderRegistry.ts";
import * as AnalyticsService from "../../telemetry/AnalyticsService.ts";
import * as Terminals from "../../terminal/Manager.ts";
import * as TextGeneration from "../../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsStatusBroadcaster from "../../vcs/VcsStatusBroadcaster.ts";
import * as WorkflowForge from "../../workflows/WorkflowForge.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { mainCaller, seedMainBot, threadId } from "../authorization/Authorization.testkit.ts";
import * as ExecutionPermitHttp from "../authorization/ExecutionPermitHttp.ts";
import * as SourceAuthorization from "../authorization/SourceAuthorization.ts";
import { executionDispatchSelection } from "../runtime/executionStart.ts";
import { seedExecutionRun } from "./executionHttpTestkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const dependencies = Layer.mergeAll(
  ServerSettings.layerTest(),
  ModelManifest.layerTest,
  ManagedPolicy.layerTest(),
  ProjectStore.layer,
  Layer.mock(AnalyticsService.AnalyticsService)({ record: () => Effect.succeed(false) }),
  Layer.mock(CheckpointStore.CheckpointStore)({}),
  Layer.mock(CloudManagedEndpointRuntime)({}),
  Layer.mock(Device.DeviceService)({}),
  Layer.mock(DocumentText.DocumentText)({}),
  Layer.mock(GitVcsDriver.GitVcsDriver)({}),
  Layer.mock(GitWorkflow.GitWorkflowService)({ repositoryRoot: () => Effect.succeed(null) }),
  Layer.mock(Preview.PreviewManager)({}),
  Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
  Layer.mock(ProjectEnrichment.ProjectEnrichmentService)({
    getAvailable: () =>
      Effect.succeed({
        repositoryIdentity: null,
        repositoryIdentityResolved: false,
        faviconPath: null,
      }),
    invalidate: () => Effect.void,
  }),
  Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
  Layer.mock(SecretResolver.SecretResolver)({}),
  Layer.mock(ServerEnvironment.ServerEnvironment)({
    getEnvironmentId: Effect.succeed(EnvironmentId.make("production-runtime-test")),
  }),
  Layer.mock(SourceControl.SourceControlProviderRegistry)({
    resolveLink: () => Effect.die("Unexpected forge link lookup"),
  }),
  Layer.mock(TaskFolders.TaskFolders)({}),
  Layer.mock(Terminals.TerminalManager)({}),
  Layer.mock(TextGeneration.TextGeneration)({}),
  Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({ streamBranchChanges: Stream.empty }),
  Layer.succeed(WorkflowForge.WorkflowForge, WorkflowForge.unavailable),
  Layer.mock(WorktreeSetupTracker.WorktreeSetupTracker)({}),
  Layer.mock(WorkspacePaths.WorkspacePaths)({
    normalizeWorkspaceRoot: (root) => Effect.succeed(root),
  }),
).pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "protected-runtime-" })),
  Layer.provideMerge(Layer.merge(NodeCrypto.layer, layerReaderDatabase)),
);

const layerRuntime = HttpRouter.serve(ExecutionPermitHttp.layer, {
  disableListenLog: true,
  disableLogger: true,
}).pipe(
  Layer.provideMerge(RuntimeLayer.layerProduction),
  Layer.provideMerge(McpSessionRegistry.layer),
  Layer.provide(NodeHttpServer.layerTest),
  Layer.provideMerge(dependencies),
);

it.live("opens a managed scratch Run and issues its permit from the production runtime", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({ replies: [] });
    const instances = Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
      getInstance: (id) => Effect.succeed(id === pi.instanceId ? pi.instance : undefined),
      listInstances: Effect.succeed([pi.instance]),
      listUnavailable: Effect.succeed([]),
      streamChanges: Stream.empty,
      subscribeChanges: Effect.never,
    });
    yield* Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const cwd = ManagedProjectFolders.scratchFolderRoot(config.baseDir, path);
      yield* fs.makeDirectory(cwd, { recursive: true });
      const projectId = ProjectId.make("managed-scratch-project");
      const projects = yield* ProjectService.ProjectService;
      yield* projects.create({
        commandId: CommandId.make("create-scratch"),
        projectId,
        workspaceRoot: cwd,
        title: "Scratch",
      });
      yield* seedMainBot();
      const caller = { ...mainCaller, projectId: null };
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL WHERE binding_id = ${caller.bindingId}`;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const selection = { instanceId: pi.instanceId, model: pi.model, effort: "high" } as const;
      const modelSelection = executionDispatchSelection(selection);
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-scratch-thread"),
        threadId,
        projectId,
        title: "Scratch",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const runId = RunId.make("managed-scratch-run");
      yield* seedExecutionRun({ caller, runId, ordinal: 1, cwd, modelSelection: selection });
      const identity = { runId, bindingId: caller.bindingId, bindingGeneration: caller.generation };
      const credential = { threadId, providerInstanceId: pi.instanceId, execution: identity };
      const authorization = yield* SourceAuthorization.SourceAuthorization;
      expect(yield* authorization.authorizeExecution(credential)).toEqual({
        decision: "allow",
        subject: "exodus",
      });
      expect(
        yield* authorization.authorizeThreadOrProjectTool(
          threadId,
          { threadId, projectId },
          credential,
        ),
      ).toEqual({ decision: "allow", subject: "exodus" });
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      yield* manager.open({
        threadId,
        providerSessionId: ProviderSessionId.make("managed-scratch-session"),
        modelSelection,
        runtimePolicy: { cwd, runtimeMode: "full-access", interactionMode: "default" },
        execution: { identity, projectId: null, allowedToolIds: [], skills: [] },
      });
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      const barrier = (yield* sessions.read(threadId))?.execution;
      if (barrier === undefined) return yield* Effect.die("Expected a Run permit credential.");
      const permit = () =>
        Effect.promise(() =>
          fetch(barrier.barrierEndpoint, {
            method: "POST",
            headers: { authorization: `Bearer ${barrier.barrierToken}` },
          }),
        );
      expect((yield* permit()).status).toBe(204);
      yield* sql`UPDATE exodus_execution_bindings SET generation = generation + 1 WHERE binding_id = ${caller.bindingId}`;
      expect((yield* permit()).status).toBe(403);
    }).pipe(Effect.provide(layerRuntime.pipe(Layer.provide(instances))));
  }).pipe(Effect.provide(piTestServices)),
);
