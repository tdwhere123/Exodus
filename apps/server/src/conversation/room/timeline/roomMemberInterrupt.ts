import {
  PositiveInt,
  BindingId,
  PiModelSelection,
  type IsoDateTime,
  type RunAttemptId,
  type RunId,
  type ThreadId,
  type BotId,
  type RequestId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import { ExecutionSnapshotId, SkillId } from "@exodus/contracts/execution";
import {
  RecipientDelivery,
  type MessageId,
  type RoomMessage,
} from "@exodus/contracts/conversation";
import { SourceRevisionRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import {
  ROOM_MESSAGE_COLUMNS,
  type RoomMessageRow,
  commitRoomTimelineChanges,
  computeRoomMessageDigest,
  decodeRoomMessageRow,
  resolveRoomTimelineNow,
  roomMessageChange,
} from "./roomReplyPublisher.ts";

interface RecipientDeliveryRow {
  readonly deliveryId: string;
  readonly roomId: string;
  readonly messageId: string;
  readonly messageRevision: number;
  readonly recipientBotId: string;
  readonly bindingId: string;
  readonly bindingGeneration: number;
  readonly commandId: string;
  readonly status: string;
  readonly frozenInputJson: string;
  readonly nativeThreadId: string | null;
  readonly nativeRunId: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly retryCount: number;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RemovedMemberRunTarget {
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly bindingId: BindingId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly activeAttemptId: RunAttemptId | null;
  readonly runStatus: string;
  readonly reason: "room_member_removed";
}

export type StopRemovedMemberRun<E = unknown> = (
  target: RemovedMemberRunTarget,
) => Effect.Effect<void, E>;

export interface InterruptRemovedMemberInput {
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly bindingIds: ReadonlyArray<BindingId>;
  readonly now?: IsoDateTime;
}

interface InterruptRemovedMemberResult {
  readonly interruptedMessages: ReadonlyArray<RoomMessage>;
  readonly cancelledDeliveries: ReadonlyArray<RecipientDelivery>;
  readonly stopTargets: ReadonlyArray<RemovedMemberRunTarget>;
  readonly changes: ReadonlyArray<DomainProjectionChange>;
}

export interface InterruptFailedRoomReplyInput {
  readonly roomId: RoomId;
  readonly nativeRunId: RunId;
  readonly nativeThreadId?: ThreadId;
  readonly botId?: BotId;
  readonly messageId?: MessageId;
  readonly now?: IsoDateTime;
  readonly requestId?: RequestId | null;
}

export interface InterruptFailedRoomReplyResult {
  readonly interruptedMessages: ReadonlyArray<RoomMessage>;
  readonly changes: ReadonlyArray<DomainProjectionChange>;
}

const ACTIVE_RUN_STATUSES = ["preparing", "queued", "starting", "running", "waiting"] as const;

const DELIVERY_COLUMNS = `
  delivery_id AS deliveryId, room_id AS roomId, message_id AS messageId,
  message_revision AS messageRevision, recipient_bot_id AS recipientBotId,
  binding_id AS bindingId, binding_generation AS bindingGeneration,
  command_id AS commandId, status, frozen_input_json AS frozenInputJson,
  native_thread_id AS nativeThreadId, native_run_id AS nativeRunId,
  error_code AS errorCode, error_message AS errorMessage,
  retry_count AS retryCount, version, created_at AS createdAt, updated_at AS updatedAt
`;

const decodeFrozenInputJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      bindingGeneration: Schema.optionalKey(PositiveInt),
      modelSelection: PiModelSelection,
      sources: Schema.Array(SourceRevisionRef),
      executionSnapshotId: Schema.optionalKey(Schema.NullOr(ExecutionSnapshotId)),
      allowedSkillIds: Schema.optionalKey(Schema.Array(SkillId)),
    }),
  ),
);
const decodeRecipientDelivery = Schema.decodeUnknownEffect(RecipientDelivery);

const deliveryChange = (value: RecipientDelivery): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "recipient_delivery", value },
});

const decodeRecipientDeliveryRow = Effect.fn("RoomMemberInterrupt.decodeDelivery")(function* (
  row: RecipientDeliveryRow,
) {
  const frozenInput = yield* decodeFrozenInputJson(row.frozenInputJson);
  return yield* decodeRecipientDelivery({
    deliveryId: row.deliveryId,
    roomId: row.roomId,
    messageId: row.messageId,
    messageRevision: row.messageRevision,
    recipientBotId: row.recipientBotId,
    bindingId: row.bindingId,
    frozenInput: {
      ...frozenInput,
      bindingGeneration: frozenInput.bindingGeneration ?? row.bindingGeneration,
    },
    commandId: row.commandId,
    status: row.status,
    nativeAcceptance:
      (row.status === "native_accepted" || row.status === "cancelled") &&
      row.nativeThreadId !== null
        ? { threadId: row.nativeThreadId, runId: row.nativeRunId }
        : null,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    retryCount: row.retryCount,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}, Effect.orDie);

const markMessagesInterruptedInTx = Effect.fn("RoomMemberInterrupt.markMessagesInterrupted")(
  function* (rows: ReadonlyArray<RoomMessageRow>) {
    const sql = yield* SqlClient.SqlClient;
    const sorted = rows.toSorted(
      (left, right) => left.seq - right.seq || left.messageId.localeCompare(right.messageId),
    );
    const messages = yield* Effect.forEach(sorted, decodeRoomMessageRow);
    for (const message of messages) {
      yield* sql`
        UPDATE exodus_source_refs
        SET publication_status = 'interrupted', revision = revision + 1,
            digest = ${computeRoomMessageDigest(message.bodyText)}
        WHERE source_id = ${message.sourceId} AND deleted_at IS NULL
      `;
    }
    return messages;
  },
);

export const interruptRemovedMemberRepliesInTx = Effect.fn(
  "RoomMemberInterrupt.interruptRemovedMemberInTx",
)(function* (
  input: InterruptRemovedMemberInput,
): Effect.fn.Return<InterruptRemovedMemberResult, SqlError, SqlClient.SqlClient> {
  const { roomId, botId, bindingIds } = input;
  if (bindingIds.length === 0) {
    return { interruptedMessages: [], cancelledDeliveries: [], stopTargets: [], changes: [] };
  }
  const sql = yield* SqlClient.SqlClient;
  const now = yield* resolveRoomTimelineNow(input.now);
  const removedBindings = sql`
    SELECT binding_id, thread_id FROM exodus_execution_bindings AS binding
    JOIN exodus_rooms AS room ON room.conversation_id = binding.conversation_id
    WHERE room.room_id = ${roomId} AND binding.bot_id = ${botId}
      AND binding.kind = 'room_member' AND binding.status = 'invalidated'
      AND binding.invalidation_reason = 'room_member_removed'
      AND binding.binding_id IN ${sql.in([...bindingIds])}
  `;
  const messageRows = yield* sql<RoomMessageRow>`
    UPDATE exodus_room_messages
    SET publication_status = 'interrupted', revision = revision + 1, updated_at = ${now}
    WHERE room_id = ${roomId} AND author_kind = 'bot' AND author_bot_id = ${botId}
      AND publication_status = 'publishing'
      AND native_thread_id IN (SELECT thread_id FROM (${removedBindings}))
    RETURNING ${sql.unsafe(ROOM_MESSAGE_COLUMNS)}
  `;
  const interruptedMessages = yield* markMessagesInterruptedInTx(messageRows);

  const deliveryRows = yield* sql<RecipientDeliveryRow>`
    UPDATE exodus_recipient_deliveries AS delivery
    SET status = 'cancelled', version = version + 1, updated_at = ${now}
    WHERE room_id = ${roomId} AND recipient_bot_id = ${botId}
      AND status IN ('accepted', 'dispatching', 'native_accepted', 'unknown')
      AND binding_id IN (SELECT binding_id FROM (${removedBindings}))
      AND NOT EXISTS (
        SELECT 1 FROM exodus_room_messages AS reply
        WHERE reply.room_id = delivery.room_id AND reply.author_bot_id = delivery.recipient_bot_id
          AND reply.native_thread_id = delivery.native_thread_id
          AND reply.native_run_id = delivery.native_run_id
          AND reply.publication_status = 'committed'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM exodus_execution_bindings AS binding
        JOIN orchestration_v2_projection_runs AS run ON run.thread_id = binding.thread_id
        WHERE binding.binding_id = delivery.binding_id
          AND (run.run_id = delivery.native_run_id
            OR json_extract(run.payload_json, '$.userMessageId') = delivery.command_id)
          AND (run.status = 'completed' OR EXISTS (
            SELECT 1 FROM exodus_room_messages AS reply
            WHERE reply.room_id = delivery.room_id AND reply.author_bot_id = delivery.recipient_bot_id
              AND reply.native_thread_id = run.thread_id AND reply.native_run_id = run.run_id
              AND reply.publication_status = 'committed'
          ))
      )
    RETURNING ${sql.unsafe(DELIVERY_COLUMNS)}
  `;
  const cancelledDeliveries = yield* Effect.forEach(deliveryRows, decodeRecipientDeliveryRow);
  const activeRuns = yield* sql<Omit<RemovedMemberRunTarget, "roomId" | "botId" | "reason">>`
    SELECT binding.binding_id AS bindingId, run.thread_id AS threadId, run.run_id AS runId,
           run.status AS runStatus, json_extract(run.payload_json, '$.activeAttemptId') AS activeAttemptId
    FROM orchestration_v2_projection_runs AS run
    JOIN (${removedBindings}) AS binding ON binding.thread_id = run.thread_id
    WHERE run.status IN ${sql.in([...ACTIVE_RUN_STATUSES])}
    ORDER BY run.thread_id ASC, run.ordinal DESC
  `;
  const stopTargets = activeRuns.map((run) => ({
    ...run,
    roomId,
    botId,
    reason: "room_member_removed" as const,
  }));
  return {
    interruptedMessages,
    cancelledDeliveries,
    stopTargets,
    changes: [
      ...interruptedMessages.map(roomMessageChange),
      ...cancelledDeliveries.map(deliveryChange),
    ],
  };
});

export const stopRemovedMemberActiveRuns = Effect.fn("RoomMemberInterrupt.stopActiveRuns")(
  function* <E>(targets: ReadonlyArray<RemovedMemberRunTarget>, stopRun: StopRemovedMemberRun<E>) {
    let firstFailure: E | undefined;
    let hasFailure = false;
    for (const target of targets) {
      const outcome = yield* Effect.result(stopRun(target));
      if (outcome._tag === "Failure" && !hasFailure) {
        hasFailure = true;
        firstFailure = outcome.failure;
      }
    }
    if (hasFailure) {
      return yield* Effect.fail(firstFailure as E);
    }
  },
);

export const interruptRemovedMemberReplies = Effect.fn(
  "RoomMemberInterrupt.interruptRemovedMember",
)(function* <E = never>(
  input: InterruptRemovedMemberInput & {
    readonly requestId?: RequestId | null;
    readonly stopRun?: StopRemovedMemberRun<E>;
  },
) {
  const result = yield* commitRoomTimelineChanges(
    interruptRemovedMemberRepliesInTx(input),
    input.requestId ?? null,
  );
  if (input.stopRun !== undefined && result.stopTargets.length > 0) {
    yield* stopRemovedMemberActiveRuns(result.stopTargets, input.stopRun);
  }
  return result;
});

export const interruptFailedRoomReplyInTx = Effect.fn(
  "RoomMemberInterrupt.interruptFailedReplyInTx",
)(function* (
  input: InterruptFailedRoomReplyInput,
): Effect.fn.Return<InterruptFailedRoomReplyResult, SqlError, SqlClient.SqlClient> {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* resolveRoomTimelineNow(input.now);
  const rows = yield* sql<RoomMessageRow>`
    UPDATE exodus_room_messages
    SET publication_status = 'interrupted', revision = revision + 1, updated_at = ${now}
    WHERE room_id = ${input.roomId} AND native_run_id = ${input.nativeRunId}
      AND publication_status = 'publishing'
      ${input.nativeThreadId === undefined ? sql`` : sql`AND native_thread_id = ${input.nativeThreadId}`}
      ${input.botId === undefined ? sql`` : sql`AND author_kind = 'bot' AND author_bot_id = ${input.botId}`}
      ${input.messageId === undefined ? sql`` : sql`AND message_id = ${input.messageId}`}
    RETURNING ${sql.unsafe(ROOM_MESSAGE_COLUMNS)}
  `;
  const interruptedMessages = yield* markMessagesInterruptedInTx(rows);
  return { interruptedMessages, changes: interruptedMessages.map(roomMessageChange) };
});

export const interruptFailedRoomReply = Effect.fn("RoomMemberInterrupt.interruptFailedReply")(
  function* (input: InterruptFailedRoomReplyInput) {
    return yield* commitRoomTimelineChanges(
      interruptFailedRoomReplyInTx(input),
      input.requestId ?? null,
    );
  },
);
