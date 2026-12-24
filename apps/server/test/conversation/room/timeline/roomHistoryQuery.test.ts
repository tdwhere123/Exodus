import { assert, expect, it } from "@effect/vitest";
import {
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
  Revision,
  RoomId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { MessageId } from "@exodus/contracts/conversation";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";
import * as EventStore from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as ManagedProjectFolders from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { layerSourceAuthorizationWithFolders } from "../../../access/session/Authorization.testkit.ts";
import * as ContextAssembler from "../../../../src/execution/context/ContextAssembler.ts";
import { persona } from "../../../execution/context/ContextAssembler.testkit.ts";
import * as RoomCrudService from "../../../../src/conversation/room/crud/roomCrudService.ts";
import {
  listRoomTimelineMessages,
  listRoomTimelineMessagesInTx,
  readRoomHistoryWindowInTx,
  selectOfficialRoomHistoryEntries,
  selectOfficialRoomHistoryForContext,
  selectOfficialRoomHistoryForContextInTx,
  type RoomTimelineRecord,
} from "../../../../src/conversation/room/timeline/roomHistoryQuery.ts";
import {
  beginRoomReplyInTx,
  commitRoomReplyInTx,
  computeRoomMessageDigest,
  updatePublishingRoomReplyInTx,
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
  ContextAssembler.layer.pipe(
    Layer.provide(authLayer),
    Layer.provide(
      Layer.succeed(ContextAssembler.PersonaContextLoader, {
        load: () => Effect.succeed(persona),
      }),
    ),
    Layer.provide(SecureRandom.layerWebCrypto),
  ),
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
  "shows partial interrupted replies on human timeline display while strictly excluding interrupted, publishing, and deleted messages from LLM context assembly",
  () =>
    Effect.gen(function* () {
      const { sql, room, conversationId } = yield* seedBotsAndRoom;
      const bindBeta = BindingId.make("bind-beta-ctx");
      const threadBeta = ThreadId.make("thread-beta-ctx");
      yield* insertRoomMemberBinding({
        bindingId: bindBeta,
        conversationId,
        botId: BOT_BETA,
        threadId: threadBeta,
      });

      const msg1 = MessageId.make("msg-1");
      const msg2 = MessageId.make("msg-2");
      const msg3 = MessageId.make("msg-3");
      const msg4 = MessageId.make("msg-4");
      const msg5 = MessageId.make("msg-5");
      const msg6 = MessageId.make("msg-6");

      const s1 = yield* seedRoomMessageInTx({
        roomId: room.roomId,
        messageId: msg1,
        authorKind: "user",
        bodyText: "Root user prompt",
        publicationStatus: "committed",
      });
      const s2 = yield* seedRoomMessageInTx({
        roomId: room.roomId,
        messageId: msg2,
        authorKind: "bot",
        authorBotId: BOT_ALPHA,
        bodyText: "INTERRUPTED_PARTIAL_LEAK_GUARD",
        publicationStatus: "interrupted",
        replyToMessageId: msg1,
      });
      const s3 = yield* seedRoomMessageInTx({
        roomId: room.roomId,
        messageId: msg3,
        authorKind: "user",
        bodyText: "User follow-up replying to interrupted reply",
        publicationStatus: "committed",
        replyToMessageId: msg2,
      });
      yield* seedRoomMessageInTx({
        roomId: room.roomId,
        messageId: msg4,
        authorKind: "bot",
        authorBotId: BOT_GAMMA,
        bodyText: "PUBLISHING_STREAM_LEAK_GUARD",
        publicationStatus: "publishing",
        replyToMessageId: msg3,
      });
      const s5 = yield* seedRoomMessageInTx({
        roomId: room.roomId,
        messageId: msg5,
        authorKind: "system",
        bodyText: "DELETED_TOMBSTONE_LEAK_GUARD",
        publicationStatus: "deleted",
      });
      yield* seedRoomMessageInTx({
        roomId: room.roomId,
        messageId: msg6,
        authorKind: "user",
        bodyText: "Current turn for Beta",
        publicationStatus: "committed",
        replyToMessageId: msg2,
      });

      // Human timeline display includes committed, interrupted (at seq = 2 with partial body), and publishing.
      const humanDisplay = yield* listRoomTimelineMessages({ roomId: room.roomId });
      expect(
        humanDisplay.map((msg) => [msg.seq, msg.messageId, msg.publicationStatus, msg.bodyText]),
      ).toEqual([
        [1, msg1, "committed", "Root user prompt"],
        [2, msg2, "interrupted", "INTERRUPTED_PARTIAL_LEAK_GUARD"],
        [3, msg3, "committed", "User follow-up replying to interrupted reply"],
        [4, msg4, "publishing", "PUBLISHING_STREAM_LEAK_GUARD"],
        [6, msg6, "committed", "Current turn for Beta"],
      ]);

      // Backward pagination preserves seq ASC order.
      const pagedOlder = yield* listRoomTimelineMessages({
        roomId: room.roomId,
        beforeSeq: 4,
        limit: 2,
      });
      expect(pagedOlder.map((m) => m.seq)).toEqual([2, 3]);

      // Explicit citations and reply links cannot include interrupted or deleted messages.
      const contextHistory = yield* selectOfficialRoomHistoryForContext({
        roomId: room.roomId,
        beforeSeq: 6,
        excludeMessageId: msg6,
        replyToMessageId: msg2,
        citedMessageIds: [msg2, msg5],
        citedSources: [s2, s5].map(({ sourceId }) => ({ sourceId, revision: Revision.make(1) })),
        recentLimit: 10,
        maxReplyChainDepth: 8,
      });
      expect(
        contextHistory.items.map((item) => [item.message.seq, item.message.messageId]),
      ).toEqual([
        [1, msg1],
        [3, msg3],
      ]);
      expect(contextHistory.items[0]?.reasons).toEqual(["reply_chain", "recent_turn"]);
      expect(contextHistory.items[1]?.reasons).toEqual(["recent_turn"]);

      const serializedContext = JSON.stringify(contextHistory);
      assert.notInclude(serializedContext, "INTERRUPTED_PARTIAL_LEAK_GUARD");
      assert.notInclude(serializedContext, "PUBLISHING_STREAM_LEAK_GUARD");
      assert.notInclude(serializedContext, "DELETED_TOMBSTONE_LEAK_GUARD");

      // Also verify direct ContextAssembler integration with real SourceAuthorization!
      const { assemble } = yield* ContextAssembler.ContextAssembler;
      const assembled = yield* assemble({
        caller: {
          bindingId: bindBeta,
          conversationId,
          botId: BOT_BETA,
          kind: "room_member",
          generation: 1,
          projectId: null,
          threadId: threadBeta,
        },
        personaVersionRefs: persona.personaVersionRefs,
        capabilities: { allowedToolIds: [] },
        budget: {
          totalBudget: 16_000,
          reservedOutputBudget: 1_000,
          maxStableSectionBudget: 4_000,
          maxPersonaDocumentChars: 2_000,
        },
        current: { author: { kind: "user" }, text: "Current turn for Beta" },
        references: contextHistory.references,
      });
      assert(assembled.kind === "prepared");
      assert.include(assembled.dynamicContext, "Root user prompt");
      assert.include(assembled.dynamicContext, "User follow-up replying to interrupted reply");
      assert.notInclude(assembled.dynamicContext, "INTERRUPTED_PARTIAL_LEAK_GUARD");
      assert.notInclude(assembled.dynamicContext, "PUBLISHING_STREAM_LEAK_GUARD");
      assert.notInclude(assembled.dynamicContext, "DELETED_TOMBSTONE_LEAK_GUARD");
      assert.deepEqual(
        assembled.evidence.selectedSources.map((src) => src.sourceId),
        [s1.sourceId, s3.sourceId],
      );

      // Verify explicit citation & bounded char selection on pure selector helper as well.
      const pureRecords: ReadonlyArray<RoomTimelineRecord> = contextHistory.items.map(
        ({ message, source }) => ({ message, source }),
      );
      const citedOnly = selectOfficialRoomHistoryEntries(pureRecords, {
        citedSources: [{ sourceId: s1.sourceId, revision: Revision.make(1) }],
        recentLimit: 0,
      });
      expect(citedOnly.items.map((item) => item.message.messageId)).toEqual([msg1]);

      const charBounded = selectOfficialRoomHistoryEntries(pureRecords, {
        citedMessageIds: [msg1],
        recentLimit: 10,
        maxChars: "Root user prompt".length,
      });
      expect(charBounded.items.map((item) => item.message.messageId)).toEqual([msg1]);

      // Removing a soft-deleted SourceRef tombstone also excludes committed message from LLM context.
      yield* sql`UPDATE exodus_source_refs SET deleted_at = ${timestamp} WHERE source_id = ${s3.sourceId}`;
      const afterTombstone = yield* selectOfficialRoomHistoryForContext({
        roomId: room.roomId,
        beforeSeq: 6,
      });
      expect(afterTombstone.items.map((item) => item.message.messageId)).toEqual([msg1]);

      // Transactional query and publication helpers compose cleanly inside a single SQLite transaction.
      const txReply = yield* sql.withTransaction(
        Effect.gen(function* () {
          const started = yield* beginRoomReplyInTx({
            roomId: room.roomId,
            botId: BOT_BETA,
            bindingId: bindBeta,
            bindingGeneration: POS_ONE,
            nativeThreadId: threadBeta,
            nativeRunId: RunId.make("run-beta-tx"),
            nativeMessageId: null,
            bodyText: "Tx start",
          });
          if (started.kind !== "published") return yield* Effect.die("Expected published reply");
          const updated = yield* updatePublishingRoomReplyInTx({
            roomId: room.roomId,
            messageId: started.message.messageId,
            botId: BOT_BETA,
            bindingId: bindBeta,
            bindingGeneration: POS_ONE,
            bodyText: "Tx streaming",
          });
          if (updated.kind !== "updated") return yield* Effect.die("Expected updated reply");
          const committed = yield* commitRoomReplyInTx({
            roomId: room.roomId,
            messageId: started.message.messageId,
            botId: BOT_BETA,
            bindingId: bindBeta,
            bindingGeneration: POS_ONE,
            bodyText: "Tx final",
          });
          if (committed.kind !== "committed") return yield* Effect.die("Expected committed reply");
          const display = yield* listRoomTimelineMessagesInTx({ roomId: room.roomId });
          const history = yield* selectOfficialRoomHistoryForContextInTx({
            roomId: room.roomId,
            beforeSeq: 8,
          });
          return { committed, display, history };
        }),
      );
      assert.equal(txReply.committed.message.seq, 7);
      assert.equal(txReply.display.at(-1)?.messageId, txReply.committed.message.messageId);
      assert.deepEqual(
        txReply.history.items.map((item) => item.message.seq),
        [1, 6, 7],
      );

      // On-demand per-room history window: latest, backward (beforeSeq), forward (afterSeq),
      // anchored aroundSeq / messageId, and room_not_found.
      const latestWindow = yield* sql.withTransaction(
        readRoomHistoryWindowInTx(sql, { roomId: room.roomId, limit: 2 }),
      );
      expect(latestWindow.messages.map((m) => m.seq)).toEqual([6, 7]);
      expect(latestWindow.hasOlder).toBe(true);
      expect(latestWindow.hasNewer).toBe(false);
      expect(latestWindow.oldestSeq).toBe(6);
      expect(latestWindow.newestSeq).toBe(7);

      const olderWindow = yield* sql.withTransaction(
        readRoomHistoryWindowInTx(sql, {
          roomId: room.roomId,
          beforeSeq: latestWindow.oldestSeq!,
          limit: 2,
        }),
      );
      expect(olderWindow.messages.map((m) => m.seq)).toEqual([3, 4]);
      expect(olderWindow.hasOlder).toBe(true);
      expect(olderWindow.hasNewer).toBe(true);

      const newerWindow = yield* sql.withTransaction(
        readRoomHistoryWindowInTx(sql, {
          roomId: room.roomId,
          afterSeq: olderWindow.newestSeq!,
          limit: 2,
        }),
      );
      expect(newerWindow.messages.map((m) => m.seq)).toEqual([6, 7]);
      expect(newerWindow.hasNewer).toBe(false);

      const aroundSeqWindow = yield* sql.withTransaction(
        readRoomHistoryWindowInTx(sql, {
          roomId: room.roomId,
          aroundSeq: 4,
          beforeCount: 1,
          afterCount: 1,
        }),
      );
      expect(aroundSeqWindow.messages.map((m) => m.seq)).toEqual([3, 4, 6]);
      expect(aroundSeqWindow.hasOlder).toBe(true);
      expect(aroundSeqWindow.hasNewer).toBe(true);

      const aroundMsgWindow = yield* sql.withTransaction(
        readRoomHistoryWindowInTx(sql, {
          roomId: room.roomId,
          messageId: msg1,
          beforeCount: 1,
          afterCount: 1,
        }),
      );
      expect(aroundMsgWindow.messages.map((m) => m.messageId)).toEqual([msg1, msg2]);
      expect(aroundMsgWindow.hasOlder).toBe(false);
      expect(aroundMsgWindow.hasNewer).toBe(true);

      const missingRoom = yield* sql
        .withTransaction(readRoomHistoryWindowInTx(sql, { roomId: RoomId.make("room-missing") }))
        .pipe(Effect.flip);
      expect(missingRoom).toEqual({ _tag: "room_not_found", roomId: "room-missing" });
    }).pipe(Effect.provide(testLayer)),
);
