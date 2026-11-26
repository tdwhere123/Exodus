import { expect, it } from "@effect/vitest";
import { ThreadId } from "@exodus/contracts";
import { BindingId } from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  botId,
  caller,
  insertBinding,
  insertSource,
  layer as authorizationLayer,
  mainCaller,
  otherBotId,
  otherCaller,
  privateSourceId,
  projectA,
  roomCaller,
  roomId,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
  sourceId,
  threadId,
} from "../authorization/Authorization.testkit.ts";
import * as MilestoneDeepLink from "./milestoneDeepLink.ts";

const now = "2026-11-20T00:00:00.000Z";
const testLayer = MilestoneDeepLink.layer.pipe(Layer.provideMerge(authorizationLayer));
const otherRoomBindingId = BindingId.make("binding:room-other");
const otherRoomThreadId = ThreadId.make("thread:room-other");
const otherRoomCaller = caller({
  bindingId: otherRoomBindingId,
  conversationId: roomCaller.conversationId,
  botId: otherBotId,
  kind: "room_member",
  projectId: projectA,
  threadId: otherRoomThreadId,
});

const grant = Effect.fn("DeepLinkFixture.grant")(function* (id = botId) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bot_project_grants (
      bot_id, project_id, status, revision, created_at, updated_at
    ) VALUES (${id}, ${projectA}, 'active', 1, ${now}, ${now})
  `;
});

const seedRoom = Effect.fn("DeepLinkFixture.seedRoom")(function* () {
  yield* seedMainBot();
  yield* seedOtherBot();
  yield* seedRoomMember();
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_rooms (
      room_id, conversation_id, name, coordinator_bot_id, project_id,
      next_seq, revision, created_at, updated_at
    ) VALUES (
      ${roomId}, ${roomCaller.conversationId}, 'Auth Room', ${botId}, ${projectA},
      1, 1, ${now}, ${now}
    )
  `;
  yield* sql`
    INSERT INTO exodus_room_members (
      room_id, bot_id, status, revision, joined_at, removed_at, updated_at
    ) VALUES
      (${roomId}, ${botId}, 'active', 1, ${now}, NULL, ${now}),
      (${roomId}, ${otherBotId}, 'active', 1, ${now}, NULL, ${now})
  `;
  yield* insertBinding({
    bindingId: otherRoomBindingId,
    conversationId: roomCaller.conversationId,
    botId: otherBotId,
    kind: "room_member",
    projectId: projectA,
    threadId: otherRoomThreadId,
  });
  yield* grant();
  yield* grant(otherBotId);
});

const dispatchCounts = Effect.fn("DeepLinkFixture.dispatchCounts")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly runs: number;
    readonly outbox: number;
    readonly receipts: number;
  }>`
    SELECT
      (SELECT COUNT(*) FROM orchestration_v2_projection_runs) AS runs,
      (SELECT COUNT(*) FROM orchestration_v2_effect_outbox) AS outbox,
      (SELECT COUNT(*) FROM exodus_command_receipts) AS receipts
  `;
  return {
    runs: Number(row?.runs ?? 0),
    outbox: Number(row?.outbox ?? 0),
    receipts: Number(row?.receipts ?? 0),
  };
});

const open = (target: MilestoneDeepLink.DeepLinkTarget, identity: typeof mainCaller) =>
  Effect.gen(function* () {
    const deepLink = yield* MilestoneDeepLink.MilestoneDeepLink;
    return yield* deepLink.open(target, identity);
  });

it.effect("allows a live caller to open its thread and conversation without dispatch", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grant();
    yield* insertSource({
      sourceId,
      ownerKind: "bot_private",
      ownerId: botId,
      nativeKind: "thread_message",
      scopeId: threadId,
      nativeId: "msg-main",
    });
    const before = yield* dispatchCounts();
    const thread = yield* open({ kind: "thread", threadId }, mainCaller);
    const conversation = yield* open(
      { kind: "conversation", conversationId: mainCaller.conversationId },
      mainCaller,
    );
    const source = yield* open({ kind: "source", sourceId }, mainCaller);
    expect(thread).toEqual({
      status: "allowed",
      route: {
        conversationId: mainCaller.conversationId,
        threadId,
        botId,
        bindingId: mainCaller.bindingId,
        projectId: projectA,
      },
    });
    expect(conversation.status).toBe("allowed");
    if (conversation.status === "allowed") {
      expect(conversation.route.conversationId).toBe(mainCaller.conversationId);
      expect(conversation.route.threadId).toBe(threadId);
    }
    expect(source).toMatchObject({
      status: "allowed",
      route: { sourceId, projectId: projectA },
    });
    expect(yield* dispatchCounts()).toEqual(before);
    expect(before).toEqual({ runs: 0, outbox: 0, receipts: 0 });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("denies a removed Room member while the coordinator can still open", () =>
  Effect.gen(function* () {
    yield* seedRoom();
    const sql = yield* SqlClient.SqlClient;
    const allowed = yield* open({ kind: "room", roomId }, otherRoomCaller);
    expect(allowed.status).toBe("allowed");
    yield* sql`
      UPDATE exodus_room_members
      SET status = 'removed', removed_at = ${now}, revision = 2, updated_at = ${now}
      WHERE room_id = ${roomId} AND bot_id = ${otherBotId}
    `;
    expect(yield* open({ kind: "room", roomId }, otherRoomCaller)).toEqual({
      status: "denied",
      reason: "room_membership_denied",
    });
    expect(yield* open({ kind: "room", roomId }, roomCaller)).toMatchObject({
      status: "allowed",
      route: { roomId, conversationId: roomCaller.conversationId },
    });
    expect(yield* dispatchCounts()).toEqual({ runs: 0, outbox: 0, receipts: 0 });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("denies a revoked project grant on open", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grant();
    expect((yield* open({ kind: "thread", threadId }, mainCaller)).status).toBe("allowed");
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE exodus_bot_project_grants
      SET status = 'revoked', revision = 2, updated_at = ${now}
      WHERE bot_id = ${botId} AND project_id = ${projectA}
    `;
    expect(yield* open({ kind: "thread", threadId }, mainCaller)).toEqual({
      status: "denied",
      reason: "project_grant_revoked",
    });
    expect(
      yield* open({ kind: "conversation", conversationId: mainCaller.conversationId }, mainCaller),
    ).toEqual({
      status: "denied",
      reason: "project_grant_revoked",
    });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("denies a deleted Bot on open", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grant();
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE exodus_bots
      SET is_main = 0, lifecycle = 'deleted', deletion_barrier_at = ${now},
          version = 2, updated_at = ${now}
      WHERE bot_id = ${botId}
    `;
    expect(yield* open({ kind: "thread", threadId }, mainCaller)).toEqual({
      status: "denied",
      reason: "bot_not_active",
    });
    expect(
      yield* open({ kind: "conversation", conversationId: mainCaller.conversationId }, mainCaller),
    ).toEqual({
      status: "denied",
      reason: "bot_not_active",
    });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("denies an unauthorized caller and missing targets", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOtherBot();
    yield* grant();
    yield* grant(otherBotId);
    yield* insertSource({
      sourceId: privateSourceId,
      ownerKind: "bot_private",
      ownerId: botId,
      nativeKind: "thread_message",
      scopeId: threadId,
      nativeId: "msg-private",
    });
    expect(yield* open({ kind: "thread", threadId }, otherCaller)).toEqual({
      status: "denied",
      reason: "cross_conversation_denied",
    });
    expect(yield* open({ kind: "source", sourceId: privateSourceId }, otherCaller)).toEqual({
      status: "denied",
      reason: "source_scope_denied",
    });
    expect(yield* open({ kind: "thread", threadId: otherRoomThreadId }, roomCaller)).toEqual({
      status: "denied",
      reason: "source_scope_denied",
    });
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE exodus_bots
      SET is_main = 0, lifecycle = 'archived', version = 2, updated_at = ${now}
      WHERE bot_id = ${otherBotId}
    `;
    expect(yield* open({ kind: "thread", threadId: otherRoomThreadId }, roomCaller)).toEqual({
      status: "denied",
      reason: "source_scope_denied",
    });
    yield* sql`
      UPDATE exodus_bots
      SET is_main = 0, lifecycle = 'deleted', deletion_barrier_at = ${now},
          version = 3, updated_at = ${now}
      WHERE bot_id = ${otherBotId}
    `;
    expect(yield* open({ kind: "thread", threadId: otherRoomThreadId }, roomCaller)).toEqual({
      status: "denied",
      reason: "source_scope_denied",
    });
    expect(
      yield* open({ kind: "thread", threadId: ThreadId.make("thread:missing") }, mainCaller),
    ).toEqual({
      status: "denied",
      reason: "not_found",
    });
    expect(yield* dispatchCounts()).toEqual({ runs: 0, outbox: 0, receipts: 0 });
  }).pipe(Effect.provide(testLayer)),
);
