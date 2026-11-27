// @effect-diagnostics-next-line nodeBuiltinImport:off -- Temporary SQLite directory lifecycle in persistence restart tests.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Temporary SQLite path resolution in persistence restart tests.
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  ConversationMarkAllReadCommand,
  ConversationMarkReadCommand,
  type ConversationReadAnchor,
} from "@exodus/contracts/conversation";
import {
  BindingId,
  BotId,
  ConversationId,
  EventId,
  MessageId as NativeMessageId,
  PositiveInt,
  RequestId,
  RoomId,
  RunId,
  SourceId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionStreamItem } from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  verifyHumanReadPrincipal,
  type VerifiedHumanPrincipal,
} from "../../../src/access/session/HumanPrincipal.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import * as Migrations from "../../../src/composition/startup/migrations/Migrations.ts";
import * as ConversationReadCursorObserver from "../../../src/conversation/read-cursor/readCursorObserver.ts";
import { readConversationReadStateInTx } from "../../../src/conversation/read-cursor/readCursorStore.ts";
import { beginRoomReply, commitRoomReply } from "../../../src/conversation/room/timeline/roomReplyPublisher.ts";
import { discloseRoomWorkerResult } from "../../../src/conversation/room/worker/roomWorkerDisclosure.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { makeProjectionSubscription } from "../../../src/transport/ws/exodus/ProjectionStream.ts";
import { operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import { layerReaderDatabase } from "../../testkit/sqlite/SqliteRouting.ts";

const T0 = "2026-11-26T10:00:00.000Z";
const T1 = "2026-11-26T10:01:00.000Z";
const T2 = "2026-11-26T10:02:00.000Z";
const T3 = "2026-11-26T10:03:00.000Z";
const T4 = "2026-11-26T10:04:00.000Z";
const POS_ONE = PositiveInt.make(1);

const BOT_ACTIVE = BotId.make("bot-rc-active");
const BOT_SECOND = BotId.make("bot-rc-second");
const BOT_ARCHIVED = BotId.make("bot-rc-archived");
const CONV_MAIN = ConversationId.make("conv-rc-main");
const CONV_FORK = ConversationId.make("conv-rc-fork");
const CONV_ARCHIVED_FORK = ConversationId.make("conv-rc-fork-archived");
const CONV_ARCHIVED_BOT = ConversationId.make("conv-rc-bot-archived");
const CONV_ROOM = ConversationId.make("conv-rc-room");
const ROOM_ID = RoomId.make("room-rc-1");

const BIND_MAIN_1 = BindingId.make("bind-rc-main-1");
const BIND_MAIN_2 = BindingId.make("bind-rc-main-2");
const BIND_FORK = BindingId.make("bind-rc-fork-1");
const BIND_ARCHIVED_FORK = BindingId.make("bind-rc-fork-archived");
const BIND_ARCHIVED_BOT = BindingId.make("bind-rc-bot-archived");
const BIND_ROOM_1 = BindingId.make("bind-rc-room-1");
const BIND_ROOM_2 = BindingId.make("bind-rc-room-2");
const BIND_WORK = BindingId.make("bind-rc-work-1");

const THREAD_MAIN_1 = ThreadId.make("thread-rc-main-1");
const THREAD_MAIN_2 = ThreadId.make("thread-rc-main-2");
const THREAD_FORK = ThreadId.make("thread-rc-fork-1");
const THREAD_ARCHIVED_FORK = ThreadId.make("thread-rc-fork-archived");
const THREAD_ARCHIVED_BOT = ThreadId.make("thread-rc-bot-archived");
const THREAD_ROOM_1 = ThreadId.make("thread-rc-room-1");
const THREAD_ROOM_2 = ThreadId.make("thread-rc-room-2");
const THREAD_WORK = ThreadId.make("thread-rc-work-1");

const makeDbTestLayer = <E>(dbLayer: Layer.Layer<SqlClient.SqlClient, E, never>) =>
  ConversationReadCursorObserver.layer.pipe(
    Layer.provideMerge(admissionLayer),
    Layer.provideMerge(dbLayer),
    Layer.provideMerge(NodeServices.layer),
  );

const memoryDbLayer = makeDbTestLayer(layerReaderDatabase);

const makeFileDbLayer = (dbPath: string) =>
  makeDbTestLayer(
    Sqlite.layerFromPath(dbPath).pipe(
      Layer.provide(Migrations.layerSqliteMigrator),
      Layer.provide(NodeServices.layer),
    ),
  );

function requireHumanPrincipal(
  principal: VerifiedHumanPrincipal | undefined,
): VerifiedHumanPrincipal {
  if (principal === undefined) {
    throw new Error("Expected verified human principal");
  }
  return principal;
}

const verifiedOperatorPrincipal = requireHumanPrincipal(operatorPrincipal);

const readOnlyPrincipal = requireHumanPrincipal(
  verifyHumanReadPrincipal({
    sessionId: "read-only-session",
    subject: "viewer",
    scopes: [AuthOrchestrationReadScope],
  }),
);

const seedTimelineItem = Effect.fn("ReadCursorTest.seedTimelineItem")(function* (input: {
  readonly threadId: ThreadId;
  readonly runId: string;
  readonly runOrdinal: number;
  readonly turnItemId: string;
  readonly ordinal: number;
  readonly role: "user" | "assistant";
  readonly status: "completed" | "running";
  readonly streaming: boolean;
  readonly timestamp: string;
  readonly startedAt?: string;
  readonly text?: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  const messageId = `msg-${input.turnItemId}`;
  const itemType = input.role === "assistant" ? "assistant_message" : "user_message";
  const startedAt = input.startedAt ?? input.timestamp;
  const payloadJson = JSON.stringify({
    id: input.turnItemId,
    threadId: input.threadId,
    runId: input.runId,
    nodeId: null,
    parentItemId: null,
    type: itemType,
    status: input.status,
    ordinal: input.ordinal,
    updatedAt: input.timestamp,
    startedAt,
    messageId,
    text: input.text ?? input.turnItemId,
    attachments: [],
  });

  yield* sql`
    INSERT INTO orchestration_v2_projection_runs (
      run_id, thread_id, ordinal, provider, provider_thread_id, status,
      requested_at, completed_at, payload_json, provider_instance_id
    ) VALUES (
      ${input.runId}, ${input.threadId}, ${input.runOrdinal}, 'pi', 'pi-thr-rc',
      ${input.streaming ? "running" : "completed"}, ${startedAt},
      ${input.streaming ? null : input.timestamp}, '{}', 'pi'
    )
    ON CONFLICT(run_id) DO UPDATE SET
      status = excluded.status,
      completed_at = excluded.completed_at
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_messages (
      message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (
      ${messageId}, ${input.threadId}, ${input.runId}, NULL, ${input.role},
      ${input.streaming ? 1 : 0}, ${startedAt}, ${input.timestamp},
      ${JSON.stringify({ text: input.text ?? input.turnItemId })}
    )
    ON CONFLICT(message_id) DO UPDATE SET
      streaming = excluded.streaming,
      updated_at = excluded.updated_at,
      payload_json = excluded.payload_json
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_turn_items (
      turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
      parent_item_id, ordinal, type, status, updated_at, payload_json, inline_work_output
    ) VALUES (
      ${input.turnItemId}, ${input.threadId}, ${input.runId}, NULL, 'pi-thr-rc', NULL,
      NULL, ${input.ordinal}, ${itemType}, ${input.status}, ${input.timestamp}, ${payloadJson}, 0
    )
    ON CONFLICT(turn_item_id) DO UPDATE SET
      status = excluded.status,
      updated_at = excluded.updated_at,
      payload_json = excluded.payload_json
  `;
  return {
    turnItemId: TurnItemId.make(input.turnItemId),
    messageId: NativeMessageId.make(messageId),
  };
});

const seedBaseTopology = Effect.fn("ReadCursorTest.seedBaseTopology")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES
      (${BOT_ACTIVE}, 'Active', 'sage', 'active', 1, 1, ${T0}, ${T0}),
      (${BOT_SECOND}, 'Second', 'blue', 'active', 0, 1, ${T0}, ${T0}),
      (${BOT_ARCHIVED}, 'Archived', 'gray', 'archived', 0, 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES
      (${CONV_MAIN}, 'main', ${BOT_ACTIVE}, NULL, 1, ${T0}, ${T0}),
      (${CONV_FORK}, 'fork', ${BOT_ACTIVE}, NULL, 1, ${T0}, ${T0}),
      (${CONV_ARCHIVED_FORK}, 'fork', ${BOT_ACTIVE}, NULL, 1, ${T0}, ${T0}),
      (${CONV_ARCHIVED_BOT}, 'main', ${BOT_ARCHIVED}, NULL, 1, ${T0}, ${T0}),
      (${CONV_ROOM}, 'room', NULL, ${ROOM_ID}, 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_rooms (
      room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at
    ) VALUES (
      ${ROOM_ID}, ${CONV_ROOM}, 'Read Cursor Room', ${BOT_ACTIVE}, NULL, 1, 1, ${T0}, ${T0}
    )
  `;
  yield* sql`
    INSERT INTO exodus_room_members (
      room_id, bot_id, status, revision, joined_at, removed_at, updated_at
    ) VALUES
      (${ROOM_ID}, ${BOT_ACTIVE}, 'active', 1, ${T0}, NULL, ${T0}),
      (${ROOM_ID}, ${BOT_SECOND}, 'active', 1, ${T0}, NULL, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
      thread_id, status, version, created_at, updated_at
    ) VALUES
      (${BIND_MAIN_1}, ${CONV_MAIN}, ${BOT_ACTIVE}, 'bot_main', 1, NULL, '/ws', ${THREAD_MAIN_1}, 'valid', 1, ${T0}, ${T0}),
      (${BIND_MAIN_2}, ${CONV_MAIN}, ${BOT_ACTIVE}, 'bot_main', 2, NULL, '/ws', ${THREAD_MAIN_2}, 'valid', 1, ${T2}, ${T2}),
      (${BIND_FORK}, ${CONV_FORK}, ${BOT_ACTIVE}, 'bot_fork', 1, NULL, '/ws', ${THREAD_FORK}, 'valid', 1, ${T1}, ${T1}),
      (${BIND_ARCHIVED_FORK}, ${CONV_ARCHIVED_FORK}, ${BOT_ACTIVE}, 'bot_fork', 1, NULL, '/ws', ${THREAD_ARCHIVED_FORK}, 'valid', 1, ${T1}, ${T1}),
      (${BIND_ARCHIVED_BOT}, ${CONV_ARCHIVED_BOT}, ${BOT_ARCHIVED}, 'bot_main', 1, NULL, '/ws', ${THREAD_ARCHIVED_BOT}, 'valid', 1, ${T0}, ${T0}),
      (${BIND_ROOM_1}, ${CONV_ROOM}, ${BOT_ACTIVE}, 'room_member', 1, NULL, '/ws', ${THREAD_ROOM_1}, 'valid', 1, ${T0}, ${T0}),
      (${BIND_ROOM_2}, ${CONV_ROOM}, ${BOT_SECOND}, 'room_member', 1, NULL, '/ws', ${THREAD_ROOM_2}, 'valid', 1, ${T0}, ${T0}),
      (${BIND_WORK}, ${CONV_ROOM}, ${BOT_SECOND}, 'ephemeral_worker', 1, NULL, '/ws', ${THREAD_WORK}, 'valid', 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_forks (
      fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
      origin_cut_run_id, mode, project_id, binding_id, title, status, failure_reason,
      version, created_at, updated_at
    ) VALUES (
      ${CONV_ARCHIVED_FORK}, ${BOT_ACTIVE}, ${CONV_MAIN}, ${BIND_MAIN_1}, ${THREAD_MAIN_1},
      NULL, 'summary_continuation', NULL, ${BIND_ARCHIVED_FORK}, 'Archived Fork', 'archived', NULL,
      1, ${T1}, ${T1}
    )
  `;
  return sql;
});

const dispatchMarkRead = (input: {
  readonly requestId: string;
  readonly conversationId: ConversationId;
  readonly anchor: ConversationReadAnchor;
  readonly deviceSource?: string | null;
}) =>
  Effect.gen(function* () {
    const dispatch = yield* makeCommandDispatch(verifiedOperatorPrincipal);
    return yield* dispatch<typeof ConversationMarkReadCommand>({
      requestId: RequestId.make(input.requestId),
      command: ConversationMarkReadCommand,
      payload: {
        conversationId: input.conversationId,
        anchor: input.anchor,
        ...(input.deviceSource === undefined
          ? {}
          : {
              deviceSource:
                input.deviceSource === null ? null : TrimmedNonEmptyString.make(input.deviceSource),
            }),
      },
    });
  });

const dispatchMarkAllRead = (input: {
  readonly requestId: string;
  readonly conversationId?: ConversationId | null;
  readonly deviceSource?: string | null;
}) =>
  Effect.gen(function* () {
    const dispatch = yield* makeCommandDispatch(verifiedOperatorPrincipal);
    return yield* dispatch<typeof ConversationMarkAllReadCommand>({
      requestId: RequestId.make(input.requestId),
      command: ConversationMarkAllReadCommand,
      payload: {
        ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
        ...(input.deviceSource === undefined
          ? {}
          : {
              deviceSource:
                input.deviceSource === null ? null : TrimmedNonEmptyString.make(input.deviceSource),
            }),
      },
    });
  });

describe("conversation read cursor", () => {
  it.effect(
    "tracks cross-segment Main cursors, excludes streaming drafts, compacts read-ahead, and persists across restart",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-read-cursor-"));
          const dbPath = NodePath.join(dir, "state.sqlite");
          yield* Effect.ensuring(
            Effect.gen(function* () {
              let itemBot1Msg!: NativeMessageId;
              let itemStreamTurn!: TurnItemId;
              let itemBot2Msg!: NativeMessageId;

              yield* Effect.gen(function* () {
                const sql = yield* seedBaseTopology();
                yield* seedTimelineItem({
                  threadId: THREAD_MAIN_1,
                  runId: "run-m-1",
                  runOrdinal: 1,
                  turnItemId: "item-m-user-1",
                  ordinal: 1,
                  role: "user",
                  status: "completed",
                  streaming: false,
                  timestamp: T0,
                });
                itemBot1Msg = (yield* seedTimelineItem({
                  threadId: THREAD_MAIN_1,
                  runId: "run-m-1",
                  runOrdinal: 1,
                  turnItemId: "item-m-bot-1",
                  ordinal: 2,
                  role: "assistant",
                  status: "completed",
                  streaming: false,
                  timestamp: T1,
                })).messageId;
                itemStreamTurn = (yield* seedTimelineItem({
                  threadId: THREAD_MAIN_1,
                  runId: "run-m-2",
                  runOrdinal: 2,
                  turnItemId: "item-m-stream-2",
                  ordinal: 3,
                  role: "assistant",
                  status: "running",
                  streaming: true,
                  timestamp: T2,
                })).turnItemId;
                itemBot2Msg = (yield* seedTimelineItem({
                  threadId: THREAD_MAIN_2,
                  runId: "run-m-3",
                  runOrdinal: 1,
                  turnItemId: "item-m-bot-3",
                  ordinal: 1,
                  role: "assistant",
                  status: "completed",
                  streaming: false,
                  timestamp: T3,
                })).messageId;

                const initial = yield* readConversationReadStateInTx(sql, CONV_MAIN);
                assert.isDefined(initial);
                assert.isNull(initial!.cursor);
                assert.strictEqual(initial!.unreadCount, 2);
                assert.deepStrictEqual(initial!.firstUnreadAnchor, {
                  kind: "timeline_item",
                  bindingId: BIND_MAIN_1,
                  turnItemId: TurnItemId.make("item-m-bot-1"),
                  messageId: itemBot1Msg,
                });

                const draftReceipt = yield* dispatchMarkRead({
                  requestId: "req-mark-draft",
                  conversationId: CONV_MAIN,
                  anchor: {
                    kind: "timeline_item",
                    bindingId: BIND_MAIN_1,
                    turnItemId: itemStreamTurn,
                  },
                });
                assert.deepStrictEqual(draftReceipt.outcome, {
                  kind: "error",
                  error: {
                    _tag: "target_invalidated",
                    detail: {
                      _tag: "conversation_read_cursor_invalid",
                      conversationId: CONV_MAIN,
                      reason: "anchor_not_finalized",
                    },
                  },
                });

                const missingReceipt = yield* dispatchMarkRead({
                  requestId: "req-mark-missing",
                  conversationId: ConversationId.make("conv-does-not-exist"),
                  anchor: {
                    kind: "timeline_item",
                    bindingId: BIND_MAIN_1,
                    turnItemId: TurnItemId.make("item-m-bot-1"),
                  },
                });
                assert.deepStrictEqual(missingReceipt.outcome, {
                  kind: "error",
                  error: {
                    _tag: "target_invalidated",
                    detail: {
                      _tag: "conversation_read_cursor_invalid",
                      conversationId: ConversationId.make("conv-does-not-exist"),
                      reason: "conversation_not_found",
                    },
                  },
                });

                const markAhead = yield* dispatchMarkRead({
                  requestId: "req-mark-seg2",
                  conversationId: CONV_MAIN,
                  anchor: {
                    kind: "timeline_item",
                    bindingId: BIND_MAIN_2,
                    turnItemId: TurnItemId.make("item-m-bot-3"),
                    messageId: itemBot2Msg,
                  },
                });
                assert.strictEqual(markAhead.outcome.kind, "success");
                if (markAhead.outcome.kind === "success") {
                  assert.isTrue(markAhead.outcome.value.advanced);
                  assert.strictEqual(markAhead.outcome.value.readState.unreadCount, 0);
                  assert.strictEqual(
                    markAhead.outcome.value.readState.lastDeviceSource,
                    verifiedOperatorPrincipal.sessionId,
                  );
                }

                const backward = yield* dispatchMarkRead({
                  requestId: "req-mark-backward",
                  conversationId: CONV_MAIN,
                  anchor: {
                    kind: "timeline_item",
                    bindingId: BIND_MAIN_1,
                    turnItemId: TurnItemId.make("item-m-bot-1"),
                  },
                  deviceSource: "web-secondary",
                });
                assert.strictEqual(backward.outcome.kind, "success");
                if (backward.outcome.kind === "success") {
                  assert.isFalse(backward.outcome.value.advanced);
                  assert.strictEqual(
                    backward.outcome.value.readState.lastDeviceSource,
                    verifiedOperatorPrincipal.sessionId,
                  );
                }

                // Once the streaming draft finalizes, it becomes unread behind the read-ahead anchor.
                yield* seedTimelineItem({
                  threadId: THREAD_MAIN_1,
                  runId: "run-m-2",
                  runOrdinal: 2,
                  turnItemId: "item-m-stream-2",
                  ordinal: 3,
                  role: "assistant",
                  status: "completed",
                  streaming: false,
                  startedAt: T2,
                  timestamp: T4,
                });
                const afterStreamFinish = yield* readConversationReadStateInTx(sql, CONV_MAIN);
                assert.strictEqual(afterStreamFinish!.unreadCount, 1);
                assert.strictEqual(
                  afterStreamFinish!.firstUnreadAnchor?.kind === "timeline_item" &&
                    afterStreamFinish!.firstUnreadAnchor.turnItemId,
                  TurnItemId.make("item-m-stream-2"),
                );

                // Reading the delayed draft compacts read-ahead onto segment 2 watermark.
                const compacted = yield* dispatchMarkRead({
                  requestId: "req-mark-compact",
                  conversationId: CONV_MAIN,
                  anchor: {
                    kind: "timeline_item",
                    bindingId: BIND_MAIN_1,
                    turnItemId: itemStreamTurn,
                  },
                  deviceSource: "web-primary",
                });
                assert.strictEqual(compacted.outcome.kind, "success");
                if (compacted.outcome.kind === "success") {
                  assert.isTrue(compacted.outcome.value.advanced);
                  assert.strictEqual(compacted.outcome.value.readState.unreadCount, 0);
                }

                const [row] = yield* sql<{
                  readonly anchorBindingId: string;
                  readonly anchorTurnItemId: string;
                  readonly readAheadAnchorsJson: string;
                }>`
                  SELECT anchor_binding_id AS anchorBindingId,
                         anchor_turn_item_id AS anchorTurnItemId,
                         read_ahead_anchors_json AS readAheadAnchorsJson
                  FROM exodus_conversation_read_cursors
                  WHERE conversation_id = ${CONV_MAIN}
                `;
                assert.deepStrictEqual(row, {
                  anchorBindingId: BIND_MAIN_2,
                  anchorTurnItemId: "item-m-bot-3",
                  readAheadAnchorsJson: "[]",
                });

                const [outboxRow] = yield* sql<{ readonly count: number }>`
                  SELECT COUNT(*) AS count FROM orchestration_v2_effect_outbox
                `;
                assert.strictEqual(outboxRow!.count, 0);
              }).pipe(Effect.provide(Layer.fresh(makeFileDbLayer(dbPath))));

              // Reopen database from disk to verify persistence after server restart.
              yield* Effect.gen(function* () {
                const sql = yield* SqlClient.SqlClient;
                const persisted = yield* readConversationReadStateInTx(sql, CONV_MAIN);
                assert.isDefined(persisted);
                assert.strictEqual(persisted!.unreadCount, 0);
                assert.strictEqual(persisted!.lastDeviceSource, "web-primary");
                assert.deepStrictEqual(persisted!.cursor, {
                  kind: "timeline_item",
                  bindingId: BIND_MAIN_2,
                  turnItemId: TurnItemId.make("item-m-bot-3"),
                  messageId: itemBot2Msg,
                });
              }).pipe(Effect.provide(Layer.fresh(makeFileDbLayer(dbPath))));
            }),
            Effect.sync(() => {
              NodeFS.rmSync(dir, { recursive: true, force: true });
            }),
          );
        }),
      ),
  );

  it.effect(
    "tracks Room out-of-order commits, Room disclosure/reply deltas, and rejects unfinalized or wrong-kind anchors",
    () =>
      Effect.gen(function* () {
        const sql = yield* seedBaseTopology();
        const events = yield* EventStore.OrchestrationEventStore;

        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
          ) VALUES (
            'src-room-u1', 'room', ${ROOM_ID}, 'room_message', ${ROOM_ID}, 'rmsg-user-1',
            'user', NULL, 1, 'd-u1', 'committed', ${T0}, NULL
          )
        `;
        yield* sql`
          INSERT INTO exodus_room_messages (
            message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
            publication_status, mentions_json, body_text, created_at, updated_at
          ) VALUES (
            'rmsg-user-1', ${ROOM_ID}, 1, 'user', NULL, 'src-room-u1', 1,
            'committed', '[]', 'User prompt', ${T0}, ${T0}
          )
        `;
        yield* sql`UPDATE exodus_rooms SET next_seq = 2 WHERE room_id = ${ROOM_ID}`;

        const replyAlpha = yield* beginRoomReply({
          roomId: ROOM_ID,
          botId: BOT_ACTIVE,
          bindingId: BIND_ROOM_1,
          bindingGeneration: POS_ONE,
          nativeThreadId: THREAD_ROOM_1,
          nativeRunId: RunId.make("run-room-alpha"),
          nativeMessageId: NativeMessageId.make("native-room-alpha"),
          bodyText: "Alpha streaming",
          requestId: RequestId.make("req-begin-alpha"),
        });
        assert.strictEqual(replyAlpha.kind, "published");
        if (replyAlpha.kind !== "published") return;
        assert.strictEqual(replyAlpha.message.seq, 2);

        const replyBeta = yield* beginRoomReply({
          roomId: ROOM_ID,
          botId: BOT_SECOND,
          bindingId: BIND_ROOM_2,
          bindingGeneration: POS_ONE,
          nativeThreadId: THREAD_ROOM_2,
          nativeRunId: RunId.make("run-room-beta"),
          nativeMessageId: NativeMessageId.make("native-room-beta"),
          bodyText: "Beta streaming",
          requestId: RequestId.make("req-begin-beta"),
        });
        assert.strictEqual(replyBeta.kind, "published");
        if (replyBeta.kind !== "published") return;
        assert.strictEqual(replyBeta.message.seq, 3);

        const publishingReceipt = yield* dispatchMarkRead({
          requestId: "req-room-publishing",
          conversationId: CONV_ROOM,
          anchor: { kind: "room_seq", roomId: ROOM_ID, seq: PositiveInt.make(2) },
        });
        assert.deepStrictEqual(publishingReceipt.outcome, {
          kind: "error",
          error: {
            _tag: "target_invalidated",
            detail: {
              _tag: "conversation_read_cursor_invalid",
              conversationId: CONV_ROOM,
              reason: "anchor_not_finalized",
            },
          },
        });

        const mismatchReceipt = yield* dispatchMarkRead({
          requestId: "req-room-mismatch",
          conversationId: CONV_ROOM,
          anchor: {
            kind: "timeline_item",
            bindingId: BIND_ROOM_1,
            turnItemId: TurnItemId.make("item-x"),
          },
        });
        assert.deepStrictEqual(mismatchReceipt.outcome, {
          kind: "error",
          error: {
            _tag: "target_invalidated",
            detail: {
              _tag: "conversation_read_cursor_invalid",
              conversationId: CONV_ROOM,
              reason: "anchor_kind_mismatch",
            },
          },
        });

        // Commit seq 3 FIRST while seq 2 is still publishing.
        const betaCommit = yield* commitRoomReply({
          roomId: ROOM_ID,
          messageId: replyBeta.message.messageId,
          botId: BOT_SECOND,
          bindingId: BIND_ROOM_2,
          bindingGeneration: POS_ONE,
          bodyText: "Beta committed first",
          requestId: RequestId.make("req-commit-beta"),
        });
        assert.strictEqual(betaCommit.kind, "committed");

        const eventsAfterBeta = yield* events.readExodusEventsPage({
          afterSequence: 0,
          throughSequence: yield* events.latestExodusSequence,
          limit: 20,
        });
        assert.isTrue(
          eventsAfterBeta.some(
            ({ event }) =>
              event.change.kind === "upsert" &&
              event.change.entity.entity === "conversation_read_state" &&
              event.change.entity.value.conversationId === CONV_ROOM &&
              event.change.entity.value.unreadCount === 1 &&
              event.change.entity.value.firstUnreadAnchor?.kind === "room_seq" &&
              event.change.entity.value.firstUnreadAnchor.seq === 3,
          ),
        );

        const markSeq3 = yield* dispatchMarkRead({
          requestId: "req-mark-seq-3",
          conversationId: CONV_ROOM,
          anchor: {
            kind: "room_seq",
            roomId: ROOM_ID,
            seq: PositiveInt.make(3),
            messageId: replyBeta.message.messageId,
          },
          deviceSource: "mobile-ios",
        });
        assert.strictEqual(markSeq3.outcome.kind, "success");
        if (markSeq3.outcome.kind === "success") {
          assert.isTrue(markSeq3.outcome.value.advanced);
          assert.strictEqual(markSeq3.outcome.value.readState.unreadCount, 0);
        }

        const [rowMid] = yield* sql<{
          readonly committedSeq: number;
          readonly readAheadJson: string;
        }>`
          SELECT room_committed_seq AS committedSeq, room_read_ahead_seqs_json AS readAheadJson
          FROM exodus_conversation_read_cursors
          WHERE conversation_id = ${CONV_ROOM}
        `;
        assert.deepStrictEqual(rowMid, { committedSeq: 1, readAheadJson: "[3]" });

        // Commit seq 2 SECOND -> becomes unread behind read-ahead seq 3.
        yield* commitRoomReply({
          roomId: ROOM_ID,
          messageId: replyAlpha.message.messageId,
          botId: BOT_ACTIVE,
          bindingId: BIND_ROOM_1,
          bindingGeneration: POS_ONE,
          bodyText: "Alpha committed second",
          requestId: RequestId.make("req-commit-alpha"),
        });
        const afterAlpha = yield* readConversationReadStateInTx(sql, CONV_ROOM);
        assert.strictEqual(afterAlpha!.unreadCount, 1);
        assert.strictEqual(
          afterAlpha!.firstUnreadAnchor?.kind === "room_seq" && afterAlpha!.firstUnreadAnchor.seq,
          2,
        );

        const markSeq2 = yield* dispatchMarkRead({
          requestId: "req-mark-seq-2",
          conversationId: CONV_ROOM,
          anchor: { kind: "room_seq", roomId: ROOM_ID, seq: PositiveInt.make(2) },
        });
        assert.strictEqual(markSeq2.outcome.kind, "success");
        const [rowCompacted] = yield* sql<{
          readonly committedSeq: number;
          readonly readAheadJson: string;
        }>`
          SELECT room_committed_seq AS committedSeq, room_read_ahead_seqs_json AS readAheadJson
          FROM exodus_conversation_read_cursors
          WHERE conversation_id = ${CONV_ROOM}
        `;
        assert.deepStrictEqual(rowCompacted, { committedSeq: 3, readAheadJson: "[]" });

        // Worker disclosure into Room emits conversation_read_state delta for seq 4.
        const workItemId = WorkItemId.make("wi-rc-1");
        const workSourceId = SourceId.make("src-wi-rc-1");
        const workMsgId = NativeMessageId.make("native-msg-wi-rc-1");
        yield* sql`
          INSERT INTO orchestration_v2_projection_messages (
            message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
          ) VALUES (
            ${workMsgId}, ${THREAD_WORK}, 'run-work-1', NULL, 'assistant', 0,
            ${T3}, ${T3}, '{"text":"Worker disclosure summary"}'
          )
        `;
        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
          ) VALUES (
            ${workSourceId}, 'restricted_work', ${workItemId}, 'thread_message', ${THREAD_WORK}, ${workMsgId},
            'bot', ${BOT_SECOND}, 1, 'd-wi', 'committed', ${T3}, NULL
          )
        `;
        yield* sql`
          INSERT INTO exodus_work_items (
            work_item_id, title, goal, completion_condition, origin_conversation_id, origin_binding_id,
            origin_message_id, origin_initiator_kind, origin_initiator_bot_id, origin_delivery_id,
            workflow_run_id, workflow_step_name, origin_audience_json, responsible_bot_id, project_id,
            status, waiting_reason, current_attempt_id, result_source_id, result_source_revision,
            artifacts_json, version, created_at, updated_at
          ) VALUES (
            ${workItemId}, 'Inspect', 'Summarize', 'Done', ${CONV_ROOM}, ${BIND_ROOM_2},
            ${replyBeta.message.messageId}, 'bot', ${BOT_SECOND}, NULL,
            NULL, NULL, ${JSON.stringify({ kind: "room", roomId: ROOM_ID })}, ${BOT_SECOND}, NULL,
            'completed', NULL, NULL, ${workSourceId}, 1, '[]', 1, ${T3}, ${T3}
          )
        `;
        const disclosed = yield* discloseRoomWorkerResult({
          workItemId,
          requestId: RequestId.make("req-disclose-rc"),
        });
        assert.strictEqual(disclosed.kind, "disclosed");
        const afterWorker = yield* readConversationReadStateInTx(sql, CONV_ROOM);
        assert.strictEqual(afterWorker!.unreadCount, 1);
        assert.strictEqual(
          afterWorker!.firstUnreadAnchor?.kind === "room_seq" &&
            afterWorker!.firstUnreadAnchor.seq,
          4,
        );
      }).pipe(Effect.scoped, Effect.provide(Layer.fresh(memoryDbLayer))),
  );

  it.effect(
    "emits live Fork read states via ConversationReadCursorObserver and converges multi-client streams",
    () =>
      Effect.gen(function* () {
        yield* seedBaseTopology();
        const events = yield* EventStore.OrchestrationEventStore;
        const subscribe = yield* makeProjectionSubscription();

        // Allow ConversationReadCursorObserver fiber to finish initial cursor lookup and attach stream.
        for (let i = 0; i < 10; i++) yield* Effect.yieldNow;

        const syncA = yield* Deferred.make<void>();
        const syncB = yield* Deferred.make<void>();
        const unreadDeltaSeen = yield* Deferred.make<void>();
        type DeltaStreamItem = Extract<DomainProjectionStreamItem, { kind: "delta" }>;
        const isReadStateDelta = (item: DomainProjectionStreamItem): item is DeltaStreamItem =>
          item.kind === "delta" &&
          item.delta.event.change.kind === "upsert" &&
          item.delta.event.change.entity.entity === "conversation_read_state";

        const clientAFiber = yield* subscribe({ after: null }).pipe(
          Stream.tap((item) => {
            if (item.kind === "synchronized") {
              return Effect.asVoid(Deferred.succeed(syncA, undefined));
            }
            if (isReadStateDelta(item)) {
              return Effect.asVoid(Deferred.succeed(unreadDeltaSeen, undefined));
            }
            return Effect.void;
          }),
          Stream.filter(isReadStateDelta),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkScoped,
        );
        const clientBFiber = yield* subscribe({ after: null }).pipe(
          Stream.tap((item) =>
            item.kind === "synchronized"
              ? Effect.asVoid(Deferred.succeed(syncB, undefined))
              : Effect.void,
          ),
          Stream.filter(isReadStateDelta),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(syncA);
        yield* Deferred.await(syncB);

        // Seed finalized assistant reply in Fork and publish finalized message.updated event.
        const forkItem = yield* seedTimelineItem({
          threadId: THREAD_FORK,
          runId: "run-fork-1",
          runOrdinal: 1,
          turnItemId: "item-fork-bot-1",
          ordinal: 1,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T2,
        });
        const [stored] = yield* events.appendAgentEvents({
          events: [
            {
              id: EventId.make("evt-fork-msg-final"),
              type: "message.updated",
              threadId: THREAD_FORK,
              occurredAt: DateTime.makeUnsafe(T2),
              payload: {
                id: forkItem.messageId,
                threadId: THREAD_FORK,
                runId: RunId.make("run-fork-1"),
                nodeId: null,
                role: "assistant",
                text: "Fork completed",
                attachments: [],
                streaming: false,
                createdAt: DateTime.makeUnsafe(T2),
                updatedAt: DateTime.makeUnsafe(T2),
                createdBy: "agent",
                creationSource: "provider",
              },
            },
          ],
        });
        yield* events.publishCommitted([stored!]);
        yield* Deferred.await(unreadDeltaSeen);

        yield* dispatchMarkRead({
          requestId: "req-stream-mark-fork",
          conversationId: CONV_FORK,
          anchor: {
            kind: "timeline_item",
            bindingId: BIND_FORK,
            turnItemId: forkItem.turnItemId,
          },
          deviceSource: "client-a",
        });

        const [itemsA, itemsB] = yield* Effect.all([
          Fiber.join(clientAFiber),
          Fiber.join(clientBFiber),
        ]);
        const deltasA = [...itemsA].filter(isReadStateDelta);
        const deltasB = [...itemsB].filter(isReadStateDelta);
        assert.strictEqual(deltasA.length, 2);
        assert.strictEqual(deltasB.length, 2);
        assert.deepStrictEqual(deltasA[0]!.delta.event.change, deltasB[0]!.delta.event.change);
        assert.deepStrictEqual(deltasA[1]!.delta.event.change, deltasB[1]!.delta.event.change);
        const finalChange = deltasA[1]!.delta.event.change;
        if (
          finalChange.kind === "upsert" &&
          finalChange.entity.entity === "conversation_read_state"
        ) {
          assert.strictEqual(finalChange.entity.value.conversationId, CONV_FORK);
          assert.strictEqual(finalChange.entity.value.unreadCount, 0);
        }
      }).pipe(Effect.scoped, Effect.provide(Layer.fresh(memoryDbLayer))),
  );

  it.effect(
    "enforces human-only authorization, handles markAllRead scope exclusions, and leaves work deliveries untouched",
    () =>
      Effect.gen(function* () {
        const sql = yield* seedBaseTopology();
        yield* seedTimelineItem({
          threadId: THREAD_MAIN_1,
          runId: "run-ma-1",
          runOrdinal: 1,
          turnItemId: "item-ma-main",
          ordinal: 1,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T1,
        });
        yield* seedTimelineItem({
          threadId: THREAD_FORK,
          runId: "run-ma-2",
          runOrdinal: 1,
          turnItemId: "item-ma-fork",
          ordinal: 1,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T1,
        });
        yield* seedTimelineItem({
          threadId: THREAD_ARCHIVED_FORK,
          runId: "run-ma-3",
          runOrdinal: 1,
          turnItemId: "item-ma-arch-fork",
          ordinal: 1,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T1,
        });
        yield* seedTimelineItem({
          threadId: THREAD_ARCHIVED_BOT,
          runId: "run-ma-4",
          runOrdinal: 1,
          turnItemId: "item-ma-arch-bot",
          ordinal: 1,
          role: "assistant",
          status: "completed",
          streaming: false,
          timestamp: T1,
        });

        // Seed work delivery on CONV_MAIN to assert strict orthogonality of work read tracking.
        const workId = WorkItemId.make("wi-ortho-1");
        const attemptId = WorkAttemptId.make("att-ortho-1");
        const resSource = SourceId.make("src-ortho-1");
        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
          ) VALUES (
            ${resSource}, 'restricted_work', ${workId}, 'work_artifact', ${THREAD_WORK}, 'art-ortho',
            'bot', ${BOT_ACTIVE}, 1, 'd-ortho', 'committed', ${T1}, NULL
          )
        `;
        yield* sql`
          INSERT INTO exodus_work_items (
            work_item_id, title, goal, completion_condition, origin_conversation_id, origin_binding_id,
            origin_message_id, origin_initiator_kind, origin_initiator_bot_id, origin_delivery_id,
            workflow_run_id, workflow_step_name, origin_audience_json, responsible_bot_id, project_id,
            status, waiting_reason, current_attempt_id, result_source_id, result_source_revision,
            artifacts_json, version, created_at, updated_at
          ) VALUES (
            ${workId}, 'Check', 'Goal', 'Done', ${CONV_MAIN}, ${BIND_MAIN_1},
            'orig-msg-1', 'user', NULL, NULL,
            NULL, NULL, '{"kind":"main"}', ${BOT_ACTIVE}, NULL,
            'completed', NULL, NULL, ${resSource}, 1, '[]', 1, ${T1}, ${T1}
          )
        `;
        yield* sql`
          INSERT INTO exodus_work_attempts (
            attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id, launch_mode,
            parent_run_id, delegated_task_id, phase, terminal_outcome, result_source_id,
            result_source_revision, is_archived_late_result, version, created_at, updated_at
          ) VALUES (
            ${attemptId}, ${workId}, 1, ${BIND_WORK}, ${THREAD_WORK}, 'idle_standalone',
            NULL, NULL, 'result_committed', 'completed', ${resSource}, 1, 0, 1, ${T1}, ${T1}
          )
        `;
        yield* sql`
          INSERT INTO exodus_work_deliveries (
            delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id, kind,
            result_source_id, result_source_revision, published_at, ui_delivered_at,
            user_viewed_at, observed_by_run_id, observed_at, version
          ) VALUES (
            'deliv-ortho-1', ${workId}, ${attemptId}, ${CONV_MAIN}, ${BIND_MAIN_1}, 'result_published',
            ${resSource}, 1, ${T1}, ${T2}, NULL, 'run-parent-obs', ${T2}, 1
          )
        `;

        // Non-operate principal is rejected cleanly.
        const unauthDispatch = yield* makeCommandDispatch(readOnlyPrincipal);
        const denied = yield* unauthDispatch<typeof ConversationMarkAllReadCommand>({
          requestId: RequestId.make("req-denied-mark-all"),
          command: ConversationMarkAllReadCommand,
          payload: { conversationId: null },
        }).pipe(Effect.flip);
        assert.deepStrictEqual(denied, { _tag: "permission_denied" });

        // Single conversation markAllRead marks only the target conversation.
        const singleAll = yield* dispatchMarkAllRead({
          requestId: "req-mark-all-single",
          conversationId: CONV_FORK,
          deviceSource: "desktop-app",
        });
        assert.strictEqual(singleAll.outcome.kind, "success");
        if (singleAll.outcome.kind === "success") {
          assert.strictEqual(singleAll.outcome.value.advancedCount, 1);
          assert.strictEqual(singleAll.outcome.value.updatedStates[0]?.conversationId, CONV_FORK);
        }
        assert.strictEqual((yield* readConversationReadStateInTx(sql, CONV_MAIN))!.unreadCount, 1);

        // Global markAllRead skips archived bots and archived forks.
        const globalAll = yield* dispatchMarkAllRead({
          requestId: "req-mark-all-global",
          conversationId: null,
          deviceSource: "web-global",
        });
        assert.strictEqual(globalAll.outcome.kind, "success");
        if (globalAll.outcome.kind === "success") {
          assert.strictEqual(globalAll.outcome.value.advancedCount, 1);
          assert.strictEqual(globalAll.outcome.value.updatedStates[0]?.conversationId, CONV_MAIN);
        }

        // Archived targets were untouched and still retain unread state.
        assert.strictEqual(
          (yield* readConversationReadStateInTx(sql, CONV_ARCHIVED_FORK))!.unreadCount,
          1,
        );
        assert.strictEqual(
          (yield* readConversationReadStateInTx(sql, CONV_ARCHIVED_BOT))!.unreadCount,
          1,
        );

        // Idempotent second global markAllRead advances 0 conversations.
        const noopAll = yield* dispatchMarkAllRead({
          requestId: "req-mark-all-noop",
          conversationId: null,
        });
        assert.strictEqual(noopAll.outcome.kind, "success");
        if (noopAll.outcome.kind === "success") {
          assert.strictEqual(noopAll.outcome.value.advancedCount, 0);
          assert.deepStrictEqual(noopAll.outcome.value.updatedStates, []);
        }

        const [deliveryRow] = yield* sql<{
          readonly uiDeliveredAt: string | null;
          readonly userViewedAt: string | null;
          readonly observedByRunId: string | null;
          readonly observedAt: string | null;
          readonly version: number;
        }>`
          SELECT ui_delivered_at AS uiDeliveredAt, user_viewed_at AS userViewedAt,
                 observed_by_run_id AS observedByRunId, observed_at AS observedAt, version
          FROM exodus_work_deliveries
          WHERE delivery_id = 'deliv-ortho-1'
        `;
        assert.deepStrictEqual(deliveryRow, {
          uiDeliveredAt: T2,
          userViewedAt: null,
          observedByRunId: "run-parent-obs",
          observedAt: T2,
          version: 1,
        });
      }).pipe(Effect.scoped, Effect.provide(Layer.fresh(memoryDbLayer))),
  );
});
