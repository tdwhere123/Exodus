import { MessageId } from "@exodus/contracts/conversation";
import { CommandId, RequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  isRoomInvitationDeliveryLiveInTx,
  type RoomInvitationOrigin,
} from "../../../access/disclosure/roomInvitationAuthority.ts";
import { SourceAuthorization } from "../../../access/disclosure/SourceAuthorization.ts";
import { RoomReplyToInviterToolName } from "../../../access/tool-policy/toolExposurePolicy.ts";
import { CommandAdmission } from "../../../execution/binding/CommandAdmission.ts";
import { mainMessageDigest } from "../../../source/reader/mainMessageSources.ts";
import {
  readToolExecutionCaller,
  type ToolExecutionCredential,
} from "../../../source/reader/personaAccess.ts";
import { readRoomByConversationIdInTx } from "../crud/roomStore.ts";
import { readRoomDelivery } from "../delivery/roomDeliveryControl.ts";
import {
  admitRecipient,
  discardUnboundRoomScratch,
  publishRoomMessage,
  revalidateRoomMember,
  roomDeliveryPrompt,
} from "./roomAdmission.ts";
import { RoomInvitationResult } from "./roomInvitation.ts";
import { prepareRoomMemberExecution, readRoomMemberTarget } from "./roomMemberBindings.ts";

const denied = { _tag: "permission_denied" } as const;
const fault = { _tag: "internal_fault" } as const;
export const RoomPublicReplyText = Schema.Trimmed.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(2048),
);
const isPublicReplyText = Schema.is(RoomPublicReplyText);
const encodeResult = Schema.encodeEffect(RoomInvitationResult);
const decodeResult = Schema.decodeUnknownEffect(RoomInvitationResult);

const readReplyGrant = Effect.fn("RoomDiscussionReply.readGrant")(function* (
  authorization: SourceAuthorization["Service"],
  credential: ToolExecutionCredential,
) {
  const caller = yield* readToolExecutionCaller(
    authorization,
    credential,
    RoomReplyToInviterToolName,
  );
  if (caller?.kind !== "room_member") return yield* Effect.fail(denied);
  const room = yield* readRoomByConversationIdInTx(caller.conversationId).pipe(
    Effect.mapError((error) => (error._tag === "SqlError" ? error : fault)),
  );
  if (room === undefined || room.projectId !== caller.projectId) return yield* Effect.fail(denied);

  const sql = yield* SqlClient.SqlClient;
  const [anchor] = yield* sql<{ commandId: CommandId; rootMessageId: MessageId }>`
    SELECT d.command_id AS commandId, invite.reply_to_message_id AS rootMessageId
    FROM orchestration_v2_projection_runs AS run
    JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = run.thread_id
    JOIN exodus_recipient_deliveries AS d
      ON d.command_id = json_extract(run.payload_json, '$.userMessageId')
    JOIN orchestration_v2_projection_messages AS native
      ON native.thread_id = run.thread_id AND native.message_id = d.command_id
    JOIN exodus_room_messages AS invite ON invite.message_id = d.message_id AND invite.room_id = d.room_id
    WHERE run.thread_id = ${credential.threadId} AND run.run_id = ${credential.execution.runId}
      AND run.status IN ('starting', 'running', 'waiting')
      AND thread.interaction_mode = 'default' AND thread.deleted_at IS NULL AND thread.archived_at IS NULL
      AND native.role = 'user' AND json_extract(native.payload_json, '$.createdBy') = 'agent'
      AND d.status IN ('dispatching', 'native_accepted')
      AND d.room_id = ${room.roomId} AND d.recipient_bot_id = ${caller.botId}
      AND d.binding_id = ${caller.bindingId} AND d.binding_generation = ${caller.generation}
      AND invite.author_kind = 'bot' AND invite.reply_to_message_id IS NOT NULL
  `;
  if (anchor === undefined || !(yield* isRoomInvitationDeliveryLiveInTx(anchor.commandId)))
    return yield* Effect.fail(denied);
  const original = yield* readRoomDelivery({ commandId: anchor.commandId });
  const parent = original?.frozenInput.invitationOrigin;
  if (
    original === undefined ||
    parent?.allowReply !== true ||
    parent.parentDeliveryId !== undefined ||
    parent.issuerBotId === caller.botId
  )
    return yield* Effect.fail(denied);
  const origin: typeof RoomInvitationOrigin.Type = {
    issuerBotId: caller.botId,
    issuerBindingId: caller.bindingId,
    issuerGeneration: original.frozenInput.bindingGeneration,
    issuerMemberRevision: original.frozenInput.memberRevision,
    humanSourceId: parent.humanSourceId,
    humanRevision: parent.humanRevision,
    projectId: parent.projectId,
    issuerGrantRevision: parent.recipientGrantRevision,
    recipientGrantRevision: parent.issuerGrantRevision,
    parentDeliveryId: original.deliveryId,
    parentCommandId: original.commandId,
    parentRunId: credential.execution.runId,
  };
  return { parent, room, origin, rootMessageId: anchor.rootMessageId };
});

export const publishRoomDiscussionReply = Effect.fn("RoomDiscussionReply.publish")(function* (
  credential: ToolExecutionCredential,
  publicMessage: string,
) {
  if (!isPublicReplyText(publicMessage)) return yield* Effect.fail(denied);
  const sql = yield* SqlClient.SqlClient;
  const authorization = yield* SourceAuthorization;
  const grant = yield* sql.withTransaction(readReplyGrant(authorization, credential));
  const target = yield* readRoomMemberTarget(
    grant.room,
    grant.parent.issuerBotId,
    grant.parent.projectId,
  );
  if (
    target.bindingId !== grant.parent.issuerBindingId ||
    target.generation !== grant.parent.issuerGeneration ||
    target.memberRevision !== grant.parent.issuerMemberRevision ||
    target.projectId !== grant.parent.projectId
  )
    return yield* Effect.fail(denied);
  const prepared = yield* prepareRoomMemberExecution(
    grant.room,
    target,
    roomDeliveryPrompt(publicMessage, grant.origin),
  );
  const requestId = RequestId.make(
    "room-reply:" +
      mainMessageDigest(
        `${grant.room.roomId.length}:${grant.room.roomId}:${grant.origin.parentDeliveryId}`,
      ),
  );
  const admission = yield* CommandAdmission;
  const receipt = yield* admission
    .admitInternal(
      {
        requestId,
        command: "room.invitation.reply",
        payload: { bodyText: publicMessage, origin: grant.origin },
        encodeValue: encodeResult,
      },
      Effect.gen(function* () {
        const live = yield* readReplyGrant(authorization, credential);
        if (
          live.origin.parentDeliveryId !== grant.origin.parentDeliveryId ||
          live.origin.parentCommandId !== grant.origin.parentCommandId ||
          live.origin.parentRunId !== grant.origin.parentRunId ||
          live.room.roomId !== grant.room.roomId ||
          live.rootMessageId !== grant.rootMessageId
        )
          return yield* Effect.fail(denied);
        yield* revalidateRoomMember(live.room, prepared, live.origin.projectId);
        // This is an explicit public Room publication by B, not a partial Pi response or private prompt.
        const message = yield* publishRoomMessage(live.room, requestId, {
          author: { kind: "bot", botId: live.origin.issuerBotId },
          mentions: [{ kind: "bot", botId: live.parent.issuerBotId }],
          replyToMessageId: live.rootMessageId,
          bodyText: publicMessage,
        });
        const { delivery, changes, effect } = yield* admitRecipient(
          live.room,
          message,
          prepared,
          requestId,
          {},
          live.origin,
        );
        return {
          value: {
            state: "accepted",
            messageId: message.messageId,
            deliveryId: delivery.deliveryId,
          },
          changes: [
            { kind: "upsert", entity: { entity: "room_message", value: message } },
            ...changes,
          ],
          effects: [effect],
        } as const;
      }),
    )
    .pipe(Effect.ensuring(discardUnboundRoomScratch(prepared)));
  if (receipt.outcome.kind === "error") return yield* Effect.fail(receipt.outcome.error);
  yield* sql.withTransaction(readReplyGrant(authorization, credential));
  return yield* decodeResult(receipt.outcome.value).pipe(Effect.mapError(() => fault));
});
