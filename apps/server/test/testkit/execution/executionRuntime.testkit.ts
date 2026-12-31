import { EnvironmentId, type ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import type { makePiTestHarness } from "../pi/piTestHarness.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as SecretResolver from "@exodus/secret-provider-core/server/SecretResolver";
import { HttpRouter } from "effect/http";
import * as Layer from "effect/Layer";
import type * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as ServerSecretStore from "../../../src/access/secrets/ServerSecretStore.ts";
import type { DiscoveryIo } from "../../../src/access/external-mcp/discovery.ts";
import {
  ExternalMcpRegistry,
  makeExternalMcpRegistry,
} from "../../../src/access/external-mcp/registry.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as McpHttpServer from "../../../src/transport/mcp/server/McpHttpServer.ts";
import * as CheckpointStore from "../../../src/workspace/source-control/git/checkpoint/CheckpointStore.ts";
import { PeerForwarding } from "../../../src/host/connection/peer/PeerForwarding.ts";
import { PeerLinkRequests } from "../../../src/host/connection/peer/PeerLinkRequests.ts";
import { PeerLinks } from "../../../src/host/connection/peer/PeerLinks.ts";
import { ExecutionHostRegistry } from "../../../src/host/connection/peer/ExecutionHostRegistry.ts";
import { RemoteDelegation } from "../../../src/host/connection/peer/RemoteDelegation.ts";
import * as Device from "../../../src/workspace/device/service/DeviceService.ts";
import * as ServerEnvironment from "../../../src/host/connection/endpoints/ServerEnvironment.ts";
import * as GitWorkflow from "../../../src/workspace/source-control/git/workflows/GitWorkflowService.ts";
import * as McpSessionRegistry from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import * as ProjectionStore from "../../../src/execution/projection/ProjectionStore.ts";
import * as ThreadSearch from "../../../src/execution/streams/ThreadSearch.ts";
import * as RuntimeLayer from "../../../src/composition/runtime/runtimeLayer.ts";
import * as WorkerTaskQuery from "../../../src/work/item/workerTaskQuery.ts";
import { layerReaderDatabase } from "../sqlite/SqliteRouting.ts";
import * as Preview from "../../../src/workspace/preview/session/Manager.ts";
import * as ProjectCloneTracker from "../../../src/workspace/project/clone/ProjectCloneTracker.ts";
import * as ProjectEnrichment from "../../../src/workspace/project/store/ProjectEnrichmentService.ts";
import * as WorktreeSetupTracker from "../../../src/workspace/project/worktrees/WorktreeSetupTracker.ts";
import * as DocumentText from "../../../src/content/attachment/DocumentText.ts";
import * as ModelManifest from "../../../src/execution/provider/catalog/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import * as SourceControl from "../../../src/workspace/source-control/forge/SourceControlProviderRegistry.ts";
import * as Terminals from "../../../src/workspace/terminal/Manager.ts";
import * as TextGeneration from "../../../src/execution/provider/text-generation/TextGeneration.ts";
import * as GitVcsDriver from "../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../../../src/workspace/source-control/git/driver/VcsDriverRegistry.ts";
import * as VcsStatusBroadcaster from "../../../src/workspace/source-control/git/status/VcsStatusBroadcaster.ts";
import * as WorkflowForge from "../../../src/workflow/observation/WorkflowForge.ts";
import * as TaskFolders from "../../../src/workspace/files/fs/TaskFolders.ts";
import * as WorkspacePaths from "../../../src/workspace/files/fs/WorkspacePaths.ts";
import * as ExecutionPermitHttp from "../../../src/transport/http/auth/ExecutionPermitHttp.ts";
import * as Effect from "effect/Effect";

const makeDependencies = (desktopOwnerSecret?: string) => {
  const defaultConfig = ServerConfig.layerTest(process.cwd(), { prefix: "protected-runtime-" });
  const config =
    desktopOwnerSecret === undefined
      ? defaultConfig
      : Layer.effect(
          ServerConfig.ServerConfig,
          Effect.map(ServerConfig.ServerConfig, (value) => ({
            ...value,
            mode: "desktop" as const,
            host: "127.0.0.1",
            desktopBootstrapSecret: desktopOwnerSecret,
          })),
        ).pipe(Layer.provide(defaultConfig));
  return Layer.mergeAll(
    ModelManifest.layerTest,
    ProjectStore.layer,
    Layer.mock(CheckpointStore.CheckpointStore)({ isGitRepository: () => Effect.succeed(false) }),
    Layer.mock(Device.DeviceService)({ controlSnapshot: () => ({ devices: [] }) }),
    DocumentText.layer,
    Layer.mock(PeerForwarding)({}),
    Layer.mock(PeerLinkRequests)({}),
    Layer.mock(PeerLinks)({}),
    Layer.mock(RemoteDelegation)({}),
    Layer.mock(GitVcsDriver.GitVcsDriver)({}),
    Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
      get: () =>
        Effect.succeed({
          kind: "git",
          isInsideWorkTree: () => Effect.succeed(false),
          checkpoints: {} as never,
        } as never),
    }),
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
    Layer.provideMerge(config),
    Layer.provideMerge(Layer.merge(NodeCrypto.layer, layerReaderDatabase)),
  );
};
const dependencies = makeDependencies();

const makeLayerRuntime = (
  pullRequestWatchLayer?: Layer.Layer<never, never, SqlClient.SqlClient>,
  withTaskStatus = false,
  externalMcp?: DiscoveryIo,
  mainTools?: {
    readonly environment: ServerEnvironment.ServerEnvironment["Service"];
    readonly hosts: ExecutionHostRegistry["Service"];
  },
  withThreadToolkit = false,
  desktopOwnerSecret?: string,
) => {
  const runtime =
    pullRequestWatchLayer === undefined
      ? RuntimeLayer.layerProduction
      : RuntimeLayer.layerProduction.pipe(Layer.provide(pullRequestWatchLayer));
  // Request services override captured registration services. Supply the adapter
  // at the shared runtime/HTTP boundary so both resolve the same environment.
  const baseDependencies =
    desktopOwnerSecret === undefined ? dependencies : makeDependencies(desktopOwnerSecret);
  const runtimeDependencies = mainTools
    ? Layer.merge(
        baseDependencies,
        Layer.succeed(ServerEnvironment.ServerEnvironment, mainTools.environment),
      )
    : baseDependencies;
  return HttpRouter.serve(
    Layer.merge(
      McpHttpServer.layerMcpTransport(
        Layer.mergeAll(
          McpHttpServer.layerExodusToolkit,
          McpHttpServer.layerExtensionToolkit,
          McpHttpServer.layerManagedSkillToolkit,
          McpHttpServer.layerToolSearch,
          ...(withThreadToolkit
            ? [McpHttpServer.layerThreadToolkit.pipe(Layer.provide(ThreadSearch.layer))]
            : []),
          ...(mainTools
            ? [
                McpHttpServer.layerRemoteHostToolkit.pipe(
                  Layer.provide(Layer.succeed(ExecutionHostRegistry, mainTools.hosts)),
                ),
                McpHttpServer.layerEnvironmentToolkit,
                McpHttpServer.layerAutomationProposalToolkit,
              ]
            : []),
          ...(externalMcp
            ? [
                McpHttpServer.layerExternalMcpToolkit.pipe(
                  Layer.provide(
                    Layer.effect(ExternalMcpRegistry, makeExternalMcpRegistry(externalMcp)),
                  ),
                ),
              ]
            : []),
          ...(withTaskStatus
            ? [McpHttpServer.layerOrchestratorToolkit.pipe(Layer.provide(WorkerTaskQuery.layer))]
            : []),
        ),
      ),
      ExecutionPermitHttp.layer,
    ),
    {
      disableListenLog: true,
      disableLogger: true,
    },
  ).pipe(
    Layer.provideMerge(Layer.mergeAll(runtime, RuntimeLayer.layerEventSink, ProjectionStore.layer)),
    Layer.provideMerge(McpSessionRegistry.layer),
    Layer.provide(NodeHttpServer.layerTest),
    Layer.provideMerge(runtimeDependencies),
  );
};

const layerRuntime = makeLayerRuntime();

export const productionPiLayer = (
  pi: Effect.Success<ReturnType<typeof makePiTestHarness>>,
  options: {
    readonly clientAuth?: McpHttpServer.McpClientAuthenticator["Service"];
    readonly provider?: ServerProvider;
    readonly withTaskStatus?: boolean;
    readonly withThreadToolkit?: boolean;
    readonly desktopOwnerSecret?: string;
    readonly mainTools?: {
      readonly environment: ServerEnvironment.ServerEnvironment["Service"];
      readonly hosts: ExecutionHostRegistry["Service"];
    };
    readonly externalMcp?: DiscoveryIo;
    readonly pullRequestWatchLayer?: Layer.Layer<never, never, SqlClient.SqlClient>;
  } = {},
) => {
  const runtime =
    options.pullRequestWatchLayer === undefined &&
    options.withTaskStatus !== true &&
    options.withThreadToolkit !== true &&
    !options.externalMcp &&
    !options.mainTools &&
    options.desktopOwnerSecret === undefined
      ? layerRuntime
      : makeLayerRuntime(
          options.pullRequestWatchLayer,
          options.withTaskStatus,
          options.externalMcp,
          options.mainTools,
          options.withThreadToolkit,
          options.desktopOwnerSecret,
        );
  const getProviders =
    options.provider === undefined
      ? pi.instance.snapshot.getSnapshot.pipe(Effect.map((provider) => [provider]))
      : Effect.succeed([options.provider]);
  return runtime.pipe(
    Layer.provide(
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders,
        getProvidersAfterFirstCheck: () => getProviders,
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
};
