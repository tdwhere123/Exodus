import { expect, it } from "@effect/vitest";
import {
  CommandId,
  MessageId as NativeMessageId,
  PositiveInt,
  RunAttemptId,
  RunId,
} from "@exodus/contracts";
import {
  BindingId,
  GrantSourceDisclosureCommand,
  RequestId,
  Revision,
  RoomCancelDeliveryCommand,
  RoomRemoveMemberCommand,
  RoomRetryDeliveryCommand,
  RoomSendMessageCommand,
  RoomStopMemberRunCommand,
  SourceId,
  type RoomMessage,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { EffectOutboxV2 } from "../../../src/orchestration-v2/journal/EffectOutbox.ts";
import * as SourceAuthorization from "../../../src/exodus/authorization/SourceAuthorization.ts";
import { createSourceDisclosureInTx } from "../../../src/exodus/authorization/sourceDisclosureStore.ts";
import * as BotService from "../../../src/exodus/bots/BotService.ts";
import { lookupFormalSource } from "../../../src/exodus/sources/SourceReader.ts";
import { RoomContextProvider } from "../../../src/exodus/rooms/context/roomContextProvider.ts";
import { RoomCrudService } from "../../../src/exodus/rooms/crud/roomCrudService.ts";
import {
  markRoomDeliveryRejectedByRun,
  readRoomDelivery,
} from "../../../src/exodus/rooms/delivery/roomDeliveryControl.ts";
import { RoomRecoveryService } from "../../../src/exodus/rooms/recovery/roomRecoveryService.ts";
import { listRoomTimelineMessages } from "../../../src/exodus/rooms/timeline/roomHistoryQuery.ts";
import {
  beginRoomReply,
  commitRoomReply,
  updatePublishingRoomReply,
} from "../../../src/exodus/rooms/timeline/roomReplyPublisher.ts";
import { freezeExecutionSnapshot } from "../../../src/exodus/runtime/executionSnapshots.ts";
import {
  DEFAULT_MODEL_A,
  DEFAULT_PI_INSTANCE,
  JOURNEY_TIME,
  JourneyHarness,
  PROJECT_ALPHA,
  dispatchAsHuman,
  grantBotProjectInTx,
  makeJourneyLayer,
  recordNativeCommandReceipt,
  seedProject,
  sha256Hex,
} from "./journeyTestkit.ts";

const pos1 = PositiveInt.make(1);
const rev1 = Revision.make(1);

it.effect(
  "routes multi-Bot Room mentions, preserves committed seq order in context reads, and interrupts removed members without dropping timeline facts",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const rooms = yield* RoomCrudService;
      const roomContext = yield* RoomContextProvider;
      const auth = yield* SourceAuthorization.SourceAuthorization;
      const harness = yield* JourneyHarness;
      const sql = yield* SqlClient.SqlClient;

      yield* seedProject({
        projectId: PROJECT_ALPHA,
        workspaceRoot: harness.paths.projectRootA,
        title: "Room Shared Project",
      });

      const orchid = (yield* bots.createBot({
        name: "Orchid",
        identityColor: "sage",
        defaultModel: DEFAULT_MODEL_A,
      })).bot;
      const cedar = (yield* bots.createBot({
        name: "Cedar",
        identityColor: "blue",
        defaultModel: DEFAULT_MODEL_A,
      })).bot;
      const birch = (yield* bots.createBot({
        name: "Birch",
        identityColor: "amber",
        defaultModel: DEFAULT_MODEL_A,
      })).bot;

      for (const bot of [orchid, cedar, birch]) {
        yield* grantBotProjectInTx({ botId: bot.botId, projectId: PROJECT_ALPHA });
      }

      const created = yield* rooms.createRoom({
        name: "Architecture Collaboration",
        coordinatorBotId: orchid.botId,
        memberBotIds: [cedar.botId, birch.botId],
        projectId: PROJECT_ALPHA,
      });

      // Route a user message mentioning Cedar specifically.
      const sendReceipt = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:room-send-1"),
        expectedVersion: null,
        command: RoomSendMessageCommand,
        payload: {
          roomId: created.room.roomId,
          text: "@Cedar please review module boundaries; Birch standby.",
          mentions: [{ kind: "bot", botId: cedar.botId }],
        },
      });
      expect(sendReceipt.outcome.kind).toBe("success");

      const timelineAfterSend = yield* listRoomTimelineMessages({ roomId: created.room.roomId });
      expect(timelineAfterSend.map((item) => item.seq)).toEqual([1]);

      const deliveries = yield* sql<{
        readonly deliveryId: string;
        readonly recipientBotId: string;
        readonly bindingId: string;
        readonly threadId: string;
        readonly commandId: string;
      }>`
        SELECT d.delivery_id AS deliveryId, d.recipient_bot_id AS recipientBotId,
               d.binding_id AS bindingId, b.thread_id AS threadId, d.command_id AS commandId
        FROM exodus_recipient_deliveries AS d
        JOIN exodus_execution_bindings AS b ON b.binding_id = d.binding_id
        WHERE d.room_id = ${created.room.roomId}
      `;
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]?.recipientBotId).toBe(cedar.botId);
      const cedarDelivery = deliveries[0]!;

      // Cedar begins and commits an official Room reply.
      const cedarRunId = RunId.make("run:room-cedar-1");
      const cedarReply = yield* beginRoomReply({
        roomId: created.room.roomId,
        botId: cedar.botId,
        bindingId: BindingId.make(cedarDelivery.bindingId),
        bindingGeneration: pos1,
        nativeThreadId: cedarDelivery.threadId as never,
        nativeRunId: cedarRunId,
        nativeMessageId: NativeMessageId.make("native-msg-cedar-1"),
        bodyText: "Boundaries draft",
        replyToMessageId: timelineAfterSend[0]!.messageId,
      });
      expect(cedarReply.kind).toBe("published");
      if (cedarReply.kind !== "published") return;

      const committed = yield* commitRoomReply({
        roomId: created.room.roomId,
        messageId: cedarReply.message.messageId,
        botId: cedar.botId,
        bindingId: BindingId.make(cedarDelivery.bindingId),
        bindingGeneration: pos1,
        bodyText: "Verified Room reply committed at seq 2.",
      });
      expect(committed.kind).toBe("committed");

      // Second human message addressing Birch produces single-tx RoomContextProvider refs in strict seq order.
      const secondSend = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:room-send-2"),
        expectedVersion: null,
        command: RoomSendMessageCommand,
        payload: {
          roomId: created.room.roomId,
          text: "@Birch build on Cedar's reply.",
          mentions: [{ kind: "bot", botId: birch.botId }],
        },
      });
      expect(secondSend.outcome.kind).toBe("success");

      const birchDeliveries = yield* sql<{
        readonly bindingId: string;
        readonly threadId: string;
        readonly nativeMessageId: string;
      }>`
        SELECT d.binding_id AS bindingId, b.thread_id AS threadId,
               d.command_id AS nativeMessageId
        FROM exodus_recipient_deliveries AS d
        JOIN exodus_execution_bindings AS b ON b.binding_id = d.binding_id
        WHERE d.room_id = ${created.room.roomId} AND d.recipient_bot_id = ${birch.botId}
      `;
      expect(birchDeliveries).toHaveLength(1);
      const birchTarget = birchDeliveries[0]!;
      const birchCaller = yield* auth.readLiveCallerByThread(birchTarget.threadId as never);
      expect(birchCaller).toBeDefined();

      const snapshotId = "snap:room:birch-ctx" as never;
      const snapshot = {
        snapshotId,
        bindingId: birchCaller!.bindingId,
        bindingGeneration: pos1,
        conversationId: created.conversation.conversationId,
        projectId: PROJECT_ALPHA,
        t3ThreadId: birchCaller!.threadId,
        workspaceIdentity: {
          cwdSource: "projectRoot" as const,
          cwd: harness.paths.projectRootA,
          trackedRoots: [],
          extraRoots: [],
        },
        modelSelection: {
          instanceId: DEFAULT_PI_INSTANCE,
          model: DEFAULT_MODEL_A.model,
          effort: "medium" as const,
        },
        allowedToolIds: [],
        toolPolicyRevision: rev1,
        allowedSkillIds: [],
        personaVersionRefs: {
          publicBaselineVersion: rev1,
          aboutMeVersion: null,
          selfAgreementVersion: null,
          selfHabitsVersion: null,
        },
        createdAt: JOURNEY_TIME,
      };
      yield* freezeExecutionSnapshot(snapshot);
      const contextRefs = yield* roomContext.readTurnReferences({
        snapshot,
        threadId: birchCaller!.threadId,
        userMessageId: NativeMessageId.make(birchTarget.nativeMessageId),
      });
      expect(contextRefs.map((ref) => ref.source.sourceId)).toEqual([
        timelineAfterSend[0]!.sourceId,
        cedarReply.message.sourceId,
      ]);

      // Start an in-flight publishing reply from Cedar, then remove Cedar via RoomRemoveMemberCommand.
      const cedarRun2 = RunId.make("run:room-cedar-inflight");
      const cedarAttempt2 = RunAttemptId.make("attempt:room-cedar-inflight");
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json
        ) VALUES (
          ${cedarRun2}, ${cedarDelivery.threadId}, 2, 'pi', 'running', ${JOURNEY_TIME},
          ${JSON.stringify({ activeAttemptId: cedarAttempt2 })}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_run_attempts (
          attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
          provider_thread_id, status, payload_json
        ) VALUES (
          ${cedarAttempt2}, ${cedarDelivery.threadId}, ${cedarRun2}, 1, 'node-1', 'pi',
          'pi-cedar-2', 'running', '{}'
        )
      `;
      const inflight = yield* beginRoomReply({
        roomId: created.room.roomId,
        botId: cedar.botId,
        bindingId: BindingId.make(cedarDelivery.bindingId),
        bindingGeneration: pos1,
        nativeThreadId: cedarDelivery.threadId as never,
        nativeRunId: cedarRun2,
        nativeMessageId: NativeMessageId.make("native-msg-cedar-2"),
        bodyText: "Partial streaming output...",
      });
      expect(inflight.kind).toBe("published");
      if (inflight.kind !== "published") return;
      yield* updatePublishingRoomReply({
        roomId: created.room.roomId,
        messageId: inflight.message.messageId,
        botId: cedar.botId,
        bindingId: BindingId.make(cedarDelivery.bindingId),
        bindingGeneration: pos1,
        bodyText: "Partial streaming output before removal",
      });

      const removeReceipt = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:room-remove-cedar"),
        expectedVersion: rev1,
        command: RoomRemoveMemberCommand,
        payload: {
          roomId: created.room.roomId,
          botId: cedar.botId,
          expectedRevision: rev1,
        },
      });
      expect(removeReceipt.outcome.kind).toBe("success");
      expect(harness.dispatchedCommands.some((cmd) => cmd.type === "run.interrupt")).toBe(true);

      // Historical committed facts remain in the Room timeline while removed partial reply is interrupted.
      const finalTimeline: ReadonlyArray<RoomMessage> = yield* listRoomTimelineMessages({
        roomId: created.room.roomId,
      });
      expect(
        finalTimeline.some(
          (msg) =>
            msg.messageId === cedarReply.message.messageId && msg.publicationStatus === "committed",
        ),
      ).toBe(true);
      expect(
        finalTimeline.some(
          (msg) =>
            msg.messageId === inflight.message.messageId && msg.publicationStatus === "interrupted",
        ),
      ).toBe(true);
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect(
  "reconciles Room deliveries by machine-readable outbox outcome_code and handles native_accepted to rejected transitions",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const rooms = yield* RoomCrudService;
      const recovery = yield* RoomRecoveryService;
      const sql = yield* SqlClient.SqlClient;
      const harness = yield* JourneyHarness;

      yield* seedProject({
        projectId: PROJECT_ALPHA,
        workspaceRoot: harness.paths.projectRootA,
      });
      const mainBot = (yield* bots.createBot({
        name: "Lead",
        identityColor: "sage",
        defaultModel: DEFAULT_MODEL_A,
      })).bot;
      const workerBot = (yield* bots.createBot({
        name: "Reviewer",
        identityColor: "blue",
        defaultModel: DEFAULT_MODEL_A,
      })).bot;
      yield* grantBotProjectInTx({ botId: mainBot.botId, projectId: PROJECT_ALPHA });
      yield* grantBotProjectInTx({ botId: workerBot.botId, projectId: PROJECT_ALPHA });

      const room = yield* rooms.createRoom({
        name: "Delivery Recovery Room",
        coordinatorBotId: mainBot.botId,
        memberBotIds: [workerBot.botId],
        projectId: PROJECT_ALPHA,
      });

      const sendReceipt = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:room-delivery-send"),
        expectedVersion: null,
        command: RoomSendMessageCommand,
        payload: {
          roomId: room.room.roomId,
          text: "@Reviewer verify delivery states",
          mentions: [{ kind: "bot", botId: workerBot.botId }],
        },
      });
      expect(sendReceipt.outcome.kind).toBe("success");

      const [row] = yield* sql<{
        readonly deliveryId: string;
        readonly commandId: string;
        readonly threadId: string;
        readonly effectId: string;
      }>`
        SELECT d.delivery_id AS deliveryId, json_extract(native.value, '$.commandId') AS commandId, b.thread_id AS threadId,
               e.effect_id AS effectId
        FROM exodus_recipient_deliveries AS d
        JOIN exodus_execution_bindings AS b ON b.binding_id = d.binding_id
        JOIN orchestration_v2_effect_outbox AS e ON e.thread_id = b.thread_id
          AND e.effect_type = 'exodus.native.dispatch'
        JOIN exodus_command_receipts AS r ON r.request_id = ${sendReceipt.requestId}
        JOIN json_each(r.native_commands_json) AS native ON json_extract(native.value, '$.messageId') = d.command_id
          AND json_extract(e.payload_json, '$.message.messageId') = d.command_id
        WHERE d.room_id = ${room.room.roomId}
      `;
      expect(row).toBeDefined();

      // Native receipt rejected -> RoomRecovery transitions delivery to rejected & sets outbox outcome_code='succeeded'.
      const nativeMsgCmdId = CommandId.make(row!.commandId);
      yield* recordNativeCommandReceipt({
        commandId: nativeMsgCmdId,
        threadId: row!.threadId as never,
        commandType: "message.dispatch",
        status: "rejected",
        error: "Queue paused remotely",
      });
      yield* recovery.reconcile({ roomId: room.room.roomId, processLost: true });
      const rejectedDelivery = yield* readRoomDelivery({
        roomId: room.room.roomId,
        deliveryId: row!.deliveryId as never,
      });
      expect(rejectedDelivery?.status).toBe("rejected");
      const [outboxAfterReject] = yield* sql<{
        readonly status: string;
        readonly outcomeCode: string;
      }>`
        SELECT status, outcome_code AS outcomeCode FROM orchestration_v2_effect_outbox
        WHERE effect_id = ${row!.effectId}
      `;
      expect(outboxAfterReject).toEqual({ status: "succeeded", outcomeCode: "succeeded" });

      // Retry delivery, move to native_accepted, then trigger authoritative native_accepted -> rejected transition.
      const retryReceipt = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:room-delivery-retry"),
        expectedVersion: null,
        command: RoomRetryDeliveryCommand,
        payload: {
          roomId: room.room.roomId,
          deliveryId: row!.deliveryId,
          expectedVersion: rejectedDelivery!.version,
        },
      });
      expect(retryReceipt.outcome.kind).toBe("success");

      const acceptedRunId = RunId.make("run:room-accepted-then-rejected");
      const retried = yield* readRoomDelivery({
        roomId: room.room.roomId,
        deliveryId: row!.deliveryId as never,
      });
      const [retryNative] = yield* sql<{ commandId: string }>`
        SELECT json_extract(native.value, '$.commandId') AS commandId
        FROM exodus_command_receipts r, json_each(r.native_commands_json) native
        WHERE r.request_id = ${retryReceipt.requestId} AND json_extract(native.value, '$.messageId') = ${retried!.commandId}
      `;
      yield* recordNativeCommandReceipt({
        commandId: CommandId.make(retryNative!.commandId),
        threadId: retried!.threadId,
        commandType: "message.dispatch",
        status: "accepted",
      });
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json, provider_instance_id
        ) VALUES (${acceptedRunId}, ${retried!.threadId}, 1, 'pi', 'failed', ${JOURNEY_TIME}, ${JOURNEY_TIME},
          json_object('userMessageId', ${retried!.commandId}), ${DEFAULT_PI_INSTANCE})
      `;
      yield* recovery.reconcile({ roomId: room.room.roomId });
      expect((yield* readRoomDelivery({ commandId: retried!.commandId }))?.status).toBe(
        "native_accepted",
      );
      const transitionedCount = yield* markRoomDeliveryRejectedByRun({
        threadId: row!.threadId as never,
        runId: acceptedRunId,
        errorCode: "queue_hold_rejected",
      });
      expect(transitionedCount).toBe(1);
      const afterTransition = yield* readRoomDelivery({
        roomId: room.room.roomId,
        deliveryId: row!.deliveryId as never,
      });
      expect(afterTransition?.status).toBe("rejected");
      expect(afterTransition?.errorCode).toBe("queue_hold_rejected");

      // Retry once more and cancel cleanly via RoomCancelDeliveryCommand.
      yield* dispatchAsHuman({
        requestId: RequestId.make("journey:room-delivery-retry-2"),
        expectedVersion: null,
        command: RoomRetryDeliveryCommand,
        payload: {
          roomId: room.room.roomId,
          deliveryId: row!.deliveryId,
          expectedVersion: afterTransition!.version,
        },
      });
      const beforeCancel = yield* readRoomDelivery({
        roomId: room.room.roomId,
        deliveryId: row!.deliveryId as never,
      });
      const cancelReceipt = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:room-delivery-cancel"),
        expectedVersion: null,
        command: RoomCancelDeliveryCommand,
        payload: {
          roomId: room.room.roomId,
          deliveryId: row!.deliveryId,
          expectedVersion: beforeCancel!.version,
        },
      });
      expect(cancelReceipt.outcome.kind).toBe("success");
      const cancelled = yield* readRoomDelivery({
        roomId: room.room.roomId,
        deliveryId: row!.deliveryId as never,
      });
      expect(cancelled?.status).toBe("cancelled");
      expect(retried?.retryCount).toBeGreaterThanOrEqual(1);
      // Confirm stop command and outbox reference work cleanly too.
      const outboxSvc = yield* EffectOutboxV2;
      expect(outboxSvc).toBeDefined();
      const missingStop = yield* Effect.flip(
        dispatchAsHuman({
          requestId: RequestId.make("journey:room-stop-missing"),
          expectedVersion: null,
          command: RoomStopMemberRunCommand,
          payload: {
            roomId: room.room.roomId,
            botId: workerBot.botId,
            runId: RunId.make("run:nonexistent"),
          },
        }),
      );
      expect(missingStop._tag).toBe("target_invalidated");
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect(
  "blocks anti-laundering of user_private sources to room_member callers even when the same Bot holds a detached Worker private disclosure grant",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const rooms = yield* RoomCrudService;
      const auth = yield* SourceAuthorization.SourceAuthorization;
      const sql = yield* SqlClient.SqlClient;
      const harness = yield* JourneyHarness;

      yield* seedProject({
        projectId: PROJECT_ALPHA,
        workspaceRoot: harness.paths.projectRootA,
      });
      const sage = (yield* bots.createBot({
        name: "Sage",
        identityColor: "sage",
        defaultModel: DEFAULT_MODEL_A,
      })).bot;
      yield* grantBotProjectInTx({ botId: sage.botId, projectId: PROJECT_ALPHA });

      const room = yield* rooms.createRoom({
        name: "Disclosure Isolation Room",
        coordinatorBotId: sage.botId,
        projectId: PROJECT_ALPHA,
      });
      const sendReceipt = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:room-init-binding"),
        expectedVersion: null,
        command: RoomSendMessageCommand,
        payload: {
          roomId: room.room.roomId,
          text: "Initialize coordinator binding",
        },
      });
      expect(sendReceipt.outcome.kind).toBe("success");

      const [memberBinding] = yield* sql<{ readonly threadId: string }>`
        SELECT thread_id AS threadId FROM exodus_execution_bindings
        WHERE conversation_id = ${room.conversation.conversationId} AND bot_id = ${sage.botId}
          AND kind = 'room_member' AND status = 'valid'
      `;
      const roomCaller = yield* auth.readLiveCallerByThread(memberBinding!.threadId as never);
      expect(roomCaller?.kind).toBe("room_member");

      // Insert a user_private source and grant an active source disclosure to Sage (intended for detached Worker use).
      const privSourceId = SourceId.make("src:journey:user-private-1");
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at
        ) VALUES (
          ${privSourceId}, 'user_private', 'user', 'environment_event', 'sub:private-feed', 'evt-priv-1',
          'system', NULL, 1, ${sha256Hex("Sensitive private payload")}, 'committed', ${JOURNEY_TIME}
        )
      `;
      yield* sql`
        INSERT INTO exodus_command_receipts (
          request_id, receipt_id, command, request_digest, payload_hash,
          outcome_json, attempt_id, native_commands_json, created_at
        ) VALUES (
          'req:seed-disclosure', 'rec:seed-disclosure', ${GrantSourceDisclosureCommand}, 'd', 'p',
          '{"kind":"success","value":{}}', NULL, '[]', ${JOURNEY_TIME}
        )
      `;
      yield* createSourceDisclosureInTx({
        disclosureId: "disc:journey-priv-1" as never,
        targetBotId: sage.botId,
        ruleId: null,
        sourceId: privSourceId,
        sourceRevision: rev1,
        subscriptionId: null,
        expiresAt: null,
        commandRequestId: RequestId.make("req:seed-disclosure"),
        now: JOURNEY_TIME,
      });

      const decision = yield* auth.authorizeSourceRead(
        roomCaller!,
        (yield* lookupFormalSource(privSourceId))!,
      );
      expect(decision.decision).toBe("deny");
    }).pipe(Effect.provide(makeJourneyLayer())),
);
