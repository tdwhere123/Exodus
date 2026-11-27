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
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";
import * as EventStore from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as ManagedProjectFolders from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as SourceAuthorization from "../../../../src/access/disclosure/SourceAuthorization.ts";
import * as ContextAssembler from "../../../../src/execution/context/ContextAssembler.ts";
import { persona } from "../../../execution/context/ContextAssembler.testkit.ts";
import { makeProjectionSubscription } from "../../../../src/transport/ws/exodus/ProjectionStream.ts";
import * as RoomCrudService from "../../../../src/conversation/room/crud/roomCrudService.ts";
import * as RoomStore from "../../../../src/conversation/room/crud/roomStore.ts";
import {
  listRoomTimelineMessages,
  listRoomTimelineMessagesInTx,
  selectOfficialRoomHistoryEntries,
  selectOfficialRoomHistoryForContext,
  selectOfficialRoomHistoryForContextInTx,
  type RoomTimelineRecord,
} from "../../../../src/conversation/room/timeline/roomHistoryQuery.ts";
import {
  type RemovedMemberRunTarget,
  interruptFailedRoomReply,
  interruptFailedRoomReplyInTx,
  interruptRemovedMemberReplies,
  interruptRemovedMemberRepliesInTx,
  stopRemovedMemberActiveRuns,
} from "../../../../src/conversation/room/timeline/roomMemberInterrupt.ts";
import {
  beginRoomReply,
  beginRoomReplyInTx,
  commitRoomReply,
  commitRoomReplyInTx,
  computeRoomMessageDigest,
  updatePublishingRoomReply,
  updatePublishingRoomReplyInTx,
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

const testLayer = Layer.mergeAll(
  RoomCrudService.layer.pipe(Layer.provide(EventStore.layer)),
  EventStore.layer,
  SourceAuthorization.layer.pipe(Layer.provide(noScratchFolders)),
  ContextAssembler.layer.pipe(
    Layer.provide(SourceAuthorization.layer.pipe(Layer.provide(noScratchFolders))),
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
      });
      assert(alphaStreamed.kind === "updated");
      assert.equal(alphaStreamed.message.seq, 2);
      assert.equal(alphaStreamed.message.revision, 2);

      const alphaCommitted = yield* commitRoomReply({
        roomId: room.roomId,
        messageId: beginAlpha.message.messageId,
        botId: BOT_ALPHA,
        bindingId: bindAlpha,
        bindingGeneration: POS_ONE,
        bodyText: "Alpha finished second.",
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
      }>`
        SELECT revision, digest, publication_status AS publicationStatus
        FROM exodus_source_refs WHERE source_id = ${alphaCommitted.message.sourceId}
      `;
      expect(alphaSrc).toEqual({
        revision: 3,
        digest: computeRoomMessageDigest("Alpha finished second."),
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

      // Projection stream snapshot reflects committed Room messages in order.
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
        [1, "committed", "Alpha and Beta, please inspect the plan."],
        [2, "committed", "Alpha finished second."],
        [3, "committed", "Beta finished first."],
      ]);
    }).pipe(Effect.provide(testLayer)),
);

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
    }).pipe(Effect.provide(testLayer)),
);
