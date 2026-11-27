import { EnvironmentId, type ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import type { makePiTestHarness } from "./piTestHarness.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as SecretResolver from "@exodus/secret-provider-core/server/SecretResolver";
import { HttpRouter } from "effect/http";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ServerSecretStore from "../../../src/auth/ServerSecretStore.ts";
import * as ServerConfig from "../../../src/config.ts";
import * as McpHttpServer from "../../../src/mcp/McpHttpServer.ts";
import * as CheckpointStore from "../../../src/checkpointing/CheckpointStore.ts";
import { CloudManagedEndpointRuntime } from "../../../src/cloud/ManagedEndpointRuntime.ts";
import * as Device from "../../../src/device/DeviceService.ts";
import * as ServerEnvironment from "../../../src/environment/ServerEnvironment.ts";
import * as GitWorkflow from "../../../src/git/GitWorkflowService.ts";
import * as McpSessionRegistry from "../../../src/mcp/McpSessionRegistry.ts";
import * as ProjectStore from "../../../src/orchestration-v2/projects/ProjectStore.ts";
import * as RuntimeLayer from "../../../src/host/composition/runtimeLayer.ts";
import { layerReaderDatabase } from "../../persistence/testkit/SqliteRouting.ts";
import * as Preview from "../../../src/preview/Manager.ts";
import * as ProjectCloneTracker from "../../../src/project/ProjectCloneTracker.ts";
import * as ProjectEnrichment from "../../../src/project/ProjectEnrichmentService.ts";
import * as WorktreeSetupTracker from "../../../src/project/WorktreeSetupTracker.ts";
import * as DocumentText from "../../../src/attachments/DocumentText.ts";
import * as ModelManifest from "../../../src/provider/catalog/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../../../src/provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../../../src/provider/registry/ProviderRegistry.ts";
import * as ServerSettings from "../../../src/settings/serverSettings.ts";
import * as SourceControl from "../../../src/sourceControl/SourceControlProviderRegistry.ts";
import * as Terminals from "../../../src/terminal/Manager.ts";
import * as TextGeneration from "../../../src/textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../../../src/vcs/GitVcsDriver.ts";
import * as VcsStatusBroadcaster from "../../../src/vcs/VcsStatusBroadcaster.ts";
import * as WorkflowForge from "../../../src/workflows/WorkflowForge.ts";
import * as TaskFolders from "../../../src/workspace/TaskFolders.ts";
import * as WorkspacePaths from "../../../src/workspace/WorkspacePaths.ts";
import * as ExecutionPermitHttp from "../../../src/exodus/authorization/ExecutionPermitHttp.ts";
import * as Effect from "effect/Effect";

const dependencies = Layer.mergeAll(
  ModelManifest.layerTest,
  ProjectStore.layer,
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
  Layer.merge(
    McpHttpServer.layerMcpTransport(
      Layer.merge(McpHttpServer.layerExodusToolkit, McpHttpServer.layerToolSearch),
    ),
    ExecutionPermitHttp.layer,
  ),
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

export const productionPiLayer = (
  pi: Effect.Success<ReturnType<typeof makePiTestHarness>>,
  options: {
    readonly clientAuth?: McpHttpServer.McpClientAuthenticator["Service"];
    readonly provider?: ServerProvider;
  } = {},
) =>
  layerRuntime.pipe(
    Layer.provide(
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders:
          options.provider === undefined
            ? pi.instance.snapshot.getSnapshot.pipe(Effect.map((provider) => [provider]))
            : Effect.succeed([options.provider]),
      }),
    ),
    Layer.provide(
      Layer.succeed(
        McpHttpServer.McpClientAuthenticator,
        options.clientAuth ?? {
          authenticate: () => Effect.undefined,
        },
      ),
    ),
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
