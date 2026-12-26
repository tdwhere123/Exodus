import { expect, it } from "@effect/vitest";
import {
  RoomRetryDeliveryCommand,
  RoomSendMessageCommand,
  RoomDecideInvitationCommand,
} from "@exodus/contracts/conversation";
import {
  MessageId as NativeMessageId,
  RequestId,
  RunId,
  type BindingId,
  CommandId,
  type DeliveryId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isRoomInvitationDeliveryLiveInTx } from "../../src/access/disclosure/roomInvitationAuthority.ts";
import { SourceAuthorization } from "../../src/access/disclosure/SourceAuthorization.ts";
import { BotService } from "../../src/bot/identity/BotService.ts";
import { publishRoomDiscussionReply } from "../../src/conversation/room/admission/roomDiscussionReply.ts";
import { invokeRoomMemberInvitation } from "../../src/conversation/room/admission/roomInvitation.ts";
import { RoomCrudService } from "../../src/conversation/room/crud/roomCrudService.ts";
import {
  dispatchRoomDelivery,
  readRoomDelivery,
} from "../../src/conversation/room/delivery/roomDeliveryControl.ts";
import {
  beginRoomReply,
  updatePublishingRoomReply,
  commitRoomReply,
} from "../../src/conversation/room/timeline/roomReplyPublisher.ts";
import { reconcileFinishedRoomReplies } from "../../src/conversation/room/runtime/roomEventObserver.ts";
import { RoomRecoveryService } from "../../src/conversation/room/recovery/roomRecoveryService.ts";
import { listRoomTimelineMessages } from "../../src/conversation/room/timeline/roomHistoryQuery.ts";
import {
  ExodusDispatchEffect,
  nativeDispatchCommandId,
} from "../../src/protocol/command/DispatchEffect.ts";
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
} from "./journeyTestkit.ts";

const modelSelection = DEFAULT_MODEL_A;
const decodeDispatchEffect = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExodusDispatchEffect),
);

it.effect(
  "invalidates a persisted Room invitation and its bounded reply after stop or grant withdrawal, including start and retry",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const bots = yield* BotService;
      const rooms = yield* RoomCrudService;
      const { paths } = yield* JourneyHarness;
      const auth = yield* SourceAuthorization;
      yield* seedProject({
        projectId: PROJECT_ALPHA,
        title: "Shared fixture",
        workspaceRoot: paths.projectRootA,
      });
      const { bot: issuer } = yield* bots.createBot({
        name: "Alder",
        identityColor: "sage",
        defaultModel: modelSelection,
      });
      const { bot: target } = yield* bots.createBot({
        name: "Birch",
        identityColor: "amber",
        defaultModel: modelSelection,
      });
      yield* grantBotProjectInTx({ botId: issuer.botId, projectId: PROJECT_ALPHA });
      yield* grantBotProjectInTx({ botId: target.botId, projectId: PROJECT_ALPHA });
      const { room } = yield* rooms.createRoom({
        name: "Shared Room",
        coordinatorBotId: issuer.botId,
        memberBotIds: [target.botId],
        projectId: PROJECT_ALPHA,
      });
      const sent = yield* dispatchAsHuman({
        command: RoomSendMessageCommand,
        requestId: RequestId.make("grant-revocation:human-send"),
        payload: { roomId: room.roomId, text: "Answer my shared question" },
      });
      expect(sent.outcome.kind).toBe("success");

      // Set up both native acceptance records at the seam normally supplied by the Pi run.
      const attachRun = Effect.fn("RoomInvitationTest.attachRun")(function* (input: {
        deliveryId: DeliveryId;
        bindingId: BindingId;
        commandId: CommandId;
        threadId: ThreadId;
        generation: number;
        runId: RunId;
        createdBy: "agent" | "user";
      }) {
        const { deliveryId, bindingId, commandId, threadId, runId, createdBy, generation } = input;
        yield* sql`
          INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
            ${threadId}, json_object(
              'id', ${threadId},
              'projectId', ${PROJECT_ALPHA},
              'title', 'Fixture',
              'runtimeMode', 'approval-required',
              'interactionMode', 'default',
              'createdAt', ${JOURNEY_TIME},
              'updatedAt', ${JOURNEY_TIME},
              'providerInstanceId', ${DEFAULT_PI_INSTANCE}
            )
          )
        `;
        yield* sql`
          INSERT INTO exodus_runs (
            run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id
          ) VALUES (
            ${runId}, ${threadId}, 1, 'pi', 'running', ${JOURNEY_TIME},
            json_object('userMessageId', ${commandId}), ${DEFAULT_PI_INSTANCE}
          )
        `;
        yield* sql`
          INSERT INTO exodus_messages (
            message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
          ) VALUES (
            ${commandId}, ${threadId}, ${runId}, 'user', 0, ${JOURNEY_TIME}, ${JOURNEY_TIME},
            json_object('createdBy', ${createdBy})
          )
        `;
        yield* sql`
          UPDATE exodus_execution_snapshots SET run_id = ${runId}
          WHERE snapshot_id = (
            SELECT json_extract(frozen_input_json, '$.executionSnapshotId')
            FROM exodus_recipient_deliveries WHERE delivery_id = ${deliveryId}
          )
        `;
        return {
          threadId,
          providerInstanceId: DEFAULT_PI_INSTANCE,
          execution: { runId, bindingId, bindingGeneration: generation },
        };
      });
      const [human] = yield* sql<{
        deliveryId: DeliveryId;
        bindingId: BindingId;
        threadId: ThreadId;
        commandId: CommandId;
        generation: number;
      }>`
        SELECT delivery.delivery_id AS deliveryId, delivery.binding_id AS bindingId,
          binding.thread_id AS threadId, delivery.command_id AS commandId, binding.generation
        FROM exodus_recipient_deliveries AS delivery
        JOIN exodus_execution_bindings AS binding ON binding.binding_id = delivery.binding_id
        WHERE delivery.room_id = ${room.roomId}
      `;
      expect(human).toBeDefined();
      const sender = yield* attachRun({
        ...human!,
        runId: RunId.make("invite:fixture-issuer"),
        createdBy: "user",
      });
      yield* sql`
        UPDATE exodus_recipient_deliveries SET status = 'dispatching' WHERE delivery_id = ${human!.deliveryId}
      `;
      const question = "Which cases should we test?";
      const proposal = yield* invokeRoomMemberInvitation(sender, target.botId, question, true);
      if (proposal.state !== "suggested") return yield* Effect.die("Expected a proposal");
      const decided = yield* dispatchAsHuman({
        command: RoomDecideInvitationCommand,
        requestId: RequestId.make("confirm-invitation"),
        payload: {
          roomId: room.roomId,
          messageId: proposal.messageId,
          recipientBotId: target.botId,
          decision: "invite",
        },
      });
      if (decided.outcome.kind !== "success")
        return yield* Effect.die("Expected admitted invitation");
      const result = decided.outcome.value;
      expect(result.state).toBe("accepted");
      if (result.state !== "accepted") return;
      const delivery = yield* readRoomDelivery({
        roomId: room.roomId,
        deliveryId: result.deliveryId,
      });
      expect(delivery).toBeDefined();
      const recipient = yield* attachRun({
        ...delivery!,
        generation: delivery!.frozenInput.bindingGeneration,
        runId: RunId.make("invite:fixture-recipient"),
        createdBy: "agent",
      });
      expect(yield* auth.authorizeExecution(recipient)).toEqual({
        decision: "allow",
        subject: "exodus",
      });

      yield* sql`
        UPDATE exodus_recipient_deliveries SET status = 'dispatching' WHERE delivery_id = ${delivery!.deliveryId}
      `;
      const publicMessage = "Room-approved response to the inviter only.";
      const reply = yield* publishRoomDiscussionReply(recipient, publicMessage);
      expect(yield* publishRoomDiscussionReply(recipient, publicMessage)).toEqual(reply);
      expect(
        yield* Effect.result(publishRoomDiscussionReply(recipient, "Different second return.")),
      ).toMatchObject({ _tag: "Failure", failure: { _tag: "request_conflict" } });
      const reverse = yield* readRoomDelivery({
        roomId: room.roomId,
        deliveryId: reply.deliveryId,
      });
      expect(reverse).toMatchObject({
        recipientBotId: issuer.botId,
        frozenInput: {
          invitationOrigin: {
            parentDeliveryId: delivery!.deliveryId,
            parentCommandId: delivery!.commandId,
            parentRunId: recipient.execution.runId,
          },
        },
      });
      expect(yield* isRoomInvitationDeliveryLiveInTx(reverse!.commandId)).toBe(true);
      yield* sql`
        UPDATE exodus_runs SET status = 'interrupted'
        WHERE run_id = ${recipient.execution.runId}
      `;
      expect(yield* isRoomInvitationDeliveryLiveInTx(reverse!.commandId)).toBe(false);
      yield* sql`
        UPDATE exodus_runs SET status = 'running'
        WHERE run_id = ${recipient.execution.runId}
      `;

      const replacement = CommandId.make("room-delivery:fixture-retry:1");
      const replacementRun = RunId.make("invite:fixture-retried-provider");
      yield* sql`
        UPDATE exodus_runs SET status = 'interrupted'
        WHERE run_id = ${recipient.execution.runId}
      `;
      yield* sql`
        INSERT INTO exodus_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id
        ) VALUES (
          ${replacementRun}, ${recipient.threadId}, 2, 'pi', 'running', ${JOURNEY_TIME},
          json_object('userMessageId', ${delivery!.commandId}), ${DEFAULT_PI_INSTANCE}
        )
      `;
      // Exact command remains the same, but a different Run cannot reactivate the reply.
      expect(yield* isRoomInvitationDeliveryLiveInTx(reverse!.commandId)).toBe(false);
      yield* sql`
        UPDATE exodus_recipient_deliveries SET command_id = ${replacement}
        WHERE delivery_id = ${delivery!.deliveryId}
      `;
      yield* sql`
        UPDATE exodus_runs SET payload_json = json_object('userMessageId', ${replacement})
        WHERE run_id = ${replacementRun}
      `;
      // A newly valid native retry under the same stable Delivery still cannot inherit it.
      expect(yield* isRoomInvitationDeliveryLiveInTx(replacement)).toBe(true);
      expect(yield* isRoomInvitationDeliveryLiveInTx(reverse!.commandId)).toBe(false);
      yield* sql`
        UPDATE exodus_recipient_deliveries SET command_id = ${delivery!.commandId}
        WHERE delivery_id = ${delivery!.deliveryId}
      `;
      yield* sql`DELETE FROM exodus_runs WHERE run_id = ${replacementRun}`;
      yield* sql`
        UPDATE exodus_runs SET status = 'running'
        WHERE run_id = ${recipient.execution.runId}
      `;
      expect(yield* isRoomInvitationDeliveryLiveInTx(reverse!.commandId)).toBe(true);

      const publication = {
        roomId: room.roomId,
        botId: target.botId,
        bindingId: delivery!.bindingId,
        bindingGeneration: delivery!.frozenInput.bindingGeneration,
        nativeThreadId: delivery!.threadId,
        nativeRunId: recipient.execution.runId,
      };
      yield* sql`
        UPDATE exodus_runs SET status = 'interrupted'
        WHERE run_id = ${recipient.execution.runId}
      `;
      const delayed = yield* beginRoomReply({
        ...publication,
        nativeMessageId: NativeMessageId.make("fixture-late-first-prefix"),
        bodyText: "Do not open a new Room message after the run stops.",
      });
      expect(delayed.kind).toBe("room_publication_blocked");
      expect(
        (yield* listRoomTimelineMessages({ roomId: room.roomId })).some(
          (message) => message.bodyText === "Do not open a new Room message after the run stops.",
        ),
      ).toBe(false);
      yield* sql`
        UPDATE exodus_runs SET status = 'running'
        WHERE run_id = ${recipient.execution.runId}
      `;
      const active = yield* beginRoomReply({
        ...publication,
        nativeMessageId: NativeMessageId.make("fixture-visible-native-reply"),
        bodyText: "Visible prefix before withdrawal",
        replyToMessageId: result.messageId,
      });
      expect(active.kind).toBe("published");
      if (active.kind !== "published") return;
      const activeForRecovery = yield* beginRoomReply({
        ...publication,
        nativeMessageId: NativeMessageId.make("fixture-second-visible-native-reply"),
        bodyText: "Second visible prefix",
        replyToMessageId: result.messageId,
      });
      expect(activeForRecovery.kind).toBe("published");
      if (activeForRecovery.kind !== "published") return;

      // A projected system/native chat with no delivery prefix retains ordinary
      // authorization; a native Room delivery ID with no row does not.
      yield* sql`
        UPDATE exodus_runs
        SET payload_json = json_set(payload_json, '$.userMessageId', 'room-delivery:fixture-missing:0')
        WHERE run_id = ${recipient.execution.runId}
      `;
      expect(yield* auth.authorizeExecution(recipient)).toMatchObject({ decision: "deny" });
      yield* sql`
        UPDATE exodus_runs
        SET payload_json = json_set(payload_json, '$.userMessageId', 'fixture-native-normal-turn')
        WHERE run_id = ${recipient.execution.runId}
      `;
      expect(yield* auth.authorizeExecution(recipient)).toMatchObject({ decision: "allow" });
      yield* sql`
        UPDATE exodus_runs
        SET payload_json = json_set(payload_json, '$.userMessageId', ${delivery!.commandId})
        WHERE run_id = ${recipient.execution.runId}
      `;

      const [job] = yield* sql<{ id: string; requestJson: string }>`
        SELECT effect_id AS id, payload_json AS requestJson
        FROM exodus_effect_outbox WHERE effect_type = 'exodus.native.dispatch'
          AND json_extract(payload_json, '$.message.messageId') = ${delivery!.commandId}
      `;
      expect(job).toBeDefined();
      const request = yield* decodeDispatchEffect(job!.requestJson);

      // Deliberately revoke only the issuer (the target still has a valid grant).
      yield* sql`
        UPDATE exodus_bot_project_grants SET status = 'revoked', revision = revision + 1
        WHERE bot_id = ${issuer.botId} AND project_id = ${PROJECT_ALPHA}
      `;
      expect(yield* auth.authorizeExecution(recipient)).toMatchObject({ decision: "deny" });
      expect(yield* isRoomInvitationDeliveryLiveInTx(reverse!.commandId)).toBe(false);
      expect(
        yield* Effect.result(publishRoomDiscussionReply(recipient, publicMessage)),
      ).toMatchObject({ _tag: "Failure", failure: { _tag: "permission_denied" } });
      // The test supplied the authorized projection without executing the original
      // outbox lease; restore its pre-claim fixture status for recovery below.
      yield* sql`
        UPDATE exodus_recipient_deliveries SET status = ${delivery!.status}
        WHERE delivery_id = ${delivery!.deliveryId}
      `;
      const staleDelta = yield* updatePublishingRoomReply({
        ...publication,
        messageId: active.message.messageId,
        bodyText: "Do not publish this late delta",
      });
      expect(staleDelta).toMatchObject({
        kind: "room_publication_blocked",
        reason: "invitation_revoked",
      });

      const recovery = yield* RoomRecoveryService;
      yield* recovery.reconcile({ roomId: room.roomId });
      const prefix = (yield* listRoomTimelineMessages({ roomId: room.roomId })).filter(
        (message) => message.nativeSource?.runId === recipient.execution.runId,
      );
      expect(
        prefix.map(({ bodyText, publicationStatus, seq }) => ({
          bodyText,
          publicationStatus,
          seq,
        })),
      ).toEqual([
        {
          bodyText: active.message.bodyText,
          publicationStatus: "interrupted",
          seq: active.message.seq,
        },
        {
          bodyText: activeForRecovery.message.bodyText,
          publicationStatus: "interrupted",
          seq: activeForRecovery.message.seq,
        },
      ]);
      expect(
        (yield* commitRoomReply({
          ...publication,
          messageId: active.message.messageId,
          bodyText: "Do not finish this stale Room reply",
        })).kind,
      ).toBe("room_publication_blocked");

      // Terminal replay also encounters a never-published late native assistant block.
      yield* sql`
        INSERT INTO exodus_messages (
          message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES ('fixture-late-assistant', ${delivery!.threadId}, ${recipient.execution.runId},
          'assistant', 0, ${JOURNEY_TIME}, ${JOURNEY_TIME}, json_object('text', 'Late private fixture tail'))
      `;
      yield* sql`
        UPDATE exodus_runs SET status = 'completed'
        WHERE run_id = ${recipient.execution.runId}
      `;
      yield* reconcileFinishedRoomReplies({ roomId: room.roomId });
      const replayed = (yield* listRoomTimelineMessages({ roomId: room.roomId })).filter(
        (message) => message.nativeSource?.runId === recipient.execution.runId,
      );
      expect(replayed).toEqual(prefix);
      expect(
        yield* sql`
        SELECT publication_status AS status FROM exodus_source_refs
        WHERE source_id IN (${active.message.sourceId}, ${activeForRecovery.message.sourceId})
      `,
      ).toEqual([{ status: "interrupted" }, { status: "interrupted" }]);
      yield* sql`
        UPDATE exodus_runs SET status = 'running'
        WHERE run_id = ${recipient.execution.runId}
      `;
      yield* dispatchRoomDelivery(
        { id: job!.id, threadId: delivery!.threadId, request },
        () => Effect.die("Revoked invitation attempted to dispatch"),
        "1 second",
      );
      const rejected = yield* readRoomDelivery({
        roomId: room.roomId,
        deliveryId: result.deliveryId,
      });
      expect(rejected).toMatchObject({ status: "rejected", errorCode: "target_invalidated" });
      const replay = yield* Effect.result(
        invokeRoomMemberInvitation(sender, target.botId, question, true),
      );
      expect(replay).toMatchObject({ _tag: "Failure" });

      // Re-granting the same Project must not revive an invitation admitted under the prior grant.
      yield* sql`
        UPDATE exodus_bot_project_grants SET status = 'active', revision = revision + 1
        WHERE bot_id = ${issuer.botId} AND project_id = ${PROJECT_ALPHA}
      `;
      expect(yield* auth.authorizeExecution(recipient)).toMatchObject({ decision: "deny" });

      expect(yield* isRoomInvitationDeliveryLiveInTx(reverse!.commandId)).toBe(false);
      const [reverseJob] = yield* sql<{ id: string; requestJson: string }>`
        SELECT effect_id AS id, payload_json AS requestJson
        FROM exodus_effect_outbox WHERE effect_type = 'exodus.native.dispatch'
          AND json_extract(payload_json, '$.message.messageId') = ${reverse!.commandId}
      `;
      expect(reverseJob).toBeDefined();
      const reverseRequest = yield* decodeDispatchEffect(reverseJob!.requestJson);
      expect(reverseRequest.message.text).toContain("attributed public Room reply");
      expect(reverseRequest.message.text).not.toContain(publicMessage);
      yield* dispatchRoomDelivery(
        { id: reverseJob!.id, threadId: reverse!.threadId, request: reverseRequest },
        () => Effect.die("Revoked discussion attempted to dispatch a return"),
        "1 second",
      );
      expect(
        yield* readRoomDelivery({ roomId: room.roomId, deliveryId: reply.deliveryId }),
      ).toMatchObject({
        status: "rejected",
        errorCode: "target_invalidated",
      });

      // Make native retry reconciliation unambiguously reach the retryable failed-start branch.
      yield* recordNativeCommandReceipt({
        commandId: nativeDispatchCommandId(job!.id),
        commandType: "message.dispatch",
        threadId: delivery!.threadId,
        status: "accepted",
      });
      yield* sql`
        UPDATE exodus_runs SET status = 'failed' WHERE run_id = ${recipient.execution.runId}
      `;
      const retried = yield* Effect.result(
        dispatchAsHuman({
          command: RoomRetryDeliveryCommand,
          requestId: RequestId.make("grant-revocation:retry"),
          payload: { roomId: room.roomId, deliveryId: result.deliveryId },
        }),
      );
      const rejectedRetry =
        retried._tag === "Failure"
          ? retried.failure
          : retried.success.outcome.kind === "error"
            ? retried.success.outcome.error
            : undefined;
      expect(rejectedRetry).toMatchObject({ _tag: "target_invalidated" });
      const [count] = yield* sql<{ effects: number }>`
        SELECT COUNT(*) AS effects FROM exodus_effect_outbox
        WHERE thread_id = ${delivery!.threadId} AND effect_type = 'exodus.native.dispatch'
      `;
      expect(count?.effects).toBe(1);
    }).pipe(Effect.provide(makeJourneyLayer())),
);
