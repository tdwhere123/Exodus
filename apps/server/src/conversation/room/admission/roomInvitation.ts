import { MessageId } from "@exodus/contracts/conversation";
import {
  BotId,
  DeliveryId,
  PositiveInt,
  RequestId,
  type Revision,
  type SourceId,
} from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { SourceAuthorization } from "../../../access/disclosure/SourceAuthorization.ts";
import type { RoomInvitationOrigin } from "../../../access/disclosure/roomInvitationAuthority.ts";
import {
  RoomInviteMemberToolName,
  RoomInviteRosterToolName,
} from "../../../access/tool-policy/toolExposurePolicy.ts";
import { CommandAdmission } from "../../../execution/binding/CommandAdmission.ts";
import { readInternalReceipt } from "../../../protocol/command/CommandReceipts.ts";
import { mainMessageDigest } from "../../../source/reader/mainMessageSources.ts";
import {
  readToolExecutionCaller,
  type ToolExecutionCredential,
} from "../../../source/reader/personaAccess.ts";
import { readRoomByConversationIdInTx } from "../crud/roomStore.ts";
import {
  admitRecipient,
  discardUnboundRoomScratch,
  publishRoomMessage,
  revalidateRoomMember,
} from "./roomAdmission.ts";
import {
  invalidRoomTarget,
  prepareRoomMemberExecution,
  readRoomMemberTarget,
} from "./roomMemberBindings.ts";

const denied = { _tag: "permission_denied" } as const;
const fault = { _tag: "internal_fault" } as const;
const invitationBody = "Please respond to the Room message this invitation replies to.";
const EligibleRecipient = Schema.Struct({ botId: BotId, name: Schema.String });
export const RoomInvitationResult = Schema.Struct({
  state: Schema.Literal("accepted"),
  messageId: MessageId,
  deliveryId: DeliveryId,
});
export const RoomInvitationRoster = Schema.Struct({
  state: Schema.Literal("eligible"),
  members: Schema.Array(EligibleRecipient),
});

const readHumanTurn = Effect.fn("RoomInvitation.readHumanTurn")(function* (
  authorization: SourceAuthorization["Service"],
  credential: ToolExecutionCredential,
  toolName:
    | typeof RoomInviteMemberToolName
    | typeof RoomInviteRosterToolName = RoomInviteMemberToolName,
) {
  // This API rechecks the real Run, model, snapshot ceiling and live scoping.
  const caller = yield* readToolExecutionCaller(authorization, credential, toolName);
  if (caller?.kind !== "room_member") return yield* Effect.fail(denied);

  const room = yield* readRoomByConversationIdInTx(caller.conversationId).pipe(
    Effect.mapError((error) => (error._tag === "SqlError" ? error : fault)),
  );
  if (
    room === undefined ||
    room.coordinatorBotId !== caller.botId ||
    room.projectId !== caller.projectId
  ) {
    return yield* Effect.fail(denied);
  }
  const sql = yield* SqlClient.SqlClient;
  const [human] = yield* sql<{
    readonly messageId: MessageId;
    readonly sourceId: SourceId;
    readonly revision: Revision;
    readonly issuerMemberRevision: Revision;
    readonly issuerGrantRevision: Revision | null;
  }>`
    SELECT message.message_id AS messageId, message.source_id AS sourceId, message.revision,
           member.revision AS issuerMemberRevision, issuer_grant.revision AS issuerGrantRevision
    FROM exodus_runs AS run
    JOIN exodus_threads AS thread ON thread.thread_id = run.thread_id
    JOIN exodus_recipient_deliveries AS delivery
      ON delivery.command_id = json_extract(run.payload_json, '$.userMessageId')
    JOIN exodus_messages AS native
      ON native.thread_id = thread.thread_id AND native.message_id = delivery.command_id
    JOIN exodus_room_messages AS message
      ON message.message_id = delivery.message_id AND message.room_id = delivery.room_id
    JOIN exodus_source_refs AS source ON source.source_id = message.source_id
    JOIN exodus_room_members AS member
      ON member.room_id = message.room_id AND member.bot_id = delivery.recipient_bot_id
    JOIN exodus_current_bindings AS pointer ON pointer.binding_id = delivery.binding_id
    LEFT JOIN exodus_bot_project_grants AS issuer_grant
      ON issuer_grant.bot_id = member.bot_id AND issuer_grant.project_id = ${caller.projectId}
        AND issuer_grant.status = 'active'
    WHERE run.thread_id = ${credential.threadId} AND run.run_id = ${credential.execution.runId}
      AND run.status IN ('starting', 'running', 'waiting')
      AND thread.interaction_mode = 'default' AND thread.deleted_at IS NULL AND thread.archived_at IS NULL
      AND native.role = 'user' AND json_extract(native.payload_json, '$.createdBy') = 'user'
      AND json_extract(native.payload_json, '$.scheduledTaskId') IS NULL
      AND json_extract(native.payload_json, '$.linkedSender') IS NULL
      AND json_extract(native.payload_json, '$.senderThreadId') IS NULL
      AND delivery.status IN ('dispatching', 'native_accepted')
      AND delivery.room_id = ${room.roomId} AND delivery.recipient_bot_id = ${caller.botId}
      AND delivery.binding_id = ${caller.bindingId} AND delivery.binding_generation = ${caller.generation}
      AND pointer.conversation_id = ${caller.conversationId} AND pointer.binding_kind = 'room_member'
      AND pointer.scope_project_id IS ${caller.projectId} AND pointer.bot_id = ${caller.botId}
      AND member.status = 'active' AND (${caller.projectId} IS NULL OR issuer_grant.revision IS NOT NULL)
      AND message.author_kind = 'user' AND message.publication_status = 'committed'
      AND message.revision = delivery.message_revision
      AND source.author_kind = 'user' AND source.publication_status = 'committed'
      AND source.deleted_at IS NULL AND source.revision = message.revision
  `;
  if (human === undefined) return yield* Effect.fail(denied);
  const origin = {
    issuerBotId: caller.botId,
    issuerBindingId: caller.bindingId,
    issuerGeneration: PositiveInt.make(caller.generation),
    issuerMemberRevision: human.issuerMemberRevision,
    humanSourceId: human.sourceId,
    humanRevision: human.revision,
    projectId: caller.projectId,
    issuerGrantRevision: human.issuerGrantRevision,
  } satisfies Omit<typeof RoomInvitationOrigin.Type, "recipientGrantRevision">;

  return { room, messageId: human.messageId, origin };
});

type HumanTurn = Effect.Success<ReturnType<typeof readHumanTurn>>;

const readEligibleRecipients = Effect.fn("RoomInvitation.readEligibleRecipients")(function* (
  { room, messageId, origin }: HumanTurn,
  recipientBotId?: BotId,
  limit = 32,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<typeof EligibleRecipient.Type & { readonly grantRevision: Revision | null }>`
    SELECT bot.bot_id AS botId, bot.name, recipient_grant.revision AS grantRevision
    FROM exodus_room_members AS member
    JOIN exodus_bots AS bot ON bot.bot_id = member.bot_id
    LEFT JOIN exodus_bot_project_grants AS recipient_grant
      ON recipient_grant.bot_id = bot.bot_id AND recipient_grant.project_id = ${origin.projectId}
        AND recipient_grant.status = 'active'
    WHERE member.room_id = ${room.roomId} AND member.status = 'active'
      AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL AND bot.bot_id <> ${origin.issuerBotId}
      AND (${recipientBotId ?? null} IS NULL OR bot.bot_id = ${recipientBotId ?? null})
      AND NOT EXISTS (
        SELECT 1 FROM exodus_recipient_deliveries AS delivery WHERE delivery.message_id = ${messageId}
          AND delivery.recipient_bot_id = bot.bot_id
      )
      AND (${origin.projectId} IS NULL OR recipient_grant.revision IS NOT NULL)
    ORDER BY member.joined_at, bot.bot_id LIMIT ${limit}
  `;
});

const readAuthorizedTurn = Effect.fn("RoomInvitation.readAuthorizedTurn")(function* (
  authorization: SourceAuthorization["Service"],
  credential: ToolExecutionCredential,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(readHumanTurn(authorization, credential));
});

const invitationRequestId = (turn: HumanTurn) =>
  RequestId.make("invite:" + mainMessageDigest(JSON.stringify([turn.room.roomId, turn.messageId])));
const encodeInvitation = Schema.encodeEffect(RoomInvitationResult);
const decodeInvitation = Schema.decodeUnknownEffect(RoomInvitationResult);

export const readRoomInvitationRoster = Effect.fn("RoomInvitation.readRoster")(function* (
  credential: ToolExecutionCredential,
  limit?: number,
) {
  const authorization = yield* SourceAuthorization;
  const sql = yield* SqlClient.SqlClient;
  return yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const turn = yield* readHumanTurn(authorization, credential, RoomInviteRosterToolName);
        const receipt = yield* readInternalReceipt(sql, invitationRequestId(turn)).pipe(
          Effect.mapError(() => fault),
        );
        const members =
          receipt === undefined ? yield* readEligibleRecipients(turn, undefined, limit) : [];
        return {
          state: "eligible",
          members: members.map(({ botId, name }) => ({ botId, name })),
        } as const;
      }),
    )
    .pipe(NodeSqliteClient.readOnly);
});

export const invokeRoomMemberInvitation = Effect.fn("RoomInvitation.invoke")(function* (
  credential: ToolExecutionCredential,
  recipientBotId: BotId,
  allowReply?: boolean,
) {
  const authorization = yield* SourceAuthorization;
  const turn = yield* readAuthorizedTurn(authorization, credential);
  const [eligible] = yield* readEligibleRecipients(turn, recipientBotId);
  if (eligible === undefined) return yield* Effect.fail(denied);
  const origin = {
    ...turn.origin,
    recipientGrantRevision: eligible.grantRevision,
    ...(allowReply === true ? { allowReply: true } : {}),
  };
  const bodyText =
    allowReply === true
      ? invitationBody +
        " Acknowledge or send one public reply to the inviting Bot through exodus_room_reply_to_inviter."
      : invitationBody;
  const target = yield* readRoomMemberTarget(turn.room, recipientBotId, turn.origin.projectId);
  if (target.projectId !== turn.origin.projectId) return yield* Effect.fail(denied);
  // One decision slot for the human turn, not per target, native Run or model tool call.
  const requestId = invitationRequestId(turn);
  const sql = yield* SqlClient.SqlClient;
  const stored = yield* readInternalReceipt(sql, requestId).pipe(Effect.mapError(() => fault));
  // A committed decision does not need a new model/workspace preparation to replay.
  // Admission still checks its fingerprint and live authority in the receipt transaction.
  const prepared =
    stored === undefined
      ? yield* prepareRoomMemberExecution(turn.room, target, bodyText)
      : undefined;
  const revalidateInvitation = Effect.gen(function* () {
    const live = yield* readHumanTurn(authorization, credential);
    const [liveRecipient] = yield* readEligibleRecipients(live, recipientBotId);
    if (
      live.room.roomId !== turn.room.roomId ||
      live.room.revision !== turn.room.revision ||
      live.messageId !== turn.messageId ||
      live.origin.humanRevision !== turn.origin.humanRevision ||
      live.origin.humanSourceId !== turn.origin.humanSourceId ||
      live.origin.issuerMemberRevision !== turn.origin.issuerMemberRevision ||
      live.origin.issuerGrantRevision !== origin.issuerGrantRevision ||
      liveRecipient === undefined ||
      liveRecipient.grantRevision !== origin.recipientGrantRevision
    ) {
      return yield* Effect.fail(denied);
    }
    return live;
  });
  const admission = yield* CommandAdmission;
  const receipt = yield* admission
    .admitInternal(
      {
        requestId,
        command: "room.member.invite",
        payload: { recipientBotId, origin },
        encodeValue: encodeInvitation,
      },
      Effect.gen(function* () {
        if (prepared === undefined) return yield* Effect.fail(fault);
        // authorize has revalidated this turn in the same receipt transaction.
        yield* revalidateRoomMember(turn.room, prepared, turn.origin.projectId);
        const message = yield* publishRoomMessage(turn.room, requestId, {
          author: { kind: "bot", botId: turn.origin.issuerBotId },
          mentions: [{ kind: "bot", botId: recipientBotId }],
          replyToMessageId: turn.messageId,
          bodyText,
        });
        const { delivery, changes, effect } = yield* admitRecipient(
          turn.room,
          message,
          prepared,
          requestId,
          {},
          origin,
        );
        return {
          value: {
            state: "accepted",
            messageId: message.messageId,
            deliveryId: delivery.deliveryId,
          } as const,
          changes: [
            { kind: "upsert", entity: { entity: "room_message", value: message } },
            ...changes,
          ],
          effects: [effect],
        } as const;
      }),
      revalidateInvitation.pipe(Effect.asVoid),
    )
    .pipe(
      Effect.ensuring(prepared === undefined ? Effect.void : discardUnboundRoomScratch(prepared)),
    );
  if (receipt.outcome.kind === "error") return yield* Effect.fail(receipt.outcome.error);

  // For replay, receipts remain immutable, but the right to receive them can lapse.
  const fresh = yield* readAuthorizedTurn(authorization, credential);
  if (
    fresh.messageId !== turn.messageId ||
    fresh.origin.humanRevision !== origin.humanRevision ||
    fresh.origin.issuerGrantRevision !== origin.issuerGrantRevision
  )
    return yield* Effect.fail(invalidRoomTarget);
  return yield* decodeInvitation(receipt.outcome.value).pipe(Effect.mapError(() => fault));
});
