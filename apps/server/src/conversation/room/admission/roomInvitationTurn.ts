import {
  projectGrantAllows,
  projectGrantRevision,
} from "../../../access/project-grants/ProjectGrants.ts";
import type { MessageId, Room } from "@exodus/contracts/conversation";
import {
  BotId,
  type BindingId,
  type RunId,
  type ThreadId,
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
} from "../../../access/tool-policy/toolCatalog.ts";
import { readInternalReceipt } from "../../../protocol/command/UnifiedCommandReceiptStore.ts";
import { mainMessageDigest } from "../../../source/reader/mainMessageSources.ts";
import {
  readToolExecutionCaller,
  type ToolExecutionCredential,
} from "../../../source/reader/personaAccess.ts";
import { readRoomByConversationIdInTx } from "../crud/roomStore.ts";

const denied = { _tag: "permission_denied" } as const;
const fault = { _tag: "internal_fault" } as const;
const EligibleRecipient = Schema.Struct({ botId: BotId, name: Schema.String });
export const RoomInvitationRoster = Schema.Struct({
  state: Schema.Literal("eligible"),
  members: Schema.Array(EligibleRecipient),
});

export const readHumanTurn = Effect.fn("RoomInvitation.readHumanTurn")(function* (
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
  return yield* readInvitationTurn(
    room,
    credential.threadId,
    credential.execution.runId,
    caller.bindingId,
    caller.generation,
    false,
  );
});

// A human can decide after the coordinator has finished. Only the original Run
// attached to the original delivery is eligible, including on recovery.
export const readInvitationTurn = Effect.fn("RoomInvitation.readTurn")(function* (
  room: Room,
  threadId: ThreadId,
  runId: RunId,
  bindingId: BindingId,
  generation: number,
  allowCompleted: boolean,
) {
  const caller = {
    bindingId,
    generation,
    conversationId: room.conversationId,
    botId: room.coordinatorBotId,
    projectId: room.projectId,
  };
  const sql = yield* SqlClient.SqlClient;
  const [human] = yield* sql<{
    readonly messageId: MessageId;
    readonly sourceId: SourceId;
    readonly revision: Revision;
    readonly issuerMemberRevision: Revision;
    readonly issuerGrantRevision: Revision | null;
  }>`
    SELECT message.message_id AS messageId, message.source_id AS sourceId, message.revision,
           member.revision AS issuerMemberRevision, ${projectGrantRevision(sql, sql`member.bot_id`, sql`${caller.projectId}`, "read")} AS issuerGrantRevision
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
    JOIN exodus_execution_bindings AS binding ON binding.binding_id = pointer.binding_id
    JOIN exodus_bots AS issuer ON issuer.bot_id = member.bot_id
    WHERE run.thread_id = ${threadId} AND run.run_id = ${runId}
      AND (run.status IN ('starting', 'running', 'waiting') OR (${allowCompleted ? 1 : 0} = 1 AND run.status = 'completed'))
      AND (delivery.native_run_id IS NULL OR delivery.native_run_id = run.run_id)
      AND binding.thread_id = thread.thread_id AND binding.status = 'valid'
      AND binding.generation = delivery.binding_generation AND binding.bot_id = member.bot_id
      AND binding.project_id IS ${room.projectId} AND binding.conversation_id = ${room.conversationId}
      AND (${room.projectId} IS NULL OR EXISTS (
        SELECT 1 FROM exodus_projects WHERE project_id = ${room.projectId}
          AND deleted_at IS NULL AND archived_at IS NULL
      ))
      AND issuer.lifecycle = 'active' AND issuer.deletion_barrier_at IS NULL
      AND thread.interaction_mode = 'default' AND thread.deleted_at IS NULL AND thread.archived_at IS NULL
      AND native.role = 'user' AND json_extract(native.payload_json, '$.createdBy') = 'user'
      AND json_extract(native.payload_json, '$.linkedSender') IS NULL
      AND json_extract(native.payload_json, '$.senderThreadId') IS NULL
      AND delivery.status IN ('dispatching', 'native_accepted')
      AND delivery.room_id = ${room.roomId} AND delivery.recipient_bot_id = ${caller.botId}
      AND delivery.binding_id = ${caller.bindingId} AND delivery.binding_generation = ${caller.generation}
      AND json_extract(delivery.frozen_input_json, '$.memberRevision') = member.revision
      AND json_extract(delivery.frozen_input_json, '$.coordinatorBotId') = member.bot_id
      AND pointer.conversation_id = ${caller.conversationId} AND pointer.binding_kind = 'room_member'
      AND pointer.scope_project_id IS ${caller.projectId} AND pointer.bot_id = ${caller.botId}
      AND member.status = 'active' AND (${caller.projectId} IS NULL OR ${projectGrantAllows(sql, sql`member.bot_id`, sql`${caller.projectId}`, "read")})
      AND message.author_kind = 'user' AND message.publication_status = 'committed'
      AND NOT EXISTS (SELECT 1 FROM json_each(message.mentions_json) WHERE json_extract(value, '$.kind') = 'bot')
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

export const readEligibleRecipients = Effect.fn("RoomInvitation.readEligibleRecipients")(function* (
  { room, messageId, origin }: HumanTurn,
  recipientBotId?: BotId,
  limit = 32,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<
    typeof EligibleRecipient.Type & {
      readonly memberRevision: Revision;
      readonly grantRevision: Revision | null;
    }
  >`
    SELECT member.revision AS memberRevision, bot.bot_id AS botId, bot.name, ${projectGrantRevision(sql, sql`bot.bot_id`, sql`${origin.projectId}`, "read")} AS grantRevision
    FROM exodus_room_members AS member
    JOIN exodus_bots AS bot ON bot.bot_id = member.bot_id
    WHERE member.room_id = ${room.roomId} AND member.status = 'active'
      AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL AND bot.bot_id <> ${origin.issuerBotId}
      AND (${recipientBotId ?? null} IS NULL OR bot.bot_id = ${recipientBotId ?? null})
      AND NOT EXISTS (
        SELECT 1 FROM exodus_recipient_deliveries AS delivery WHERE delivery.message_id = ${messageId}
          AND delivery.recipient_bot_id = bot.bot_id
      )
      AND (${origin.projectId} IS NULL OR ${projectGrantAllows(sql, sql`bot.bot_id`, sql`${origin.projectId}`, "read")})
    ORDER BY member.joined_at, bot.bot_id LIMIT ${limit}
  `;
});

export const invitationRequestId = (turn: HumanTurn) =>
  RequestId.make("invite:" + mainMessageDigest(JSON.stringify([turn.room.roomId, turn.messageId])));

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
