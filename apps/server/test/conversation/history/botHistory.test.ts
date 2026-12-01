import { describe, expect, it } from "@effect/vitest";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  BindingId,
  BotId,
  ConversationId,
  IsoDateTime,
  PositiveInt,
  ProjectId,
  RoomId,
  SourceId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { parseHistoryLinkHref } from "@exodus/shared/historyLinks";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotHistoryService from "../../../src/conversation/history/BotHistoryService.ts";
import { layer as authLayer } from "../../access/session/Authorization.testkit.ts";
import { traceSqlRouting } from "../../testkit/sqlite/SqliteRouting.ts";

const historyLayer = BotHistoryService.layer.pipe(Layer.provideMerge(authLayer));

const BASE = DateTime.makeUnsafe("2026-11-20T10:00:00.000Z");
const isoAt = (minutes: number) =>
  IsoDateTime.make(DateTime.formatIso(DateTime.add(BASE, { minutes })));

const BOT_A = BotId.make("bot-hist-a");
const BOT_B = BotId.make("bot-hist-b");
const CONV_A_MAIN = ConversationId.make("conv-hist-a-main");
const CONV_A_FORK = ConversationId.make("conv-hist-a-fork");
const CONV_B_MAIN = ConversationId.make("conv-hist-b-main");
const CONV_ROOM_ACTIVE = ConversationId.make("conv-hist-room-active");
const CONV_ROOM_REMOVED = ConversationId.make("conv-hist-room-removed");
const ROOM_ACTIVE = RoomId.make("room-hist-active");
const ROOM_REMOVED = RoomId.make("room-hist-removed");

const BIND_A_SEG1 = BindingId.make("bind-hist-a-seg1");
const BIND_A_SEG2 = BindingId.make("bind-hist-a-seg2");
const BIND_A_FORK = BindingId.make("bind-hist-a-fork");
const BIND_A_ROOM = BindingId.make("bind-hist-a-room");
const BIND_A_WORKER = BindingId.make("bind-hist-a-worker");
const BIND_B_MAIN = BindingId.make("bind-hist-b-main");

const THREAD_A_SEG1 = ThreadId.make("thread-hist-a-seg1");
const THREAD_A_SEG2 = ThreadId.make("thread-hist-a-seg2");
const THREAD_A_FORK = ThreadId.make("thread-hist-a-fork");
const THREAD_A_ROOM = ThreadId.make("thread-hist-a-room");
const THREAD_A_WORKER = ThreadId.make("thread-hist-a-worker");
const THREAD_B_MAIN = ThreadId.make("thread-hist-b-main");

const PROJ_ALPHA = ProjectId.make("proj-hist-alpha");

const callerAMain: ExecutionCallerContext = {
  bindingId: BIND_A_SEG2,
  conversationId: CONV_A_MAIN,
  botId: BOT_A,
  kind: "bot_main",
  generation: 2,
  projectId: PROJ_ALPHA,
  threadId: THREAD_A_SEG2,
};

const callerAFork: ExecutionCallerContext = {
  bindingId: BIND_A_FORK,
  conversationId: CONV_A_FORK,
  botId: BOT_A,
  kind: "bot_fork",
  generation: 1,
  projectId: null,
  threadId: THREAD_A_FORK,
};

const callerARoom: ExecutionCallerContext = {
  bindingId: BIND_A_ROOM,
  conversationId: CONV_ROOM_ACTIVE,
  botId: BOT_A,
  kind: "room_member",
  generation: 1,
  projectId: null,
  threadId: THREAD_A_ROOM,
};

const callerAWorker: ExecutionCallerContext = {
  bindingId: BIND_A_WORKER,
  conversationId: CONV_A_MAIN,
  botId: BOT_A,
  kind: "ephemeral_worker",
  generation: 1,
  projectId: PROJ_ALPHA,
  threadId: THREAD_A_WORKER,
};

const callerBMain: ExecutionCallerContext = {
  bindingId: BIND_B_MAIN,
  conversationId: CONV_B_MAIN,
  botId: BOT_B,
  kind: "bot_main",
  generation: 1,
  projectId: null,
  threadId: THREAD_B_MAIN,
};

const seedTurn = Effect.fn("BotHistoryTest.seedTurn")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly threadId: ThreadId;
    readonly runId: string;
    readonly turnItemId: string;
    readonly messageId: string;
    readonly ordinal: number;
    readonly text: string;
    readonly minuteOffset: number;
    readonly role: "user" | "assistant";
    readonly sourceOwnerBotId?: BotId;
    readonly sourceId?: SourceId;
  },
) {
  const ts = isoAt(input.minuteOffset);
  const itemType = input.role === "assistant" ? "assistant_message" : "user_message";
  const payload = JSON.stringify(
    itemType === "assistant_message"
      ? {
          id: input.turnItemId,
          threadId: input.threadId,
          runId: input.runId,
          nodeId: null,
          providerThreadId: "pi-thr",
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          type: "assistant_message",
          status: "completed",
          title: null,
          ordinal: input.ordinal,
          startedAt: ts,
          completedAt: ts,
          updatedAt: ts,
          messageId: input.messageId,
          text: input.text,
          streaming: false,
        }
      : {
          id: input.turnItemId,
          threadId: input.threadId,
          runId: input.runId,
          nodeId: null,
          providerThreadId: "pi-thr",
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          type: "user_message",
          createdBy: "user",
          creationSource: "web",
          inputIntent: "turn_start",
          status: "completed",
          title: null,
          ordinal: input.ordinal,
          startedAt: ts,
          completedAt: ts,
          updatedAt: ts,
          messageId: input.messageId,
          text: input.text,
          attachments: [],
        },
  );
  yield* sql`
    INSERT OR IGNORE INTO orchestration_v2_projection_runs (
      run_id, thread_id, ordinal, provider, provider_thread_id, status,
      requested_at, completed_at, payload_json, provider_instance_id
    ) VALUES (
      ${input.runId}, ${input.threadId}, ${input.ordinal}, 'pi', 'pi-thr',
      'completed', ${ts}, ${ts}, '{}', 'pi-default'
    )
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_turn_items (
      turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
      parent_item_id, ordinal, type, status, updated_at, payload_json, inline_work_output
    ) VALUES (
      ${input.turnItemId}, ${input.threadId}, ${input.runId}, NULL, 'pi-thr', NULL,
      NULL, ${input.ordinal}, ${itemType}, 'completed', ${ts}, ${payload}, 0
    )
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_messages (
      message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (
      ${input.messageId}, ${input.threadId}, ${input.runId}, ${input.role}, 0, ${ts}, ${ts},
      ${JSON.stringify({ id: input.messageId, role: input.role, text: input.text })}
    )
  `;
  if (input.sourceId !== undefined && input.sourceOwnerBotId !== undefined) {
    yield* sql`
      INSERT INTO exodus_source_refs (
        source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
        author_kind, author_bot_id, revision, digest, publication_status, created_at
      ) VALUES (
        ${input.sourceId}, 'bot_private', ${input.sourceOwnerBotId}, 'thread_message',
        ${input.threadId}, ${input.messageId}, ${input.role === "user" ? "user" : "bot"},
        ${input.role === "user" ? null : input.sourceOwnerBotId}, 1, 'digest', 'committed', ${ts}
      )
    `;
  }
});

const seedRoomMessage = Effect.fn("BotHistoryTest.seedRoomMessage")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly roomId: RoomId;
    readonly messageId: string;
    readonly seq: number;
    readonly authorKind: "user" | "bot" | "system";
    readonly authorBotId: BotId | null;
    readonly sourceId: SourceId;
    readonly publicationStatus: "committed" | "publishing" | "interrupted" | "deleted";
    readonly bodyText: string;
    readonly minuteOffset: number;
  },
) {
  const ts = isoAt(input.minuteOffset);
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at
    ) VALUES (
      ${input.sourceId}, 'room', ${input.roomId}, 'room_message', ${input.roomId}, ${input.messageId},
      ${input.authorKind}, ${input.authorBotId}, 1, 'digest',
      ${input.publicationStatus === "committed" ? "committed" : "interrupted"}, ${ts}
    )
  `;
  yield* sql`
    INSERT INTO exodus_room_messages (
      message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
      publication_status, reply_to_message_id, mentions_json, body_text, created_at, updated_at
    ) VALUES (
      ${input.messageId}, ${input.roomId}, ${input.seq}, ${input.authorKind}, ${input.authorBotId},
      ${input.sourceId}, 1, ${input.publicationStatus}, NULL, '[]', ${input.bodyText}, ${ts}, ${ts}
    )
  `;
});

const seedHistoryWorld = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at) VALUES
      (${BOT_A}, 'Atlas', 'forest', 'active', 1, 1, ${isoAt(0)}, ${isoAt(0)}),
      (${BOT_B}, 'Boreal', 'blue', 'active', 0, 1, ${isoAt(0)}, ${isoAt(0)})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (conversation_id, kind, bot_id, room_id, version, created_at, updated_at) VALUES
      (${CONV_A_MAIN}, 'main', ${BOT_A}, NULL, 1, ${isoAt(0)}, ${isoAt(0)}),
      (${CONV_A_FORK}, 'fork', ${BOT_A}, NULL, 1, ${isoAt(5)}, ${isoAt(5)}),
      (${CONV_B_MAIN}, 'main', ${BOT_B}, NULL, 1, ${isoAt(0)}, ${isoAt(0)}),
      (${CONV_ROOM_ACTIVE}, 'room', NULL, ${ROOM_ACTIVE}, 1, ${isoAt(1)}, ${isoAt(1)}),
      (${CONV_ROOM_REMOVED}, 'room', NULL, ${ROOM_REMOVED}, 1, ${isoAt(1)}, ${isoAt(1)})
  `;

  // Segment 1 of Bot A Main is invalidated after switching to Segment 2 (project-bound).
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, invalidation_reason, version, created_at, updated_at
    ) VALUES
      (${BIND_A_SEG1}, ${CONV_A_MAIN}, ${BOT_A}, 'bot_main', 1, NULL, '/scratch', ${THREAD_A_SEG1}, 'invalidated', 'project_switched', 2, ${isoAt(0)}, ${isoAt(10)}),
      (${BIND_A_SEG2}, ${CONV_A_MAIN}, ${BOT_A}, 'bot_main', 2, ${PROJ_ALPHA}, '/alpha', ${THREAD_A_SEG2}, 'valid', NULL, 1, ${isoAt(10)}, ${isoAt(10)}),
      (${BIND_A_FORK}, ${CONV_A_FORK}, ${BOT_A}, 'bot_fork', 1, NULL, '/scratch', ${THREAD_A_FORK}, 'valid', NULL, 1, ${isoAt(5)}, ${isoAt(5)}),
      (${BIND_A_ROOM}, ${CONV_ROOM_ACTIVE}, ${BOT_A}, 'room_member', 1, NULL, '/room', ${THREAD_A_ROOM}, 'valid', NULL, 1, ${isoAt(1)}, ${isoAt(1)}),
      (${BIND_A_WORKER}, ${CONV_A_MAIN}, ${BOT_A}, 'ephemeral_worker', 1, ${PROJ_ALPHA}, '/alpha', ${THREAD_A_WORKER}, 'valid', NULL, 1, ${isoAt(12)}, ${isoAt(12)}),
      (${BIND_B_MAIN}, ${CONV_B_MAIN}, ${BOT_B}, 'bot_main', 1, NULL, '/scratch-b', ${THREAD_B_MAIN}, 'valid', NULL, 1, ${isoAt(0)}, ${isoAt(0)})
  `;

  yield* sql`
    INSERT INTO exodus_forks (
      fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
      origin_cut_run_id, origin_turn_item_id, origin_display_order, mode, project_id, binding_id,
      title, status, failure_reason, version, created_at, updated_at
    ) VALUES (
      ${CONV_A_FORK}, ${BOT_A}, ${CONV_A_MAIN}, ${BIND_A_SEG1}, ${THREAD_A_SEG1},
      NULL, NULL, NULL, 'summary_continuation', NULL, ${BIND_A_FORK},
      'Protocol Exploration Fork', 'active', NULL, 1, ${isoAt(5)}, ${isoAt(5)}
    )
  `;

  yield* sql`
    INSERT INTO exodus_rooms (room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at) VALUES
      (${ROOM_ACTIVE}, ${CONV_ROOM_ACTIVE}, 'Architecture Lounge', ${BOT_A}, NULL, 10, 1, ${isoAt(1)}, ${isoAt(1)}),
      (${ROOM_REMOVED}, ${CONV_ROOM_REMOVED}, 'Archived Syndicate', ${BOT_B}, NULL, 5, 1, ${isoAt(1)}, ${isoAt(1)})
  `;
  yield* sql`
    INSERT INTO exodus_room_members (room_id, bot_id, status, revision, joined_at, removed_at, updated_at) VALUES
      (${ROOM_ACTIVE}, ${BOT_A}, 'active', 1, ${isoAt(1)}, NULL, ${isoAt(1)}),
      (${ROOM_ACTIVE}, ${BOT_B}, 'active', 1, ${isoAt(1)}, NULL, ${isoAt(1)}),
      (${ROOM_REMOVED}, ${BOT_B}, 'active', 1, ${isoAt(1)}, NULL, ${isoAt(1)}),
      (${ROOM_REMOVED}, ${BOT_A}, 'removed', 2, ${isoAt(1)}, ${isoAt(4)}, ${isoAt(4)})
  `;

  // Bot A Main Segment 1 (invalidated historical segment)
  const seg1Source = SourceId.make("main-message:msg-a-seg1-0");
  yield* seedTurn(sql, {
    threadId: THREAD_A_SEG1,
    runId: "run-a-s1-0",
    turnItemId: "item-a-s1-0",
    messageId: "msg-a-seg1-0",
    ordinal: 1,
    text: "Let us pick the cobalt lantern protocol for early history.",
    minuteOffset: 1,
    role: "user",
    sourceOwnerBotId: BOT_A,
    sourceId: seg1Source,
  });
  yield* seedTurn(sql, {
    threadId: THREAD_A_SEG1,
    runId: "run-a-s1-1",
    turnItemId: "item-a-s1-1",
    messageId: "msg-a-seg1-1",
    ordinal: 2,
    text: "Noted: cobalt lantern protocol captured in Segment 1.",
    minuteOffset: 2,
    role: "assistant",
  });

  // Bot A Main Segment 2 (active project-bound segment)
  yield* seedTurn(sql, {
    threadId: THREAD_A_SEG2,
    runId: "run-a-s2-0",
    turnItemId: "item-a-s2-0",
    messageId: "msg-a-seg2-0",
    ordinal: 1,
    text: "Now inside Project Alpha, verify the cobalt lantern protocol.",
    minuteOffset: 11,
    role: "user",
    sourceOwnerBotId: BOT_A,
    sourceId: SourceId.make("main-message:msg-a-seg2-0"),
  });
  yield* seedTurn(sql, {
    threadId: THREAD_A_SEG2,
    runId: "run-a-s2-1",
    turnItemId: "item-a-s2-1",
    messageId: "msg-a-seg2-1",
    ordinal: 2,
    text: "Checking Segment 1 and Room decisions now.",
    minuteOffset: 12,
    role: "assistant",
  });

  // Bot A Fork
  yield* seedTurn(sql, {
    threadId: THREAD_A_FORK,
    runId: "run-a-fork-0",
    turnItemId: "item-a-fork-0",
    messageId: "msg-a-fork-0",
    ordinal: 1,
    text: "Fork hypothesis comparing cobalt lantern against amber beacon.",
    minuteOffset: 6,
    role: "user",
    sourceOwnerBotId: BOT_A,
    sourceId: SourceId.make("main-message:msg-a-fork-0"),
  });

  // Active Room messages (2 committed + 1 publishing draft that must NEVER appear)
  const roomCommittedSource = SourceId.make("room-msg:rmsg-active-1");
  yield* seedRoomMessage(sql, {
    roomId: ROOM_ACTIVE,
    messageId: "rmsg-active-1",
    seq: 1,
    authorKind: "user",
    authorBotId: null,
    sourceId: roomCommittedSource,
    publicationStatus: "committed",
    bodyText: "Room decision: use cobalt lantern with strict read-only queries.",
    minuteOffset: 3,
  });
  yield* seedRoomMessage(sql, {
    roomId: ROOM_ACTIVE,
    messageId: "rmsg-active-2",
    seq: 2,
    authorKind: "bot",
    authorBotId: BOT_B,
    sourceId: SourceId.make("room-msg:rmsg-active-2"),
    publicationStatus: "committed",
    bodyText: "Boreal confirms the room checklist.",
    minuteOffset: 4,
  });
  yield* seedRoomMessage(sql, {
    roomId: ROOM_ACTIVE,
    messageId: "rmsg-active-draft",
    seq: 3,
    authorKind: "bot",
    authorBotId: BOT_B,
    sourceId: SourceId.make("room-msg:rmsg-active-draft"),
    publicationStatus: "publishing",
    bodyText: "Unpublished cobalt lantern scratchpad draft.",
    minuteOffset: 5,
  });

  // Removed Room message (Bot A was removed -> must NEVER appear for Bot A)
  const removedRoomSource = SourceId.make("room-msg:rmsg-removed-1");
  yield* seedRoomMessage(sql, {
    roomId: ROOM_REMOVED,
    messageId: "rmsg-removed-1",
    seq: 1,
    authorKind: "user",
    authorBotId: null,
    sourceId: removedRoomSource,
    publicationStatus: "committed",
    bodyText: "Secret cobalt lantern note inside removed room.",
    minuteOffset: 3,
  });

  // Bot B private Main message (must NEVER appear for Bot A)
  const botBSource = SourceId.make("main-message:msg-b-0");
  yield* seedTurn(sql, {
    threadId: THREAD_B_MAIN,
    runId: "run-b-0",
    turnItemId: "item-b-0",
    messageId: "msg-b-0",
    ordinal: 1,
    text: "Bot B private cobalt lantern diary.",
    minuteOffset: 7,
    role: "user",
    sourceOwnerBotId: BOT_B,
    sourceId: botBSource,
  });

  // Worker turn item attached to Bot A's conversation must never appear in Main history
  yield* seedTurn(sql, {
    threadId: THREAD_A_WORKER,
    runId: "run-a-worker-0",
    turnItemId: "item-a-worker-0",
    messageId: "msg-a-worker-0",
    ordinal: 1,
    text: "Worker private cobalt lantern output.",
    minuteOffset: 13,
    role: "assistant",
  });

  return { sql, seg1Source, roomCommittedSource, removedRoomSource, botBSource };
});

describe("BotHistoryService", () => {
  it.effect(
    "searches across switched Segments, Forks, and active Rooms while enforcing strict read-only zero side effects",
    () =>
      Effect.gen(function* () {
        const fixture = yield* seedHistoryWorld;
        const history = yield* BotHistoryService.BotHistoryService;
        const { queries, trace } = traceSqlRouting();

        const beforeCursors =
          yield* fixture.sql`SELECT COUNT(*) AS count FROM exodus_conversation_read_cursors`;
        const beforeWork = yield* fixture.sql`SELECT COUNT(*) AS count FROM exodus_work_items`;
        const beforeOutbox =
          yield* fixture.sql`SELECT COUNT(*) AS count FROM orchestration_v2_effect_outbox`;
        const beforeDeps =
          yield* fixture.sql`SELECT COUNT(*) AS count FROM exodus_binding_source_dependencies`;

        // 1. Search across all authorized scopes for Bot A Main
        const allSearch = yield* history
          .search(
            { kind: "caller", caller: callerAMain },
            { query: "cobalt lantern", order: "chronological", limit: 10 },
          )
          .pipe(trace);

        expect(allSearch.totalHits).toBe(5);
        expect(allSearch.hits.map((hit) => hit.messageId)).toEqual([
          "msg-a-seg1-0",
          "msg-a-seg1-1",
          "rmsg-active-1",
          "msg-a-fork-0",
          "msg-a-seg2-0",
        ]);
        // Never leaks Bot B private, removed Room, unpublished Room draft, or worker item
        expect(allSearch.hits.some((hit) => hit.conversationId === CONV_B_MAIN)).toBe(false);
        expect(allSearch.hits.some((hit) => hit.conversationId === CONV_ROOM_REMOVED)).toBe(false);
        expect(allSearch.hits.some((hit) => hit.messageId === "rmsg-active-draft")).toBe(false);
        expect(allSearch.hits.some((hit) => hit.messageId === "msg-a-worker-0")).toBe(false);

        // Verify canonical Bot-centric shape (zero threadId) and parseable exodus://history links
        const firstHit = allSearch.hits[0]!;
        expect("threadId" in firstHit).toBe(false);
        expect(firstHit.bindingId).toBe(BIND_A_SEG1);
        expect(firstHit.sourceRef).toEqual({ sourceId: fixture.seg1Source, revision: 1 });
        expect(parseHistoryLinkHref(firstHit.link)).toMatchObject({
          conversationId: CONV_A_MAIN,
          bindingId: BIND_A_SEG1,
          turnItemId: TurnItemId.make("item-a-s1-0"),
          sourceId: fixture.seg1Source,
        });

        const roomHit = allSearch.hits.find((hit) => hit.conversationId === CONV_ROOM_ACTIVE)!;
        expect(roomHit.bindingId).toBeNull();
        expect(roomHit.roomSeq).toBe(1);
        expect(roomHit.sourceRef).toEqual({ sourceId: fixture.roomCommittedSource, revision: 1 });
        expect(parseHistoryLinkHref(roomHit.link)).toMatchObject({
          conversationId: CONV_ROOM_ACTIVE,
          roomSeq: PositiveInt.make(1),
          messageId: "rmsg-active-1",
        });

        // 2. Scope filters (forks, rooms, time range, bindingId, pagination)
        const forkOnly = yield* history
          .search({ kind: "caller", caller: callerAMain }, { query: "cobalt", scope: "forks" })
          .pipe(trace);
        expect(forkOnly.hits.map((h) => h.conversationId)).toEqual([CONV_A_FORK]);

        const seg1Only = yield* history
          .search(
            { kind: "caller", caller: callerAMain },
            {
              query: "cobalt",
              conversationId: CONV_A_MAIN,
              bindingId: BIND_A_SEG1,
              from: isoAt(0),
              to: isoAt(5),
              order: "chronological",
              limit: 1,
            },
          )
          .pipe(trace);
        expect(seg1Only.totalHits).toBe(2);
        expect(seg1Only.hasMore).toBe(true);
        expect(seg1Only.hits.map((h) => h.messageId)).toEqual(["msg-a-seg1-0"]);

        const seg1Page2 = yield* history
          .search(
            { kind: "caller", caller: callerAMain },
            {
              query: "cobalt",
              conversationId: CONV_A_MAIN,
              bindingId: BIND_A_SEG1,
              from: isoAt(0),
              to: isoAt(5),
              order: "chronological",
              cursor: seg1Only.nextCursor,
              limit: 5,
            },
          )
          .pipe(trace);
        expect(seg1Page2.hasMore).toBe(false);
        expect(seg1Page2.hits.map((h) => h.messageId)).toEqual(["msg-a-seg1-1"]);

        // 3. Read pagination across switched Segments (Segment 2 -> Segment 1)
        const latestPage = yield* history
          .read(
            { kind: "caller", caller: callerAMain },
            { conversationId: CONV_A_MAIN, direction: "older", limit: 2 },
          )
          .pipe(trace);
        expect(latestPage.entries.map((e) => e.messageId)).toEqual([
          "msg-a-seg2-0",
          "msg-a-seg2-1",
        ]);
        expect(latestPage.hasOlder).toBe(true);
        expect(latestPage.hasNewer).toBe(false);

        const olderPage = yield* history
          .read(
            { kind: "caller", caller: callerAMain },
            {
              conversationId: CONV_A_MAIN,
              direction: "older",
              cursor: latestPage.olderCursor,
              limit: 2,
            },
          )
          .pipe(trace);
        expect(olderPage.entries.map((e) => e.messageId)).toEqual(["msg-a-seg1-0", "msg-a-seg1-1"]);
        expect(olderPage.hasOlder).toBe(false);
        expect(olderPage.hasNewer).toBe(true);

        // 4. Context expansion via SourceReader (sourceId) for Main Segment 1 and active Room
        const seg1Context = yield* history
          .context(
            { kind: "caller", caller: callerAMain },
            { sourceId: fixture.seg1Source, beforeCount: 1, afterCount: 2 },
          )
          .pipe(trace);
        expect(seg1Context.target.messageId).toBe("msg-a-seg1-0");
        expect(seg1Context.targetIndex).toBe(0);
        expect(seg1Context.entries.map((e) => e.messageId)).toEqual([
          "msg-a-seg1-0",
          "msg-a-seg1-1",
          "msg-a-seg2-0",
        ]);
        expect(seg1Context.hasOlder).toBe(false);
        expect(seg1Context.hasNewer).toBe(true);

        const roomContextBySource = yield* history
          .context(
            { kind: "caller", caller: callerAMain },
            { sourceId: fixture.roomCommittedSource, beforeCount: 1, afterCount: 1 },
          )
          .pipe(trace);
        expect(roomContextBySource.conversationKind).toBe("room");
        expect(roomContextBySource.entries.map((e) => e.roomSeq)).toEqual([1, 2]);

        // 5. Fork caller can also inspect Bot A's Main, Forks, and active Rooms
        const forkSearch = yield* history
          .search({ kind: "caller", caller: callerAFork }, { query: "cobalt", scope: "main" })
          .pipe(trace);
        expect(forkSearch.totalHits).toBe(3);

        // 6. Verify 100% read-only SQLite routing and zero side-effect mutations
        expect(queries.length).toBeGreaterThan(0);
        for (const q of queries) {
          const upper = q.query.trim().toUpperCase();
          expect(/\b(INSERT|UPDATE|DELETE)\b/.test(upper)).toBe(false);
        }
        expect(
          yield* fixture.sql`SELECT COUNT(*) AS count FROM exodus_conversation_read_cursors`,
        ).toEqual(beforeCursors);
        expect(yield* fixture.sql`SELECT COUNT(*) AS count FROM exodus_work_items`).toEqual(
          beforeWork,
        );
        expect(
          yield* fixture.sql`SELECT COUNT(*) AS count FROM orchestration_v2_effect_outbox`,
        ).toEqual(beforeOutbox);
        expect(
          yield* fixture.sql`SELECT COUNT(*) AS count FROM exodus_binding_source_dependencies`,
        ).toEqual(beforeDeps);
      }).pipe(Effect.provide(Layer.fresh(historyLayer))),
  );

  it.effect(
    "enforces cross-Bot isolation, room_member privacy boundary, Worker denial, and archived/invalidated denial",
    () =>
      Effect.gen(function* () {
        const fixture = yield* seedHistoryWorld;
        const history = yield* BotHistoryService.BotHistoryService;

        // 1. Cross-Bot denial: Bot A cannot access Bot B's Main or Bot B's sourceId or removed Room
        expect(
          yield* Effect.flip(
            history.read({ kind: "caller", caller: callerAMain }, { conversationId: CONV_B_MAIN }),
          ),
        ).toMatchObject({ _tag: "capability_denied" });
        expect(
          yield* Effect.flip(
            history.context(
              { kind: "caller", caller: callerAMain },
              { sourceId: fixture.botBSource },
            ),
          ),
        ).toMatchObject({ _tag: "capability_denied" });
        expect(
          yield* Effect.flip(
            history.read(
              { kind: "caller", caller: callerAMain },
              { conversationId: CONV_ROOM_REMOVED },
            ),
          ),
        ).toMatchObject({ _tag: "capability_denied" });
        expect(
          yield* Effect.flip(
            history.context(
              { kind: "caller", caller: callerAMain },
              { sourceId: fixture.removedRoomSource },
            ),
          ),
        ).toMatchObject({ _tag: "capability_denied" });

        // Bot B sees its own Main + both active Rooms, never Bot A's Main
        const botBSearch = yield* history.search(
          { kind: "caller", caller: callerBMain },
          { query: "cobalt" },
        );
        expect(botBSearch.hits.some((hit) => hit.conversationId === CONV_A_MAIN)).toBe(false);
        expect(botBSearch.hits.some((hit) => hit.conversationId === CONV_B_MAIN)).toBe(true);
        expect(botBSearch.hits.some((hit) => hit.conversationId === CONV_ROOM_REMOVED)).toBe(true);

        // 2. room_member privacy boundary: sees ONLY its own Room, NEVER bot_private Main/Forks
        const roomMemberSearch = yield* history.search(
          { kind: "caller", caller: callerARoom },
          { query: "cobalt", scope: "all" },
        );
        expect(roomMemberSearch.hits.map((h) => h.conversationId)).toEqual([CONV_ROOM_ACTIVE]);
        expect(
          yield* Effect.flip(
            history.read({ kind: "caller", caller: callerARoom }, { conversationId: CONV_A_MAIN }),
          ),
        ).toMatchObject({ _tag: "capability_denied" });
        expect(
          yield* Effect.flip(
            history.context(
              { kind: "caller", caller: callerARoom },
              { sourceId: fixture.seg1Source },
            ),
          ),
        ).toMatchObject({ _tag: "capability_denied" });
        // room_member CAN expand context via SourceReader on its own active Room source
        const roomMemberCtx = yield* history.context(
          { kind: "caller", caller: callerARoom },
          { sourceId: fixture.roomCommittedSource, beforeCount: 0, afterCount: 1 },
        );
        expect(roomMemberCtx.entries.map((e) => e.roomSeq)).toEqual([1, 2]);

        // 3. ephemeral_worker is STRICTLY DENIED on all three operations
        expect(
          yield* Effect.flip(
            history.search({ kind: "caller", caller: callerAWorker }, { query: "cobalt" }),
          ),
        ).toMatchObject({ _tag: "capability_denied" });
        expect(
          yield* Effect.flip(
            history.read(
              { kind: "caller", caller: callerAWorker },
              { conversationId: CONV_A_MAIN },
            ),
          ),
        ).toMatchObject({ _tag: "capability_denied" });
        expect(
          yield* Effect.flip(
            history.context(
              { kind: "caller", caller: callerAWorker },
              { sourceId: fixture.seg1Source },
            ),
          ),
        ).toMatchObject({ _tag: "capability_denied" });

        // 4. Invalid time range rejected with invalid_request
        expect(
          yield* Effect.flip(
            history.search(
              { kind: "caller", caller: callerAMain },
              { query: "cobalt", from: isoAt(20), to: isoAt(10) },
            ),
          ),
        ).toMatchObject({ _tag: "invalid_request" });

        // 5. Archived Bot is denied immediately
        yield* fixture.sql`
          UPDATE exodus_bots SET lifecycle = 'archived', is_main = 0 WHERE bot_id = ${BOT_A}
        `;
        expect(
          yield* Effect.flip(
            history.search({ kind: "caller", caller: callerAMain }, { query: "cobalt" }),
          ),
        ).toMatchObject({ _tag: "capability_denied" });
      }).pipe(Effect.provide(Layer.fresh(historyLayer))),
  );
});
