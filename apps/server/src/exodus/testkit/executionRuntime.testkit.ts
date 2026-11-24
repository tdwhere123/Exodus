import { EnvironmentId, type ProviderInstanceId } from "@t3tools/contracts";
import type { makePiTestHarness } from "./piTestHarness.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { HttpRouter } from "effect/http";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as CheckpointStore from "../../checkpointing/CheckpointStore.ts";
import { CloudManagedEndpointRuntime } from "../../cloud/ManagedEndpointRuntime.ts";
import * as Device from "../../device/DeviceService.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as GitWorkflow from "../../git/GitWorkflowService.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as RuntimeLayer from "../../orchestration-v2/runtimeLayer.ts";
import { layerReaderDatabase } from "../../persistence/testkit/SqliteRouting.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as Preview from "../../preview/Manager.ts";
import * as ProjectCloneTracker from "../../project/ProjectCloneTracker.ts";
import * as ProjectEnrichment from "../../project/ProjectEnrichmentService.ts";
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
import * as ExecutionPermitHttp from "../authorization/ExecutionPermitHttp.ts";
import * as Effect from "effect/Effect";

const dependencies = Layer.mergeAll(
  ModelManifest.layerTest,
  ManagedPolicy.layerTest(),
  ProjectStore.layer,
  Layer.mock(AnalyticsService.AnalyticsService)({ record: () => Effect.succeed(false) }),
  Layer.mock(CheckpointStore.CheckpointStore)({ isGitRepository: () => Effect.succeed(false) }),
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

const layerRuntime = HttpRouter.serve(
  Layer.merge(McpHttpServer.layerMcpTransport(Layer.empty), ExecutionPermitHttp.layer),
  {
    disableListenLog: true,
    disableLogger: true,
  },
).pipe(
  Layer.provideMerge(Layer.merge(RuntimeLayer.layerProduction, RuntimeLayer.layerEventSink)),
  Layer.provideMerge(McpSessionRegistry.layer),
  Layer.provide(NodeHttpServer.layerTest),
  Layer.provideMerge(dependencies),
);

export const productionPiLayer = (pi: Effect.Success<ReturnType<typeof makePiTestHarness>>) =>
  layerRuntime.pipe(
    Layer.provide(
      ServerSettings.layerTest({
        providerInstances: { [pi.instanceId]: { driver: "pi", enabled: true } },
      }),
    ),
    Layer.provide(
      Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
        getInstance: (id: ProviderInstanceId) =>
          Effect.succeed(id === pi.instanceId ? pi.instance : undefined),
        listInstances: Effect.succeed([pi.instance]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    ),
  );
