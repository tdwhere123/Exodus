import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  BindingId,
  BotId,
  PositiveInt,
  ProjectId,
  RequestId,
  Revision,
  SourceId,
  CommandId,
  DeliveryId,
  RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { projectGrantAllows } from "../project-grants/ProjectGrants.ts";

export const RoomInvitationOrigin = Schema.Struct({
  issuerBotId: BotId,
  issuerBindingId: BindingId,
  issuerGeneration: PositiveInt,
  issuerMemberRevision: Revision,
  humanSourceId: SourceId,
  humanRevision: Revision,
  projectId: Schema.NullOr(ProjectId),
  issuerGrantRevision: Schema.NullOr(Revision),
  recipientGrantRevision: Schema.NullOr(Revision),
  allowReply: Schema.optionalKey(Schema.Boolean),
  autonomousGrantId: Schema.optionalKey(RequestId),
  parentDeliveryId: Schema.optionalKey(DeliveryId),
  parentCommandId: Schema.optionalKey(CommandId),
  parentRunId: Schema.optionalKey(RunId),
});

/**
 * The coordinator may go idle after admission. A human decision stays bound to
 * the accepted recipients. Autonomous authority must still match the exact
 * grant that reserved the dispatch, even if another grant replaced it.
 */
const readInvitationWitnessInTx = Effect.fn("RoomInvitation.deliveryWitness")(function* (
  commandId: CommandId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [delivery] = yield* sql<{
    allowed: number;
    parentCommandId: CommandId | null;
    parentDeliveryId: DeliveryId | null;
  }>`
      SELECT CASE
        WHEN invite.author_kind = 'user'
          THEN json_type(delivery.frozen_input_json, '$.invitationOrigin') IS NULL
        WHEN invite.author_kind <> 'bot'
          OR json_type(delivery.frozen_input_json, '$.invitationOrigin') IS NOT 'object'
          THEN 0
        ELSE EXISTS (
          SELECT 1
          FROM json_each(delivery.frozen_input_json) AS origin
          JOIN exodus_rooms AS room ON room.room_id = delivery.room_id
          JOIN exodus_room_messages AS human
            ON human.room_id = room.room_id AND human.message_id = invite.reply_to_message_id
          JOIN exodus_source_refs AS human_source ON human_source.source_id = human.source_id
          JOIN exodus_source_refs AS invite_source ON invite_source.source_id = invite.source_id
          JOIN exodus_room_members AS issuer_member
            ON issuer_member.room_id = room.room_id AND issuer_member.bot_id = invite.author_bot_id
          JOIN exodus_room_members AS recipient_member
            ON recipient_member.room_id = room.room_id AND recipient_member.bot_id = delivery.recipient_bot_id
          JOIN exodus_bots AS issuer ON issuer.bot_id = issuer_member.bot_id
          JOIN exodus_bots AS recipient ON recipient.bot_id = recipient_member.bot_id
          JOIN exodus_execution_bindings AS issuer_binding
            ON issuer_binding.binding_id = json_extract(origin.value, '$.issuerBindingId')
          JOIN exodus_execution_bindings AS target_binding
            ON target_binding.binding_id = delivery.binding_id
          WHERE origin.key = 'invitationOrigin' AND origin.type = 'object'
            AND room.project_id IS json_extract(origin.value, '$.projectId')
            AND (json_type(origin.value, '$.autonomousGrantId') IS NULL OR EXISTS (
              SELECT 1 FROM exodus_room_invitation_grants AS authority
              WHERE authority.room_id = room.room_id AND authority.bot_id = recipient.bot_id
                AND authority.grant_id = json_extract(origin.value, '$.autonomousGrantId')
            ))
            AND invite.publication_status = 'committed'
            AND invite.revision = delivery.message_revision
            AND invite_source.publication_status = 'committed' AND invite_source.deleted_at IS NULL
            AND invite_source.revision = invite.revision
            AND invite_source.author_kind = 'bot' AND invite_source.author_bot_id = issuer.bot_id
            AND human.author_kind = 'user' AND human.publication_status = 'committed'
            AND human.revision = json_extract(origin.value, '$.humanRevision')
            AND human_source.source_id = json_extract(origin.value, '$.humanSourceId')
            AND human_source.publication_status = 'committed' AND human_source.deleted_at IS NULL
            AND human_source.author_kind = 'user' AND human_source.revision = human.revision
            AND issuer_member.status = 'active' AND recipient_member.status = 'active'
            AND issuer_member.revision = json_extract(origin.value, '$.issuerMemberRevision')
            AND recipient_member.revision = json_extract(delivery.frozen_input_json, '$.memberRevision')
            AND issuer.bot_id = json_extract(origin.value, '$.issuerBotId')
            AND issuer.bot_id <> recipient.bot_id
            AND issuer.lifecycle = 'active' AND issuer.deletion_barrier_at IS NULL
            AND recipient.lifecycle = 'active' AND recipient.deletion_barrier_at IS NULL
            AND issuer_binding.kind = 'room_member' AND target_binding.kind = 'room_member'
            AND issuer_binding.bot_id = issuer.bot_id AND target_binding.bot_id = recipient.bot_id
            AND issuer_binding.conversation_id = room.conversation_id
            AND target_binding.conversation_id = room.conversation_id
            AND issuer_binding.project_id IS room.project_id AND target_binding.project_id IS room.project_id
            AND issuer_binding.generation = json_extract(origin.value, '$.issuerGeneration')
            AND target_binding.generation = delivery.binding_generation
            AND issuer_binding.status = 'valid' AND target_binding.status = 'valid'
            AND (SELECT COUNT(*) FROM exodus_current_bindings AS pointer
              WHERE pointer.binding_kind = 'room_member' AND pointer.conversation_id = room.conversation_id
                AND pointer.scope_project_id IS room.project_id
                AND ((pointer.bot_id = issuer.bot_id AND pointer.binding_id = issuer_binding.binding_id)
                  OR (pointer.bot_id = recipient.bot_id AND pointer.binding_id = target_binding.binding_id))
            ) = 2
            AND (room.project_id IS NULL OR (
              EXISTS (SELECT 1 FROM exodus_projects WHERE project_id = room.project_id
                AND deleted_at IS NULL AND archived_at IS NULL)
              AND
              ${projectGrantAllows(sql, sql`issuer.bot_id`, sql`room.project_id`, "read", sql`json_extract(origin.value, '$.issuerGrantRevision')`)}
              AND ${projectGrantAllows(sql, sql`recipient.bot_id`, sql`room.project_id`, "read", sql`json_extract(origin.value, '$.recipientGrantRevision')`)}
            ))
        )
        END AS allowed,
        json_extract(delivery.frozen_input_json, '$.invitationOrigin.parentDeliveryId') AS parentDeliveryId,
        parent.command_id AS parentCommandId
      FROM exodus_recipient_deliveries AS delivery
      JOIN exodus_room_messages AS invite
        ON invite.room_id = delivery.room_id AND invite.message_id = delivery.message_id
      LEFT JOIN exodus_recipient_deliveries AS parent
        ON parent.delivery_id = json_extract(delivery.frozen_input_json, '$.invitationOrigin.parentDeliveryId')
        AND parent.command_id = json_extract(delivery.frozen_input_json, '$.invitationOrigin.parentCommandId')
        AND parent.room_id = delivery.room_id
        AND parent.recipient_bot_id = invite.author_bot_id
        AND parent.binding_id = json_extract(delivery.frozen_input_json, '$.invitationOrigin.issuerBindingId')
        AND json_extract(parent.frozen_input_json, '$.invitationOrigin.issuerBotId') = delivery.recipient_bot_id
        AND json_extract(parent.frozen_input_json, '$.invitationOrigin.issuerBindingId') = delivery.binding_id
        AND json_extract(parent.frozen_input_json, '$.invitationOrigin.humanSourceId')
          = json_extract(delivery.frozen_input_json, '$.invitationOrigin.humanSourceId')
        AND json_type(parent.frozen_input_json, '$.invitationOrigin.allowReply') = 'true'
        AND json_type(parent.frozen_input_json, '$.invitationOrigin.parentDeliveryId') IS NULL
        AND parent.status IN ('dispatching', 'native_accepted')
        AND EXISTS (
          SELECT 1 FROM exodus_runs AS parent_run
          JOIN exodus_execution_bindings AS parent_binding ON parent_binding.binding_id = parent.binding_id
          WHERE parent_run.thread_id = parent_binding.thread_id
            AND parent_run.run_id = json_extract(delivery.frozen_input_json, '$.invitationOrigin.parentRunId')
            AND json_extract(parent_run.payload_json, '$.userMessageId') = parent.command_id
            AND parent_run.status IN ('starting', 'running', 'waiting', 'completed')
        )
      WHERE delivery.command_id = ${commandId}
    `;
  return delivery;
});

export const isRoomInvitationDeliveryLiveInTx = Effect.fn("RoomInvitation.deliveryLive")(function* (
  commandId: CommandId,
) {
  const delivery = yield* readInvitationWitnessInTx(commandId);
  if (delivery?.allowed !== 1) return false;
  if (delivery.parentDeliveryId === null) return true;
  if (delivery.parentCommandId === null) return false;
  const parent = yield* readInvitationWitnessInTx(delivery.parentCommandId);
  return parent?.allowed === 1 && parent.parentDeliveryId === null;
});

export const isRoomInvitationRunLiveInTx = (
  kind: ExecutionCallerContext["kind"],
  nativeMessageId: string | null,
) =>
  kind === "room_member" && nativeMessageId?.startsWith("room-delivery:")
    ? isRoomInvitationDeliveryLiveInTx(CommandId.make(nativeMessageId))
    : Effect.succeed(true);

/**
 * Publications run on both live Room observation and terminal replay. Resolve the
 * exact native Run trigger (with its durable delivery witness if the projection
 * is unavailable), not a recent Room message or a model-authored citation.
 */
export const isRoomReplyRunLiveInTx = Effect.fn("RoomInvitation.replyRunLive")(function* (
  threadId: ThreadId,
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [anchor] = yield* sql<{
    readonly userMessageId: string | null;
    readonly runDefeated: number;
  }>`
    SELECT COALESCE(
      (SELECT json_extract(run.payload_json, '$.userMessageId')
        FROM exodus_runs AS run
        WHERE run.thread_id = ${threadId} AND run.run_id = ${runId}),
      (SELECT delivery.command_id FROM exodus_recipient_deliveries AS delivery
        WHERE delivery.native_thread_id = ${threadId} AND delivery.native_run_id = ${runId})
    ) AS userMessageId,
    EXISTS (
      SELECT 1 FROM exodus_runs AS run
      WHERE run.thread_id = ${threadId} AND run.run_id = ${runId}
        AND run.status IN ('failed', 'interrupted', 'cancelled', 'rolled_back')
    ) AS runDefeated
  `;
  if (anchor?.runDefeated === 1) return false;
  return yield* isRoomInvitationRunLiveInTx("room_member", anchor?.userMessageId ?? null);
});
