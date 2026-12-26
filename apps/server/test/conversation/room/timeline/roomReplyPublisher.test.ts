import { assert, expect, it } from "@effect/vitest";
import {
  MessageId as NativeMessageId,
  PositiveInt,
  ProjectId,
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
  RoomId,
  SourceId,
  RunId,
} from "@exodus/contracts/protocol/identity";
import { MessageId } from "@exodus/contracts/conversation";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";
import * as EventStore from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as ManagedProjectFolders from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { layerSourceAuthorizationWithFolders } from "../../../access/session/Authorization.testkit.ts";
import { readRoomHistoryWindowInTx } from "../../../../src/conversation/room/timeline/roomHistoryQuery.ts";
import { makeProjectionSubscription } from "../../../../src/transport/ws/streams/ProjectionStream.ts";
import * as RoomCrudService from "../../../../src/conversation/room/crud/roomCrudService.ts";
import { listRoomTimelineMessages } from "../../../../src/conversation/room/timeline/roomHistoryQuery.ts";
import {
  beginRoomReply,
  commitRoomReply,
  computeRoomMessageDigest,
  updatePublishingRoomReply,
} from "../../../../src/conversation/room/timeline/roomReplyPublisher.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const BOT_MAIN = BotId.make("bot-main");
const BOT_ALPHA = BotId.make("bot-alpha");
const BOT_BETA = BotId.make("bot-beta");
const BOT_GAMMA = BotId.make("bot-gamma");
const POS_ONE = PositiveInt.make(1);

const noScratchFolders = Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
  namedProjectsRoot: "/fixture",
});

const authLayer = layerSourceAuthorizationWithFolders(noScratchFolders);

const testLayer = Layer.mergeAll(
  RoomCrudService.layer.pipe(Layer.provide(EventStore.layer)),
  EventStore.layer,
  authLayer,
).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })));

const seedBotsAndRoom = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES
      (${BOT_MAIN}, 'Orchid', 'sage', 'active', 1, 1, ${timestamp}, ${timestamp}),
      (${BOT_ALPHA}, 'Cedar', 'blue', 'active', 0, 1, ${timestamp}, ${timestamp}),
      (${BOT_BETA}, 'Birch', 'amber', 'active', 0, 1, ${timestamp}, ${timestamp}),
      (${BOT_GAMMA}, 'Willow', 'teal', 'active', 0, 1, ${timestamp}, ${timestamp})
  `;
  const rooms = yield* RoomCrudService.RoomCrudService;
  const created = yield* rooms.createRoom({
    name: "Collaboration Timeline",
    coordinatorBotId: BOT_MAIN,
    memberBotIds: [BOT_ALPHA, BOT_BETA, BOT_GAMMA],
    projectId: null,
  });
  return {
    sql,
    rooms,
    room: created.room,
    conversationId: created.conversation.conversationId,
  };
});

const insertRoomMemberBinding = Effect.fn("RoomTimelineTest.insertBinding")(function* (input: {
  readonly bindingId: BindingId;
  readonly conversationId: ConversationId;
  readonly botId: BotId;
  readonly threadId: ThreadId;
  readonly generation?: number;
  readonly projectId?: ProjectId | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at
    ) VALUES (
      ${input.bindingId}, ${input.conversationId}, ${input.botId}, 'room_member',
      ${input.generation ?? 1}, ${input.projectId ?? null}, '/scratch',
      ${input.threadId}, 'valid', 1, ${timestamp}, ${timestamp}
    )
  `;
});

const seedRoomMessageInTx = Effect.fn("RoomTimelineTest.seedMessage")(function* (input: {
  readonly roomId: RoomId;
  readonly messageId: MessageId;
  readonly authorKind: "user" | "bot" | "system";
  readonly authorBotId?: BotId;
  readonly bodyText: string;
  readonly publicationStatus?: "committed" | "publishing" | "interrupted" | "deleted";
  readonly replyToMessageId?: MessageId | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  const [seqRow] = yield* sql<{ readonly seq: number }>`
    UPDATE exodus_rooms SET next_seq = next_seq + 1
    WHERE room_id = ${input.roomId}
    RETURNING next_seq - 1 AS seq
  `;
  const sourceId = SourceId.make(`room-message:${input.messageId}`);
  const pubStatus = input.publicationStatus ?? "committed";
  const sourceStatus = pubStatus === "committed" ? "committed" : "interrupted";
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
    ) VALUES (
      ${sourceId}, 'room', ${input.roomId}, 'room_message', ${input.roomId}, ${input.messageId},
      ${input.authorKind}, ${input.authorBotId ?? null}, 1,
      ${computeRoomMessageDigest(input.bodyText)}, ${sourceStatus}, ${timestamp}, NULL
    )
  `;
  yield* sql`
    INSERT INTO exodus_room_messages (
      message_id, room_id, seq, author_kind, author_bot_id, source_id,
      revision, publication_status, reply_to_message_id, mentions_json, body_text,
      created_at, updated_at
    ) VALUES (
      ${input.messageId}, ${input.roomId}, ${seqRow!.seq}, ${input.authorKind},
      ${input.authorBotId ?? null}, ${sourceId}, 1, ${pubStatus},
      ${input.replyToMessageId ?? null}, '[]', ${input.bodyText}, ${timestamp}, ${timestamp}
    )
  `;
  return { seq: seqRow!.seq, sourceId };
});

it.effect(
  "allocates monotonic seq on publish start, preserves seq on out-of-order completion, and stays idempotent",
  () =>
    Effect.gen(function* () {
      const { sql, room, conversationId } = yield* seedBotsAndRoom;
      const bindAlpha = BindingId.make("bind-alpha-1");
      const bindBeta = BindingId.make("bind-beta-1");
      const threadAlpha = ThreadId.make("thread-alpha-1");
      const threadBeta = ThreadId.make("thread-beta-1");
      yield* insertRoomMemberBinding({
        bindingId: bindAlpha,
        conversationId,
        botId: BOT_ALPHA,
        threadId: threadAlpha,
      });
      yield* insertRoomMemberBinding({
        bindingId: bindBeta,
        conversationId,
        botId: BOT_BETA,
        threadId: threadBeta,
      });

      const userMsgId = MessageId.make("msg-user-1");
      const userSeed = yield* seedRoomMessageInTx({
        roomId: room.roomId,
        messageId: userMsgId,
        authorKind: "user",
        bodyText: "Alpha and Beta, please inspect the plan.",
      });
      assert.equal(userSeed.seq, 1);

      // Alpha begins reply first (seq = 2); Beta begins second (seq = 3).
      const runAlpha = RunId.make("run-alpha-1");
      const nativeMsgAlpha = NativeMessageId.make("native-alpha-1");
      const beginAlpha = yield* beginRoomReply({
        roomId: room.roomId,
        botId: BOT_ALPHA,
        bindingId: bindAlpha,
        bindingGeneration: POS_ONE,
        nativeThreadId: threadAlpha,
        nativeRunId: runAlpha,
        nativeMessageId: nativeMsgAlpha,
        replyToMessageId: userMsgId,
        bodyText: "Alpha initial",
      });
      assert(beginAlpha.kind === "published" && beginAlpha.created);
      assert.equal(beginAlpha.message.seq, 2);
      assert.equal(beginAlpha.message.publicationStatus, "publishing");

      // Idempotent replay with same (roomId, nativeRunId, nativeMessageId) returns existing seq = 2.
      const replayAlpha = yield* beginRoomReply({
        roomId: room.roomId,
        botId: BOT_ALPHA,
        bindingId: bindAlpha,
        bindingGeneration: POS_ONE,
        nativeThreadId: threadAlpha,
        nativeRunId: runAlpha,
        nativeMessageId: nativeMsgAlpha,
        bodyText: "Should not overwrite",
      });
      assert(replayAlpha.kind === "published" && !replayAlpha.created);
      assert.equal(replayAlpha.message.messageId, beginAlpha.message.messageId);
      assert.equal(replayAlpha.message.seq, 2);
      assert.equal(replayAlpha.message.bodyText, "Alpha initial");

      const beginBeta = yield* beginRoomReply({
        roomId: room.roomId,
        botId: BOT_BETA,
        bindingId: bindBeta,
        bindingGeneration: POS_ONE,
        nativeThreadId: threadBeta,
        nativeRunId: RunId.make("run-beta-1"),
        nativeMessageId: null,
        replyToMessageId: userMsgId,
        bodyText: "",
      });
      assert(beginBeta.kind === "published" && beginBeta.created);
      assert.equal(beginBeta.message.seq, 3);

      // Beta streams and commits FIRST while Alpha is still publishing.
      const betaCommitted = yield* commitRoomReply({
        roomId: room.roomId,
        messageId: beginBeta.message.messageId,
        botId: BOT_BETA,
        bindingId: bindBeta,
        bindingGeneration: POS_ONE,
        bodyText: "Beta finished first.",
        nativeMessageId: NativeMessageId.make("native-beta-1"),
      });
      assert(betaCommitted.kind === "committed");
      assert.equal(betaCommitted.message.seq, 3);
      assert.equal(betaCommitted.message.revision, 2);

      // Alpha streams updates and commits SECOND -> seq = 2 remains ahead of Beta seq = 3.
      const alphaStreamed = yield* updatePublishingRoomReply({
        roomId: room.roomId,
        messageId: beginAlpha.message.messageId,
        botId: BOT_ALPHA,
        bindingId: bindAlpha,
        bindingGeneration: POS_ONE,
        bodyText: "Alpha streaming update...",
        now: "2026-11-26T00:00:01.000Z",
      });
      assert(alphaStreamed.kind === "updated");
      assert.equal(alphaStreamed.message.seq, 2);
      assert.equal(alphaStreamed.message.revision, 2);
      expect(
        yield* sql`SELECT updated_at FROM exodus_source_refs WHERE source_id = ${alphaStreamed.message.sourceId}`,
      ).toEqual([{ updated_at: alphaStreamed.message.updatedAt }]);

      const alphaCommitted = yield* commitRoomReply({
        roomId: room.roomId,
        messageId: beginAlpha.message.messageId,
        botId: BOT_ALPHA,
        bindingId: bindAlpha,
        bindingGeneration: POS_ONE,
        bodyText: "Alpha finished second.",
        now: "2026-11-26T00:00:02.000Z",
      });
      assert(alphaCommitted.kind === "committed");
      assert.equal(alphaCommitted.message.seq, 2);
      assert.equal(alphaCommitted.message.revision, 3);

      // Re-committing or updating an already committed reply is blocked.
      const postCommitUpdate = yield* updatePublishingRoomReply({
        roomId: room.roomId,
        messageId: alphaCommitted.message.messageId,
        botId: BOT_ALPHA,
        bindingId: bindAlpha,
        bindingGeneration: POS_ONE,
        bodyText: "Late chunk after commit",
      });
      assert(postCommitUpdate.kind === "room_publication_blocked");
      assert.equal(postCommitUpdate.reason, "reply_not_publishing");

      // SourceRef digest and publicationStatus stay synchronized.
      const [alphaSrc] = yield* sql<{
        readonly revision: number;
        readonly digest: string;
        readonly publicationStatus: string;
        readonly updatedAt: string;
      }>`
        SELECT revision, digest, publication_status AS publicationStatus, updated_at AS updatedAt
        FROM exodus_source_refs WHERE source_id = ${alphaCommitted.message.sourceId}
      `;
      expect(alphaSrc).toEqual({
        revision: 3,
        digest: computeRoomMessageDigest("Alpha finished second."),
        updatedAt: alphaCommitted.message.updatedAt,
        publicationStatus: "committed",
      });

      const timeline = yield* listRoomTimelineMessages({ roomId: room.roomId });
      expect(
        timeline.map((msg) => [
          msg.seq,
          msg.author.kind === "bot" ? msg.author.botId : msg.author.kind,
          msg.bodyText,
        ]),
      ).toEqual([
        [1, "user", "Alpha and Beta, please inspect the plan."],
        [2, BOT_ALPHA, "Alpha finished second."],
        [3, BOT_BETA, "Beta finished first."],
      ]);

      // Global projection snapshot keeps only the latest committed summary per Room,
      // while on-demand Room history returns the complete ordered transcript.
      const subscribe = yield* makeProjectionSubscription();
      const streamItems = yield* subscribe({ after: null }).pipe(
        Stream.takeUntil((item) => item.kind === "synchronized"),
        Stream.runCollect,
      );
      const projected = streamItems
        .filter((item) => item.kind === "snapshot")
        .flatMap((item) => item.snapshot.roomMessages ?? [])
        .toSorted((left, right) => left.seq - right.seq);
      expect(projected.map((m) => [m.seq, m.publicationStatus, m.bodyText])).toEqual([
        [3, "committed", "Beta finished first."],
      ]);
      const fullHistory = yield* sql.withTransaction(
        readRoomHistoryWindowInTx(sql, { roomId: room.roomId }),
      );
      expect(fullHistory.messages.map((m) => [m.seq, m.publicationStatus, m.bodyText])).toEqual([
        [1, "committed", "Alpha and Beta, please inspect the plan."],
        [2, "committed", "Alpha finished second."],
        [3, "committed", "Beta finished first."],
      ]);
    }).pipe(Effect.provide(testLayer)),
);
