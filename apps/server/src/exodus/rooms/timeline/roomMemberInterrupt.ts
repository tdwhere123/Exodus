import {
  type IsoDateTime,
  PositiveInt,
  type RunAttemptId,
  type RunId,
  type ThreadId,
} from "@exodus/contracts";
import {
  BindingId,
  type BotId,
  ConversationId,
  type DomainProjectionChange,
  ExecutionBindingProjection,
  ExecutionSnapshotId,
  type MessageId,
  PiModelSelection,
  RecipientDelivery,
  type RequestId,
  type RoomId,
  type RoomMessage,
  SkillId,
  SourceRevisionRef,
} from "@exodus/contracts/exodus";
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

interface BindingRow {
  readonly bindingId: string;
  readonly conversationId: string;
  readonly botId: string;
  readonly kind: string;
  readonly generation: number;
  readonly projectId: string | null;
  readonly threadId: string;
  readonly status: string;
  readonly version: number;
  readonly invalidationReason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface ActiveRunRow {
  readonly runId: string;
  readonly threadId: string;
  readonly status: string;
  readonly activeAttemptId: string | null;
}

export interface RemovedMemberRunTarget {
  readonly roomId: RoomId;
  readonly conversationId: ConversationId;
  readonly botId: BotId;
  readonly bindingId: BindingId | null;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly activeAttemptId: RunAttemptId | null;
  readonly runStatus: string | null;
  readonly reason: "room_member_removed";
}

export type StopRemovedMemberRun<E = unknown> = (
  target: RemovedMemberRunTarget,
) => Effect.Effect<void, E>;

export interface InterruptRemovedMemberInput {
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly now?: IsoDateTime;
}

export interface InterruptRemovedMemberResult {
  readonly found: boolean;
  readonly roomId: RoomId;
  readonly conversationId: ConversationId | null;
  readonly botId: BotId;
  readonly interruptedMessages: ReadonlyArray<RoomMessage>;
  readonly cancelledDeliveries: ReadonlyArray<RecipientDelivery>;
  readonly invalidatedBindings: ReadonlyArray<ExecutionBindingProjection>;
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

const BINDING_COLUMNS = `
  binding_id AS bindingId, conversation_id AS conversationId, bot_id AS botId,
  kind, generation, project_id AS projectId, thread_id AS threadId, status, version,
  invalidation_reason AS invalidationReason, created_at AS createdAt, updated_at AS updatedAt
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
const decodeBinding = Schema.decodeUnknownEffect(ExecutionBindingProjection);

const deliveryChange = (value: RecipientDelivery): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "recipient_delivery", value },
});

const bindingChange = (value: ExecutionBindingProjection): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "binding", value },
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

const loadMemberThreadBindingsInTx = Effect.fn("RoomMemberInterrupt.loadMemberThreads")(function* (
  conversationId: ConversationId,
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly bindingId: string; readonly threadId: string }>`
    SELECT binding_id AS bindingId, thread_id AS threadId
    FROM exodus_execution_bindings
    WHERE conversation_id = ${conversationId} AND bot_id = ${botId} AND kind = 'room_member'
    ORDER BY generation ASC, binding_id ASC
  `;
  const bindingByThread = new Map<string, BindingId>();
  const threadIds = new Set<string>();
  for (const row of rows) {
    bindingByThread.set(row.threadId, BindingId.make(row.bindingId));
    threadIds.add(row.threadId);
  }
  return { bindingByThread, threadIds };
});

function createRunTargetCollector(input: {
  readonly roomId: RoomId;
  readonly conversationId: ConversationId;
  readonly botId: BotId;
  readonly bindingByThread: ReadonlyMap<string, BindingId>;
}) {
  const targets: Array<RemovedMemberRunTarget> = [];
  const seenRunKeys = new Set<string>();
  const threadsWithRun = new Set<string>();
  const add = (
    target: Omit<RemovedMemberRunTarget, "roomId" | "conversationId" | "botId" | "reason">,
  ) => {
    const key = `${target.threadId}\0${target.runId ?? ""}`;
    if (seenRunKeys.has(key)) return;
    seenRunKeys.add(key);
    if (target.runId !== null) threadsWithRun.add(target.threadId);
    targets.push({
      roomId: input.roomId,
      conversationId: input.conversationId,
      botId: input.botId,
      ...target,
      bindingId: target.bindingId ?? input.bindingByThread.get(target.threadId) ?? null,
      reason: "room_member_removed",
    });
  };
  return { targets, threadsWithRun, add };
}

function appendEntityRunTargets(
  collector: ReturnType<typeof createRunTargetCollector>,
  interruptedMessages: ReadonlyArray<RoomMessage>,
  cancelledDeliveries: ReadonlyArray<RecipientDelivery>,
): void {
  for (const msg of interruptedMessages) {
    if (msg.nativeSource?.runId != null) {
      collector.add({
        bindingId: null,
        threadId: msg.nativeSource.threadId,
        runId: msg.nativeSource.runId,
        activeAttemptId: null,
        runStatus: null,
      });
    }
  }
  for (const del of cancelledDeliveries) {
    if (del.nativeAcceptance?.runId != null) {
      collector.add({
        bindingId: del.bindingId,
        threadId: del.nativeAcceptance.threadId,
        runId: del.nativeAcceptance.runId,
        activeAttemptId: null,
        runStatus: null,
      });
    }
  }
  for (const msg of interruptedMessages) {
    if (msg.nativeSource !== null && !collector.threadsWithRun.has(msg.nativeSource.threadId)) {
      collector.add({
        bindingId: null,
        threadId: msg.nativeSource.threadId,
        runId: null,
        activeAttemptId: null,
        runStatus: null,
      });
    }
  }
  for (const del of cancelledDeliveries) {
    if (
      del.nativeAcceptance !== null &&
      !collector.threadsWithRun.has(del.nativeAcceptance.threadId)
    ) {
      collector.add({
        bindingId: del.bindingId,
        threadId: del.nativeAcceptance.threadId,
        runId: null,
        activeAttemptId: null,
        runStatus: null,
      });
    }
  }
}

const collectStopTargetsInTx = Effect.fn("RoomMemberInterrupt.collectStopTargets")(
  function* (input: {
    readonly roomId: RoomId;
    readonly conversationId: ConversationId;
    readonly botId: BotId;
    readonly interruptedMessages: ReadonlyArray<RoomMessage>;
    readonly cancelledDeliveries: ReadonlyArray<RecipientDelivery>;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const { bindingByThread, threadIds } = yield* loadMemberThreadBindingsInTx(
      input.conversationId,
      input.botId,
    );
    for (const msg of input.interruptedMessages) {
      if (msg.nativeSource !== null) threadIds.add(msg.nativeSource.threadId);
    }
    for (const del of input.cancelledDeliveries) {
      if (del.nativeAcceptance !== null) threadIds.add(del.nativeAcceptance.threadId);
    }

    const collector = createRunTargetCollector({ ...input, bindingByThread });
    if (threadIds.size > 0) {
      const activeRuns = yield* sql<ActiveRunRow>`
      SELECT run_id AS runId, thread_id AS threadId, status,
             json_extract(payload_json, '$.activeAttemptId') AS activeAttemptId
      FROM orchestration_v2_projection_runs
      WHERE thread_id IN ${sql.in([...threadIds])} AND status IN ${sql.in([...ACTIVE_RUN_STATUSES])}
      ORDER BY thread_id ASC, ordinal DESC
    `;
      for (const run of activeRuns) {
        collector.add({
          bindingId: null,
          threadId: run.threadId as ThreadId,
          runId: run.runId as RunId,
          activeAttemptId: run.activeAttemptId as RunAttemptId | null,
          runStatus: run.status,
        });
      }
    }
    appendEntityRunTargets(collector, input.interruptedMessages, input.cancelledDeliveries);
    return collector.targets;
  },
);

export const interruptRemovedMemberRepliesInTx = Effect.fn(
  "RoomMemberInterrupt.interruptRemovedMemberInTx",
)(function* (
  input: InterruptRemovedMemberInput,
): Effect.fn.Return<InterruptRemovedMemberResult, SqlError, SqlClient.SqlClient> {
  const sql = yield* SqlClient.SqlClient;
  const [room] = yield* sql<{ readonly conversationId: string }>`
    SELECT conversation_id AS conversationId FROM exodus_rooms WHERE room_id = ${input.roomId} LIMIT 1
  `;
  if (room === undefined) {
    return {
      found: false,
      roomId: input.roomId,
      conversationId: null,
      botId: input.botId,
      interruptedMessages: [],
      cancelledDeliveries: [],
      invalidatedBindings: [],
      stopTargets: [],
      changes: [],
    };
  }
  const conversationId = ConversationId.make(room.conversationId);
  const now = yield* resolveRoomTimelineNow(input.now);

  const messageRows = yield* sql<RoomMessageRow>`
    UPDATE exodus_room_messages
    SET publication_status = 'interrupted', revision = revision + 1, updated_at = ${now}
    WHERE room_id = ${input.roomId} AND author_kind = 'bot'
      AND author_bot_id = ${input.botId} AND publication_status = 'publishing'
    RETURNING ${sql.unsafe(ROOM_MESSAGE_COLUMNS)}
  `;
  const interruptedMessages = yield* markMessagesInterruptedInTx(messageRows);

  const deliveryRows = yield* sql<RecipientDeliveryRow>`
    UPDATE exodus_recipient_deliveries
    SET status = 'cancelled', version = version + 1, updated_at = ${now}
    WHERE room_id = ${input.roomId} AND recipient_bot_id = ${input.botId}
      AND status IN ('accepted', 'dispatching', 'native_accepted')
    RETURNING ${sql.unsafe(DELIVERY_COLUMNS)}
  `;
  const cancelledDeliveries = yield* Effect.forEach(deliveryRows, decodeRecipientDeliveryRow);

  const bindingRows = yield* sql<BindingRow>`
    UPDATE exodus_execution_bindings
    SET status = 'invalidated', invalidation_reason = 'room_member_removed',
        version = version + 1, updated_at = ${now}
    WHERE conversation_id = ${conversationId} AND bot_id = ${input.botId}
      AND kind = 'room_member' AND status = 'valid'
    RETURNING ${sql.unsafe(BINDING_COLUMNS)}
  `;
  const invalidatedBindings = yield* Effect.forEach(bindingRows, (row) =>
    decodeBinding(row).pipe(Effect.orDie),
  );
  const stopTargets = yield* collectStopTargetsInTx({
    roomId: input.roomId,
    conversationId,
    botId: input.botId,
    interruptedMessages,
    cancelledDeliveries,
  });

  return {
    found: true,
    roomId: input.roomId,
    conversationId,
    botId: input.botId,
    interruptedMessages,
    cancelledDeliveries,
    invalidatedBindings,
    stopTargets,
    changes: [
      ...interruptedMessages.map(roomMessageChange),
      ...cancelledDeliveries.map(deliveryChange),
      ...invalidatedBindings.map(bindingChange),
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
