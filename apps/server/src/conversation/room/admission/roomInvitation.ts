import {
  MessageId,
  RoomDecideInvitationCommand,
  RoomInvitationDecisionResult,
  RoomSetInvitationGrantCommand,
  type DecideRoomInvitationPayload,
  type Room,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  PositiveInt,
  RequestId,
  Revision,
  RunId,
  ThreadId,
  type BotId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { SourceAuthorization } from "../../../access/disclosure/SourceAuthorization.ts";
import { RoomInvitationOrigin } from "../../../access/disclosure/roomInvitationAuthority.ts";
import { CommandAdmission } from "../../../execution/binding/CommandAdmission.ts";
import { enforceRoomUsageBudgetInTx } from "../../../execution/usage/usageBudget.ts";
import { readInternalReceipt } from "../../../protocol/command/UnifiedCommandReceiptStore.ts";
import type { ToolExecutionCredential } from "../../../source/reader/personaAccess.ts";
import { readRoomByIdInTx } from "../crud/roomStore.ts";
import {
  admitRecipient,
  discardUnboundRoomScratch,
  publishRoomMessage,
  readRoomCommandReplay,
  revalidateRoomMember,
} from "./roomAdmission.ts";
import {
  invitationRequestId,
  readEligibleRecipients,
  readHumanTurn,
  readInvitationTurn,
} from "./roomInvitationTurn.ts";
import {
  invalidRoomTarget,
  prepareRoomMemberExecution,
  readRoomMemberTarget,
  type PreparedRoomMember,
} from "./roomMemberBindings.ts";

const denied = { _tag: "permission_denied" } as const;
const fault = { _tag: "internal_fault" } as const;
export const RoomInvitationQuestion = Schema.Trimmed.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(2048),
  Schema.makeFilter(
    (text) => !/exodus_room_(?:reply_to_inviter|invite_member|invite_recipients)/i.test(text),
    { expected: "A public question without internal tool names" },
  ),
);
const isPublicQuestion = Schema.is(RoomInvitationQuestion);
export const RoomInvitationResult = RoomInvitationDecisionResult.members[1];
export const RoomInvitationToolResult = Schema.Union([
  ...RoomInvitationDecisionResult.members,
  Schema.Struct({ state: Schema.Literal("suggested"), messageId: MessageId }),
]);
const encodeInvitation = Schema.encodeEffect(RoomInvitationToolResult);
const decodeInvitation = Schema.decodeUnknownEffect(RoomInvitationToolResult);
const Witness = Schema.Struct({
  threadId: ThreadId,
  runId: RunId,
  recipientMemberRevision: Revision,
  origin: RoomInvitationOrigin,
});
const decodeWitness = Schema.decodeUnknownEffect(Schema.fromJsonString(Witness));
const encodeWitness = Schema.encodeEffect(Schema.fromJsonString(Witness));
const encodeDecision = Schema.encodeEffect(Schema.fromJsonString(RoomInvitationDecisionResult));
const decodeDecision = Schema.decodeUnknownEffect(
  Schema.fromJsonString(RoomInvitationDecisionResult),
);
type Turn = Effect.Success<ReturnType<typeof readHumanTurn>>;

const requireRoom = Effect.fn("RoomInvitation.requireRoom")(function* (roomId: RoomId) {
  const room = yield* readRoomByIdInTx(roomId);
  if (!room) return yield* Effect.fail(invalidRoomTarget);
  return room;
});

const updateProjection = Effect.fn("RoomInvitation.updateProjection")(function* (roomId: RoomId) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql`UPDATE exodus_rooms SET revision = revision + 1, updated_at = ${now} WHERE room_id = ${roomId}`;
  return { kind: "upsert", entity: { entity: "room", value: yield* requireRoom(roomId) } } as const;
});

const readWitness = Effect.fn("RoomInvitation.readWitness")(function* (
  turn: Turn,
  recipientBotId: BotId,
  threadId: ThreadId,
  runId: RunId,
  allowReply: boolean,
) {
  const [recipient] = yield* readEligibleRecipients(turn, recipientBotId);
  if (!recipient) return yield* Effect.fail(denied);
  return {
    threadId,
    runId,
    recipientMemberRevision: recipient.memberRevision,
    origin: {
      ...turn.origin,
      recipientGrantRevision: recipient.grantRevision,
      ...(allowReply ? { allowReply: true } : {}),
    },
  } satisfies typeof Witness.Type;
});

const readSuggestion = Effect.fn("RoomInvitation.readSuggestion")(function* ({
  roomId,
  messageId,
  recipientBotId,
}: Pick<DecideRoomInvitationPayload, "roomId" | "messageId" | "recipientBotId">) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ question: string; witness: string; decision: string | null }>`
    SELECT question, witness_json AS witness, decision_json AS decision FROM exodus_room_invitations
    WHERE room_id = ${roomId} AND message_id = ${messageId} AND recipient_bot_id = ${recipientBotId}
  `;
  if (!row) return yield* Effect.fail(invalidRoomTarget);
  return {
    question: row.question,
    witness: yield* decodeWitness(row.witness).pipe(Effect.mapError(() => fault)),
    decision:
      row.decision === null
        ? null
        : yield* decodeDecision(row.decision).pipe(Effect.mapError(() => fault)),
  };
});

const prepareRecipient = Effect.fn("RoomInvitation.prepareRecipient")(function* (
  room: Room,
  botId: BotId,
  question: string,
) {
  const target = yield* readRoomMemberTarget(room, botId);
  if (target.projectId !== room.projectId) return yield* Effect.fail(denied);
  return yield* prepareRoomMemberExecution(room, target, question);
});

const settle = Effect.fn("RoomInvitation.settle")(function* (
  roomId: RoomId,
  messageId: MessageId,
  decision: RoomInvitationDecisionResult,
) {
  const sql = yield* SqlClient.SqlClient;
  const [won] =
    yield* sql`UPDATE exodus_room_invitations SET decision_json = ${yield* encodeDecision(decision).pipe(Effect.mapError(() => fault))}
    WHERE room_id = ${roomId} AND message_id = ${messageId} AND decision_json IS NULL RETURNING message_id`;
  if (!won) return yield* Effect.fail(invalidRoomTarget);
  return yield* updateProjection(roomId);
});

const accept = Effect.fn("RoomInvitation.accept")(function* (
  turn: Turn,
  prepared: PreparedRoomMember,
  question: string,
  origin: typeof RoomInvitationOrigin.Type,
  requestId: RequestId,
) {
  const { room } = turn;

  yield* revalidateRoomMember(room, prepared, origin.projectId);
  const message = yield* publishRoomMessage(room, requestId, {
    author: { kind: "bot", botId: origin.issuerBotId },
    mentions: [{ kind: "bot", botId: prepared.target.bot.botId }],
    replyToMessageId: turn.messageId,
    bodyText: question,
  });
  const { delivery, changes, effect } = yield* admitRecipient(
    room,
    message,
    prepared,
    requestId,
    {},
    origin,
  );
  const value = {
    state: "accepted",
    messageId: message.messageId,
    deliveryId: delivery.deliveryId,
  } as const;
  const roomChange = yield* settle(room.roomId, turn.messageId, value);
  return {
    value,
    changes: [
      roomChange,
      { kind: "upsert", entity: { entity: "room_message", value: message } },
      ...changes,
    ],
    effects: [effect],
  } as const;
});

const decide = Effect.fn("RoomInvitation.decide")(function* (
  envelope: CommandEnvelope<typeof RoomDecideInvitationCommand>,
) {
  const admission = yield* CommandAdmission;
  const { roomId, messageId, recipientBotId, decision } = envelope.payload;
  const suggestion = yield* readSuggestion(envelope.payload);
  const prepared =
    decision === "invite" && !suggestion.decision
      ? yield* prepareRecipient(yield* requireRoom(roomId), recipientBotId, suggestion.question)
      : undefined;
  return yield* admission
    .admit(
      envelope,
      Effect.gen(function* () {
        // Different windows have independent transport request IDs but share one durable decision.
        const current = yield* readSuggestion(envelope.payload);
        if (current.decision) return { value: current.decision, changes: [], effects: [] };
        if (decision === "skip") {
          const value = { state: "skipped" } as const;
          return { value, changes: [yield* settle(roomId, messageId, value)], effects: [] };
        }
        const { threadId, runId, origin } = current.witness;
        const turn = yield* readInvitationTurn(
          yield* requireRoom(roomId),
          threadId,
          runId,
          origin.issuerBindingId,
          origin.issuerGeneration,
          true,
        );
        const witness = yield* readWitness(
          turn,
          recipientBotId,
          threadId,
          runId,
          origin.allowReply === true,
        );
        if (!prepared || turn.messageId !== messageId || !Equal.equals(witness, current.witness))
          return yield* Effect.fail(denied);
        return yield* accept(turn, prepared, current.question, origin, envelope.requestId);
      }),
    )
    .pipe(Effect.ensuring(prepared ? discardUnboundRoomScratch(prepared) : Effect.void));
});

export type RoomInvitationCommandTag =
  | typeof RoomDecideInvitationCommand
  | typeof RoomSetInvitationGrantCommand;
export const dispatchRoomInvitationCommand = Effect.fn("RoomInvitation.dispatch")(function* (
  envelope: CommandEnvelope<RoomInvitationCommandTag>,
) {
  const replay = yield* readRoomCommandReplay<RoomInvitationCommandTag>(envelope);
  if (replay) return replay;
  if (envelope.command === RoomDecideInvitationCommand) return yield* decide(envelope);
  const admission = yield* CommandAdmission;
  return yield* admission.admit(
    envelope,
    Effect.gen(function* () {
      const { roomId, botId, expectedRevision, allowance } = envelope.payload;
      const sql = yield* SqlClient.SqlClient;
      const room = yield* requireRoom(roomId);
      if (room.revision !== expectedRevision)
        return yield* Effect.fail({
          _tag: "version_conflict",
          expectedVersion: PositiveInt.make(expectedRevision),
          actualVersion: PositiveInt.make(room.revision),
        } as const);
      if (allowance === null) {
        yield* sql`DELETE FROM exodus_room_invitation_grants WHERE room_id = ${roomId} AND bot_id = ${botId}`;
      } else {
        const target = yield* readRoomMemberTarget(room, botId);
        if (botId === room.coordinatorBotId || target.projectId !== room.projectId)
          return yield* Effect.fail(denied);
        yield* sql`INSERT INTO exodus_room_invitation_grants (room_id, bot_id, grant_id, remaining)
        VALUES (${roomId}, ${botId}, ${envelope.requestId}, ${allowance})
        ON CONFLICT(room_id, bot_id) DO UPDATE SET grant_id = excluded.grant_id, remaining = excluded.remaining`;
      }
      const change = yield* updateProjection(roomId);
      return { value: change.entity.value, changes: [change], effects: [] };
    }),
  );
});

export const invokeRoomMemberInvitation = Effect.fn("RoomInvitation.invoke")(function* (
  credential: ToolExecutionCredential,
  recipientBotId: BotId,
  question: string,
  allowReply = false,
) {
  if (!isPublicQuestion(question)) return yield* Effect.fail(invalidRoomTarget);
  const authorization = yield* SourceAuthorization;
  const sql = yield* SqlClient.SqlClient;
  const {
    threadId,
    execution: { runId },
  } = credential;
  const turn = yield* sql.withTransaction(readHumanTurn(authorization, credential));
  const {
    room: { roomId },
    messageId,
  } = turn;
  const witness = yield* readWitness(turn, recipientBotId, threadId, runId, allowReply);
  const requestId = invitationRequestId(turn);
  const stored = yield* readInternalReceipt(sql, requestId).pipe(Effect.mapError(() => fault));
  // Reserve a possible return dispatch too. Both actual admissions independently
  // check the Bot and global hard budgets. No implicit renewal on tool retries.
  const units = allowReply ? 2 : 1;
  const [grant] = yield* sql<{ grantId: RequestId }>`
    SELECT grant_id AS grantId FROM exodus_room_invitation_grants
    WHERE room_id = ${roomId} AND bot_id = ${recipientBotId} AND remaining >= ${units}
  `;
  const prepared =
    !stored && grant ? yield* prepareRecipient(turn.room, recipientBotId, question) : undefined;
  const revalidate = Effect.gen(function* () {
    const live = yield* readHumanTurn(authorization, credential);
    const current = yield* readWitness(live, recipientBotId, threadId, runId, allowReply);
    if (
      live.room.roomId !== roomId ||
      live.messageId !== messageId ||
      !Equal.equals(current, witness)
    )
      return yield* Effect.fail(denied);
    return live;
  });
  const admission = yield* CommandAdmission;
  const receipt = yield* admission
    .admitInternal(
      {
        requestId,
        command: "room.member.invite",
        payload: { recipientBotId, question, witness },
        encodeValue: encodeInvitation,
      },
      Effect.gen(function* () {
        yield* sql`INSERT INTO exodus_room_invitations
      (room_id, message_id, recipient_bot_id, question, witness_json)
      VALUES (${roomId}, ${messageId}, ${recipientBotId}, ${question}, ${yield* encodeWitness(witness).pipe(Effect.mapError(() => fault))})`;
        if (prepared && grant) {
          const [reserved] =
            yield* sql`UPDATE exodus_room_invitation_grants SET remaining = remaining - ${units}
        WHERE room_id = ${roomId} AND bot_id = ${recipientBotId} AND grant_id = ${grant.grantId}
          AND remaining >= ${units} RETURNING grant_id`;
          if (reserved)
            return yield* accept(
              turn,
              prepared,
              question,
              {
                ...witness.origin,
                autonomousGrantId: grant.grantId,
              },
              requestId,
            );
        }
        const block = yield* enforceRoomUsageBudgetInTx({ botId: recipientBotId });
        if (block)
          return yield* Effect.fail({
            _tag: "configuration_unavailable",
            message: block.reason,
          } as const);
        return {
          value: { state: "suggested", messageId },
          changes: [yield* updateProjection(roomId)],
          effects: [],
        } as const;
      }),
      revalidate.pipe(Effect.asVoid),
    )
    .pipe(Effect.ensuring(prepared ? discardUnboundRoomScratch(prepared) : Effect.void));
  if (receipt.outcome.kind === "error") return yield* Effect.fail(receipt.outcome.error);
  const result = yield* decodeInvitation(receipt.outcome.value).pipe(Effect.mapError(() => fault));
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* revalidate;
      if (result.state !== "suggested") return result;
      const suggestion = yield* readSuggestion({ roomId, messageId, recipientBotId });
      return suggestion.decision ?? result;
    }),
  );
});
