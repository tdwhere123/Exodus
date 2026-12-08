import { assert, expect, it } from "@effect/vitest";
import {
  CommandId,
  MessageId as NativeMessageId,
  PositiveInt,
  ProjectId,
  ProviderInstanceId,
  RunAttemptId,
  RunId,
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
  DeliveryId,
  Revision,
  RoomId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { MessageId } from "@exodus/contracts/conversation";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";
import * as EventStore from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as ManagedProjectFolders from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { layerSourceAuthorizationWithFolders } from "../../../access/session/Authorization.testkit.ts";
import * as RoomCrudService from "../../../../src/conversation/room/crud/roomCrudService.ts";
import * as RoomStore from "../../../../src/conversation/room/crud/roomStore.ts";
import {
  type RemovedMemberRunTarget,
  interruptRemovedMemberReplies,
  interruptRemovedMemberRepliesInTx,
  stopRemovedMemberActiveRuns,
} from "../../../../src/conversation/room/timeline/roomMemberInterrupt.ts";
import {
  interruptFailedRoomReply,
  interruptFailedRoomReplyInTx,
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
const POS_TWO = PositiveInt.make(2);

const noScratchFolders = Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
  namedProjectsRoot: "/fixture",
  isScratchProject: () => Effect.succeed(false),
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
  "interrupts removed member replies in place, cancels pending deliveries, invalidates bindings, stops active runs, and blocks re-use",
  () =>
    Effect.gen(function* () {
      const { sql, room, conversationId } = yield* seedBotsAndRoom;
      const bindAlpha = BindingId.make("bind-alpha-rem");
      const bindBeta = BindingId.make("bind-beta-rem");
      const threadAlpha = ThreadId.make("thread-alpha-rem");
      const threadBeta = ThreadId.make("thread-beta-rem");
      yield* insertRoomMemberBinding({
        bindingId: bindAlpha,
        conversationId,
        botId: BOT_ALPHA,
        threadId: threadAlpha,
        generation: 1,
      });
      yield* insertRoomMemberBinding({
        bindingId: bindBeta,
        conversationId,
        botId: BOT_BETA,
        threadId: threadBeta,
        generation: 1,
      });

      const userMsgId = MessageId.make("msg-user-rem");
      const userMsgId2 = MessageId.make("msg-user-rem-2");
      const userMsgId3 = MessageId.make("msg-user-rem-3");
      yield* seedRoomMessageInTx({
        roomId: room.roomId,
        messageId: userMsgId,
        authorKind: "user",
        bodyText: "Investigate issue",
      });
      yield* seedRoomMessageInTx({
        roomId: room.roomId,
        messageId: userMsgId2,
        authorKind: "user",
        bodyText: "Second prompt",
      });
      yield* seedRoomMessageInTx({
        roomId: room.roomId,
        messageId: userMsgId3,
        authorKind: "user",
        bodyText: "Third prompt",
      });

      const runAlpha = RunId.make("run-alpha-active");
      const attemptAlpha = RunAttemptId.make("attempt-alpha-active");
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, provider_thread_id, status,
          requested_at, completed_at, payload_json, provider_instance_id
        ) VALUES (
          ${runAlpha}, ${threadAlpha}, 1, 'pi', 'pi-thread-alpha', 'running',
          ${timestamp}, NULL, ${JSON.stringify({ activeAttemptId: attemptAlpha })}, 'pi-default'
        )
      `;

      const beginAlpha = yield* beginRoomReply({
        roomId: room.roomId,
        botId: BOT_ALPHA,
        bindingId: bindAlpha,
        bindingGeneration: POS_ONE,
        nativeThreadId: threadAlpha,
        nativeRunId: runAlpha,
        nativeMessageId: NativeMessageId.make("native-alpha-stream"),
        replyToMessageId: userMsgId,
        bodyText: "Initial thought",
      });
      assert(beginAlpha.kind === "published");
      const streamedAlpha = yield* updatePublishingRoomReply({
        roomId: room.roomId,
        messageId: beginAlpha.message.messageId,
        botId: BOT_ALPHA,
        bindingId: bindAlpha,
        bindingGeneration: POS_ONE,
        bodyText: "Partial analysis before removal",
      });
      assert(streamedAlpha.kind === "updated");

      // Seed pending deliveries for Alpha (accepted, native_accepted, and unknown) plus Beta (accepted).
      const frozenInput = JSON.stringify({
        bindingGeneration: 1,
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "anthropic/claude-sonnet",
          effort: "medium",
        },
        sources: [{ sourceId: `room-message:${userMsgId}`, revision: 1 }],
      });
      const delAlphaAccepted = DeliveryId.make("del-alpha-accepted");
      const delAlphaNative = DeliveryId.make("del-alpha-native");
      const delAlphaUnknown = DeliveryId.make("del-alpha-unknown");
      const delBetaAccepted = DeliveryId.make("del-beta-accepted");
      yield* sql`
        INSERT INTO exodus_recipient_deliveries (
          delivery_id, room_id, message_id, message_revision, recipient_bot_id,
          binding_id, binding_generation, command_id, status, frozen_input_json,
          native_thread_id, native_run_id, version, created_at, updated_at
        ) VALUES
          (${delAlphaAccepted}, ${room.roomId}, ${userMsgId}, 1, ${BOT_ALPHA},
           ${bindAlpha}, 1, ${CommandId.make("cmd-a-1")}, 'accepted', ${frozenInput},
           NULL, NULL, 1, ${timestamp}, ${timestamp}),
          (${delAlphaNative}, ${room.roomId}, ${userMsgId2}, 1, ${BOT_ALPHA},
           ${bindAlpha}, 1, ${CommandId.make("cmd-a-2")}, 'native_accepted', ${frozenInput},
           ${threadAlpha}, ${runAlpha}, 2, ${timestamp}, ${timestamp}),
          (${delAlphaUnknown}, ${room.roomId}, ${userMsgId3}, 1, ${BOT_ALPHA},
           ${bindAlpha}, 1, ${CommandId.make("cmd-a-3")}, 'unknown', ${frozenInput},
           NULL, NULL, 2, ${timestamp}, ${timestamp}),
          (${delBetaAccepted}, ${room.roomId}, ${userMsgId}, 1, ${BOT_BETA},
           ${bindBeta}, 1, ${CommandId.make("cmd-b-1")}, 'accepted', ${frozenInput},
           NULL, NULL, 1, ${timestamp}, ${timestamp})
      `;

      // Remove Alpha via RoomStore + interruptRemovedMemberRepliesInTx in one atomic transaction.
      const interrupted = yield* sql.withTransaction(
        Effect.gen(function* () {
          const removed = yield* RoomStore.removeRoomMemberInTx({
            roomId: room.roomId,
            botId: BOT_ALPHA,
            expectedRevision: room.revision,
          });
          return yield* interruptRemovedMemberRepliesInTx({
            roomId: room.roomId,
            botId: BOT_ALPHA,
            bindingIds: removed.result.invalidatedBindingIds,
          });
        }),
      );
      assert.lengthOf(interrupted.interruptedMessages, 1);
      assert.equal(interrupted.interruptedMessages[0]?.seq, 4);
      assert.equal(interrupted.interruptedMessages[0]?.publicationStatus, "interrupted");
      assert.equal(interrupted.interruptedMessages[0]?.bodyText, "Partial analysis before removal");
      assert.deepEqual(
        interrupted.cancelledDeliveries.map((d) => [d.deliveryId, d.status]).toSorted(),
        [
          [delAlphaAccepted, "cancelled"],
          [delAlphaNative, "cancelled"],
          [delAlphaUnknown, "cancelled"],
        ],
      );

      // Invoke stopRemovedMemberActiveRuns outside the transaction and verify active run stop target.
      const stoppedTargets: Array<RemovedMemberRunTarget> = [];
      yield* stopRemovedMemberActiveRuns(interrupted.stopTargets, (target) =>
        Effect.sync(() => {
          stoppedTargets.push(target);
        }),
      );
      expect(stoppedTargets).toEqual([
        {
          roomId: room.roomId,
          botId: BOT_ALPHA,
          bindingId: bindAlpha,
          threadId: threadAlpha,
          runId: runAlpha,
          activeAttemptId: attemptAlpha,
          runStatus: "running",
          reason: "room_member_removed",
        },
      ]);

      // Beta's delivery and binding stay active.
      const deliveryStatuses = yield* sql<{
        readonly deliveryId: string;
        readonly status: string;
      }>`
        SELECT delivery_id AS deliveryId, status
        FROM exodus_recipient_deliveries ORDER BY delivery_id
      `;
      expect(deliveryStatuses).toEqual([
        { deliveryId: delAlphaAccepted, status: "cancelled" },
        { deliveryId: delAlphaNative, status: "cancelled" },
        { deliveryId: delAlphaUnknown, status: "cancelled" },
        { deliveryId: delBetaAccepted, status: "accepted" },
      ]);

      // Subsequent late streaming update and commit attempts by removed Alpha are BLOCKED.
      const lateUpdate = yield* updatePublishingRoomReply({
        roomId: room.roomId,
        messageId: beginAlpha.message.messageId,
        botId: BOT_ALPHA,
        bindingId: bindAlpha,
        bindingGeneration: POS_ONE,
        bodyText: "Overwritten by late stream",
      });
      assert(lateUpdate.kind === "room_publication_blocked");

      const lateCommit = yield* commitRoomReply({
        roomId: room.roomId,
        messageId: beginAlpha.message.messageId,
        botId: BOT_ALPHA,
        bindingId: bindAlpha,
        bindingGeneration: POS_ONE,
        bodyText: "Resurrected by late commit",
      });
      assert(lateCommit.kind === "room_publication_blocked");

      // Removed Alpha cannot start any new reply publication and next_seq stays unchanged at 3.
      const blockedBegin = yield* beginRoomReply({
        roomId: room.roomId,
        botId: BOT_ALPHA,
        bindingId: bindAlpha,
        bindingGeneration: POS_ONE,
        nativeThreadId: threadAlpha,
        nativeRunId: RunId.make("run-alpha-new"),
        nativeMessageId: NativeMessageId.make("native-alpha-new"),
        bodyText: "Unauthorized reply",
      });
      assert(blockedBegin.kind === "room_publication_blocked");
      assert.equal(blockedBegin.reason, "member_not_active");

      const [roomAfterBlocked] = yield* sql<{
        readonly nextSeq: number;
        readonly revision: number;
      }>`
        SELECT next_seq AS nextSeq, revision FROM exodus_rooms WHERE room_id = ${room.roomId}
      `;
      assert.equal(roomAfterBlocked?.nextSeq, 5);

      // Re-adding Alpha NEVER reactivates invalidated binding gen 1; old binding remains blocked!
      yield* sql.withTransaction(
        RoomStore.addRoomMemberInTx({
          roomId: room.roomId,
          botId: BOT_ALPHA,
          expectedRevision: Revision.make(roomAfterBlocked!.revision),
        }),
      );
      const [oldBindingRow] = yield* sql<{
        readonly status: string;
        readonly invalidationReason: string | null;
      }>`
        SELECT status, invalidation_reason AS invalidationReason
        FROM exodus_execution_bindings WHERE binding_id = ${bindAlpha}
      `;
      expect(oldBindingRow).toEqual({
        status: "invalidated",
        invalidationReason: "room_member_removed",
      });

      const oldBindingBlocked = yield* beginRoomReply({
        roomId: room.roomId,
        botId: BOT_ALPHA,
        bindingId: bindAlpha,
        bindingGeneration: POS_ONE,
        nativeThreadId: threadAlpha,
        nativeRunId: RunId.make("run-alpha-stale"),
        nativeMessageId: null,
        bodyText: "Contaminated session reuse attempt",
      });
      assert(oldBindingBlocked.kind === "room_publication_blocked");
      assert.equal(oldBindingBlocked.reason, "binding_invalidated");

      // Allocating a brand-new generation 2 room_member binding lets Alpha publish cleanly at seq = 5.
      const bindAlphaGen2 = BindingId.make("bind-alpha-gen2");
      const threadAlphaGen2 = ThreadId.make("thread-alpha-gen2");
      yield* insertRoomMemberBinding({
        bindingId: bindAlphaGen2,
        conversationId,
        botId: BOT_ALPHA,
        threadId: threadAlphaGen2,
        generation: 2,
      });
      const freshBegin = yield* beginRoomReply({
        roomId: room.roomId,
        botId: BOT_ALPHA,
        bindingId: bindAlphaGen2,
        bindingGeneration: POS_TWO,
        nativeThreadId: threadAlphaGen2,
        nativeRunId: RunId.make("run-alpha-gen2"),
        nativeMessageId: null,
        bodyText: "Fresh reply from clean session",
      });
      assert(freshBegin.kind === "published" && freshBegin.created);
      assert.equal(freshBegin.message.seq, 5);

      // Replaying the original interruption cannot touch the new binding's reply.
      const standaloneStops: Array<RemovedMemberRunTarget> = [];
      const standalone = yield* interruptRemovedMemberReplies({
        roomId: room.roomId,
        botId: BOT_ALPHA,
        bindingIds: [bindAlpha],
        stopRun: (target) =>
          Effect.sync(() => {
            standaloneStops.push(target);
          }),
      });
      assert.lengthOf(standalone.interruptedMessages, 0);
      assert.isTrue(standaloneStops.every((target) => target.bindingId === bindAlpha));

      // interruptFailedRoomReply marks a Run's publishing reply as interrupted while keeping seq/body.
      const betaReply = yield* beginRoomReply({
        roomId: room.roomId,
        botId: BOT_BETA,
        bindingId: bindBeta,
        bindingGeneration: POS_ONE,
        nativeThreadId: threadBeta,
        nativeRunId: RunId.make("run-beta-fail"),
        nativeMessageId: null,
        bodyText: "Beta partial before failure",
      });
      assert(betaReply.kind === "published");
      const failedInterrupt = yield* interruptFailedRoomReply({
        roomId: room.roomId,
        nativeRunId: RunId.make("run-beta-fail"),
        nativeThreadId: threadBeta,
        botId: BOT_BETA,
      });
      assert.lengthOf(failedInterrupt.interruptedMessages, 1);
      assert.equal(failedInterrupt.interruptedMessages[0]?.seq, 6);
      assert.equal(failedInterrupt.interruptedMessages[0]?.publicationStatus, "interrupted");
      assert.equal(failedInterrupt.interruptedMessages[0]?.bodyText, "Beta partial before failure");

      // Re-running interruptFailedRoomReplyInTx on an already-interrupted reply is a clean no-op.
      const noopInterrupt = yield* sql.withTransaction(
        interruptFailedRoomReplyInTx({
          roomId: room.roomId,
          nativeRunId: RunId.make("run-beta-fail"),
        }),
      );
      assert.lengthOf(noopInterrupt.interruptedMessages, 0);
    }).pipe(Effect.provide(testLayer)),
);
