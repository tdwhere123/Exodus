import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderTurnId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, McpServer } from "effect/ai";

import * as McpHttpServer from "../../../../../../src/transport/mcp/server/McpHttpServer.ts";
import * as McpInvocationContext from "../../../../../../src/protocol/command/McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../../access/McpToolAccess.testkit.ts";
import * as ServerSettings from "../../../../../../src/host/settings/serverSettings.ts";
import * as ThreadCommandExecutor from "../../../../../../src/execution/engine/commit/ThreadCommandExecutor.ts";
import { ProjectionStoreV2 } from "../../../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ThreadManagement from "../../../../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as SqlitePersistence from "../../../../../../src/platform/sqlite/Sqlite.ts";
import * as ThreadSearch from "../../../../../../src/execution/engine/streams/ThreadSearch.ts";

const now = DateTime.makeUnsafe("2026-08-01T12:00:00.000Z");
const parentThreadId = ThreadId.make("thread_mcp_worker_parent");
const neverChildThreadId = ThreadId.make("thread_mcp_worker_never_child");
const alwaysChildThreadId = ThreadId.make("thread_mcp_worker_always_child");
const workerBoundThreadId = ThreadId.make("thread_mcp_worker_bound");
const neverTaskId = NodeId.make("node_mcp_never_task");
const alwaysTaskId = NodeId.make("node_mcp_always_task");
const questionRequestId = RuntimeRequestId.make("req_mcp_question");

const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("env:mcp-test"),
  requestNamespace: "provider_mcp_test",
  thread: {
    threadId: parentThreadId,
    providerSessionId: "session_mcp_test",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration" as const]),
  issuedAt: 0,
};

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "agent", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "agent", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const makeSubagent = (
  id: NodeId,
  childThreadId: ThreadId,
  completionWake: OrchestrationV2Subagent["completionWake"],
): OrchestrationV2Subagent => ({
  id,
  threadId: parentThreadId,
  runId: null,
  parentNodeId: NodeId.make("node_parent_root"),
  origin: "app_owned",
  createdBy: "agent",
  driver: ProviderDriverKind.make("pi"),
  providerInstanceId: ProviderInstanceId.make("pi_test"),
  providerThreadId: null,
  childThreadId,
  nativeTaskRef: null,
  prompt: "Work",
  title: "Work",
  model: "gpt-5",
  modelSelection: { instanceId: ProviderInstanceId.make("pi_test"), model: "gpt-5" },
  completionWake,
  status: "running",
  result: null,
  startedAt: now,
  completedAt: null,
  updatedAt: now,
});

const makeQuestionShell = (
  threadId: ThreadId,
  parentId: ThreadId | null,
  forkedNodeId: NodeId | null,
): OrchestrationV2ThreadShell => ({
  ...McpToolAccessTestkit.liveThreadShell(threadId),
  lineage: {
    parentThreadId: parentId,
    relationshipToParent: parentId === null ? null : ("subagent" as const),
    rootThreadId: parentId ?? threadId,
  },
  forkedFrom: forkedNodeId === null ? null : ({ type: "node", nodeId: forkedNodeId } as const),
});

const pendingQuestionProjection = (shell: OrchestrationV2ThreadShell) => {
  const threadId = shell.id;
  const base = McpToolAccessTestkit.idleThreadProjection(shell);
  return {
    ...base,
    runtimeRequests: [
      {
        id: questionRequestId,
        nodeId: NodeId.make("node_question"),
        providerTurnId: ProviderTurnId.make("turn_question"),
        nativeRequestRef: null,
        kind: "user_input" as const,
        status: "pending" as const,
        responseCapability: { type: "message" as const },
        createdAt: now,
        resolvedAt: null,
      },
    ],
    turnItems: [
      {
        id: TurnItemId.make("item_question"),
        threadId,
        runId: null,
        nodeId: NodeId.make("node_question"),
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "pending" as const,
        title: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "user_input_request" as const,
        requestId: questionRequestId,
        questions: [
          {
            id: "confirm",
            header: "Confirm",
            question: "Should we deploy to production?",
            multiSelect: false,
            required: true,
            options: [{ label: "Yes", description: "Deploy now" }],
          },
        ],
      },
    ],
  };
};

const makeHarness = (dispatched: Array<unknown>) => {
  const parentShell = McpToolAccessTestkit.liveThreadShell(parentThreadId);
  const parentProjection = McpToolAccessTestkit.idleThreadProjection(parentShell);
  const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
    [parentThreadId, parentShell],
    [neverChildThreadId, makeQuestionShell(neverChildThreadId, parentThreadId, neverTaskId)],
    [alwaysChildThreadId, makeQuestionShell(alwaysChildThreadId, parentThreadId, alwaysTaskId)],
    [workerBoundThreadId, makeQuestionShell(workerBoundThreadId, null, null)],
  ]);
  const projections = new Map<ThreadId, ReturnType<typeof pendingQuestionProjection>>([
    [parentThreadId, { ...parentProjection, runtimeRequests: [], turnItems: [] } as never],
    [neverChildThreadId, pendingQuestionProjection(shells.get(neverChildThreadId)!)],
    [alwaysChildThreadId, pendingQuestionProjection(shells.get(alwaysChildThreadId)!)],
    [workerBoundThreadId, pendingQuestionProjection(shells.get(workerBoundThreadId)!)],
  ]);
  const parentSubagents = [
    makeSubagent(neverTaskId, neverChildThreadId, "never"),
    makeSubagent(alwaysTaskId, alwaysChildThreadId, "always"),
  ];
  const layerMockThreads = Layer.mock(ThreadManagement.ThreadManagementService)(
    McpToolAccessTestkit.withThreadOwnerQueries({
      getThreadShell: (id) =>
        Effect.succeed(shells.get(id) ?? McpToolAccessTestkit.liveThreadShell(id)),
      getProjectThreadRecords: ({ threadId: id }) => Effect.succeed(projections.get(id)! as never),
      getThreadRecords: (id) =>
        Effect.succeed({
          ...(projections.get(id) ?? parentProjection),
          subagents: id === parentThreadId ? parentSubagents : [],
        } as never),
      dispatchRuntimeRequest: (command) =>
        Effect.sync(() => {
          dispatched.push(command);
          return { sequence: dispatched.length } as never;
        }),
    }),
  );
  return McpHttpServer.layerThreadToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(NodeServices.layer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(ThreadCommandExecutor.layer),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(layerMockThreads),
    Layer.provide(Layer.mock(ProjectionStoreV2)({})),
    Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
  );
};

it.effect(
  "blocks agent pending-request reads and responses on non-waking workers and ephemeral-worker bindings while preserving always-wake children",
  () => {
    const dispatched: Array<unknown> = [];
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO exodus_bots (
          bot_id, name, identity_color, lifecycle, deletion_barrier_at, version, created_at, updated_at
        ) VALUES ('bot_w', 'Worker', 'green', 'active', NULL, 1, '2026-08-01T12:00:00.000Z', '2026-08-01T12:00:00.000Z')
      `;
      yield* sql`
        INSERT INTO exodus_conversations (
          conversation_id, kind, bot_id, room_id, version, created_at, updated_at
        ) VALUES ('conv_w', 'main', 'bot_w', NULL, 1, '2026-08-01T12:00:00.000Z', '2026-08-01T12:00:00.000Z')
      `;
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
          status, version, created_at, updated_at
        ) VALUES (
          'binding_w', 'conv_w', 'bot_w', 'ephemeral_worker', 1, 'project_default', '/tmp', ${workerBoundThreadId},
          'valid', 1, '2026-08-01T12:00:00.000Z', '2026-08-01T12:00:00.000Z'
        )
      `;

      const call = (args: Record<string, unknown>) =>
        server
          .callTool({ name: "exodus_pending_request", arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(McpSchema.McpServerClient, client),
          );

      // 1. Non-waking delegated child rejects read/respond and hides requestIds from list.
      const neverList = yield* call({ action: "list", threadId: neverChildThreadId });
      expect(neverList.isError).not.toBe(true);
      expect(neverList.structuredContent).toEqual({ requestIds: [] });
      const neverRead = yield* call({
        action: "read",
        threadId: neverChildThreadId,
        requestId: questionRequestId,
      });
      expect(neverRead.isError).toBe(true);
      expect(JSON.stringify(neverRead.content)).toContain("human user");
      const neverRespond = yield* call({
        action: "respond",
        threadId: neverChildThreadId,
        requestId: questionRequestId,
        answers: { confirm: "Yes" },
      });
      expect(neverRespond.isError).toBe(true);
      expect(dispatched).toEqual([]);

      // 2. Database ephemeral_worker binding also enforces human-only restriction.
      const boundList = yield* call({ action: "list", threadId: workerBoundThreadId });
      expect(boundList.isError).not.toBe(true);
      expect(boundList.structuredContent).toEqual({ requestIds: [] });
      const boundRead = yield* call({
        action: "read",
        threadId: workerBoundThreadId,
        requestId: questionRequestId,
      });
      expect(boundRead.isError).toBe(true);
      const boundRespond = yield* call({
        action: "respond",
        threadId: workerBoundThreadId,
        requestId: questionRequestId,
        answers: { confirm: "Yes" },
      });
      expect(boundRespond.isError).toBe(true);
      expect(dispatched).toEqual([]);

      // 3. Ordinary always-wake delegated child still allows list, read, and respond.
      const alwaysList = yield* call({ action: "list", threadId: alwaysChildThreadId });
      expect(alwaysList.isError).not.toBe(true);
      expect(JSON.stringify(alwaysList.content)).toContain(questionRequestId);
      const alwaysRead = yield* call({
        action: "read",
        threadId: alwaysChildThreadId,
        requestId: questionRequestId,
      });
      expect(alwaysRead.isError).not.toBe(true);
      expect(JSON.stringify(alwaysRead.content)).toContain("Should we deploy to production?");
      const alwaysRespond = yield* call({
        action: "respond",
        threadId: alwaysChildThreadId,
        requestId: questionRequestId,
        answers: { confirm: "Yes" },
      });
      expect(alwaysRespond.isError).not.toBe(true);
      expect(dispatched).toHaveLength(1);
    }).pipe(Effect.provide(makeHarness(dispatched)));
  },
);
