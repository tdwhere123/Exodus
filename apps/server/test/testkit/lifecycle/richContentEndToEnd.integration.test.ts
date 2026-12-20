import { HtmlPreviewBrowser } from "../../../src/content/artifact/HtmlRender.ts";
import {
  layerRichContentSources,
  layerSnapshotPersonaVersions,
} from "../../../src/composition/runtime/runtimePorts.ts";
import {
  layerAssetFavicon,
  layerAssetTurnItems,
  layerAssetWorkspace,
  layerHtmlPreviewBrowser,
  layerHtmlProjectFiles,
} from "../../../src/composition/startup/startupPorts.ts";
// @effect-diagnostics globalFetchInEffect:off nodeBuiltinImport:off - exercise real pinned Pi, SQLite, HtmlRender, and AssetAccess.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeFS from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2AppThread } from "@exodus/contracts/execution";
import { openAgentRuntimeSession } from "../../../src/execution/engine/sessions/bridge/openAgentRuntimeSession.ts";
import { ExecutionCallerContext } from "@exodus/contracts/access";
import { RichActionId, RichComponentId, RichViewId } from "@exodus/contracts/content";
import type { SourceResourceMetadata } from "@exodus/contracts/source";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";
import * as DateTime from "effect/DateTime";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  applyRichViewLocalAction,
  INITIAL_RICH_CONTENT_LOCAL_UI_STATE,
  makeOpenArtifactEnvelope,
  makeSetStateEnvelope,
  selectActiveArtifactPreview,
  selectRichViewStateValues,
  selectTableDisplayRows,
  upsertRichViewInLocalState,
} from "../../../../../packages/client-runtime/src/content/index.ts";
import type { RichTableProps } from "@exodus/contracts/content";
import { issueAssetUrl, resolveAsset } from "../../../src/content/media/AssetAccess.ts";
import * as NativeAppIconResolver from "../../../src/content/media/NativeAppIconResolver.ts";
import * as AssetSignerLive from "../../../src/content/media/AssetSigner.ts";
import * as WorkspacePreviewRevisions from "../../../src/content/media/WorkspacePreviewRevisions.ts";
import { createAttachmentId } from "../../../src/content/attachment/attachmentStore.ts";
import { DocumentText } from "../../../src/content/attachment/DocumentText.ts";
import * as ServerSecretStoreLive from "../../../src/access/secrets/ServerSecretStore.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { WorkspaceFileSystem } from "../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import { DraftProposalStore } from "../../../src/workspace/files/leases/draftProposalStore.ts";
import { DeviceService } from "../../../src/workspace/device/service/DeviceService.ts";
import { ServerEnvironment } from "../../../src/host/connection/endpoints/ServerEnvironment.ts";
import { GitManager } from "../../../src/workspace/source-control/git/workflows/GitManager.ts";
import { GitWorkflowService } from "../../../src/workspace/source-control/git/workflows/GitWorkflowService.ts";
import * as HtmlRender from "../../../src/content/artifact/HtmlRender.ts";
import { HtmlRenderPathDeniedError } from "../../../src/content/artifact/projectFiles.ts";
import { IssueService } from "../../../src/workspace/source-control/issue/IssueService.ts";
import * as McpHttpServer from "../../../src/transport/mcp/server/McpHttpServer.ts";
import { liveThreadShell } from "../../transport/mcp/access/McpToolAccess.testkit.ts";
import { PreviewAutomationBroker } from "../../../src/workspace/preview/session/PreviewAutomationBroker.ts";
import {
  HtmlPreviewToolkit,
  HtmlRenderToolkit,
  RICH_CONTENT_CHANNEL_SELECTION,
} from "../../../src/transport/mcp/toolkits/content/html/tools.ts";
import { ThreadLinkWrites } from "../../../src/execution/engine/commands/thread/threadLinks.ts";
import {
  ProjectionStoreV2,
  layer as layerProjections,
} from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import { ProviderAdapterRegistryV2 } from "../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as ThreadSearch from "../../../src/execution/engine/streams/ThreadSearch.ts";
import { ThreadIssueService } from "../../../src/workspace/source-control/issue/ThreadIssueService.ts";
import { ThreadLaunchService } from "../../../src/execution/engine/threads/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import { PeerForwarding } from "../../../src/host/connection/peer/PeerForwarding.ts";
import { PeerLinkRequests } from "../../../src/host/connection/peer/PeerLinkRequests.ts";
import { PeerLinks } from "../../../src/host/connection/peer/PeerLinks.ts";
import { RemoteDelegation } from "../../../src/host/connection/peer/RemoteDelegation.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { layerReaderDatabase } from "../sqlite/SqliteRouting.ts";
import { PreviewManager } from "../../../src/workspace/preview/session/Manager.ts";
import { PreviewBrowser } from "../../../src/workspace/preview/browser/PreviewBrowser.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as ProjectFaviconResolver from "../../../src/workspace/project/store/ProjectFaviconResolver.ts";
import { ProjectCloneTracker } from "../../../src/workspace/project/clone/ProjectCloneTracker.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../../../src/workspace/project/worktrees/ProjectSetupScriptRunner.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import { PullRequestReviewGuideService } from "../../../src/workspace/source-control/pull-request/review/PullRequestReviewGuideService.ts";
import { PullRequestMcpService } from "../../../src/workspace/source-control/pull-request/toolkit/PullRequestMcpService.ts";
import { PullRequestService } from "../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import { SecretRequests } from "../../../src/access/secrets/SecretRequests.ts";
import { EnvironmentThemeService } from "../../../src/host/settings/environmentTheme.ts";
import { SourceControlRepositoryService } from "../../../src/workspace/source-control/forge/SourceControlRepositoryService.ts";
import { GitVcsDriver } from "../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import { VcsStatusBroadcaster } from "../../../src/workspace/source-control/git/status/VcsStatusBroadcaster.ts";
import { Workflows } from "../../../src/workflow/run/Workflows.ts";
import { TaskFolders } from "../../../src/workspace/files/fs/TaskFolders.ts";
import * as WorkspacePaths from "../../../src/workspace/files/fs/WorkspacePaths.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import { layerCommandHandlers } from "../../../src/composition/runtime/CommandDispatch.ts";
import { SourceAccessLookupPort } from "../../../src/access/disclosure/sourceAccessPorts.ts";
import { McpObservationRuleAuthorizer } from "../../../src/access/session/McpAccess.ts";
import {
  botId,
  grantProject,
  insertBot,
  insertConversation,
  layer as authorizationLayer,
  layerAccessPorts,
  layerNoScratchProjects,
  layerSourceAuthorizationWithFolders,
  mainCaller,
  otherBotId,
  projectA,
  projectB,
  revokeProject,
  roomCaller,
  roomId,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
} from "../../access/session/Authorization.testkit.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import * as ContextAssembler from "../../../src/execution/context/ContextAssembler.ts";
import * as PersonaLoader from "../../../src/bot/persona/service/personaLoader.ts";
import { noPersonaVersions } from "../../../src/execution/context/stableContext.ts";
import {
  bindExodusTurnSession,
  getExodusTurnServices,
} from "../../../src/execution/context/turnSession.ts";
import { ExodusToolkit } from "../../../src/transport/mcp/exodus/tools.ts";
import * as PersonaDocuments from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import {
  ExodusUiToolName,
  RichContentService,
} from "../../../src/content/rich/richContentService.ts";
import { executionDispatchSelection } from "../../../src/execution/binding/executionStart.ts";
import { lookupFormalSource, openSourceReader } from "../../../src/source/reader/SourceReader.ts";
import {
  createFormalSource,
  reviseFormalSource,
  tombstoneFormalSource,
} from "../../../src/source/reader/sourceStore.ts";
import { makeExecutionHttp, seedExecutionRun } from "../access/executionHttpTestkit.ts";
import type { ModelReply } from "../model/localModelEndpoint.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const timestamp = "2026-11-26T00:00:00.000Z";
const scratchProjectId = ProjectId.make("project:scratch");
const excerptSourceId = SourceId.make("source:excerpt-notes");
const previewSourceId = SourceId.make("source:preview-report");
const decodeCaller = Schema.decodeUnknownSync(ExecutionCallerContext);
const dbServiceLayer = RichContentService.layer.pipe(
  Layer.provide(layerRichContentSources),
  Layer.provideMerge(authorizationLayer),
);

const seedViewCredential = Effect.fn("RichContentFixture.seedViewCredential")(function* (
  caller: ExecutionCallerContext,
) {
  const runId = RunId.make(`run:${caller.threadId}`);
  const providerInstanceId = ProviderInstanceId.make("fixture-pi");
  yield* seedExecutionRun({
    caller,
    runId,
    ordinal: 1,
    cwd: "/fixture",
    modelSelection: { instanceId: providerInstanceId, model: "local/fixture", effort: "high" },
    allowedToolIds: [ExodusUiToolName],
  }).pipe(
    Effect.provide(
      Layer.mock(PersonaDocuments.PersonaDocuments)({
        resolveVersionRefs: () => Effect.succeed(noPersonaVersions),
      }),
    ),
  );
  return {
    threadId: caller.threadId,
    providerInstanceId,
    execution: { runId, bindingId: caller.bindingId, bindingGeneration: caller.generation },
  };
});

const call = (id: string, name: string, args: Readonly<Record<string, unknown>> = {}) => ({
  id,
  name,
  arguments: args,
});
const toolReply = (...toolCalls: ReadonlyArray<ReturnType<typeof call>>): ModelReply => ({
  chunks: [{ toolCalls }],
});
const done: ModelReply = { chunks: [{ text: "Done" }] };
const declaredToolNames = (body: unknown): ReadonlyArray<string> =>
  (
    (body as { tools?: ReadonlyArray<{ function?: { name?: string }; name?: string }> })?.tools ??
    []
  )
    .map((entry) => entry.name ?? entry.function?.name ?? "")
    .filter((name) => name.length > 0);

const sampleTableNode = [
  "table",
  {
    id: RichComponentId.make("tbl-main"),
    columns: [
      { key: "item", label: "Item", valueType: "text" as const, sortable: true },
      { key: "score", label: "Score", valueType: "number" as const, sortable: true },
    ],
    rows: [
      { rowId: "row-a", cells: { item: "alpha", score: 10 } },
      { rowId: "row-b", cells: { item: "beta", score: 20 } },
    ],
    filterKey: "filterQuery",
    sortKey: "sortCol",
    sortDirKey: "sortDir",
  },
] as const;
const sampleMetricNode = [
  "metric",
  {
    id: RichComponentId.make("metrics-main"),
    label: "Throughput",
    value: 120,
    unit: "req/s",
    trend: "up" as const,
  },
] as const;
const sampleChoiceNode = [
  "choice",
  {
    id: RichComponentId.make("choice-main"),
    bind: "decision",
    mode: "single" as const,
    min: 1,
    max: 1,
    options: [
      { optionId: "opt-a", label: "Use WAL" },
      { optionId: "opt-b", label: "Keep Rollback" },
    ],
  },
] as const;
const sampleFieldNode = [
  "field",
  {
    id: RichComponentId.make("form-main"),
    name: "branchName",
    label: "Branch",
    fieldType: "text" as const,
    bind: "branchName",
    required: true,
    minLength: 2,
  },
] as const;
const sampleSubmitNode = [
  "button",
  {
    id: RichComponentId.make("btn-submit"),
    label: "Submit",
    action: ["@Submit", { include: ["decision", "branchName"], actionKind: "submit" }],
  },
] as const;

const mixedViewNodes = (excerptRef: unknown, previewRef: unknown) => [
  sampleTableNode,
  sampleMetricNode,
  [
    "excerpt",
    {
      id: RichComponentId.make("excerpt-main"),
      sourceRef: excerptRef,
      author: { kind: "user" as const },
      snippet: "Ship the structured view behind tool_search.",
    },
  ],
  sampleChoiceNode,
  sampleFieldNode,
  [
    "artifact",
    {
      id: RichComponentId.make("preview-main"),
      title: "Verification Report",
      sourceRef: previewRef,
      previewMode: "file" as const,
    },
  ],
  sampleSubmitNode,
];

const RICH_SESSION_TOOLS = [
  "read",
  "tool_search",
  "mcp__exodus__tool_search",
  "mcp__exodus__update_self_agreement",
  "mcp__exodus__update_self_habits",
  "mcp__exodus__exodus_create_bots",
  "mcp__exodus__exodus_ui",
  "mcp__exodus__html_render",
  "mcp__exodus__html_preview",
] as const;

const richRuntimeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-rich-content-" });
    const managedLayer = Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/fixture",
      isScratchProject: (id) => Effect.succeed(id === scratchProjectId),
    });
    const documents = PersonaDocuments.layer;
    const snapshotPersonas = layerSnapshotPersonaVersions.pipe(Layer.provide(documents));
    const commands = layerCommandHandlers.pipe(
      Layer.provideMerge(documents),
      Layer.provideMerge(admissionLayer),
      Layer.provideMerge(snapshotPersonas),
    );
    const accessPorts = layerAccessPorts.pipe(Layer.provide(Layer.merge(commands, managedLayer)));
    const sourceAuthorization = Layer.merge(
      SourceAuthorization.layer.pipe(Layer.provide(accessPorts)),
      accessPorts,
    );
    const contextLayer = ContextAssembler.layer.pipe(
      Layer.provide(PersonaLoader.layer),
      Layer.provide(NodeCrypto.layer),
      Layer.provideMerge(sourceAuthorization),
      Layer.provideMerge(documents),
    );
    return Layer.mergeAll(
      commands,
      contextLayer,
      RichContentService.layer.pipe(
        Layer.provide(layerRichContentSources),
        Layer.provide(sourceAuthorization),
      ),
    ).pipe(
      Layer.provideMerge(piTestServices),
      Layer.provideMerge(Sqlite.layerFromPath(path.join(stateDir, "state.sqlite"))),
      Layer.provideMerge(ServerConfig.layerTest(stateDir, { prefix: "exodus-rich-content-" })),
    );
  }),
).pipe(Layer.provideMerge(NodeServices.layer));

const makeFullMcpRegistrations = (
  projectForThread: (threadId: ThreadId) => ProjectId,
  providerInstanceId: ProviderInstanceId,
) => {
  const mockThreadShell = (id: ThreadId) =>
    Effect.succeed({
      ...liveThreadShell(id),
      projectId: projectForThread(id),
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "local/fixture" },
    });
  return Layer.mergeAll(McpHttpServer.layerTools, McpHttpServer.layerToolSearch).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(AssetSignerLive.AssetSigner)({}),
        Layer.mock(BotService)({}),
        Layer.mock(DeviceService)({ controlSnapshot: () => ({ devices: [] }) }),
        Layer.mock(DraftProposalStore)({}),
        Layer.mock(WorkspaceFileSystem)({}),
        Layer.mock(DocumentText)({}),
        Layer.mock(EnvironmentThemeService)({}),
        Layer.mock(GitManager)({}),
        Layer.mock(GitVcsDriver)({}),
        Layer.mock(GitWorkflowService)({}),
        Layer.mock(IssueService)({}),
        Layer.mock(ManagedProjectFolders)({
          namedProjectsRoot: "/fixture",
          isScratchProject: (id) => Effect.succeed(id === scratchProjectId),
        }),
        Layer.succeed(ThreadLinkWrites, () => Effect.die(new Error("Unexpected link write"))),
        Layer.mock(ProjectionStoreV2)({ getThreadShell: mockThreadShell }),
        Layer.mock(PeerForwarding)({}),
        Layer.mock(PeerLinkRequests)({}),
        Layer.mock(PeerLinks)({}),
        Layer.mock(PreviewAutomationBroker)({}),
        Layer.mock(HtmlPreviewBrowser)({
          installed: Effect.succeedNone,
          noSandbox: false,
        }),
        Layer.mock(PreviewManager)({}),
        Layer.mock(ProjectCloneTracker)({}),
        Layer.mock(ProjectService)({}),
        Layer.mock(ProjectSetupScriptRunner)({}),
        Layer.mock(ProviderAdapterRegistryV2)({}),
        Layer.mock(ProviderRegistry)({}),
        Layer.mock(PullRequestReviewGuideService)({}),
        Layer.mock(PullRequestMcpService)({}),
        Layer.mock(PullRequestService)({
          list: () =>
            Effect.succeed({
              viewers: {},
              providers: [],
              entries: [],
              errors: [],
              truncated: false,
              nextCursors: {},
            }),
        }),
        Layer.mock(RemoteDelegation)({}),
        Layer.mock(SecretRequests)({}),
        Layer.mock(ServerSecretStoreLive.ServerSecretStore)({}),
        Layer.mock(ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("rich-content-env")),
        }),
        Layer.mock(SourceControlRepositoryService)({}),
        Layer.mock(TaskFolders)({}),
        Layer.mock(ThreadIssueService)({}),
        Layer.mock(ThreadLaunchService)({}),
        Layer.mock(ThreadManagement.ThreadManagementService)({ getThreadShell: mockThreadShell }),
        Layer.mock(ThreadSearch.ThreadSearch)({}),
        Layer.mock(VcsStatusBroadcaster)({}),
        Layer.mock(Workflows)({}),
        NodeCrypto.layer,
        NodeServices.layer,
      ),
    ),
  );
};

const startRealPiScenario = Effect.fn("RichContent.start")(function* (input: {
  readonly replies: ReadonlyArray<ModelReply>;
}) {
  const harness = yield* makePiTestHarness({ replies: input.replies });
  yield* seedMainBot();
  yield* grantProject("grant-rich-content");
  const config = yield* ServerConfig.ServerConfig;
  const sql = yield* SqlClient.SqlClient;
  const documents = yield* PersonaDocuments.PersonaDocuments;
  const sourceAuth = yield* SourceAuthorization.SourceAuthorization;
  const sourceAccess = yield* SourceAccessLookupPort;
  const mcpObservationRuleAuthorizer = yield* McpObservationRuleAuthorizer;
  const providerSessions = yield* McpProviderSessions.McpProviderSessions;
  const richContent = yield* RichContentService;
  const registrationServices = Layer.mergeAll(
    Layer.succeed(ServerConfig.ServerConfig, config),
    Layer.succeed(SqlClient.SqlClient, sql),
    Layer.succeed(PersonaDocuments.PersonaDocuments, documents),
    Layer.succeed(SourceAuthorization.SourceAuthorization, sourceAuth),
    Layer.succeed(SourceAccessLookupPort, sourceAccess),
    Layer.succeed(McpObservationRuleAuthorizer, mcpObservationRuleAuthorizer),
    Layer.succeed(McpProviderSessions.McpProviderSessions, providerSessions),
    Layer.succeed(RichContentService, richContent),
    Layer.succeed(CommandAdmission, yield* CommandAdmission),
  );
  const http = yield* makeExecutionHttp(
    Layer.mergeAll(
      makeFullMcpRegistrations(() => projectA, harness.instanceId).pipe(
        Layer.provide(layerProjections),
        Layer.provide(registrationServices),
      ),
      Layer.succeed(RichContentService, richContent),
    ),
  );
  const runTurn = Effect.fn("RichContent.runTurn")(function* (turnInput: {
    readonly ordinal: number;
    readonly caller: ExecutionCallerContext;
    readonly allowedToolIds: ReadonlyArray<string>;
    readonly text: string;
  }) {
    const runId = RunId.make(`${turnInput.caller.threadId}-run-${turnInput.ordinal}`);
    const snapshot = yield* seedExecutionRun({
      runId,
      ordinal: turnInput.ordinal,
      cwd: harness.cwd,
      caller: turnInput.caller,
      allowedToolIds: turnInput.allowedToolIds,
      modelSelection: { instanceId: harness.instanceId, model: harness.model, effort: "high" },
    });
    const issued = yield* http.issue(runId, harness.instanceId, turnInput.caller);
    yield* providerSessions.set(issued.config);
    const modelSelection = executionDispatchSelection(snapshot.modelSelection);
    const runtimePolicy = {
      cwd: harness.cwd,
      runtimeMode: "full-access",
      interactionMode: "default",
    } as const;
    const runtime = yield* openAgentRuntimeSession({
      driver: harness.instance.driverKind,
      instanceId: harness.instanceId,
      runtimeDriver: harness.runtimeDriver,
      idAllocator: yield* IdAllocator.IdAllocatorV2,
      openInput: {
        threadId: turnInput.caller.threadId,
        providerSessionId: ProviderSessionId.make(
          `local-pi-${turnInput.caller.threadId}-${turnInput.ordinal}`,
        ),
        modelSelection,
        runtimePolicy,
        execution: {
          identity: {
            runId,
            bindingId: snapshot.bindingId,
            bindingGeneration: snapshot.bindingGeneration,
          },
          projectId: turnInput.caller.projectId,
          allowedToolIds: snapshot.allowedToolIds,
          skills: [],
        },
      },
    });
    const thread = yield* runtime.ensureThread({
      threadId: turnInput.caller.threadId,
      modelSelection,
      runtimePolicy,
    });
    const now = yield* DateTime.now;
    const appThread: OrchestrationV2AppThread = {
      id: turnInput.caller.threadId,
      projectId: turnInput.caller.projectId ?? scratchProjectId,
      title: "Structured view scenario",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: runtime.instanceId,
      modelSelection,
      runtimeMode: runtimePolicy.runtimeMode,
      interactionMode: runtimePolicy.interactionMode,
      branch: null,
      worktreePath: null,
      activeProviderThreadId: thread.id,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: turnInput.caller.threadId,
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };
    const bound = bindExodusTurnSession(runtime, {
      services: yield* getExodusTurnServices(),
      snapshot,
      threadId: turnInput.caller.threadId,
    });
    yield* bound.startTurn({
      appThread,
      threadId: turnInput.caller.threadId,
      providerThread: thread,
      runId,
      runOrdinal: turnInput.ordinal,
      providerTurnOrdinal: turnInput.ordinal,
      attemptId: RunAttemptId.make(`${runId}-attempt`),
      rootNodeId: NodeId.make(`${runId}-root`),
      message: {
        messageId: MessageId.make(`${runId}-message`),
        text: turnInput.text,
        attachments: [],
        createdBy: "user",
        creationSource: "web",
      },
      modelSelection,
      runtimePolicy,
    });
    const terminal = yield* runtime.events.pipe(
      Stream.takeUntil((event) => event.type === "turn.settled"),
      Stream.runCollect,
      Effect.map((events) => events.at(-1)),
    );
    expect(terminal).toMatchObject({ type: "turn.settled", outcome: "completed" });
  });
  return { harness, runTurn };
});

const layerHtmlRender = HtmlRender.layer.pipe(
  Layer.provide(Layer.merge(layerHtmlPreviewBrowser, layerHtmlProjectFiles)),
  Layer.provide(
    Layer.succeed(
      PreviewBrowser,
      PreviewBrowser.of({
        executable: Effect.die("This test has no preview browser."),
        installed: Effect.succeed(Option.none<string>()),
      }),
    ),
  ),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "exodus-html-render-" })),
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(ProjectStore.layer.pipe(Layer.provideMerge(authorizationLayer))),
);

const layerAssetConfig = ServerConfig.layerTest(process.cwd(), { prefix: "exodus-asset-access-" });
const layerAssetDependencies = Layer.mergeAll(
  layerReaderDatabase,
  layerAssetConfig,
  WorkspacePaths.layer,
  Layer.mock(ProjectionStoreV2)({}),
  Layer.mock(NativeAppIconResolver.NativeAppIconResolver)({}),
  Layer.mock(ProjectFaviconResolver.ProjectFaviconResolver)({}),
  Layer.mock(WorkspacePreviewRevisions.WorkspacePreviewRevisions)({}),
  AssetSignerLive.layer.pipe(
    Layer.provideMerge(ServerSecretStoreLive.layer.pipe(Layer.provide(layerAssetConfig))),
  ),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerAssetAccess = Layer.mergeAll(
  layerAssetWorkspace,
  layerAssetFavicon,
  layerAssetTurnItems,
).pipe(Layer.provideMerge(layerAssetDependencies));

it("advertises the structured-view versus visualization channel-selection rule", () => {
  expect(ExodusToolkit.tools[ExodusUiToolName].description).toContain(
    RICH_CONTENT_CHANNEL_SELECTION,
  );
  expect(HtmlRenderToolkit.tools.html_render.description).toContain(RICH_CONTENT_CHANNEL_SELECTION);
  expect(HtmlPreviewToolkit.tools.html_preview.description).toContain(
    RICH_CONTENT_CHANNEL_SELECTION,
  );
});

it.live(
  "discovers structured views in a projectless Main, rejects incomplete components, and replays the corrected view locally",
  () =>
    Effect.gen(function* () {
      const excerptRef = { sourceId: excerptSourceId, revision: 1 };
      const previewRef = { sourceId: previewSourceId, revision: 1 };
      const scenario = yield* startRealPiScenario({
        replies: [
          toolReply(
            call("search-ui", "tool_search", { query: "exodus_ui" }),
            call("search-html", "tool_search", { query: "html_render" }),
          ),
          toolReply(
            call("incomplete-view", "mcp__exodus__exodus_ui", {
              title: "Incomplete Decision",
              nodes: [["choice", { id: "missing-options", bind: "env", mode: "single" }]],
            }),
            call("incomplete-form", "mcp__exodus__exodus_ui", {
              title: "Invalid Non-Tuple",
              nodes: ["not-a-tuple"],
            }),
          ),
          toolReply(
            call("create-view", "mcp__exodus__exodus_ui", {
              title: "Release Decision",
              state: { decision: "opt-a", branchName: "main" },
              nodes: mixedViewNodes(excerptRef, previewRef),
            }),
          ),
          done,
        ],
      });
      const sql = yield* SqlClient.SqlClient;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      yield* sql`UPDATE exodus_bots SET is_main = 1 WHERE bot_id = ${mainCaller.botId}`;
      yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL WHERE binding_id = ${mainCaller.bindingId}`;
      yield* sql`
        INSERT OR REPLACE INTO exodus_threads (thread_id, payload_json) VALUES (
          ${mainCaller.threadId}, json_object(
            'id', ${mainCaller.threadId},
            'projectId', ${scratchProjectId},
            'title', 'Scratch Main',
            'providerInstanceId', ${scenario.harness.instanceId},
            'runtimeMode', 'full-access',
            'interactionMode', 'default',
            'createdAt', ${timestamp},
            'updatedAt', ${timestamp}
          )
        )
      `;
      yield* createFormalSource({
        sourceId: excerptSourceId,
        revision: Revision.make(1),
        owner: { kind: "bot_private", botId },
        locator: {
          kind: "thread_message",
          threadId: mainCaller.threadId,
          messageId: MessageId.make("message:excerpt"),
        },
        digest: "excerpt-digest",
        author: { kind: "user" },
        publicationStatus: "committed",
        createdAt: timestamp,
      });
      yield* createFormalSource({
        sourceId: previewSourceId,
        revision: Revision.make(1),
        owner: { kind: "bot_private", botId },
        locator: {
          kind: "thread_message",
          threadId: mainCaller.threadId,
          messageId: MessageId.make("message:preview"),
        },
        digest: "preview-digest",
        author: { kind: "bot", botId },
        publicationStatus: "committed",
        createdAt: timestamp,
      });
      const projectlessCaller: ExecutionCallerContext = { ...mainCaller, projectId: null };
      yield* scenario.runTurn({
        ordinal: 1,
        caller: projectlessCaller,
        allowedToolIds: RICH_SESSION_TOOLS,
        text: "Show a structured release decision",
      });

      const turn1Tools = declaredToolNames(scenario.harness.endpoint.requests[0]?.body);
      expect(turn1Tools).toContain("tool_search");
      expect(turn1Tools).not.toContain("mcp__exodus__exodus_ui");
      expect(turn1Tools).not.toContain("mcp__exodus__html_render");
      const discovered = JSON.stringify(scenario.harness.endpoint.requests[1]?.body);
      expect(discovered).toContain("mcp__exodus__exodus_ui");
      expect(discovered).toContain("mcp__exodus__html_render");
      expect(discovered).toMatch(/Use exodus_ui [^.]*choices[^.]*forms[^.]*backend actions/u);
      expect(discovered).toMatch(/Use html_render for freeform read-only diagrams/u);
      expect(discovered).toContain("Use plain Markdown for ordinary lists and small tables");
      expect(discovered).toContain("@Set");
      expect(discovered).toContain("@Submit");

      const correctionRequest = scenario.harness.endpoint.requests[2]?.body as
        | { messages?: ReadonlyArray<{ role?: string; content?: unknown; tool_call_id?: string }> }
        | undefined;
      const rejection = correctionRequest?.messages?.find(
        (message) => message.role === "tool" && message.tool_call_id === "incomplete-view",
      );
      expect(JSON.stringify(rejection?.content)).toContain("choice");
      const validationFor = (id: string) =>
        JSON.stringify(
          correctionRequest?.messages?.find(
            (message) => message.role === "tool" && message.tool_call_id === id,
          )?.content,
        );
      expect(validationFor("incomplete-form")).toContain("Unsupported UI primitive");

      const service = yield* RichContentService;
      const listed = yield* service.listConversationViews(mainCaller.conversationId);
      expect(listed).toHaveLength(1);
      const view = listed[0]!;
      expect(view.title).toBe("Release Decision");
      const createMessages = (
        scenario.harness.endpoint.requests.at(-1)?.body as
          | {
              readonly messages?: ReadonlyArray<{
                readonly role?: string;
                readonly tool_call_id?: string;
                readonly content?: string;
              }>;
            }
          | undefined
      )?.messages;
      const createReceipt = createMessages?.find(
        (m) => m.role === "tool" && m.tool_call_id === "create-view",
      )?.content;
      expect(typeof createReceipt).toBe("string");
      expect(Buffer.byteLength(createReceipt!, "utf8")).toBeLessThanOrEqual(200);
      expect(JSON.parse(createReceipt!)).toEqual({
        viewId: view.viewId,
        status: "active",
        sourceVersion: 1,
        summary: "7 components ready",
      });
      expect(createReceipt).not.toContain('"nodes"');
      expect(view.nodes.map((node) => node[0])).toEqual([
        "table",
        "metric",
        "excerpt",
        "choice",
        "field",
        "artifact",
        "button",
      ]);

      const requestCount = scenario.harness.endpoint.requests.length;
      const cwd = scenario.harness.cwd;
      const processCwd = process.cwd();
      const dbPath = path.join(config.cwd, "state.sqlite");
      const restartLayer = RichContentService.layer.pipe(
        Layer.provide(layerRichContentSources),
        Layer.provide(layerSourceAuthorizationWithFolders(layerNoScratchProjects)),
        Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })),
      );
      yield* Effect.gen(function* () {
        const restarted = yield* RichContentService;
        const replayed = yield* restarted.replayView({ viewId: view.viewId });
        expect(replayed.kind).toBe("ready");
        if (replayed.kind !== "ready") return;
        const table = replayed.view.nodes.find((node) => node[0] === "table");
        expect(table?.[0]).toBe("table");
        if (table?.[0] !== "table") return;
        const tableProps = table[1] as RichTableProps;
        let local = upsertRichViewInLocalState(INITIAL_RICH_CONTENT_LOCAL_UI_STATE, replayed.view);
        local = applyRichViewLocalAction(
          local,
          makeSetStateEnvelope({
            viewId: view.viewId,
            componentId: tableProps.id,
            key: "sortCol",
            value: "score",
          }),
        );
        local = applyRichViewLocalAction(
          local,
          makeSetStateEnvelope({
            viewId: view.viewId,
            componentId: tableProps.id,
            key: "sortDir",
            value: "desc",
          }),
        );
        local = applyRichViewLocalAction(
          local,
          makeSetStateEnvelope({
            viewId: view.viewId,
            componentId: tableProps.id,
            key: "filterQuery",
            value: "alpha",
          }),
        );
        local = applyRichViewLocalAction(
          local,
          makeOpenArtifactEnvelope({
            viewId: view.viewId,
            componentId: RichComponentId.make("preview-main"),
            sourceRef: { sourceId: previewSourceId, revision: Revision.make(1) },
            previewMode: "file",
          }),
        );
        expect(
          selectTableDisplayRows(tableProps, selectRichViewStateValues(local, view.viewId)).map(
            (row) => row.rowId,
          ),
        ).toEqual(["row-a"]);
        expect(selectActiveArtifactPreview(local)?.componentId).toBe(
          RichComponentId.make("preview-main"),
        );
      }).pipe(Effect.provide(restartLayer));
      expect(scenario.harness.endpoint.requests.length).toBe(requestCount);
      if (
        (yield* Config.String("VITE_EXODUS_BENCH").pipe(Config.withDefault(""))) === "rich-wire"
      ) {
        const last = scenario.harness.endpoint.requests.at(-1)!.body as {
          messages: Array<{
            role: string;
            tool_call_id?: string;
            content?: string;
            tool_calls?: Array<{ id: string; function: { arguments: string } }>;
          }>;
        };
        const calls = last.messages.flatMap((m) => m.tool_calls ?? []);
        const receiptFor = (id: string) => {
          const text = last.messages.find(
            (m) => m.role === "tool" && m.tool_call_id === id,
          )?.content;
          if (typeof text !== "string" || !text)
            throw new Error("Missing recorded tool response: " + id);
          return text;
        };
        const argsFor = (id: string) => {
          const args = calls.find((c) => c.id === id)?.function.arguments;
          if (typeof args !== "string" || !args)
            throw new Error("Missing recorded tool argument: " + id);
          return args;
        };
        const receipt = receiptFor("create-view");
        const payload = JSON.parse(receipt) as {
          viewId: string;
          status: string;
          nodes?: unknown[];
        };
        expect(payload.viewId).toBe(view.viewId);
        expect(payload.status).toBe("active");
        const echoedNodes = payload.nodes;
        if (echoedNodes !== undefined) {
          expect(echoedNodes).toEqual(view.nodes);
        }
        const retryIds = ["incomplete-view", "incomplete-form"];
        const envelope = {
          channel: "server" as const,
          actionId: RichActionId.make("rich-pick-01"),
          viewId: view.viewId,
          sourceVersion: view.sourceVersion,
          componentId: RichComponentId.make("btn-submit"),
          actionKind: "submit" as const,
          payload: {
            values: { decision: "opt-a", branchName: "main" },
            include: ["decision", "branchName"],
          },
        };
        const committed = yield* service.submitAction({ envelope });
        expect(committed.status).toBe("committed");
        const byteSize = (text: string) => Buffer.byteLength(text, "utf8");
        yield* Console.info(
          "[EXODUS_BENCH_RICH_WIRE] " +
            JSON.stringify({
              generatedArgumentsBytes: byteSize(argsFor("create-view")),
              toolResultContentBytes: byteSize(receipt),
              echoedNodesValueBytes:
                echoedNodes === undefined ? 0 : byteSize(JSON.stringify(echoedNodes)),
              rejectedArgumentBytes: retryIds.map((id) => byteSize(argsFor(id))),
              correctionResultBytes: retryIds.map((id) => byteSize(receiptFor(id))),
              allRequestBodyBytesIncludingAccumulatedHistory:
                scenario.harness.endpoint.requests.map((r) => byteSize(r.rawBody)),
              actionEnvelopeBytes: byteSize(JSON.stringify(envelope)),
              actionReceiptBytes: byteSize(JSON.stringify(committed)),
            }),
        );
      }
      expect(scenario.harness.cwd).toBe(cwd);
      expect(process.cwd()).toBe(processCwd);
    }).pipe(Effect.provide(richRuntimeLayer)),
);

it.live(
  "creates independent rich views across multi-call Pi continuations and replays them in order after restart",
  () =>
    Effect.gen(function* () {
      const repeatedArgs = {
        title: "Repeated request",
        nodes: [["text", { id: "repeat-text", text: "Repeated content" }]],
      };
      const scenario = yield* startRealPiScenario({
        replies: [
          toolReply(call("search-ui", "tool_search", { query: "exodus_ui" })),
          toolReply(
            call("create-repeat-1", "mcp__exodus__exodus_ui", repeatedArgs),
            call("create-repeat-2", "mcp__exodus__exodus_ui", repeatedArgs),
          ),
          toolReply(
            call("create-third", "mcp__exodus__exodus_ui", {
              title: "Third view",
              nodes: [["text", { id: "third-text", text: "Third content" }]],
            }),
          ),
          toolReply(
            call("invalid-view", "mcp__exodus__exodus_ui", {
              title: "Needs correction",
              nodes: [["choice", { id: "broken-choice", bind: "choice", mode: "single" }]],
            }),
            call("create-fourth", "mcp__exodus__exodus_ui", {
              title: "Fourth view",
              nodes: [["text", { id: "fourth-text", text: "Fourth content" }]],
            }),
          ),
          toolReply(
            call("create-corrected", "mcp__exodus__exodus_ui", {
              title: "Needs correction",
              nodes: [["text", { id: "corrected-text", text: "Corrected content" }]],
            }),
          ),
          done,
        ],
      });
      yield* scenario.runTurn({
        ordinal: 1,
        caller: mainCaller,
        allowedToolIds: RICH_SESSION_TOOLS,
        text: "Create several independent structured views, correct any rejected view, and finish.",
      });

      expect(scenario.harness.endpoint.requests).toHaveLength(6);
      expect(declaredToolNames(scenario.harness.endpoint.requests[0]?.body)).not.toContain(
        "mcp__exodus__exodus_ui",
      );
      expect(JSON.stringify(scenario.harness.endpoint.requests[1]?.body)).toContain(
        "mcp__exodus__exodus_ui",
      );
      const finalMessages = (
        scenario.harness.endpoint.requests.at(-1)?.body as
          | {
              readonly messages?: ReadonlyArray<{
                readonly role?: string;
                readonly tool_call_id?: string;
                readonly content?: string;
                readonly tool_calls?: ReadonlyArray<{
                  readonly id: string;
                  readonly function: { readonly arguments: string };
                }>;
              }>;
            }
          | undefined
      )?.messages;
      const calls = finalMessages?.flatMap((message) => message.tool_calls ?? []) ?? [];
      const argumentsFor = (id: string) => {
        const raw = calls.find((toolCall) => toolCall.id === id)?.function.arguments;
        if (raw === undefined) throw new Error(`Missing tool arguments for ${id}`);
        return JSON.parse(raw) as Record<string, unknown>;
      };
      const resultTextFor = (id: string) => {
        const content = finalMessages?.find(
          (message) => message.role === "tool" && message.tool_call_id === id,
        )?.content;
        if (content === undefined) throw new Error(`Missing tool result for ${id}`);
        return content;
      };
      const receiptFor = (id: string) =>
        JSON.parse(resultTextFor(id)) as {
          readonly viewId: string;
          readonly status: string;
          readonly sourceVersion: number;
        };
      const createIds = [
        "create-repeat-1",
        "create-repeat-2",
        "create-third",
        "create-fourth",
        "create-corrected",
      ] as const;
      const receipts = createIds.map(receiptFor);
      const viewIds = receipts.map((receipt) => receipt.viewId);

      expect(argumentsFor("create-repeat-1")).toEqual(argumentsFor("create-repeat-2"));
      expect(argumentsFor("create-repeat-1")).not.toHaveProperty("viewId");
      expect(new Set(viewIds).size).toBe(5);
      expect(receipts).toEqual(
        viewIds.map((viewId) => ({
          viewId,
          status: "active",
          sourceVersion: 1,
          summary: "1 component ready",
        })),
      );
      expect(resultTextFor("invalid-view")).toContain("choice");

      const service = yield* RichContentService;
      const listed = yield* service.listConversationViews(mainCaller.conversationId);
      // Calls in one Pi response may execute concurrently. Their commit order is authoritative.
      expect(listed.slice(0, 2).map((view) => view.viewId)).toEqual(
        expect.arrayContaining(viewIds.slice(0, 2)),
      );
      expect(listed.slice(2).map((view) => view.viewId)).toEqual(viewIds.slice(2));
      const sql = yield* SqlClient.SqlClient;
      const receiptsInDatabase = yield* sql`SELECT request_id FROM exodus_command_receipts
        WHERE command = 'rich_view.create'`;
      expect(receiptsInDatabase).toHaveLength(5);
      expect(listed.map((view) => view.title)).toEqual([
        "Repeated request",
        "Repeated request",
        "Third view",
        "Fourth view",
        "Needs correction",
      ]);

      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const restartLayer = RichContentService.layer.pipe(
        Layer.provide(layerRichContentSources),
        Layer.provide(layerSourceAuthorizationWithFolders(layerNoScratchProjects)),
        Layer.provideMerge(
          NodeSqliteClient.layer({ filename: path.join(config.cwd, "state.sqlite") }),
        ),
      );
      const replayedAfterRestart = yield* Effect.gen(function* () {
        const restarted = yield* RichContentService;
        return yield* restarted.listConversationViews(mainCaller.conversationId);
      }).pipe(Effect.provide(restartLayer));
      expect(
        replayedAfterRestart.map(({ viewId, title, sourceVersion }) => ({
          viewId,
          title,
          sourceVersion,
        })),
      ).toEqual(
        listed.map(({ viewId, title, sourceVersion }) => ({
          viewId,
          title,
          sourceVersion,
        })),
      );
    }).pipe(Effect.provide(richRuntimeLayer)),
);

it.effect(
  "rechecks live authorization and keeps action receipts idempotent across payload, version, author, and Room membership",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainBot();
      yield* grantProject("grant-actions");
      const service = yield* RichContentService;
      const viewId = RichViewId.make("view-actions");
      yield* service.createView({
        viewId,
        credential: yield* seedViewCredential(mainCaller),
        state: { decision: "opt-a", branchName: "main" },
        nodes: [sampleChoiceNode, sampleFieldNode, sampleSubmitNode],
      });
      const choiceActionId = RichActionId.make("act-choice-1");
      const envelope = {
        channel: "server" as const,
        actionId: choiceActionId,
        viewId,
        sourceVersion: EntityVersion.make(1),
        componentId: RichComponentId.make("btn-submit"),
        actionKind: "submit" as const,
        payload: {
          values: { decision: "opt-a", branchName: "main" },
          include: ["decision", "branchName"],
        },
      };
      const first = yield* service.submitAction({ envelope });
      expect(first.status).toBe("committed");
      expect(yield* service.submitAction({ envelope })).toEqual(first);
      expect(
        (yield* service.submitAction({
          envelope: {
            channel: "server",
            actionId: RichActionId.make("act-form-ok"),
            viewId,
            sourceVersion: EntityVersion.make(1),
            componentId: RichComponentId.make("btn-submit"),
            actionKind: "submit",
            payload: {
              values: { decision: "opt-a", branchName: "feat/rich-ui" },
              include: ["decision", "branchName"],
            },
          },
        })).status,
      ).toBe("committed");
      expect(
        (yield* Effect.flip(
          service.submitAction({
            envelope: {
              ...envelope,
              payload: {
                values: { decision: "opt-b", branchName: "main" },
                include: ["decision", "branchName"],
              },
            },
          }),
        ))._tag,
      ).toBe("action_payload_conflict");
      yield* service.reviseView({
        viewId,
        expectedVersion: EntityVersion.make(1),
        state: { decision: "opt-a", branchName: "main" },
        nodes: [sampleChoiceNode, sampleFieldNode, sampleSubmitNode],
      });
      expect(
        (yield* Effect.flip(
          service.submitAction({
            envelope: { ...envelope, actionId: RichActionId.make("act-stale") },
          }),
        ))._tag,
      ).toBe("version_conflict");

      const roomConvId = ConversationId.make("conv-room-actions");
      const roomBindId = BindingId.make("bind-room-actions");
      const roomThreadId = ThreadId.make("thread-room-actions");
      const coordinator = BotId.make("bot-room-coord");
      yield* insertBot(coordinator);
      yield* insertConversation(roomConvId, "room", null, roomId);
      yield* sql`
        INSERT INTO exodus_rooms (
          room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at
        ) VALUES (${roomId}, ${roomConvId}, 'Action Room', ${coordinator}, NULL, 1, 1, ${timestamp}, ${timestamp})
      `;
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id,
          cwd, thread_id, status, version, created_at, updated_at
        ) VALUES (
          ${roomBindId}, ${roomConvId}, ${botId}, 'room_member', 1, ${projectA},
          '/fixture', ${roomThreadId}, 'valid', 1, ${timestamp}, ${timestamp}
        )
      `;
      yield* sql`
        INSERT INTO exodus_room_members (
          room_id, bot_id, status, revision, joined_at, removed_at, updated_at
        ) VALUES
          (${roomId}, ${coordinator}, 'active', 1, ${timestamp}, NULL, ${timestamp}),
          (${roomId}, ${botId}, 'active', 1, ${timestamp}, NULL, ${timestamp})
      `;
      const roomViewId = RichViewId.make("view-room-actions");
      const roomActor = decodeCaller({
        bindingId: roomBindId,
        conversationId: roomConvId,
        botId,
        kind: "room_member",
        generation: 1,
        projectId: projectA,
        threadId: roomThreadId,
      });
      yield* service.createView({
        viewId: roomViewId,
        credential: yield* seedViewCredential(roomActor),
        state: { decision: "opt-a", branchName: "main" },
        nodes: [sampleChoiceNode, sampleFieldNode, sampleSubmitNode],
      });
      yield* sql`UPDATE exodus_room_members SET status = 'removed', removed_at = ${timestamp} WHERE room_id = ${roomId} AND bot_id = ${botId}`;
      expect(
        yield* Effect.flip(
          service.submitAction({
            caller: roomActor,
            envelope: {
              channel: "server",
              actionId: RichActionId.make("act-room-removed"),
              viewId: roomViewId,
              sourceVersion: EntityVersion.make(1),
              componentId: RichComponentId.make("btn-submit"),
              actionKind: "submit",
              payload: {
                values: { decision: "opt-a", branchName: "main" },
                include: ["decision", "branchName"],
              },
            },
          }),
        ),
      ).toMatchObject({ _tag: "permission_denied", reason: "room_membership_denied" });

      yield* sql`UPDATE exodus_bots SET lifecycle = 'deleted', deletion_barrier_at = ${timestamp} WHERE bot_id = ${botId}`;
      expect(yield* service.replayView({ viewId })).toEqual({
        kind: "invalidated",
        viewId,
        reason: "author_bot_deleted",
      });
      expect(
        (yield* Effect.flip(
          service.submitAction({
            envelope: {
              ...envelope,
              actionId: RichActionId.make("act-deleted"),
              sourceVersion: EntityVersion.make(2),
            },
          }),
        ))._tag,
      ).toBe("view_invalidated");
    }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect(
  "writes SourceRef resource metadata, denies private and revoked audiences, and blocks tombstoned readback",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainBot();
      yield* grantProject("grant-media");
      yield* sql`CREATE TABLE formal_body (id TEXT PRIMARY KEY, revision INTEGER, digest TEXT, body TEXT) STRICT`;
      const sourceId = SourceId.make("source:media-diagram");
      const metadata = {
        resourceKind: "image",
        mimeType: "image/png",
        byteSize: 1024,
        location: { kind: "managed_attachment", attachmentId: "attachment:diagram" },
      } satisfies SourceResourceMetadata;
      const source = {
        sourceId,
        revision: Revision.make(1),
        owner: { kind: "project" as const, projectId: projectA },
        locator: { kind: "project_file" as const, projectId: projectA, path: "diagram.png" },
        digest: "image-digest",
        author: { kind: "user" as const },
        publicationStatus: "committed" as const,
        createdAt: timestamp,
        metadata,
      };
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* createFormalSource(source);
          yield* sql`INSERT INTO formal_body VALUES ('diagram.png', 1, 'image-digest', 'Original caption')`;
        }),
      );
      expect(yield* lookupFormalSource(sourceId)).toEqual({ ...source, deletedAt: null });
      const reader = yield* openSourceReader({
        caller: mainCaller,
        readBodyPage: Effect.fn("RichContent.formalBody")(function* (ref, { offset, limit }) {
          if (ref.locator.kind !== "project_file") return { kind: "not_found" } as const;
          const [row] = yield* sql<{ readonly body: string }>`
            SELECT body FROM formal_body WHERE id = ${ref.locator.path}
              AND revision = ${ref.revision} AND digest = ${ref.digest}
          `.pipe(Effect.orDie);
          return row === undefined
            ? ({ kind: "revision_mismatch" } as const)
            : {
                kind: "page" as const,
                text: row.body.slice(offset, offset + limit),
                hasMore: offset + limit < row.body.length,
              };
        }),
      });
      const request = { sourceRef: sourceId, revision: source.revision, cursor: null, limit: 32 };
      expect(yield* reader.read(request)).toMatchObject({ kind: "page", metadata });
      const updatedMetadata = { ...metadata, byteSize: 2048 };
      yield* sql.withTransaction(
        Effect.gen(function* () {
          expect(
            yield* reviseFormalSource({
              ...source,
              digest: "next-digest",
              metadata: updatedMetadata,
            }),
          ).toBe(true);
          yield* sql`UPDATE formal_body SET revision = 2, digest = 'next-digest', body = 'Updated caption' WHERE id = 'diagram.png'`;
        }),
      );
      expect(yield* reader.read({ ...request, revision: Revision.make(2) })).toMatchObject({
        kind: "page",
        metadata: updatedMetadata,
      });

      const privateSource = {
        sourceId: SourceId.make("source:user-private"),
        revision: Revision.make(1),
        owner: { kind: "user_private" as const },
        locator: { kind: "environment_event" as const, subscriptionId: "sub", eventId: "private" },
        digest: "private-digest",
        author: { kind: "system" as const },
        publicationStatus: "committed" as const,
        createdAt: timestamp,
      };
      yield* createFormalSource(privateSource);
      const auth = yield* SourceAuthorization.SourceAuthorization;
      expect(
        yield* auth.authorizeSourceRead(mainCaller, { ...privateSource, deletedAt: null }),
      ).toEqual({
        decision: "deny",
        reason: "source_scope_denied",
      });
      const privateReader = yield* openSourceReader({
        caller: mainCaller,
        readBodyPage: () => Effect.die("user-private content reached a Bot"),
      });
      expect(
        yield* privateReader.read({
          sourceRef: privateSource.sourceId,
          revision: privateSource.revision,
          cursor: null,
          limit: 16,
        }),
      ).toEqual({ kind: "unauthorized" });

      yield* grantProject("grant-b", { projectId: projectB });
      const projectSourceId = SourceId.make("source:project-b");
      yield* createFormalSource({
        sourceId: projectSourceId,
        revision: Revision.make(1),
        owner: { kind: "project", projectId: projectB },
        locator: { kind: "project_file", projectId: projectB, path: "notes.md" },
        digest: "notes-digest",
        author: { kind: "user" },
        publicationStatus: "committed",
        createdAt: timestamp,
      });
      yield* revokeProject("revoke-b", { projectId: projectB });
      expect(
        yield* reader.read({
          sourceRef: projectSourceId,
          revision: Revision.make(1),
          cursor: null,
          limit: 16,
        }),
      ).toEqual({ kind: "unauthorized" });

      expect(
        yield* tombstoneFormalSource({
          sourceId,
          revision: Revision.make(2),
          deletedAt: timestamp,
        }),
      ).toBe(true);
      expect(yield* reader.read({ ...request, revision: Revision.make(2) })).toEqual({
        kind: "deleted",
      });
    }).pipe(Effect.provide(authorizationLayer)),
);

it.effect(
  "injects zero-egress CSP, rejects projectless and escaped disk paths, and revokes Room attachment URLs",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sql = yield* SqlClient.SqlClient;
      const config = yield* ServerConfig.ServerConfig;
      const render = yield* HtmlRender.HtmlRender;
      const project = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-render-project-" });
      const outside = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-render-outside-" });
      yield* seedMainBot();
      yield* sql`
        INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES (${projectA}, 'Render fixture', ${project}, '[]', ${timestamp}, ${timestamp})
      `;
      yield* sql`
        INSERT INTO exodus_bot_project_grants (bot_id, project_id, status, revision, created_at, updated_at)
        VALUES (${botId}, ${projectA}, 'active', 1, ${timestamp}, ${timestamp})
      `;
      const writePage = Effect.fn("RichContent.writePage")(function* (root: string, name: string) {
        const file = path.join(root, name);
        yield* fs.writeFileString(file, "<!doctype html><p>Authorized page</p>");
        return file;
      });
      const insidePage = yield* writePage(project, "page.html");
      const outsidePage = yield* writePage(outside, "page.html");
      const insideImage = path.join(project, "shot.png");
      yield* fs.writeFile(
        insideImage,
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      );
      const caller = { threadId: mainCaller.threadId, fullAccess: true };
      const prepared = yield* render.prepare(
        '<!doctype html><html><head><title>Chart</title></head><body><img src="data:image/png;base64,AAAA"></body></html>',
        caller,
      );
      const csp = prepared.match(
        /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/,
      )?.[1];
      expect(csp?.split("; ")).toEqual([
        "default-src 'none'",
        "script-src 'unsafe-inline'",
        "style-src 'unsafe-inline'",
        "img-src data: blob:",
        "font-src data:",
        "media-src data: blob:",
        "connect-src 'none'",
        "frame-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
        "object-src 'none'",
      ]);
      const published = yield* render.publish({
        ...caller,
        html: '<!doctype html><p>inline</p><img src="data:image/png;base64,AAAA">',
        title: "Inline",
        height: 200,
      });
      expect(published.title).toBe("Inline");

      const denied = Effect.fn("RichContent.expectDenied")(function* (
        source: HtmlRender.HtmlRenderSource,
      ) {
        expect(
          yield* render
            .publish({ ...source, ...caller, title: "X", height: 200 })
            .pipe(Effect.flip),
        ).toBeInstanceOf(HtmlRenderPathDeniedError);
        expect(yield* render.preview({ ...source, caller }).pipe(Effect.flip)).toBeInstanceOf(
          HtmlRenderPathDeniedError,
        );
      });
      yield* denied({ path: outsidePage });
      yield* denied({ path: path.resolve(project, "../escape/page.html") });
      const internal = path.join(config.secretsDir, "page.html");
      yield* fs.makeDirectory(config.secretsDir, { recursive: true });
      yield* fs.writeFileString(internal, "<!doctype html><p>internal</p>");
      yield* denied({ path: internal });
      if (symlinksSupported) {
        const linkedDir = path.join(project, "linked");
        yield* fs.symlink(outside, linkedDir);
        yield* denied({ path: path.join(linkedDir, "page.html") });
      }

      yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL WHERE thread_id = ${mainCaller.threadId}`;
      yield* denied({ path: insidePage });
      expect(
        yield* render.prepare(`<img src="${insideImage}">`, caller).pipe(Effect.flip),
      ).toBeInstanceOf(HtmlRenderPathDeniedError);
      expect(yield* render.prepare('<img src="data:image/png;base64,AAAA">', caller)).toContain(
        "data:image/png",
      );
    }).pipe(Effect.provide(layerHtmlRender)),
);

it.effect("rejects a Room attachment URL immediately after the member is removed", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOtherBot();
    yield* seedRoomMember();
    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const creatorBindingId = BindingId.make("binding:room-creator-b");
    const creatorThreadId = ThreadId.make("thread:room-creator-b");
    yield* sql`
      INSERT INTO exodus_rooms (room_id, conversation_id, name, coordinator_bot_id, project_id, revision, created_at, updated_at)
      VALUES (${roomId}, ${roomCaller.conversationId}, 'Asset Room', ${otherBotId}, ${projectA}, 1, ${timestamp}, ${timestamp})
    `;
    yield* sql`
      INSERT INTO exodus_room_members (room_id, bot_id, status, revision, joined_at, updated_at)
      VALUES (${roomId}, ${botId}, 'active', 1, ${timestamp}, ${timestamp}),
             (${roomId}, ${otherBotId}, 'active', 1, ${timestamp}, ${timestamp})
    `;
    yield* sql`
      INSERT INTO exodus_bot_project_grants (bot_id, project_id, status, revision, created_at, updated_at)
      VALUES (${botId}, ${projectA}, 'active', 1, ${timestamp}, ${timestamp}),
             (${otherBotId}, ${projectA}, 'active', 1, ${timestamp}, ${timestamp})
    `;
    yield* sql`
      INSERT INTO exodus_execution_bindings (
        binding_id, conversation_id, bot_id, kind, generation, project_id,
        cwd, thread_id, status, version, created_at, updated_at
      ) VALUES (
        ${creatorBindingId}, ${roomCaller.conversationId}, ${otherBotId}, 'room_member', 1, ${projectA},
        '/workspace', ${creatorThreadId}, 'valid', 1, ${timestamp}, ${timestamp}
      )
    `;
    // Attachment authored by member B (otherBotId), viewed by non-creator member A (botId / roomCaller).
    const attachmentId = createAttachmentId(creatorThreadId, "html")!;
    yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
    yield* fs.writeFileString(
      path.join(config.attachmentsDir, `${attachmentId}.html`),
      "<!doctype html><p>Room attachment</p>",
    );
    const signedA = yield* issueAssetUrl({
      resource: { _tag: "attachment", attachmentId, disposition: "inline" },
      viewerBindingId: roomCaller.bindingId,
      viewerBotId: botId,
    });
    const signedB = yield* issueAssetUrl({
      resource: { _tag: "attachment", attachmentId, disposition: "inline" },
      viewerBindingId: creatorBindingId,
      viewerBotId: otherBotId,
    });
    const [, , , tokenA, nameA] = signedA.relativeUrl.split("/");
    const [, , , tokenB, nameB] = signedB.relativeUrl.split("/");
    expect(yield* resolveAsset(tokenA!, nameA!)).toMatchObject({
      attachment: true,
      protected: true,
    });
    expect(yield* resolveAsset(tokenB!, nameB!)).toMatchObject({
      attachment: true,
      protected: true,
    });

    // Remove member A while creator B stays active: A's signed URL fails immediately, B's stays usable.
    yield* sql`UPDATE exodus_room_members SET status = 'removed', removed_at = ${timestamp} WHERE room_id = ${roomId} AND bot_id = ${botId}`;
    expect(yield* resolveAsset(tokenA!, nameA!)).toBeNull();
    expect(yield* resolveAsset(tokenB!, nameB!)).toMatchObject({
      attachment: true,
      protected: true,
    });
  }).pipe(Effect.provide(layerAssetAccess)),
);

it.live(
  "degrades missing/unauthorized SourceRefs immediately in exodus_ui MCP return and hides revoked snippets across listConversationViews",
  () =>
    Effect.gen(function* () {
      const validRef = { sourceId: excerptSourceId, revision: 1 };
      const missingRef = { sourceId: SourceId.make("source:missing-e2e"), revision: 1 };
      const scenario = yield* startRealPiScenario({
        replies: [
          toolReply(call("search-ui", "tool_search", { query: "exodus_ui" })),
          toolReply(
            call("create-view", "mcp__exodus__exodus_ui", {
              title: "Source Verification View",
              nodes: [
                sampleTableNode,
                [
                  "excerpt",
                  {
                    id: RichComponentId.make("ex-valid"),
                    sourceRef: validRef,
                    author: { kind: "user" },
                    snippet: "Authorized project source snippet.",
                  },
                ],
                [
                  "excerpt",
                  {
                    id: RichComponentId.make("ex-forged"),
                    sourceRef: missingRef,
                    author: { kind: "user" },
                    snippet: "Forged missing snippet should not persist.",
                  },
                ],
              ],
            }),
          ),
          done,
        ],
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_bots SET is_main = 1 WHERE bot_id = ${mainCaller.botId}`;
      yield* createFormalSource({
        sourceId: excerptSourceId,
        revision: Revision.make(1),
        owner: { kind: "project", projectId: projectA },
        locator: { kind: "project_file", projectId: projectA, path: "notes.md" },
        digest: "notes-digest",
        author: { kind: "user" },
        publicationStatus: "committed",
        createdAt: timestamp,
      });

      yield* scenario.runTurn({
        ordinal: 1,
        caller: mainCaller,
        allowedToolIds: RICH_SESSION_TOOLS,
        text: "Create a structured view with a missing sourceRef",
      });

      // Turn 2 tool result in the Pi request history must show immediate degradation of ex-forged.
      const messages = (
        scenario.harness.endpoint.requests[2]?.body as
          | {
              readonly messages?: ReadonlyArray<{
                readonly role?: string;
                readonly tool_call_id?: string;
                readonly content?: string;
              }>;
            }
          | undefined
      )?.messages;
      const createViewToolContent = messages?.find(
        (message) => message.role === "tool" && message.tool_call_id === "create-view",
      )?.content;
      expect(typeof createViewToolContent).toBe("string");
      expect(Buffer.byteLength(createViewToolContent!, "utf8")).toBeLessThanOrEqual(200);
      const parsedReceipt = JSON.parse(createViewToolContent!) as {
        readonly viewId: string;
        readonly status: string;
        readonly sourceVersion: number;
        readonly summary: string;
      };
      expect(Object.keys(parsedReceipt).sort()).toEqual([
        "sourceVersion",
        "status",
        "summary",
        "viewId",
      ]);
      expect(parsedReceipt.status).toBe("active");
      expect(parsedReceipt.sourceVersion).toBe(1);
      expect(parsedReceipt.summary).toContain("ex-forged");
      expect(parsedReceipt.summary).toContain("invalidated");
      expect(createViewToolContent).not.toContain("Forged missing snippet should not persist.");
      expect(createViewToolContent).not.toContain('"nodes"');

      const service = yield* RichContentService;
      const beforeRevoke = yield* service.listConversationViews(mainCaller.conversationId);
      expect(beforeRevoke).toHaveLength(1);
      expect(beforeRevoke[0]?.nodes.map((node) => node[0])).toEqual([
        "table",
        "excerpt",
        "invalidated",
      ]);

      // Revoking projectA invalidates the entire project-bound view in both replayView and listConversationViews.
      yield* revokeProject("revoke-a-e2e", { projectId: projectA });
      expect((yield* service.replayView({ viewId: beforeRevoke[0]!.viewId })).kind).toBe(
        "invalidated",
      );
      const afterRevoke = yield* service.listConversationViews(mainCaller.conversationId);
      expect(afterRevoke[0]).toMatchObject({ status: "invalidated", nodes: [] });
      expect(JSON.stringify(afterRevoke)).not.toContain("Authorized project source snippet.");
    }).pipe(Effect.provide(richRuntimeLayer)),
);
