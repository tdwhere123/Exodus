import { assert, it } from "@effect/vitest";
import {
  BindingId,
  ConversationId,
  MessageId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { layerSqliteMigrator } from "../../../src/composition/startup/migrations/Migrations.ts";
import { canTransferMainRunInTx } from "../../../src/conversation/main/mainContextEvidence.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import {
  botId,
  insertBinding,
  insertConversation,
  mainCaller,
  projectA,
  roomCaller,
  seedMainBot,
  seedRoomMember,
  seedWorker,
  workerCaller,
} from "../../access/session/Authorization.testkit.ts";

const sqliteLayer = Sqlite.layerMemory.pipe(Layer.provide(layerSqliteMigrator));

const checkTransfer: (
  runId: RunId,
  toolCallId: string,
  phase: "request" | "settled",
) => Effect.Effect<boolean, SqlError, SqlClient.SqlClient> = canTransferMainRunInTx;

const RUN_ID = RunId.make("run:main-context-1");
const USER_MESSAGE_ID = MessageId.make("msg:user-1");
const ROOT_NODE_ID = NodeId.make("node:root-1");
const ATTEMPT_ID = RunAttemptId.make("attempt:1");
const PROVIDER_THREAD_ID = ProviderThreadId.make("pt:1");
const PROVIDER_TURN_ID = ProviderTurnId.make("pturn:1");
const CONTINUE_CALL_ID = "call_continue_1";
const CONTINUE_TOOL = "mcp__exodus__exodus_continue_context";
const HISTORY_SEARCH_TOOL = "mcp__exodus__exodus_history_search";
const HISTORY_READ_TOOL = "mcp__exodus__exodus_history_read";
const HISTORY_CONTEXT_TOOL = "mcp__exodus__exodus_history_context";

const T0 = "2026-12-30T00:00:00.000Z";
const T1 = "2026-12-30T00:00:01.000Z";
const T2 = "2026-12-30T00:00:02.000Z";
const T3 = "2026-12-30T00:00:03.000Z";
const T4 = "2026-12-30T00:00:04.000Z";
const T5 = "2026-12-30T00:00:05.000Z";
const T6 = "2026-12-30T00:00:06.000Z";

interface SeedRunOptions {
  readonly runId?: RunId;
  readonly threadId?: ThreadId;
  readonly status?: string;
  readonly completedAt?: string | null;
  readonly userMessageId?: MessageId;
  readonly runPayloadExtra?: Record<string, unknown>;
  readonly threadPayloadExtra?: Record<string, unknown>;
  readonly userMessageExtra?: Record<string, unknown>;
  readonly userItemExtra?: Record<string, unknown>;
  readonly includeNodes?: boolean;
  readonly includeAttemptAndTurn?: boolean;
}

const seedOrdinaryRun = Effect.fn("MainContextEvidenceTest.seedOrdinaryRun")(function* (
  options: SeedRunOptions = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const runId = options.runId ?? RUN_ID;
  const threadId = options.threadId ?? mainCaller.threadId;
  const status = options.status ?? "running";
  const completedAt =
    options.completedAt !== undefined ? options.completedAt : status === "completed" ? T6 : null;
  const userMessageId = options.userMessageId ?? USER_MESSAGE_ID;

  const threadPayload = {
    id: threadId,
    projectId: projectA,
    title: "Main",
    providerInstanceId: "pi-unit",
    runtimeMode: "full-access",
    interactionMode: "default",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    createdAt: T0,
    updatedAt: T0,
    archivedAt: null,
    deletedAt: null,
    ...options.threadPayloadExtra,
  };
  yield* sql`
    INSERT OR REPLACE INTO exodus_threads (thread_id, payload_json)
    VALUES (${threadId}, ${JSON.stringify(threadPayload)})
  `;

  const runPayload = {
    id: runId,
    threadId,
    ordinal: 1,
    providerInstanceId: "pi-unit",
    providerThreadId: PROVIDER_THREAD_ID,
    userMessageId,
    rootNodeId: ROOT_NODE_ID,
    activeAttemptId: ATTEMPT_ID,
    status,
    requestedAt: T0,
    startedAt: T0,
    completedAt,
    checkpointId: null,
    contextHandoffId: null,
    ...options.runPayloadExtra,
  };
  yield* sql`
    INSERT INTO exodus_runs (
      run_id, thread_id, ordinal, provider, provider_instance_id, provider_thread_id,
      status, requested_at, completed_at, payload_json
    ) VALUES (
      ${runId}, ${threadId}, 1, 'pi-unit', 'pi-unit', ${PROVIDER_THREAD_ID},
      ${status}, ${T0}, ${completedAt}, ${JSON.stringify(runPayload)}
    )
  `;

  const userMessagePayload = {
    id: userMessageId,
    threadId,
    runId,
    nodeId: ROOT_NODE_ID,
    role: "user",
    text: "Pick up the matter we discussed yesterday.",
    attachments: [],
    streaming: false,
    createdBy: "user",
    creationSource: "web",
    createdAt: T0,
    updatedAt: T0,
    ...options.userMessageExtra,
  };
  yield* sql`
    INSERT INTO exodus_messages (
      message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (
      ${userMessageId}, ${threadId}, ${runId}, ${ROOT_NODE_ID}, 'user', 0, ${T0}, ${T0},
      ${JSON.stringify(userMessagePayload)}
    )
  `;

  const userItemId = TurnItemId.make(`item:user:${runId}`);
  const userItemPayload = {
    id: userItemId,
    threadId,
    runId,
    nodeId: ROOT_NODE_ID,
    providerThreadId: PROVIDER_THREAD_ID,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1_000_001,
    status: "completed",
    title: null,
    startedAt: T0,
    completedAt: T0,
    updatedAt: T0,
    type: "user_message",
    messageId: userMessageId,
    inputIntent: "turn_start",
    text: "Pick up the matter we discussed yesterday.",
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    ...options.userItemExtra,
  };
  yield* sql`
    INSERT INTO exodus_timeline_items (turn_item_id, thread_id, payload_json, inline_work_output)
    VALUES (${userItemId}, ${threadId}, ${JSON.stringify(userItemPayload)}, 0)
  `;

  if (options.includeNodes !== false) {
    const rootNode = {
      id: ROOT_NODE_ID,
      threadId,
      runId,
      parentNodeId: null,
      rootNodeId: ROOT_NODE_ID,
      kind: "root_turn",
      status,
      countsForRun: true,
      providerThreadId: PROVIDER_THREAD_ID,
      providerTurnId: PROVIDER_TURN_ID,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: T0,
      completedAt,
    };
    yield* sql`
      INSERT INTO exodus_execution_nodes (node_id, thread_id, payload_json)
      VALUES (${ROOT_NODE_ID}, ${threadId}, ${JSON.stringify(rootNode)})
    `;
  }

  if (options.includeAttemptAndTurn !== false) {
    const attempt = {
      id: ATTEMPT_ID,
      runId,
      attemptOrdinal: 1,
      rootNodeId: ROOT_NODE_ID,
      providerInstanceId: "pi-unit",
      providerThreadId: PROVIDER_THREAD_ID,
      providerTurnId: PROVIDER_TURN_ID,
      reason: "initial",
      status,
      startedAt: T0,
      completedAt,
    };
    yield* sql`
      INSERT INTO exodus_run_attempts (attempt_id, thread_id, payload_json)
      VALUES (${ATTEMPT_ID}, ${threadId}, ${JSON.stringify(attempt)})
    `;
    const turn = {
      id: PROVIDER_TURN_ID,
      providerThreadId: PROVIDER_THREAD_ID,
      nodeId: ROOT_NODE_ID,
      runAttemptId: ATTEMPT_ID,
      nativeTurnRef: { driver: "pi", nativeId: "entry-1", strength: "strong" },
      ordinal: 1,
      status,
      startedAt: T0,
      completedAt,
    };
    yield* sql`
      INSERT INTO exodus_runtime_turns (provider_turn_id, thread_id, payload_json)
      VALUES (${PROVIDER_TURN_ID}, ${threadId}, ${JSON.stringify(turn)})
    `;
  }
});

const insertTimelineItem = Effect.fn("MainContextEvidenceTest.insertTimelineItem")(function* (
  item: Record<string, unknown> & { readonly id: string; readonly threadId?: string },
) {
  const sql = yield* SqlClient.SqlClient;
  const threadId = item.threadId ?? mainCaller.threadId;
  yield* sql`
    INSERT INTO exodus_timeline_items (turn_item_id, thread_id, payload_json, inline_work_output)
    VALUES (${item.id}, ${threadId}, ${JSON.stringify({ threadId, ...item })}, 0)
  `;
});

const insertToolItem = Effect.fn("MainContextEvidenceTest.insertToolItem")(function* (input: {
  readonly id: string;
  readonly nodeId?: string;
  readonly ordinal: number;
  readonly toolName: string | null;
  readonly toolCallId: string;
  readonly status: string;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly driver?: string;
  readonly strength?: string;
  readonly parentItemId?: string | null;
  readonly providerTurnId?: string | null;
  readonly runId?: RunId;
  readonly threadId?: ThreadId;
  readonly skipNode?: boolean;
}) {
  const sql = yield* SqlClient.SqlClient;
  const runId = input.runId ?? RUN_ID;
  const threadId = input.threadId ?? mainCaller.threadId;
  const nodeId = input.nodeId ?? `node:${input.id}`;
  const providerTurnId =
    input.providerTurnId !== undefined ? input.providerTurnId : PROVIDER_TURN_ID;
  const nativeItemRef = {
    driver: input.driver ?? "pi",
    nativeId: input.toolCallId,
    strength: input.strength ?? "strong",
  };
  yield* insertTimelineItem({
    id: input.id,
    threadId,
    runId,
    nodeId,
    providerThreadId: PROVIDER_THREAD_ID,
    providerTurnId,
    nativeItemRef,
    parentItemId: input.parentItemId ?? null,
    ordinal: input.ordinal,
    status: input.status,
    title: input.toolName,
    startedAt: input.startedAt,
    completedAt: input.completedAt,
    updatedAt: input.completedAt ?? input.startedAt,
    type: "dynamic_tool",
    toolName: input.toolName,
    input: {},
  });
  if (input.skipNode !== true) {
    yield* sql`
      INSERT INTO exodus_execution_nodes (node_id, thread_id, payload_json)
      VALUES (${nodeId}, ${threadId}, ${JSON.stringify({
        id: nodeId,
        threadId,
        runId,
        parentNodeId: ROOT_NODE_ID,
        rootNodeId: ROOT_NODE_ID,
        kind: "tool_call",
        status: input.status,
        countsForRun: false,
        providerThreadId: PROVIDER_THREAD_ID,
        providerTurnId,
        nativeItemRef,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: input.startedAt,
        completedAt: input.completedAt,
      })})
    `;
  }
});

const insertReasoningItem = Effect.fn("MainContextEvidenceTest.insertReasoningItem")(
  function* (input: {
    readonly id: string;
    readonly nodeId?: string;
    readonly ordinal: number;
    readonly status?: string;
    readonly streaming?: boolean;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const nodeId = input.nodeId ?? `node:${input.id}`;
    const status = input.status ?? "completed";
    const streaming = input.streaming ?? false;
    yield* insertTimelineItem({
      id: input.id,
      runId: RUN_ID,
      nodeId,
      providerThreadId: PROVIDER_THREAD_ID,
      providerTurnId: PROVIDER_TURN_ID,
      nativeItemRef: {
        driver: "pi",
        nativeId: `${PROVIDER_TURN_ID}:content:0`,
        strength: "strong",
      },
      parentItemId: null,
      ordinal: input.ordinal,
      status,
      title: null,
      startedAt: T1,
      completedAt: streaming ? null : T1,
      updatedAt: T1,
      type: "reasoning",
      text: "Checking context before switching.",
      streaming,
    });
    yield* sql`
    INSERT INTO exodus_execution_nodes (node_id, thread_id, payload_json)
    VALUES (${nodeId}, ${mainCaller.threadId}, ${JSON.stringify({
      id: nodeId,
      threadId: mainCaller.threadId,
      runId: RUN_ID,
      parentNodeId: ROOT_NODE_ID,
      rootNodeId: ROOT_NODE_ID,
      kind: "reasoning",
      status,
      countsForRun: false,
      providerThreadId: PROVIDER_THREAD_ID,
      providerTurnId: PROVIDER_TURN_ID,
      nativeItemRef: {
        driver: "pi",
        nativeId: `${PROVIDER_TURN_ID}:content:0`,
        strength: "strong",
      },
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: T1,
      completedAt: streaming ? null : T1,
    })})
  `;
  },
);

const insertAssistantMessage = Effect.fn("MainContextEvidenceTest.insertAssistantMessage")(
  function* (input: {
    readonly messageId: MessageId;
    readonly itemId: string;
    readonly ordinal: number;
    readonly text: string;
    readonly streaming?: boolean;
    readonly status?: string;
    readonly attachments?: ReadonlyArray<Record<string, unknown>>;
    readonly skipTimelineItem?: boolean;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const nodeId = `node:${input.itemId}`;
    const streaming = input.streaming ?? false;
    const status = input.status ?? (streaming ? "running" : "completed");
    const attachments = input.attachments ?? [];
    yield* sql`
      INSERT INTO exodus_messages (
        message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
      ) VALUES (
        ${input.messageId}, ${mainCaller.threadId}, ${RUN_ID}, ${nodeId}, 'assistant',
        ${streaming ? 1 : 0}, ${T2}, ${T2},
        ${JSON.stringify({
          id: input.messageId,
          threadId: mainCaller.threadId,
          runId: RUN_ID,
          nodeId,
          role: "assistant",
          text: input.text,
          attachments,
          streaming,
          createdBy: "agent",
          creationSource: "provider",
          createdAt: T2,
          updatedAt: T2,
        })}
      )
    `;
    if (input.skipTimelineItem !== true) {
      yield* insertTimelineItem({
        id: input.itemId,
        runId: RUN_ID,
        nodeId,
        providerThreadId: PROVIDER_THREAD_ID,
        providerTurnId: PROVIDER_TURN_ID,
        nativeItemRef: {
          driver: "pi",
          nativeId: `${PROVIDER_TURN_ID}:content:1`,
          strength: "strong",
        },
        parentItemId: null,
        ordinal: input.ordinal,
        status,
        title: null,
        startedAt: T2,
        completedAt: streaming ? null : T2,
        updatedAt: T2,
        type: "assistant_message",
        messageId: input.messageId,
        text: input.text,
        attachments,
        streaming,
      });
    }
    yield* sql`
      INSERT INTO exodus_execution_nodes (node_id, thread_id, payload_json)
      VALUES (${nodeId}, ${mainCaller.threadId}, ${JSON.stringify({
        id: nodeId,
        threadId: mainCaller.threadId,
        runId: RUN_ID,
        parentNodeId: ROOT_NODE_ID,
        rootNodeId: ROOT_NODE_ID,
        kind: "assistant_message",
        status,
        countsForRun: false,
        providerThreadId: PROVIDER_THREAD_ID,
        providerTurnId: PROVIDER_TURN_ID,
        nativeItemRef: {
          driver: "pi",
          nativeId: `${PROVIDER_TURN_ID}:content:1`,
          strength: "strong",
        },
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: T2,
        completedAt: streaming ? null : T2,
      })})
    `;
  },
);

it.effect("allows request phase before continue_context evidence is written", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOrdinaryRun({
      status: "running",
      userMessageExtra: { creationSource: "mobile" },
      userItemExtra: { creationSource: "mobile", inputIntent: "queued_turn" },
    });
    yield* insertReasoningItem({ id: "item:reason-1", ordinal: 1_000_002 });
    yield* insertToolItem({
      id: "item:hist-search",
      ordinal: 1_000_003,
      toolName: HISTORY_SEARCH_TOOL,
      toolCallId: "call_hist_1",
      status: "completed",
      startedAt: T1,
      completedAt: T2,
    });
    yield* insertToolItem({
      id: "item:hist-read",
      ordinal: 1_000_004,
      toolName: HISTORY_READ_TOOL,
      toolCallId: "call_hist_2",
      status: "completed",
      startedAt: T2,
      completedAt: T3,
    });
    yield* insertToolItem({
      id: "item:hist-context",
      ordinal: 1_000_005,
      toolName: HISTORY_CONTEXT_TOOL,
      toolCallId: "call_hist_3",
      status: "completed",
      startedAt: T3,
      completedAt: T4,
    });

    assert.isTrue(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "request"));
    assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));
  }).pipe(Effect.provide(sqliteLayer)),
);

it.effect(
  "allows request with running continue_context and settled with completed continue_context plus zero-diff checkpoint",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainBot();
      yield* seedOrdinaryRun({ status: "running" });
      yield* insertReasoningItem({ id: "item:reason-1", ordinal: 1_000_002 });
      yield* insertAssistantMessage({
        messageId: MessageId.make("msg:assistant-empty"),
        itemId: "item:assistant-empty",
        ordinal: 1_000_003,
        text: "   \n",
      });
      yield* insertToolItem({
        id: "item:hist-1",
        ordinal: 1_000_004,
        toolName: HISTORY_SEARCH_TOOL,
        toolCallId: "call_hist_1",
        status: "completed",
        startedAt: T1,
        completedAt: T2,
      });
      yield* insertToolItem({
        id: "item:continue",
        ordinal: 1_000_005,
        toolName: CONTINUE_TOOL,
        toolCallId: CONTINUE_CALL_ID,
        status: "running",
        startedAt: T3,
        completedAt: null,
      });

      assert.isTrue(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "request"));
      assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));

      yield* sql`
        UPDATE exodus_runs
        SET status = 'completed', completed_at = ${T6},
            payload_json = json_set(payload_json, '$.status', 'completed', '$.completedAt', ${T6}, '$.checkpointId', 'cp:1')
        WHERE run_id = ${RUN_ID}
      `;
      yield* sql`
        UPDATE exodus_execution_nodes
        SET payload_json = json_set(payload_json, '$.status', 'completed', '$.completedAt', ${T6})
        WHERE node_id = ${ROOT_NODE_ID}
      `;
      yield* sql`
        UPDATE exodus_run_attempts
        SET payload_json = json_set(payload_json, '$.status', 'completed', '$.completedAt', ${T6})
        WHERE attempt_id = ${ATTEMPT_ID}
      `;
      yield* sql`
        UPDATE exodus_runtime_turns
        SET payload_json = json_set(payload_json, '$.status', 'completed', '$.completedAt', ${T6})
        WHERE provider_turn_id = ${PROVIDER_TURN_ID}
      `;
      yield* sql`
        UPDATE exodus_timeline_items
        SET payload_json = json_set(payload_json, '$.status', 'completed', '$.completedAt', ${T4}, '$.updatedAt', ${T4})
        WHERE turn_item_id = 'item:continue'
      `;
      yield* sql`
        UPDATE exodus_execution_nodes
        SET payload_json = json_set(payload_json, '$.status', 'completed', '$.completedAt', ${T4})
        WHERE node_id = 'node:item:continue'
      `;
      yield* sql`
        INSERT INTO exodus_checkpoints (checkpoint_id, payload_json)
        VALUES ('cp:1', ${JSON.stringify({
          id: "cp:1",
          threadId: mainCaller.threadId,
          scopeId: "scope:1",
          runId: RUN_ID,
          nodeId: ROOT_NODE_ID,
          parentCheckpointId: null,
          ordinalWithinScope: 1,
          appRunOrdinal: 1,
          ref: "refs/exodus/cp/1",
          status: "ready",
          files: [],
          filesTotal: { files: 0, additions: 0, deletions: 0 },
          capturedAt: T6,
        })})
      `;
      yield* insertTimelineItem({
        id: "item:checkpoint-1",
        runId: RUN_ID,
        nodeId: ROOT_NODE_ID,
        providerThreadId: PROVIDER_THREAD_ID,
        providerTurnId: PROVIDER_TURN_ID,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1_000_006,
        status: "completed",
        title: null,
        startedAt: T6,
        completedAt: T6,
        updatedAt: T6,
        type: "checkpoint",
        checkpointId: "cp:1",
        scopeId: "scope:1",
        files: [],
        filesTotal: { files: 0, additions: 0, deletions: 0 },
      });

      assert.isTrue(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));
      assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "request"));
    }).pipe(Effect.provide(sqliteLayer)),
);

it.effect.each<{
  readonly name: string;
  readonly toolName: string;
  readonly driver?: string;
  readonly strength?: string;
  readonly toolCallId?: string;
}>([
  { name: "bare tool name without mcp__exodus__ prefix", toolName: "exodus_continue_context" },
  {
    name: "external MCP server prefix",
    toolName: "mcp__other__exodus_continue_context",
  },
  { name: "dotted presentation name", toolName: "exodus.exodus_continue_context" },
  { name: "non-pi driver", toolName: CONTINUE_TOOL, driver: "codex" },
  { name: "weak nativeItemRef strength", toolName: CONTINUE_TOOL, strength: "weak" },
  { name: "mismatched toolCallId", toolName: CONTINUE_TOOL, toolCallId: "call_other" },
])("rejects untrusted or mismatched continue_context identity: $name", (sample) =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOrdinaryRun({ status: "completed", completedAt: T6 });
    yield* insertToolItem({
      id: "item:continue",
      ordinal: 1_000_002,
      toolName: sample.toolName,
      toolCallId: sample.toolCallId ?? CONTINUE_CALL_ID,
      status: "completed",
      startedAt: T2,
      completedAt: T3,
      ...(sample.driver === undefined ? {} : { driver: sample.driver }),
      ...(sample.strength === undefined ? {} : { strength: sample.strength }),
    });

    assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));
  }).pipe(Effect.provide(sqliteLayer)),
);

it.effect(
  "rejects duplicate continue_context calls and any item ordered after continue_context",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainBot();
      yield* seedOrdinaryRun({ status: "completed", completedAt: T6 });
      yield* insertToolItem({
        id: "item:continue-1",
        ordinal: 1_000_002,
        toolName: CONTINUE_TOOL,
        toolCallId: CONTINUE_CALL_ID,
        status: "completed",
        startedAt: T1,
        completedAt: T2,
      });
      yield* insertToolItem({
        id: "item:continue-2",
        ordinal: 1_000_003,
        toolName: CONTINUE_TOOL,
        toolCallId: "call_continue_2",
        status: "completed",
        startedAt: T3,
        completedAt: T4,
      });

      assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));

      yield* sql`DELETE FROM exodus_timeline_items WHERE turn_item_id = 'item:continue-2'`;
      yield* sql`DELETE FROM exodus_execution_nodes WHERE node_id = 'node:item:continue-2'`;
      assert.isTrue(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));
      assert.isFalse(yield* checkTransfer(RUN_ID, "", "settled"));
      assert.isFalse(yield* checkTransfer(RUN_ID, ` ${CONTINUE_CALL_ID}`, "settled"));

      yield* insertReasoningItem({ id: "item:post-reasoning", ordinal: 1_000_004 });
      assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));
    }).pipe(Effect.provide(sqliteLayer)),
);

it.effect("rejects parallel tool calls by active status or overlapping timestamps", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedMainBot();
    yield* seedOrdinaryRun({ status: "running" });
    yield* insertToolItem({
      id: "item:hist-running",
      ordinal: 1_000_002,
      toolName: HISTORY_SEARCH_TOOL,
      toolCallId: "call_hist_running",
      status: "running",
      startedAt: T1,
      completedAt: null,
    });

    assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "request"));

    yield* sql`
      UPDATE exodus_runs
      SET status = 'completed', completed_at = ${T6},
          payload_json = json_set(payload_json, '$.status', 'completed', '$.completedAt', ${T6})
      WHERE run_id = ${RUN_ID}
    `;
    yield* sql`
      UPDATE exodus_execution_nodes
      SET payload_json = json_set(payload_json, '$.status', 'completed', '$.completedAt', ${T6})
      WHERE node_id = ${ROOT_NODE_ID}
    `;
    yield* sql`
      UPDATE exodus_run_attempts
      SET payload_json = json_set(payload_json, '$.status', 'completed', '$.completedAt', ${T6})
      WHERE attempt_id = ${ATTEMPT_ID}
    `;
    yield* sql`
      UPDATE exodus_runtime_turns
      SET payload_json = json_set(payload_json, '$.status', 'completed', '$.completedAt', ${T6})
      WHERE provider_turn_id = ${PROVIDER_TURN_ID}
    `;
    // History read finishes at T4 after continue_context already started at T3.
    yield* sql`
      UPDATE exodus_timeline_items
      SET payload_json = json_set(payload_json, '$.status', 'completed', '$.completedAt', ${T4}, '$.updatedAt', ${T4})
      WHERE turn_item_id = 'item:hist-running'
    `;
    yield* sql`
      UPDATE exodus_execution_nodes
      SET payload_json = json_set(payload_json, '$.status', 'completed', '$.completedAt', ${T4})
      WHERE node_id = 'node:item:hist-running'
    `;
    yield* insertToolItem({
      id: "item:continue",
      ordinal: 1_000_003,
      toolName: CONTINUE_TOOL,
      toolCallId: CONTINUE_CALL_ID,
      status: "completed",
      startedAt: T3,
      completedAt: T5,
    });

    assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));
  }).pipe(Effect.provide(sqliteLayer)),
);

it.effect.each<{
  readonly name: string;
  readonly toolName: string;
  readonly status?: string;
}>([
  { name: "shared matters tool", toolName: "mcp__exodus__exodus_matters" },
  { name: "observation event search", toolName: "mcp__exodus__exodus_events_search" },
  { name: "tool_search", toolName: "tool_search" },
  { name: "native file read", toolName: "read" },
  { name: "worker dispatch tool", toolName: "mcp__exodus__exodus_start_worker" },
  { name: "failed history read", toolName: HISTORY_SEARCH_TOOL, status: "failed" },
])("rejects disallowed or failed dynamic tools: $name", (sample) =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOrdinaryRun({ status: "completed", completedAt: T6 });
    yield* insertToolItem({
      id: "item:other-tool",
      ordinal: 1_000_002,
      toolName: sample.toolName,
      toolCallId: "call_other_1",
      status: sample.status ?? "completed",
      startedAt: T1,
      completedAt: T2,
    });
    yield* insertToolItem({
      id: "item:continue",
      ordinal: 1_000_003,
      toolName: CONTINUE_TOOL,
      toolCallId: CONTINUE_CALL_ID,
      status: "completed",
      startedAt: T3,
      completedAt: T4,
    });

    assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));
  }).pipe(Effect.provide(sqliteLayer)),
);

it.effect.each([
  {
    name: "file_change item",
    item: { type: "file_change", fileName: "README.md", diffStr: "+edit" },
  },
  {
    name: "command_execution item",
    item: { type: "command_execution", input: "git status" },
  },
  {
    name: "proposed_plan item",
    item: { type: "proposed_plan", planId: "plan:1", markdown: "# Plan", streaming: false },
  },
  {
    name: "compaction item",
    item: { type: "compaction", driver: "pi", summary: "Compacted" },
  },
  {
    name: "run_interrupt_request item",
    item: { type: "run_interrupt_request", message: "Stop" },
  },
  {
    name: "approval_request item",
    item: { type: "approval_request", requestId: "req:1", requestKind: "command" },
  },
  {
    name: "non-empty checkpoint item",
    item: {
      type: "checkpoint",
      checkpointId: "cp:dirty",
      scopeId: "scope:1",
      files: [{ path: "README.md", additions: 1, deletions: 0 }],
    },
  },
])("rejects write, interrupt, approval, or non-empty checkpoint item: $name", (sample) =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOrdinaryRun({ status: "completed", completedAt: T6 });
    yield* insertToolItem({
      id: "item:continue",
      ordinal: 1_000_002,
      toolName: CONTINUE_TOOL,
      toolCallId: CONTINUE_CALL_ID,
      status: "completed",
      startedAt: T2,
      completedAt: T3,
    });
    yield* insertTimelineItem({
      id: "item:disallowed",
      runId: RUN_ID,
      nodeId: ROOT_NODE_ID,
      providerThreadId: PROVIDER_THREAD_ID,
      providerTurnId: PROVIDER_TURN_ID,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1_000_003,
      status: "completed",
      title: null,
      startedAt: T4,
      completedAt: T4,
      updatedAt: T4,
      ...sample.item,
    });

    assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));
  }).pipe(Effect.provide(sqliteLayer)),
);

it.effect.each<{
  readonly name: string;
  readonly text: string;
  readonly attachments: ReadonlyArray<Record<string, unknown>>;
  readonly streaming?: boolean;
}>([
  { name: "substantive assistant text", text: "Here is what I found.", attachments: [] },
  {
    name: "assistant attachment",
    text: "",
    attachments: [
      { type: "image", id: "att:1", name: "shot.png", mimeType: "image/png", sizeBytes: 12 },
    ],
  },
  { name: "streaming assistant message", text: "", attachments: [], streaming: true },
])("rejects substantive or streaming assistant replies: $name", (sample) =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOrdinaryRun({ status: "completed", completedAt: T6 });
    yield* insertAssistantMessage({
      messageId: MessageId.make("msg:assistant-1"),
      itemId: "item:assistant-1",
      ordinal: 1_000_002,
      text: sample.text,
      attachments: sample.attachments,
      ...(sample.streaming === undefined ? {} : { streaming: sample.streaming }),
    });
    yield* insertToolItem({
      id: "item:continue",
      ordinal: 1_000_003,
      toolName: CONTINUE_TOOL,
      toolCallId: CONTINUE_CALL_ID,
      status: "completed",
      startedAt: T3,
      completedAt: T4,
    });

    assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));
  }).pipe(Effect.provide(sqliteLayer)),
);

it.effect("rejects non-Main bindings (room, fork, worker)", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedRoomMember();
    yield* seedWorker();
    const forkConversationId = ConversationId.make("conversation:fork");
    const forkThreadId = ThreadId.make("thread:fork");
    yield* insertConversation(forkConversationId, "fork", botId, null);
    yield* insertBinding({
      bindingId: BindingId.make("binding:fork"),
      conversationId: forkConversationId,
      botId,
      kind: "bot_fork",
      projectId: projectA,
      threadId: forkThreadId,
    });

    for (const [label, targetThreadId] of [
      ["room", roomCaller.threadId],
      ["worker", workerCaller.threadId],
      ["fork", forkThreadId],
    ] as const) {
      const runId = RunId.make(`run:${label}`);
      yield* seedOrdinaryRun({
        runId,
        threadId: targetThreadId,
        userMessageId: MessageId.make(`msg:${label}`),
        status: "running",
        includeNodes: false,
        includeAttemptAndTurn: false,
      });
      assert.isFalse(yield* checkTransfer(runId, CONTINUE_CALL_ID, "request"));
    }
  }).pipe(Effect.provide(sqliteLayer)),
);

it.effect.each<{
  readonly name: string;
  readonly userMessageExtra?: Record<string, unknown>;
  readonly runPayloadExtra?: Record<string, unknown>;
  readonly threadPayloadExtra?: Record<string, unknown>;
}>([
  { name: "agent-created message", userMessageExtra: { createdBy: "agent" } },
  { name: "server creationSource", userMessageExtra: { creationSource: "server" } },
  {
    name: "delegatedCompletion wake",
    userMessageExtra: {
      delegatedCompletion: { parentRunId: "run:parent", generation: 1, taskIds: ["task:1"] },
    },
  },
  { name: "slash compaction command", userMessageExtra: { text: "/compact" } },
  { name: "slash goal command", userMessageExtra: { text: "/goal ship it" } },
  { name: "leading skill command", userMessageExtra: { text: "$deploy now" } },
  {
    name: "restart continuation run",
    runPayloadExtra: { restartContinuationOfRunId: "run:prev" },
  },
  {
    name: "structured output schema run",
    runPayloadExtra: { outputSchema: { type: "object" } },
  },
  {
    name: "thread queuePause hold",
    threadPayloadExtra: {
      queuePause: {
        version: 1,
        hold: {
          reason: "user_stop",
          runId: RUN_ID,
          interruptCommandId: "cmd:stop",
          steerClear: { status: "pending", messageIds: [] },
        },
      },
    },
  },
])("rejects non-ordinary Main turns: $name", (sample) =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOrdinaryRun({
      status: "running",
      ...(sample.userMessageExtra === undefined
        ? {}
        : {
            userMessageExtra: sample.userMessageExtra,
            userItemExtra: sample.userMessageExtra,
          }),
      ...(sample.runPayloadExtra === undefined ? {} : { runPayloadExtra: sample.runPayloadExtra }),
      ...(sample.threadPayloadExtra === undefined
        ? {}
        : { threadPayloadExtra: sample.threadPayloadExtra }),
    });

    assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "request"));
  }).pipe(Effect.provide(sqliteLayer)),
);

it.effect("rejects steering messages and deferred steer runs targeting the run", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedMainBot();
    yield* seedOrdinaryRun({ status: "running" });
    const deferredRunId = RunId.make("run:deferred-steer");
    yield* sql`
      INSERT INTO exodus_runs (
        run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, payload_json
      ) VALUES (
        ${deferredRunId}, ${mainCaller.threadId}, 2, 'pi-unit', 'pi-unit', 'queued', ${T1},
        ${JSON.stringify({
          id: deferredRunId,
          threadId: mainCaller.threadId,
          ordinal: 2,
          userMessageId: "msg:steer-queued",
          status: "queued",
          steerWhenReadyRunId: RUN_ID,
        })}
      )
    `;
    assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "request"));

    yield* sql`UPDATE exodus_runs SET status = 'cancelled' WHERE run_id = ${deferredRunId}`;
    assert.isTrue(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "request"));

    const steerMessageId = MessageId.make("msg:steer-live");
    yield* sql`
      INSERT INTO exodus_messages (
        message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
      ) VALUES (
        ${steerMessageId}, ${mainCaller.threadId}, ${RUN_ID}, ${ROOT_NODE_ID}, 'user', 0, ${T2}, ${T2},
        ${JSON.stringify({
          id: steerMessageId,
          threadId: mainCaller.threadId,
          runId: RUN_ID,
          nodeId: ROOT_NODE_ID,
          role: "user",
          text: "Actually wait.",
          attachments: [],
          streaming: false,
          createdBy: "user",
          creationSource: "web",
          createdAt: T2,
          updatedAt: T2,
        })}
      )
    `;
    assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "request"));
  }).pipe(Effect.provide(sqliteLayer)),
);

it.effect(
  "rejects pending runtime interactions, project grant requests, and extension requests",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainBot();
      yield* seedOrdinaryRun({ status: "running" });

      yield* sql`
      INSERT INTO exodus_runtime_interactions (
        runtime_request_id, thread_id, node_id, run_id, provider_turn_id,
        kind, status, created_at, resolved_at, payload_json
      ) VALUES (
        'rr:1', ${mainCaller.threadId}, ${ROOT_NODE_ID}, ${RUN_ID}, ${PROVIDER_TURN_ID},
        'command', 'pending', ${T1}, NULL, '{}'
      )
    `;
      assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "request"));

      yield* sql`DELETE FROM exodus_runtime_interactions WHERE runtime_request_id = 'rr:1'`;
      yield* sql`
      INSERT INTO exodus_project_grant_requests (
        request_id, target_kind, bot_id, project_id, requested_workspace_root, requested_access,
        conversation_id, work_item_id, status, pending_payload_json, reason, decided_at,
        version, created_at, updated_at
      ) VALUES (
        'pgr:1', 'project_access', ${botId}, NULL, '/tmp/other', 'read',
        ${mainCaller.conversationId}, NULL, 'pending',
        ${JSON.stringify({ operation: { runId: RUN_ID } })},
        'Need project access', NULL, 1, ${T1}, ${T1}
      )
    `;
      assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "request"));

      yield* sql`DELETE FROM exodus_project_grant_requests WHERE request_id = 'pgr:1'`;
      yield* sql`
      INSERT INTO exodus_extension_requests (
        request_id, conversation_id, run_id, bot_id, digest, snapshot, status
      ) VALUES (
        'ext:1', ${mainCaller.conversationId}, ${RUN_ID}, ${botId}, 'digest-1', '{}', 'pending'
      )
    `;
      assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "request"));

      yield* sql`DELETE FROM exodus_extension_requests WHERE request_id = 'ext:1'`;
      assert.isTrue(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "request"));
    }).pipe(Effect.provide(sqliteLayer)),
);

it.effect("rejects runs with failed settlement, retried attempts, or orphaned tool nodes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedMainBot();
    yield* seedOrdinaryRun({ status: "completed", completedAt: T6 });
    yield* insertToolItem({
      id: "item:continue",
      ordinal: 1_000_002,
      toolName: CONTINUE_TOOL,
      toolCallId: CONTINUE_CALL_ID,
      status: "completed",
      startedAt: T2,
      completedAt: T3,
    });
    assert.isTrue(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));

    yield* sql`
      INSERT INTO exodus_execution_nodes (node_id, thread_id, payload_json)
      VALUES ('node:orphan-tool', ${mainCaller.threadId}, ${JSON.stringify({
        id: "node:orphan-tool",
        threadId: mainCaller.threadId,
        runId: RUN_ID,
        parentNodeId: ROOT_NODE_ID,
        rootNodeId: ROOT_NODE_ID,
        kind: "tool_call",
        status: "completed",
        countsForRun: false,
        providerThreadId: PROVIDER_THREAD_ID,
        providerTurnId: PROVIDER_TURN_ID,
        nativeItemRef: { driver: "pi", nativeId: "call_hidden", strength: "strong" },
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: T1,
        completedAt: T2,
      })})
    `;
    assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));

    yield* sql`DELETE FROM exodus_execution_nodes WHERE node_id = 'node:orphan-tool'`;
    yield* sql`
      INSERT INTO exodus_run_attempts (attempt_id, thread_id, payload_json)
      VALUES ('attempt:2', ${mainCaller.threadId}, ${JSON.stringify({
        id: "attempt:2",
        runId: RUN_ID,
        attemptOrdinal: 2,
        rootNodeId: ROOT_NODE_ID,
        providerInstanceId: "pi-unit",
        providerThreadId: PROVIDER_THREAD_ID,
        providerTurnId: PROVIDER_TURN_ID,
        reason: "retry",
        status: "completed",
        startedAt: T4,
        completedAt: T5,
      })})
    `;
    assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));

    yield* sql`DELETE FROM exodus_run_attempts WHERE attempt_id = 'attempt:2'`;
    yield* sql`
      UPDATE exodus_runtime_turns
      SET payload_json = json_set(payload_json, '$.promptDropped', json('true'))
      WHERE provider_turn_id = ${PROVIDER_TURN_ID}
    `;
    assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));

    yield* sql`
      UPDATE exodus_runtime_turns
      SET payload_json = json_remove(payload_json, '$.promptDropped')
      WHERE provider_turn_id = ${PROVIDER_TURN_ID}
    `;
    yield* sql`
      INSERT INTO exodus_checkpoints (checkpoint_id, payload_json)
      VALUES ('cp:dirty-row', ${JSON.stringify({
        id: "cp:dirty-row",
        threadId: mainCaller.threadId,
        scopeId: "scope:1",
        runId: RUN_ID,
        nodeId: ROOT_NODE_ID,
        parentCheckpointId: null,
        ordinalWithinScope: 1,
        appRunOrdinal: 1,
        ref: "refs/exodus/cp/dirty",
        status: "ready",
        files: [{ path: "README.md", additions: 1, deletions: 0 }],
        capturedAt: T6,
      })})
    `;
    assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));

    yield* sql`DELETE FROM exodus_checkpoints WHERE checkpoint_id = 'cp:dirty-row'`;
    yield* sql`UPDATE exodus_runs SET status = 'interrupted' WHERE run_id = ${RUN_ID}`;
    assert.isFalse(yield* checkTransfer(RUN_ID, CONTINUE_CALL_ID, "settled"));
  }).pipe(Effect.provide(sqliteLayer)),
);
