import {
  RecipientDelivery,
  type MessageId,
  type RoomMessage,
  type TimelineRoomHistoryRequest,
  type TimelineRoomHistoryResponse,
  type TimelineRoomNotFoundError,
} from "@exodus/contracts/conversation";
import { PositiveInt, type RoomId, type SourceId } from "@exodus/contracts/protocol/identity";
import { SourceRef, type SourceRevisionRef } from "@exodus/contracts/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type { ContextReferenceMaterial } from "../../../execution/context/contextMaterial.ts";
import {
  ROOM_MESSAGE_COLUMNS,
  type RoomMessageRow,
  decodeRoomMessageRow,
} from "./roomReplyPublisher.ts";

const DEFAULT_REPLY_CHAIN_DEPTH = 8;
const DEFAULT_RECENT_COMMITTED_LIMIT = 12;

export type RoomHistorySelectionReason = "explicit_citation" | "reply_chain" | "recent_turn";

export interface RoomTimelineRecord {
  readonly message: RoomMessage;
  readonly source: SourceRef;
}

export interface OfficialRoomHistoryItem {
  readonly message: RoomMessage;
  readonly source: SourceRef;
  readonly reasons: ReadonlyArray<RoomHistorySelectionReason>;
}

export type OfficialRoomHistoryReference = Extract<
  ContextReferenceMaterial,
  { readonly source: SourceRef }
> & { readonly category: "room_history" };

export interface OfficialRoomHistorySelection {
  readonly items: ReadonlyArray<OfficialRoomHistoryItem>;
  readonly references: ReadonlyArray<OfficialRoomHistoryReference>;
}

export interface RoomTimelineDisplayQuery {
  readonly roomId: RoomId;
  readonly afterSeq?: number;
  readonly beforeSeq?: number;
  readonly limit?: number;
  readonly includeDeleted?: boolean;
}

export interface RoomHistoryContextOptions {
  readonly beforeSeq?: number;
  readonly replyToMessageId?: MessageId | null;
  readonly citedMessageIds?: ReadonlyArray<MessageId>;
  readonly citedSources?: ReadonlyArray<SourceRevisionRef>;
  readonly maxReplyChainDepth?: number;
  readonly recentLimit?: number;
  readonly maxChars?: number;
  readonly excludeMessageId?: MessageId;
  readonly excludeSourceId?: SourceId;
}

export interface SelectOfficialRoomHistoryInput extends RoomHistoryContextOptions {
  readonly roomId: RoomId;
}

interface RoomHistoryJoinedRow extends RoomMessageRow {
  readonly sourceRevision: number;
  readonly sourceDigest: string;
  readonly sourcePublicationStatus: string;
  readonly sourceCreatedAt: string;
  readonly sourceDeletedAt: string | null;
}

interface ReplyHopRow {
  readonly messageId: string;
  readonly replyToMessageId: string | null;
}

const JOINED_HISTORY_COLUMNS = `
  m.message_id AS messageId, m.room_id AS roomId, m.seq,
  m.author_kind AS authorKind, m.author_bot_id AS authorBotId,
  m.source_id AS sourceId, m.revision, m.publication_status AS publicationStatus,
  m.reply_to_message_id AS replyToMessageId, m.mentions_json AS mentionsJson,
  m.record_only AS recordOnly,
  m.body_text AS bodyText, m.native_thread_id AS nativeThreadId,
  m.native_run_id AS nativeRunId, m.native_message_id AS nativeMessageId,
  m.created_at AS createdAt, m.updated_at AS updatedAt,
  s.revision AS sourceRevision, s.digest AS sourceDigest,
  s.publication_status AS sourcePublicationStatus,
  s.created_at AS sourceCreatedAt, s.deleted_at AS sourceDeletedAt
`;

const decodeSourceRef = Schema.decodeUnknownEffect(SourceRef);

const reasonPriority: Record<RoomHistorySelectionReason, number> = {
  explicit_citation: 0,
  reply_chain: 1,
  recent_turn: 2,
};

function bestReasonPriority(reasons: ReadonlyArray<RoomHistorySelectionReason>): number {
  let best = Number.MAX_SAFE_INTEGER;
  for (const reason of reasons) {
    if (reasonPriority[reason] < best) best = reasonPriority[reason];
  }
  return best;
}

function isEligibleCommittedRecord(
  record: RoomTimelineRecord,
  options: RoomHistoryContextOptions,
): boolean {
  const { message, source } = record;
  if (message.publicationStatus !== "committed") return false;
  if (source.publicationStatus !== "committed" || source.deletedAt !== null) return false;
  if (source.owner.kind !== "room" || source.owner.roomId !== message.roomId) return false;
  if (
    source.locator.kind !== "room_message" ||
    source.locator.roomId !== message.roomId ||
    source.locator.messageId !== message.messageId
  ) {
    return false;
  }
  if (options.excludeMessageId !== undefined && message.messageId === options.excludeMessageId) {
    return false;
  }
  if (options.excludeSourceId !== undefined && source.sourceId === options.excludeSourceId) {
    return false;
  }
  return true;
}

function trimByMaxChars(
  entries: ReadonlyArray<OfficialRoomHistoryItem>,
  maxChars: number,
): ReadonlyArray<OfficialRoomHistoryItem> {
  const budget = Math.max(0, maxChars);
  const prioritized = entries.toSorted(
    (left, right) =>
      bestReasonPriority(left.reasons) - bestReasonPriority(right.reasons) ||
      right.message.seq - left.message.seq ||
      left.message.messageId.localeCompare(right.message.messageId),
  );
  let remaining = budget;
  const kept = new Set<MessageId>();
  for (const entry of prioritized) {
    const length = entry.message.bodyText.length;
    if (length > remaining) continue;
    kept.add(entry.message.messageId);
    remaining -= length;
  }
  return entries.filter((entry) => kept.has(entry.message.messageId));
}

function collectSelectedReasons(
  records: ReadonlyArray<RoomTimelineRecord>,
  byMessageId: ReadonlyMap<MessageId, RoomTimelineRecord>,
  bySourceId: ReadonlyMap<SourceId, RoomTimelineRecord>,
  options: RoomHistoryContextOptions,
  replyLinks?: ReadonlyMap<MessageId, MessageId | null>,
): ReadonlyMap<MessageId, ReadonlySet<RoomHistorySelectionReason>> {
  const reasonsByMessage = new Map<MessageId, Set<RoomHistorySelectionReason>>();
  const addReason = (messageId: MessageId, reason: RoomHistorySelectionReason) => {
    let set = reasonsByMessage.get(messageId);
    if (set === undefined) {
      set = new Set<RoomHistorySelectionReason>();
      reasonsByMessage.set(messageId, set);
    }
    set.add(reason);
  };

  for (const messageId of options.citedMessageIds ?? []) {
    const record = byMessageId.get(messageId);
    if (record !== undefined && isEligibleCommittedRecord(record, options)) {
      addReason(record.message.messageId, "explicit_citation");
    }
  }
  for (const { sourceId } of options.citedSources ?? []) {
    const record = bySourceId.get(sourceId);
    if (record !== undefined && isEligibleCommittedRecord(record, options)) {
      addReason(record.message.messageId, "explicit_citation");
    }
  }

  const maxDepth = Math.max(0, options.maxReplyChainDepth ?? DEFAULT_REPLY_CHAIN_DEPTH);
  const visited = new Set<MessageId>();
  let cursor = options.replyToMessageId ?? null;
  for (let depth = 0; cursor !== null && depth < maxDepth; depth++) {
    if (visited.has(cursor)) break;
    visited.add(cursor);
    const record = byMessageId.get(cursor);
    const nextCursor =
      record !== undefined ? record.message.replyToMessageId : replyLinks?.get(cursor);
    if (record === undefined && nextCursor === undefined) break;
    if (
      record !== undefined &&
      isEligibleCommittedRecord(record, options) &&
      (options.beforeSeq === undefined || record.message.seq < options.beforeSeq)
    ) {
      addReason(record.message.messageId, "reply_chain");
    }
    // Skip non-committed ancestors without ever emitting them; continue walking committed lineage.
    cursor = nextCursor ?? null;
  }

  const recentLimit = Math.max(0, options.recentLimit ?? DEFAULT_RECENT_COMMITTED_LIMIT);
  if (recentLimit > 0) {
    const recentCommitted = records
      .filter(
        (record) =>
          isEligibleCommittedRecord(record, options) &&
          (options.beforeSeq === undefined || record.message.seq < options.beforeSeq),
      )
      .toSorted(
        (left, right) =>
          left.message.seq - right.message.seq ||
          left.message.messageId.localeCompare(right.message.messageId),
      )
      .slice(-recentLimit);
    for (const record of recentCommitted) addReason(record.message.messageId, "recent_turn");
  }
  return reasonsByMessage;
}

/**
 * Pure selector over Room timeline records for other members' LLM context assembly.
 * Strictly includes ONLY `committed` messages with non-deleted `committed` sources.
 */
export function selectOfficialRoomHistoryEntries(
  records: ReadonlyArray<RoomTimelineRecord>,
  options: RoomHistoryContextOptions = {},
  replyLinks?: ReadonlyMap<MessageId, MessageId | null>,
): OfficialRoomHistorySelection {
  const byMessageId = new Map<MessageId, RoomTimelineRecord>();
  const bySourceId = new Map<SourceId, RoomTimelineRecord>();
  for (const record of records) {
    byMessageId.set(record.message.messageId, record);
    bySourceId.set(record.source.sourceId, record);
  }
  const reasonsByMessage = collectSelectedReasons(
    records,
    byMessageId,
    bySourceId,
    options,
    replyLinks,
  );
  const selected: Array<OfficialRoomHistoryItem> = [];
  for (const [messageId, reasonSet] of reasonsByMessage) {
    const record = byMessageId.get(messageId)!;
    const reasons = [...reasonSet].toSorted(
      (left, right) => reasonPriority[left] - reasonPriority[right],
    );
    selected.push({ message: record.message, source: record.source, reasons });
  }
  selected.sort(
    (left, right) =>
      left.message.seq - right.message.seq ||
      left.message.messageId.localeCompare(right.message.messageId),
  );
  const bounded =
    options.maxChars === undefined ? selected : trimByMaxChars(selected, options.maxChars);
  const citedBySource = new Map<SourceId, Set<SourceRevisionRef["revision"]>>();
  for (const { sourceId, revision } of options.citedSources ?? []) {
    const revisions = citedBySource.get(sourceId) ?? new Set();
    revisions.add(revision);
    citedBySource.set(sourceId, revisions);
  }

  return {
    items: bounded,
    references: bounded.flatMap(({ source, message }) =>
      [...(citedBySource.get(source.sourceId) ?? [source.revision])].map((revision) => ({
        category: "room_history" as const,
        source: { ...source, revision },
        text: revision === source.revision ? message.bodyText : "",
      })),
    ),
  };
}

const decodeJoinedRecord = Effect.fn("RoomHistoryQuery.decodeJoinedRecord")(function* (
  row: RoomHistoryJoinedRow,
) {
  const message = yield* decodeRoomMessageRow(row);
  const source = yield* decodeSourceRef({
    sourceId: row.sourceId,
    revision: row.sourceRevision,
    owner: { kind: "room", roomId: row.roomId },
    locator: { kind: "room_message", roomId: row.roomId, messageId: row.messageId },
    digest: row.sourceDigest,
    author: message.author,
    publicationStatus: row.sourcePublicationStatus,
    createdAt: row.sourceCreatedAt,
    deletedAt: row.sourceDeletedAt,
  }).pipe(Effect.orDie);
  return { message, source } satisfies RoomTimelineRecord;
});

/** Queries Room messages in `seq ASC` order for human timeline display. */
export const listRoomTimelineMessagesInTx = Effect.fn("RoomHistoryQuery.listDisplayInTx")(
  function* (
    input: RoomTimelineDisplayQuery,
  ): Effect.fn.Return<ReadonlyArray<RoomMessage>, SqlError, SqlClient.SqlClient> {
    const sql = yield* SqlClient.SqlClient;
    const limit = input.limit === undefined ? null : Math.max(0, Math.trunc(input.limit));
    if (limit === 0) return [];

    const backwardPage =
      limit !== null && input.beforeSeq !== undefined && input.afterSeq === undefined;
    const statusFilter = input.includeDeleted
      ? sql`publication_status IN ('committed', 'publishing', 'interrupted', 'deleted')`
      : sql`publication_status IN ('committed', 'publishing', 'interrupted')`;

    const rows = yield* sql<RoomMessageRow>`
      SELECT ${sql.unsafe(ROOM_MESSAGE_COLUMNS)}
      FROM exodus_room_messages
      WHERE room_id = ${input.roomId} AND ${statusFilter}
        ${input.afterSeq === undefined ? sql`` : sql`AND seq > ${input.afterSeq}`}
        ${input.beforeSeq === undefined ? sql`` : sql`AND seq < ${input.beforeSeq}`}
      ORDER BY ${backwardPage ? sql`seq DESC, message_id DESC` : sql`seq ASC, message_id ASC`}
      ${limit === null ? sql`` : sql`LIMIT ${limit}`}
    `;
    const ordered = backwardPage ? [...rows].reverse() : rows;
    return yield* Effect.forEach(ordered, decodeRoomMessageRow);
  },
);

export const listRoomTimelineMessages = Effect.fn("RoomHistoryQuery.listDisplay")(function* (
  input: RoomTimelineDisplayQuery,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql
    .withTransaction(listRoomTimelineMessagesInTx(input))
    .pipe(NodeSqliteClient.readOnly, Effect.provideService(SqlClient.SqlClient, sql));
});

const fetchJoinedRowsByPredicateInTx = Effect.fn("RoomHistoryQuery.fetchJoinedByIds")(function* (
  roomId: RoomId,
  filter:
    | { readonly kind: "messageIds"; readonly ids: ReadonlyArray<MessageId> }
    | { readonly kind: "sourceIds"; readonly ids: ReadonlyArray<SourceId> },
) {
  if (filter.ids.length === 0) return [] as ReadonlyArray<RoomHistoryJoinedRow>;
  const sql = yield* SqlClient.SqlClient;
  const columnFilter =
    filter.kind === "messageIds"
      ? sql`AND m.message_id IN ${sql.in([...filter.ids])}`
      : sql`AND m.source_id IN ${sql.in([...filter.ids])}`;
  return yield* sql<RoomHistoryJoinedRow>`
    SELECT ${sql.unsafe(JOINED_HISTORY_COLUMNS)}
    FROM exodus_room_messages AS m
    JOIN exodus_source_refs AS s
      ON s.source_id = m.source_id AND s.owner_kind = 'room' AND s.owner_id = m.room_id
     AND s.native_kind = 'room_message' AND s.native_scope_id = m.room_id AND s.native_id = m.message_id
    WHERE m.room_id = ${roomId} AND m.publication_status = 'committed'
      AND s.publication_status = 'committed' AND s.deleted_at IS NULL
      ${columnFilter}
  `;
});

const fetchBoundedReplyChainRecordsInTx = Effect.fn("RoomHistoryQuery.fetchReplyChainInTx")(
  function* (input: {
    readonly roomId: RoomId;
    readonly replyToMessageId: MessageId | null | undefined;
    readonly maxDepth: number;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const ancestorIds: Array<MessageId> = [];
    const replyLinks = new Map<MessageId, MessageId | null>();
    const visited = new Set<string>();
    let cursor: string | null = input.replyToMessageId ?? null;

    for (let depth = 0; depth < input.maxDepth && cursor !== null; depth++) {
      if (visited.has(cursor)) break;
      visited.add(cursor);
      const [hop] = yield* sql<ReplyHopRow>`
        SELECT message_id AS messageId, reply_to_message_id AS replyToMessageId
        FROM exodus_room_messages WHERE room_id = ${input.roomId} AND message_id = ${cursor} LIMIT 1
      `;
      if (hop === undefined) break;
      const hopId = hop.messageId as MessageId;
      const parentId = hop.replyToMessageId as MessageId | null;
      ancestorIds.push(hopId);
      replyLinks.set(hopId, parentId);
      cursor = parentId;
    }
    const rows = yield* fetchJoinedRowsByPredicateInTx(input.roomId, {
      kind: "messageIds",
      ids: ancestorIds,
    });
    return { rows, replyLinks };
  },
);

export const selectOfficialRoomHistoryForContextInTx = Effect.fn(
  "RoomHistoryQuery.selectOfficialHistoryInTx",
)(function* (
  input: SelectOfficialRoomHistoryInput,
): Effect.fn.Return<OfficialRoomHistorySelection, SqlError, SqlClient.SqlClient> {
  const sql = yield* SqlClient.SqlClient;
  const rowsByMessageId = new Map<string, RoomHistoryJoinedRow>();
  const addRows = (rows: ReadonlyArray<RoomHistoryJoinedRow>) => {
    for (const row of rows) rowsByMessageId.set(row.messageId, row);
  };

  const recentLimit = Math.max(0, input.recentLimit ?? DEFAULT_RECENT_COMMITTED_LIMIT);
  if (recentLimit > 0) {
    addRows(
      yield* sql<RoomHistoryJoinedRow>`
        SELECT ${sql.unsafe(JOINED_HISTORY_COLUMNS)}
        FROM exodus_room_messages AS m
        JOIN exodus_source_refs AS s
          ON s.source_id = m.source_id AND s.owner_kind = 'room' AND s.owner_id = m.room_id
         AND s.native_kind = 'room_message' AND s.native_scope_id = m.room_id AND s.native_id = m.message_id
        WHERE m.room_id = ${input.roomId} AND m.publication_status = 'committed'
          AND s.publication_status = 'committed' AND s.deleted_at IS NULL
          ${input.beforeSeq === undefined ? sql`` : sql`AND m.seq < ${input.beforeSeq}`}
          ${input.excludeMessageId === undefined ? sql`` : sql`AND m.message_id <> ${input.excludeMessageId}`}
          ${input.excludeSourceId === undefined ? sql`` : sql`AND m.source_id <> ${input.excludeSourceId}`}
        ORDER BY m.seq DESC, m.message_id DESC LIMIT ${recentLimit}
      `,
    );
  }
  addRows(
    yield* fetchJoinedRowsByPredicateInTx(input.roomId, {
      kind: "messageIds",
      ids: [...new Set(input.citedMessageIds ?? [])],
    }),
  );
  addRows(
    yield* fetchJoinedRowsByPredicateInTx(input.roomId, {
      kind: "sourceIds",
      ids: [...new Set((input.citedSources ?? []).map(({ sourceId }) => sourceId))],
    }),
  );

  let replyLinks: ReadonlyMap<MessageId, MessageId | null> | undefined;
  const maxDepth = Math.max(0, input.maxReplyChainDepth ?? DEFAULT_REPLY_CHAIN_DEPTH);
  if (input.replyToMessageId !== undefined && input.replyToMessageId !== null && maxDepth > 0) {
    const chain = yield* fetchBoundedReplyChainRecordsInTx({
      roomId: input.roomId,
      replyToMessageId: input.replyToMessageId,
      maxDepth,
    });
    addRows(chain.rows);
    replyLinks = chain.replyLinks;
  }

  const records = yield* Effect.forEach([...rowsByMessageId.values()], decodeJoinedRecord);
  return selectOfficialRoomHistoryEntries(records, input, replyLinks);
});

export const selectOfficialRoomHistoryForContext = Effect.fn(
  "RoomHistoryQuery.selectOfficialHistory",
)(function* (input: SelectOfficialRoomHistoryInput) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql
    .withTransaction(selectOfficialRoomHistoryForContextInTx(input))
    .pipe(NodeSqliteClient.readOnly, Effect.provideService(SqlClient.SqlClient, sql));
});

interface RoomMetaRow {
  readonly roomId: string;
  readonly nextSeq: number;
}

interface RoomSeqRow {
  readonly seq: number;
}

interface RoomDeliveryRow {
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

const decodeFrozenInputJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeRecipientDelivery = Schema.decodeUnknownEffect(RecipientDelivery);
const decodePositiveInt = Schema.decodeSync(PositiveInt);

const DEFAULT_ROOM_HISTORY_LIMIT = 50;
const DEFAULT_ROOM_HISTORY_BEFORE = 20;
const DEFAULT_ROOM_HISTORY_AFTER = 20;

const decodeRoomDeliveryRow = Effect.fn("RoomHistoryQuery.decodeDeliveryRow")(function* (
  row: RoomDeliveryRow,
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
      bindingGeneration: frozenInput["bindingGeneration"] ?? row.bindingGeneration,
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
});

const roomHistoryStatusFilter = (sql: SqlClient.SqlClient, includeDeleted?: boolean) =>
  includeDeleted
    ? sql`publication_status IN ('committed', 'publishing', 'interrupted', 'deleted')`
    : sql`publication_status IN ('committed', 'publishing', 'interrupted')`;

const selectRoomHistoryRowsInTx = Effect.fn("RoomHistoryQuery.selectHistoryRowsInTx")(function* (
  sql: SqlClient.SqlClient,
  request: TimelineRoomHistoryRequest,
): Effect.fn.Return<ReadonlyArray<RoomMessageRow> | null, SqlError> {
  const statusFilter = roomHistoryStatusFilter(sql, request.includeDeleted);
  if (request.aroundSeq !== undefined || request.messageId !== undefined) {
    let targetSeq = request.aroundSeq;
    if (targetSeq === undefined && request.messageId !== undefined) {
      const [found] = yield* sql<RoomSeqRow>`
        SELECT seq FROM exodus_room_messages
        WHERE room_id = ${request.roomId} AND message_id = ${request.messageId} AND ${statusFilter}
        LIMIT 1
      `;
      targetSeq = found === undefined ? undefined : decodePositiveInt(found.seq);
    }
    if (targetSeq === undefined) return null;
    const beforeCount = request.beforeCount ?? DEFAULT_ROOM_HISTORY_BEFORE;
    const afterCount = request.afterCount ?? DEFAULT_ROOM_HISTORY_AFTER;
    const beforeRows = yield* sql<RoomMessageRow>`
      SELECT ${sql.unsafe(ROOM_MESSAGE_COLUMNS)} FROM exodus_room_messages
      WHERE room_id = ${request.roomId} AND ${statusFilter} AND seq <= ${targetSeq}
      ORDER BY seq DESC, message_id DESC LIMIT ${beforeCount + 1}
    `;
    const afterRows =
      afterCount === 0
        ? []
        : yield* sql<RoomMessageRow>`
            SELECT ${sql.unsafe(ROOM_MESSAGE_COLUMNS)} FROM exodus_room_messages
            WHERE room_id = ${request.roomId} AND ${statusFilter} AND seq > ${targetSeq}
            ORDER BY seq ASC, message_id ASC LIMIT ${afterCount}
          `;
    return [...[...beforeRows].reverse(), ...afterRows];
  }
  const limit = request.limit ?? DEFAULT_ROOM_HISTORY_LIMIT;
  if (request.afterSeq !== undefined) {
    return yield* sql<RoomMessageRow>`
      SELECT ${sql.unsafe(ROOM_MESSAGE_COLUMNS)} FROM exodus_room_messages
      WHERE room_id = ${request.roomId} AND ${statusFilter} AND seq > ${request.afterSeq}
      ORDER BY seq ASC, message_id ASC LIMIT ${limit}
    `;
  }
  const descRows = yield* sql<RoomMessageRow>`
    SELECT ${sql.unsafe(ROOM_MESSAGE_COLUMNS)} FROM exodus_room_messages
    WHERE room_id = ${request.roomId} AND ${statusFilter}
      ${request.beforeSeq === undefined ? sql`` : sql`AND seq < ${request.beforeSeq}`}
    ORDER BY seq DESC, message_id DESC LIMIT ${limit}
  `;
  return [...descRows].reverse();
});

const readRoomDeliveriesForMessagesInTx = Effect.fn("RoomHistoryQuery.readDeliveriesForMessages")(
  function* (
    sql: SqlClient.SqlClient,
    roomId: RoomId,
    messageIds: ReadonlyArray<MessageId>,
  ): Effect.fn.Return<ReadonlyArray<RecipientDelivery>, SqlError | Schema.SchemaError> {
    if (messageIds.length === 0) return [];
    const deliveryRows = yield* sql<RoomDeliveryRow>`
      SELECT delivery_id AS deliveryId, room_id AS roomId, message_id AS messageId,
             message_revision AS messageRevision, recipient_bot_id AS recipientBotId,
             binding_id AS bindingId, binding_generation AS bindingGeneration,
             command_id AS commandId, status, frozen_input_json AS frozenInputJson,
             native_thread_id AS nativeThreadId, native_run_id AS nativeRunId,
             error_code AS errorCode, error_message AS errorMessage,
             retry_count AS retryCount, version,
             created_at AS createdAt, updated_at AS updatedAt
      FROM exodus_recipient_deliveries
      WHERE room_id = ${roomId} AND message_id IN ${sql.in(messageIds)}
      ORDER BY created_at ASC, delivery_id ASC
    `;
    return yield* Effect.forEach(deliveryRows, decodeRoomDeliveryRow);
  },
);

/** Reads a paginated or anchored Room history window plus its deliveries by room and sequence. */
export const readRoomHistoryWindowInTx = Effect.fn("RoomHistoryQuery.readHistoryWindowInTx")(
  function* (
    sql: SqlClient.SqlClient,
    request: TimelineRoomHistoryRequest,
  ): Effect.fn.Return<
    TimelineRoomHistoryResponse,
    TimelineRoomNotFoundError | SqlError | Schema.SchemaError
  > {
    const [room] = yield* sql<RoomMetaRow>`
      SELECT room_id AS roomId, next_seq AS nextSeq FROM exodus_rooms
      WHERE room_id = ${request.roomId} LIMIT 1
    `;
    if (room === undefined) {
      return yield* Effect.fail({ _tag: "room_not_found", roomId: request.roomId } as const);
    }
    const statusFilter = roomHistoryStatusFilter(sql, request.includeDeleted);
    const rows = yield* selectRoomHistoryRowsInTx(sql, request);
    if (rows === null) {
      return {
        roomId: request.roomId,
        nextSeq: decodePositiveInt(room.nextSeq),
        messages: [],
        recipientDeliveries: [],
        hasOlder: false,
        hasNewer: false,
        oldestSeq: null,
        newestSeq: null,
      };
    }

    const messages = yield* Effect.forEach(rows, decodeRoomMessageRow);
    const oldestSeq = messages[0]?.seq ?? null;
    const newestSeq = messages.at(-1)?.seq ?? null;
    const [olderCheck, newerCheck] =
      oldestSeq === null || newestSeq === null
        ? [[], []]
        : yield* Effect.all([
            sql<{ readonly hit: number }>`
              SELECT 1 AS hit FROM exodus_room_messages
              WHERE room_id = ${request.roomId} AND ${statusFilter} AND seq < ${oldestSeq} LIMIT 1
            `,
            sql<{ readonly hit: number }>`
              SELECT 1 AS hit FROM exodus_room_messages
              WHERE room_id = ${request.roomId} AND ${statusFilter} AND seq > ${newestSeq} LIMIT 1
            `,
          ]);
    const recipientDeliveries = yield* readRoomDeliveriesForMessagesInTx(
      sql,
      request.roomId,
      messages.map((message) => message.messageId),
    );
    return {
      roomId: request.roomId,
      nextSeq: decodePositiveInt(room.nextSeq),
      messages,
      recipientDeliveries,
      hasOlder: olderCheck.length > 0,
      hasNewer: newerCheck.length > 0,
      oldestSeq,
      newestSeq,
    };
  },
);
