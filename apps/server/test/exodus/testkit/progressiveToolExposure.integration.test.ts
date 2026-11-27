// @effect-diagnostics globalFetchInEffect:off nodeBuiltinImport:off - exercise real pinned Pi + full MCP server progressive disclosure.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeFS from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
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
} from "@exodus/contracts/protocol/identity";
import { SourceControlProviderKind, type PullRequestListEntry } from "@exodus/contracts/workspace";
import type { OrchestrationV2AppThread } from "@exodus/contracts/execution";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { AssetSigner } from "../../../src/assets/AssetSigner.ts";
import { DocumentText } from "../../../src/attachments/DocumentText.ts";
import { ServerSecretStore } from "../../../src/auth/ServerSecretStore.ts";
import * as ServerConfig from "../../../src/config.ts";
import { DeviceService } from "../../../src/device/DeviceService.ts";
import { ServerEnvironment } from "../../../src/environment/ServerEnvironment.ts";
import { GitManager } from "../../../src/git/GitManager.ts";
import { GitWorkflowService } from "../../../src/git/GitWorkflowService.ts";
import { IssueService } from "../../../src/issue/IssueService.ts";
import * as McpHttpServer from "../../../src/mcp/McpHttpServer.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { PreviewAutomationBroker } from "../../../src/mcp/PreviewAutomationBroker.ts";
import * as Orchestrator from "../../../src/orchestration-v2/commands/Orchestrator.ts";
import { ProviderAdapterRegistryV2 } from "../../../src/orchestration-v2/sessions/ProviderAdapterRegistry.ts";
import * as ThreadSearch from "../../../src/orchestration-v2/streams/ThreadSearch.ts";
import { ThreadIssueService } from "../../../src/orchestration-v2/threads/ThreadIssueService.ts";
import { ThreadLaunchService } from "../../../src/orchestration-v2/threads/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../src/orchestration-v2/threads/ThreadManagementService.ts";
import { PeerForwarding } from "../../../src/peer/PeerForwarding.ts";
import { PeerLinkRequests } from "../../../src/peer/PeerLinkRequests.ts";
import { PeerLinks } from "../../../src/peer/PeerLinks.ts";
import { RemoteDelegation } from "../../../src/peer/RemoteDelegation.ts";
import * as Sqlite from "../../../src/persistence/Sqlite.ts";
import { PreviewManager } from "../../../src/preview/Manager.ts";
import { PreviewBrowser } from "../../../src/preview/PreviewBrowser.ts";
import { ManagedProjectFolders } from "../../../src/project/ManagedProjectFolders.ts";
import { ProjectCloneTracker } from "../../../src/project/ProjectCloneTracker.ts";
import { ProjectService } from "../../../src/project/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../../../src/project/ProjectSetupScriptRunner.ts";
import { ProviderRegistry } from "../../../src/provider/registry/ProviderRegistry.ts";
import { PullRequestReviewGuideService } from "../../../src/pullRequest/PullRequestReviewGuideService.ts";
import { PullRequestService } from "../../../src/pullRequest/PullRequestService.ts";
import { ScheduledTaskService } from "../../../src/scheduledTasks/ScheduledTaskService.ts";
import { SecretRequests } from "../../../src/secrets/SecretRequests.ts";
import { EnvironmentThemeService } from "../../../src/settings/environmentTheme.ts";
import { SourceControlRepositoryService } from "../../../src/sourceControl/SourceControlRepositoryService.ts";
import { GitVcsDriver } from "../../../src/vcs/GitVcsDriver.ts";
import { VcsStatusBroadcaster } from "../../../src/vcs/VcsStatusBroadcaster.ts";
import { Workflows } from "../../../src/workflows/Workflows.ts";
import { TaskFolders } from "../../../src/workspace/TaskFolders.ts";
import { admissionLayer } from "../admission/Admission.testkit.ts";
import { layerCommandHandlers } from "../../../src/exodus/admission/CommandDispatch.ts";
import {
  grantProject,
  mainCaller,
  projectA,
  seedMainBot,
  seedWorker,
  workerCaller,
} from "../authorization/Authorization.testkit.ts";
import * as SourceAuthorization from "../../../src/exodus/authorization/SourceAuthorization.ts";
import { BotService } from "../../../src/exodus/bots/BotService.ts";
import * as ContextAssembler from "../../../src/exodus/context/ContextAssembler.ts";
import * as PersonaLoader from "../../../src/exodus/context/personaLoader.ts";
import { bindExodusTurnSession, getExodusTurnServices } from "../../../src/exodus/context/turnSession.ts";
import * as PersonaDocuments from "../../../src/exodus/persona/PersonaDocuments.ts";
import { executionDispatchSelection } from "../../../src/exodus/runtime/executionStart.ts";
import { makeExecutionHttp, seedExecutionRun } from "./executionHttpTestkit.ts";
import type { ModelReply } from "./localModelEndpoint.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const scratchProjectId = ProjectId.make("project:scratch");

const call = (id: string, name: string, args: Readonly<Record<string, unknown>> = {}) => ({
  id,
  name,
  arguments: args,
});
const toolReply = (...toolCalls: ReadonlyArray<ReturnType<typeof call>>): ModelReply => ({
  chunks: [{ toolCalls }],
});
const done: ModelReply = { chunks: [{ text: "Done" }] };

const declaredToolNames = (body: unknown): ReadonlyArray<string> => {
  const tools = (body as { tools?: ReadonlyArray<{ function?: { name?: string }; name?: string }> })
    ?.tools;
  return (tools ?? [])
    .map((entry) => entry.name ?? entry.function?.name ?? "")
    .filter((name) => name.length > 0);
};

const progressiveRuntimeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-progressive-exposure-" });
    const configLayer = ServerConfig.layerTest(stateDir, { prefix: "exodus-progressive-" });
    const managedLayer = Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/fixture",
      isScratchProject: (id) => Effect.succeed(id === scratchProjectId),
    });
    const sourceAuthorization = SourceAuthorization.layer.pipe(Layer.provide(managedLayer));
    const documents = PersonaDocuments.layer;
    const commands = layerCommandHandlers.pipe(
      Layer.provideMerge(documents),
      Layer.provideMerge(admissionLayer),
    );
    const contextLayer = ContextAssembler.layer.pipe(
      Layer.provide(PersonaLoader.layer),
      Layer.provide(NodeCrypto.layer),
      Layer.provideMerge(sourceAuthorization),
      Layer.provideMerge(documents),
    );
    return Layer.mergeAll(commands, contextLayer).pipe(
      Layer.provideMerge(piTestServices),
      Layer.provideMerge(Sqlite.layerFromPath(path.join(stateDir, "state.sqlite"))),
      Layer.provideMerge(configLayer),
    );
  }),
).pipe(Layer.provideMerge(NodeServices.layer));

const samplePullRequestEntry: PullRequestListEntry = {
  provider: SourceControlProviderKind.make("github"),
  host: "github.com",
  projectId: projectA,
  projectTitle: "Project A",
  repository: "acme/repo",
  number: 42,
  title: "Progressive Exposure PR",
  url: "https://github.com/acme/repo/pull/42",
  author: {
    login: "progressive-viewer",
    name: null,
    avatarUrl: null,
  },
  headBranch: "feat/progressive",
  baseBranch: "main",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 0,
  createdAt: "2026-11-20T00:00:00.000Z",
  updatedAt: "2026-11-20T00:00:00.000Z",
  viewerReviewRequested: false,
  labels: [],
};

const makeFullMcpRegistrations = (
  projectForThread: (threadId: ThreadId) => ProjectId,
  onPullRequestList: () => void,
) => {
  const mockThreadShell = (id: ThreadId) =>
    Effect.succeed({
      ...liveThreadShell(id),
      projectId: projectForThread(id),
      providerInstanceId: ProviderInstanceId.make("local-pi"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("local-pi"),
        model: "local/fixture",
      },
    });
  return Layer.mergeAll(McpHttpServer.layerTools, McpHttpServer.layerToolSearch).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(AssetSigner)({}),
        Layer.mock(BotService)({}),
        Layer.mock(DeviceService)({}),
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
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadShell: mockThreadShell,
        }),
        Layer.mock(PeerForwarding)({}),
        Layer.mock(PeerLinkRequests)({}),
        Layer.mock(PeerLinks)({}),
        Layer.mock(PreviewAutomationBroker)({}),
        Layer.mock(PreviewBrowser)({}),
        Layer.mock(PreviewManager)({}),
        Layer.mock(ProjectCloneTracker)({}),
        Layer.mock(ProjectService)({}),
        Layer.mock(ProjectSetupScriptRunner)({}),
        Layer.mock(ProviderAdapterRegistryV2)({}),
        Layer.mock(ProviderRegistry)({}),
        Layer.mock(PullRequestReviewGuideService)({}),
        Layer.mock(PullRequestService)({
          list: () =>
            Effect.sync(() => {
              onPullRequestList();
              return {
                viewers: { github: "progressive-viewer" },
                providers: [],
                entries: [samplePullRequestEntry],
                errors: [],
                truncated: false,
                nextCursors: {},
              };
            }),
        }),
        Layer.mock(RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService)({}),
        Layer.mock(SecretRequests)({}),
        Layer.mock(ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("progressive-exposure-env")),
        }),
        Layer.mock(ServerSecretStore)({}),
        Layer.mock(SourceControlRepositoryService)({}),
        Layer.mock(TaskFolders)({}),
        Layer.mock(ThreadIssueService)({}),
        Layer.mock(ThreadLaunchService)({}),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: mockThreadShell,
        }),
        Layer.mock(ThreadSearch.ThreadSearch)({}),
        Layer.mock(VcsStatusBroadcaster)({}),
        Layer.mock(Workflows)({}),
        NodeCrypto.layer,
        NodeServices.layer,
      ),
    ),
  );
};

const startRealPiScenario = Effect.fn("ProgressiveExposure.start")(function* (input: {
  readonly replies: ReadonlyArray<ModelReply>;
  readonly onPullRequestList: () => void;
}) {
  const harness = yield* makePiTestHarness({ replies: input.replies });
  yield* seedMainBot();
  yield* grantProject("grant-progressive-exposure");
  const config = yield* ServerConfig.ServerConfig;
  const sql = yield* SqlClient.SqlClient;
  const documents = yield* PersonaDocuments.PersonaDocuments;
  const sourceAuth = yield* SourceAuthorization.SourceAuthorization;
  const providerSessions = yield* McpProviderSessions.McpProviderSessions;
  const registrations = makeFullMcpRegistrations(() => projectA, input.onPullRequestList).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ServerConfig.ServerConfig, config),
        Layer.succeed(SqlClient.SqlClient, sql),
        Layer.succeed(PersonaDocuments.PersonaDocuments, documents),
        Layer.succeed(SourceAuthorization.SourceAuthorization, sourceAuth),
        Layer.succeed(McpProviderSessions.McpProviderSessions, providerSessions),
      ),
    ),
  );
  const http = yield* makeExecutionHttp(registrations);

  const runTurn = Effect.fn("ProgressiveExposure.runTurn")(function* (turnInput: {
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
    const runtime = yield* harness.adapter.openSession({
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
      title: "Progressive Exposure Scenario",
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
    const services = yield* getExodusTurnServices();
    const bound = bindExodusTurnSession(runtime, {
      services,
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
      Stream.takeUntil((event) => event.type === "turn.terminal"),
      Stream.runCollect,
      Effect.map((events) => events.at(-1)),
    );
    expect(terminal).toMatchObject({ type: "turn.terminal", status: "completed" });
  });

  return { harness, runTurn };
});

const WIDE_PROJECTLESS_AND_PROJECT_TOOLS = [
  "read",
  "tool_search",
  "mcp__exodus__tool_search",
  "mcp__exodus__update_self_agreement",
  "mcp__exodus__update_self_habits",
  "mcp__exodus__exodus_create_bots",
  "mcp__exodus__exodus_start_worker",
  "mcp__exodus__pull_request_list",
  "mcp__exodus__list_issues",
  "mcp__exodus__exodus_worktree_status",
  "mcp__exodus__preview_open",
] as const;

it.live(
  "hides all ADE/project tools in projectless Main Bot across tool_search ON and OFF modes",
  () =>
    Effect.gen(function* () {
      let prCalls = 0;
      const scenario = yield* startRealPiScenario({
        replies: [
          toolReply(
            call("search-ade", "tool_search", { query: "pull_request worktree preview issue" }),
            call("call-ade", "mcp__exodus__pull_request_list", {}),
          ),
          done,
          done,
        ],
        onPullRequestList: () => {
          prCalls += 1;
        },
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_bots SET is_main = 1 WHERE bot_id = ${mainCaller.botId}`;
      yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL WHERE binding_id = ${mainCaller.bindingId}`;
      yield* sql`
        INSERT OR REPLACE INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, provider_instance_id, runtime_mode,
          interaction_mode, created_at, updated_at, payload_json
        ) VALUES (${mainCaller.threadId}, ${scratchProjectId}, 'Scratch Main', 'pi', ${scenario.harness.instanceId},
          'full-access', 'default', '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z', '{}')
      `;
      const projectlessCaller: ExecutionCallerContext = { ...mainCaller, projectId: null };

      yield* scenario.runTurn({
        ordinal: 1,
        caller: projectlessCaller,
        allowedToolIds: WIDE_PROJECTLESS_AND_PROJECT_TOOLS,
        text: "Hello projectless world",
      });

      const turn1Tools = declaredToolNames(scenario.harness.endpoint.requests[0]?.body);
      expect(turn1Tools).toContain("tool_search");
      expect(turn1Tools).toContain("mcp__exodus__update_self_agreement");
      expect(turn1Tools).toContain("mcp__exodus__update_self_habits");
      expect(turn1Tools).toContain("mcp__exodus__exodus_create_bots");
      for (const forbidden of [
        "mcp__exodus__pull_request_list",
        "mcp__exodus__list_issues",
        "mcp__exodus__exodus_worktree_status",
        "mcp__exodus__preview_open",
        "mcp__exodus__exodus_start_worker",
      ]) {
        expect(turn1Tools).not.toContain(forbidden);
      }

      const turn2Body = JSON.stringify(scenario.harness.endpoint.requests[1]?.body);
      expect(turn2Body).toContain("No matching tools found");
      expect(turn2Body).toContain("not found");
      expect(prCalls).toBe(0);

      const searchOffIndex = scenario.harness.endpoint.requests.length;
      yield* scenario.runTurn({
        ordinal: 2,
        caller: projectlessCaller,
        allowedToolIds: WIDE_PROJECTLESS_AND_PROJECT_TOOLS.filter(
          (id) => id !== "tool_search" && id !== "mcp__exodus__tool_search",
        ),
        text: "Hello without search",
      });

      const searchOffTools = declaredToolNames(
        scenario.harness.endpoint.requests[searchOffIndex]?.body,
      );
      expect(searchOffTools).not.toContain("tool_search");
      expect(searchOffTools).not.toContain("mcp__exodus__exodus_start_worker");
      expect(searchOffTools).not.toContain("mcp__exodus__pull_request_list");
      expect(searchOffTools).toEqual(
        expect.arrayContaining([
          "mcp__exodus__update_self_agreement",
          "mcp__exodus__update_self_habits",
          "mcp__exodus__exodus_create_bots",
        ]),
      );
    }).pipe(Effect.provide(progressiveRuntimeLayer)),
);

it.live(
  "defers project ADE tools until tool_search discovery, enforces ceilings, and locks search-off",
  () =>
    Effect.gen(function* () {
      let prCalls = 0;
      const scenario = yield* startRealPiScenario({
        replies: [
          toolReply(
            call("search-pr", "tool_search", { query: "pull_request_list" }),
            call("search-out", "tool_search", { query: "pull_request_merge" }),
          ),
          toolReply(call("call-pr", "mcp__exodus__pull_request_list", {})),
          done,
          done,
        ],
        onPullRequestList: () => {
          prCalls += 1;
        },
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_bots SET is_main = 1 WHERE bot_id = ${mainCaller.botId}`;

      yield* scenario.runTurn({
        ordinal: 1,
        caller: mainCaller,
        allowedToolIds: WIDE_PROJECTLESS_AND_PROJECT_TOOLS,
        text: "Inspect open PRs",
      });

      const turn1Tools = declaredToolNames(scenario.harness.endpoint.requests[0]?.body);
      expect(turn1Tools).toContain("read");
      expect(turn1Tools).toContain("tool_search");
      expect(turn1Tools).toContain("mcp__exodus__update_self_agreement");
      expect(turn1Tools).toContain("mcp__exodus__exodus_create_bots");
      for (const deferredOrDenied of [
        "mcp__exodus__pull_request_list",
        "mcp__exodus__pull_request_merge",
        "mcp__exodus__exodus_worktree_status",
        "mcp__exodus__exodus_start_worker",
      ]) {
        expect(turn1Tools).not.toContain(deferredOrDenied);
      }

      const turn2Tools = declaredToolNames(scenario.harness.endpoint.requests[1]?.body);
      expect(turn2Tools).toContain("mcp__exodus__pull_request_list");
      expect(turn2Tools).not.toContain("mcp__exodus__exodus_worktree_status");
      expect(turn2Tools).not.toContain("mcp__exodus__pull_request_merge");
      expect(JSON.stringify(scenario.harness.endpoint.requests[1]?.body)).toContain(
        "No matching tools found",
      );

      expect(prCalls).toBe(1);
      expect(JSON.stringify(scenario.harness.endpoint.requests[2]?.body)).toContain(
        "progressive-viewer",
      );

      const searchOffIndex = scenario.harness.endpoint.requests.length;
      yield* scenario.runTurn({
        ordinal: 2,
        caller: mainCaller,
        allowedToolIds: WIDE_PROJECTLESS_AND_PROJECT_TOOLS.filter(
          (id) => id !== "tool_search" && id !== "mcp__exodus__tool_search",
        ),
        text: "Stay direct only",
      });
      const searchOffTools = declaredToolNames(
        scenario.harness.endpoint.requests[searchOffIndex]?.body,
      );
      expect(searchOffTools).not.toContain("tool_search");
      expect(searchOffTools).not.toContain("mcp__exodus__pull_request_list");
      expect(searchOffTools).not.toContain("mcp__exodus__exodus_worktree_status");
      expect(searchOffTools).toEqual(
        expect.arrayContaining([
          "read",
          "mcp__exodus__update_self_agreement",
          "mcp__exodus__exodus_create_bots",
        ]),
      );
    }).pipe(Effect.provide(progressiveRuntimeLayer)),
);

it.live(
  "forbids Worker exposure of persona self-writes, exodus_create_bots, and exodus_start_worker",
  () =>
    Effect.gen(function* () {
      let prCalls = 0;
      const scenario = yield* startRealPiScenario({
        replies: [
          toolReply(
            call("search-forbidden", "tool_search", {
              query: "update_self_agreement exodus_create_bots exodus_start_worker",
            }),
            call("call-habits", "mcp__exodus__update_self_habits", {
              expectedRevision: null,
              change: "Workers cannot edit persona",
            }),
            call("search-pr", "tool_search", { query: "pull_request_list" }),
          ),
          done,
        ],
        onPullRequestList: () => {
          prCalls += 1;
        },
      });
      yield* seedWorker();
      const sql = yield* SqlClient.SqlClient;
      const nowIso = "2026-11-20T00:00:00.000Z";
      yield* sql`
        INSERT INTO exodus_work_items (
          work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
          origin_message_id, origin_initiator_kind, origin_delivery_id, origin_audience_json,
          responsible_bot_id, project_id, status, waiting_reason, current_attempt_id,
          version, created_at, updated_at
        ) VALUES (
          'work:progressive-worker', 'Execute restricted worker task', 'Complete safely',
          ${workerCaller.conversationId}, ${mainCaller.bindingId}, NULL, 'user', NULL,
          ${JSON.stringify({ kind: "bot_private", botId: workerCaller.botId })},
          ${workerCaller.botId}, ${projectA}, 'running', NULL, NULL, 1, ${nowIso}, ${nowIso}
        )
      `;
      yield* sql`
        INSERT INTO exodus_work_attempts (
          attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id,
          launch_mode, phase, execution_snapshot_id, version, created_at, updated_at
        ) VALUES (
          'attempt:progressive-worker', 'work:progressive-worker', 1,
          ${workerCaller.bindingId}, ${workerCaller.threadId},
          'idle_standalone', 'accepted', NULL, 1, ${nowIso}, ${nowIso}
        )
      `;
      yield* sql`
        UPDATE exodus_work_items
        SET current_attempt_id = 'attempt:progressive-worker'
        WHERE work_item_id = 'work:progressive-worker'
      `;

      yield* scenario.runTurn({
        ordinal: 1,
        caller: workerCaller,
        allowedToolIds: WIDE_PROJECTLESS_AND_PROJECT_TOOLS,
        text: "Execute restricted worker task",
      });

      const turn1Tools = declaredToolNames(scenario.harness.endpoint.requests[0]?.body);
      expect(turn1Tools).toContain("read");
      expect(turn1Tools).toContain("tool_search");
      for (const forbidden of [
        "mcp__exodus__update_self_agreement",
        "mcp__exodus__update_self_habits",
        "mcp__exodus__exodus_create_bots",
        "mcp__exodus__exodus_start_worker",
        "mcp__exodus__pull_request_list",
      ]) {
        expect(turn1Tools).not.toContain(forbidden);
      }

      const turn2Body = JSON.stringify(scenario.harness.endpoint.requests[1]?.body);
      expect(turn2Body).toContain("No matching tools found");
      expect(turn2Body).toContain("not found");
      const turn2Tools = declaredToolNames(scenario.harness.endpoint.requests[1]?.body);
      expect(turn2Tools).toContain("mcp__exodus__pull_request_list");
      expect(turn2Tools).not.toContain("mcp__exodus__update_self_habits");
      expect(turn2Tools).not.toContain("mcp__exodus__exodus_create_bots");
      expect(prCalls).toBe(0);
    }).pipe(Effect.provide(progressiveRuntimeLayer)),
);
