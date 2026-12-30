import {
  BindingId,
  IsoDateTime,
  MessageId as NativeMessageId,
  PositiveInt,
  ProjectId,
  Revision,
  RunId,
  SourceId,
  ThreadId,
  TurnItemId,
  type ConversationId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionTurnItem } from "@exodus/contracts/execution";
import type {
  ChapterAnchor,
  TimelineSearchHit,
  TimelineSearchResponse,
} from "@exodus/contracts/conversation";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { searchableMessageSegments, searchablePlanSegments } from "@exodus/shared/threadFindText";
import { findThreadSearchOccurrences } from "@exodus/shared/threadSearch";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { decodeTurnItemPayload, encodeIdList } from "../../execution/projection/codecs.ts";
import type { ConversationTimelineEntry } from "../chapter/chapterStore.ts";
import type { TimelineWindowCursorPayload } from "./timelineCursor.ts";

const SNIPPET_HALF_WINDOW = 60;

interface TurnPayloadRow {
  readonly turn_item_id: string;
  readonly payload_json: string;
}

interface ThreadMessageSourceRow {
  readonly thread_id: string;
  readonly message_id: string;
  readonly source_id: string;
  readonly revision: number;
}

interface RoomMetaRow {
  readonly room_id: string;
  readonly project_id: string | null;
  readonly revision: number;
}

interface RoomSearchRow {
  readonly message_id: string;
  readonly seq: number;
  readonly author_kind: "user" | "bot" | "system";
  readonly body_text: string;
  readonly source_id: string;
  readonly source_revision: number;
  readonly native_thread_id: string | null;
  readonly native_run_id: string | null;
  readonly created_at: string;
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

const STRICT_ISO_DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;

export type IsoTimeBoundsValidation =
  | { readonly ok: true; readonly fromMs: number | null; readonly toMs: number | null }
  | { readonly ok: false; readonly reason: string };

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function daysInGregorianMonth(year: number, month: number): number {
  if (month === 2 && ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0)) {
    return 29;
  }
  return DAYS_IN_MONTH[month - 1] ?? 0;
}

function parseStrictIsoTimestampMs(value: string): number | null {
  const match = STRICT_ISO_DATETIME_PATTERN.exec(value);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const tzHour = match[9] === undefined ? 0 : Number(match[9]);
  const tzMinute = match[10] === undefined ? 0 : Number(match[10]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInGregorianMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    tzHour > 23 ||
    tzMinute > 59
  ) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function validateIsoTimeBounds(
  from: string | undefined,
  to: string | undefined,
): IsoTimeBoundsValidation {
  const fromMs = from === undefined ? null : parseStrictIsoTimestampMs(from);
  if (from !== undefined && fromMs === null) {
    return {
      ok: false,
      reason: "Invalid 'from' timestamp: expected an ISO-8601 date-time with timezone.",
    };
  }
  const toMs = to === undefined ? null : parseStrictIsoTimestampMs(to);
  if (to !== undefined && toMs === null) {
    return {
      ok: false,
      reason: "Invalid 'to' timestamp: expected an ISO-8601 date-time with timezone.",
    };
  }
  if (fromMs !== null && toMs !== null && fromMs > toMs) {
    return {
      ok: false,
      reason: "Invalid time range: 'from' must be on or before 'to'.",
    };
  }
  return { ok: true, fromMs, toMs };
}

export function matchesIsoTimeBounds(
  timestamp: string,
  from: string | undefined,
  to: string | undefined,
): boolean {
  if (from === undefined && to === undefined) return true;
  const bounds = validateIsoTimeBounds(from, to);
  if (!bounds.ok) return false;
  const valueMs = Date.parse(timestamp);
  if (!Number.isFinite(valueMs)) return false;
  if (bounds.fromMs !== null && valueMs < bounds.fromMs) return false;
  if (bounds.toMs !== null && valueMs > bounds.toMs) return false;
  return true;
}

export function extractTurnItemSearchSegments(item: ExecutionTurnItem): ReadonlyArray<string> {
  switch (item.type) {
    case "user_message":
      return (
        searchableMessageSegments({
          role: "user",
          text: item.text,
          streaming: false,
          context: undefined,
        }) ?? []
      );
    case "assistant_message":
      return (
        searchableMessageSegments({
          role: "assistant",
          text: item.text,
          streaming: item.streaming,
          context: undefined,
        }) ?? []
      );
    case "proposed_plan":
      return searchablePlanSegments(item.markdown);
    case "reasoning":
      return item.text.length > 0 ? [item.text] : [];
    case "system_notice":
    case "run_interrupt_request":
    case "run_interrupt_result":
      return item.message.length > 0 ? [item.message] : [];
    case "compaction":
    case "handoff":
      return item.summary !== undefined && item.summary.length > 0 ? [item.summary] : [];
    case "command_execution":
      return [item.input, ...(item.output === undefined ? [] : [item.output])].filter(
        (segment) => segment.length > 0,
      );
    case "file_change":
      return [item.fileName];
    case "notification":
      return [item.summary, ...(item.detail === undefined ? [] : [item.detail])].filter(
        (segment) => segment.length > 0,
      );
    case "error":
      return [item.failure.message];
    default:
      return [];
  }
}

export function summarizeTurnItemPreview(item: ExecutionTurnItem, maxChars = 140): string {
  const joined = normalizeWhitespace(extractTurnItemSearchSegments(item).join(" "));
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars - 1).trimEnd()}…`;
}

export function buildSearchSnippet(text: string, offset: number, queryLength: number): string {
  const start = Math.max(0, offset - SNIPPET_HALF_WINDOW);
  const end = Math.min(text.length, offset + Math.max(1, queryLength) + SNIPPET_HALF_WINDOW);
  const slice = normalizeWhitespace(text.slice(start, end));
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${slice}${suffix}`;
}

export const readThreadMessageSourceRefsInTx = Effect.fn("ExodusTimelineSearch.readMessageSources")(
  function* (
    sql: SqlClient.SqlClient,
    messageIds: ReadonlyArray<string>,
  ): Effect.fn.Return<ReadonlyMap<string, SourceRevisionRef>, SqlError> {
    const uniqueIds = [...new Set(messageIds)];
    const map = new Map<string, SourceRevisionRef>();
    if (uniqueIds.length === 0) return map;
    const encoded = encodeIdList(uniqueIds);
    const rows = yield* sql<ThreadMessageSourceRow>`
      SELECT native_scope_id AS thread_id, native_id AS message_id, source_id, revision
      FROM exodus_source_refs
      WHERE native_kind = 'thread_message'
        AND publication_status = 'committed'
        AND deleted_at IS NULL
        AND native_id IN (SELECT value FROM json_each(${encoded}))
    `;
    for (const row of rows) {
      map.set(`${row.thread_id}:${row.message_id}`, {
        sourceId: SourceId.make(row.source_id),
        revision: Revision.make(row.revision),
      });
    }
    return map;
  },
);

export const readTombstonedThreadMessageKeysInTx = Effect.fn(
  "ExodusTimelineSearch.readTombstonedMessageKeys",
)(function* (
  sql: SqlClient.SqlClient,
  messageIds: ReadonlyArray<string>,
): Effect.fn.Return<ReadonlySet<string>, SqlError> {
  const uniqueIds = [...new Set(messageIds)];
  const tombstoned = new Set<string>();
  if (uniqueIds.length === 0) return tombstoned;
  const encoded = encodeIdList(uniqueIds);
  const rows = yield* sql<{ readonly thread_id: string; readonly message_id: string }>`
    SELECT native_scope_id AS thread_id, native_id AS message_id
    FROM exodus_source_refs
    WHERE native_kind = 'thread_message'
      AND deleted_at IS NOT NULL
      AND native_id IN (SELECT value FROM json_each(${encoded}))
  `;
  for (const row of rows) {
    tombstoned.add(`${row.thread_id}:${row.message_id}`);
  }
  return tombstoned;
});

const collectMatchingHits = Effect.fn("ExodusTimelineSearch.collectMatchingHits")(
  function* (input: {
    readonly entries: ReadonlyArray<ConversationTimelineEntry>;
    readonly payloadById: ReadonlyMap<string, string>;
    readonly anchorByBindingAndItem: ReadonlyMap<string, ChapterAnchor>;
    readonly sourceRefByThreadAndMessage: ReadonlyMap<string, SourceRevisionRef>;
    readonly tombstonedMessageKeys: ReadonlySet<string>;
    readonly query: string;
  }) {
    const matches: Array<TimelineSearchHit> = [];
    for (const entry of input.entries) {
      if (
        entry.messageId !== null &&
        input.tombstonedMessageKeys.has(`${entry.threadId}:${entry.messageId}`)
      ) {
        continue;
      }
      const rawPayload = input.payloadById.get(entry.turnItemId);
      if (rawPayload === undefined) continue;
      const decoded = yield* decodeTurnItemPayload(rawPayload);
      const segments = extractTurnItemSearchSegments(decoded);
      if (segments.length === 0) continue;
      const joined = segments.join("\n");
      const offsets = findThreadSearchOccurrences(joined, input.query);
      if (offsets.length === 0) continue;
      const matchedAnchor = input.anchorByBindingAndItem.get(
        `${entry.bindingId}:${entry.turnItemId}`,
      );
      const sourceRef =
        entry.messageId === null
          ? null
          : (input.sourceRefByThreadAndMessage.get(`${entry.threadId}:${entry.messageId}`) ?? null);
      matches.push({
        displayOrder: entry.displayOrder,
        conversationId: entry.conversationId,
        bindingId: entry.bindingId,
        threadId: entry.threadId,
        projectId: entry.projectId,
        turnItemId: entry.turnItemId,
        runId: entry.runId,
        messageId: entry.messageId,
        sourceRef,
        itemType: entry.itemType,
        snippet: buildSearchSnippet(joined, offsets[0]!, input.query.length),
        matchCount: PositiveInt.make(offsets.length),
        anchorId: matchedAnchor?.anchorId ?? null,
        createdAt: entry.createdAt,
      });
    }
    return matches;
  },
);

function paginateHits(input: {
  readonly allMatches: ReadonlyArray<TimelineSearchHit>;
  readonly order: "chronological" | "newest_first";
  readonly cursor: TimelineWindowCursorPayload | null;
  readonly limit: number;
}): { readonly hits: ReadonlyArray<TimelineSearchHit>; readonly hasMore: boolean } {
  const ordered =
    input.order === "newest_first" ? [...input.allMatches].reverse() : input.allMatches;
  const cursorFilter = input.cursor;
  const filtered =
    cursorFilter === null
      ? ordered
      : ordered.filter((hit) =>
          input.order === "newest_first"
            ? hit.displayOrder < cursorFilter.displayOrder
            : hit.displayOrder > cursorFilter.displayOrder,
        );
  return {
    hits: filtered.slice(0, input.limit),
    hasMore: filtered.length > input.limit,
  };
}

export const searchConversationHistoryInTx = Effect.fn("ExodusTimelineSearch.searchHistoryInTx")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly conversationId: ConversationId;
      readonly snapshotVersion: number;
      readonly entries: ReadonlyArray<ConversationTimelineEntry>;
      readonly anchors: ReadonlyArray<ChapterAnchor>;
      readonly query: string;
      readonly from?: IsoDateTime;
      readonly to?: IsoDateTime;
      readonly bindingId?: BindingId;
      readonly limit: number;
      readonly order: "chronological" | "newest_first";
      readonly cursor: TimelineWindowCursorPayload | null;
    },
  ) {
    const scopedEntries = input.entries.filter(
      (entry) =>
        (input.bindingId === undefined || entry.bindingId === input.bindingId) &&
        matchesIsoTimeBounds(entry.createdAt, input.from, input.to),
    );
    if (scopedEntries.length === 0) {
      return {
        conversationId: input.conversationId,
        snapshotVersion: input.snapshotVersion,
        query: input.query,
        totalHits: 0,
        hits: [],
        hasMore: false,
      } satisfies TimelineSearchResponse;
    }

    const encodedItemIds = encodeIdList(scopedEntries.map((entry) => entry.turnItemId));
    const payloadRows = yield* sql<TurnPayloadRow>`
      SELECT item.turn_item_id, item.payload_json
      FROM exodus_timeline_items AS item
      WHERE item.turn_item_id IN (SELECT value FROM json_each(${encodedItemIds}))
        -- A redispatch is a landmark. Only the original user message is searchable.
        AND NOT (item.type = 'user_message' AND EXISTS (
          SELECT 1 FROM exodus_execution_snapshots AS snapshot
          JOIN exodus_main_context_transfers AS transfer ON transfer.target_snapshot_id = snapshot.snapshot_id
          JOIN exodus_runs AS run ON run.run_id = snapshot.run_id
          WHERE snapshot.run_id = item.run_id AND snapshot.thread_id = item.thread_id
            AND json_extract(run.payload_json, '$.userMessageId') = json_extract(item.payload_json, '$.messageId')
        ))
    `;
    const payloadById = new Map<string, string>(
      payloadRows.map((row) => [row.turn_item_id, row.payload_json]),
    );
    const anchorByBindingAndItem = new Map<string, ChapterAnchor>();
    for (const anchor of input.anchors) {
      if (anchor.turnItemId === null) continue;
      const key = `${anchor.bindingId}:${anchor.turnItemId}`;
      if (!anchorByBindingAndItem.has(key)) anchorByBindingAndItem.set(key, anchor);
    }
    const messageIds = scopedEntries
      .map((entry) => entry.messageId)
      .filter((id): id is NonNullable<typeof id> => id !== null);
    const sourceRefByThreadAndMessage = yield* readThreadMessageSourceRefsInTx(sql, messageIds);
    const tombstonedMessageKeys = yield* readTombstonedThreadMessageKeysInTx(sql, messageIds);

    const allMatches = yield* collectMatchingHits({
      entries: scopedEntries,
      payloadById,
      anchorByBindingAndItem,
      sourceRefByThreadAndMessage,
      tombstonedMessageKeys,
      query: input.query,
    });
    const page = paginateHits({
      allMatches,
      order: input.order,
      cursor: input.cursor,
      limit: input.limit,
    });
    return {
      conversationId: input.conversationId,
      snapshotVersion: input.snapshotVersion,
      query: input.query,
      totalHits: allMatches.length,
      hits: page.hits,
      hasMore: page.hasMore,
    } satisfies TimelineSearchResponse;
  },
);

export const searchRoomHistoryInTx = Effect.fn("ExodusTimelineSearch.searchRoomHistoryInTx")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly conversationId: ConversationId;
      readonly query: string;
      readonly from?: IsoDateTime;
      readonly to?: IsoDateTime;
      readonly bindingId?: BindingId;
      readonly limit: number;
      readonly order: "chronological" | "newest_first";
      readonly cursor: TimelineWindowCursorPayload | null;
    },
  ) {
    const [room] = yield* sql<RoomMetaRow>`
      SELECT room_id, project_id, revision
      FROM exodus_rooms
      WHERE conversation_id = ${input.conversationId}
      LIMIT 1
    `;
    if (room === undefined) {
      return {
        conversationId: input.conversationId,
        snapshotVersion: 0,
        query: input.query,
        totalHits: 0,
        hits: [],
        hasMore: false,
      } satisfies TimelineSearchResponse;
    }
    const roomBindingId = BindingId.make(room.room_id);
    if (input.bindingId !== undefined && input.bindingId !== roomBindingId) {
      return {
        conversationId: input.conversationId,
        snapshotVersion: room.revision,
        query: input.query,
        totalHits: 0,
        hits: [],
        hasMore: false,
      } satisfies TimelineSearchResponse;
    }

    const rows = yield* sql<RoomSearchRow>`
      SELECT
        m.message_id,
        m.seq,
        m.author_kind,
        m.body_text,
        m.source_id,
        s.revision AS source_revision,
        m.native_thread_id,
        m.native_run_id,
        m.created_at
      FROM exodus_room_messages AS m
      JOIN exodus_source_refs AS s
        ON s.source_id = m.source_id
       AND s.owner_kind = 'room'
       AND s.owner_id = m.room_id
       AND s.native_kind = 'room_message'
       AND s.native_scope_id = m.room_id
       AND s.native_id = m.message_id
      WHERE m.room_id = ${room.room_id}
        AND m.publication_status = 'committed'
        AND s.publication_status = 'committed'
        AND s.deleted_at IS NULL
      ORDER BY m.seq ASC, m.message_id ASC
    `;

    const allMatches: Array<TimelineSearchHit> = [];
    const roomProjectId = room.project_id === null ? null : ProjectId.make(room.project_id);
    for (const row of rows) {
      if (!matchesIsoTimeBounds(row.created_at, input.from, input.to)) continue;
      const offsets = findThreadSearchOccurrences(row.body_text, input.query);
      if (offsets.length === 0) continue;
      const itemType =
        row.author_kind === "user"
          ? "user_message"
          : row.author_kind === "bot"
            ? "assistant_message"
            : "system_notice";
      allMatches.push({
        displayOrder: row.seq,
        conversationId: input.conversationId,
        bindingId: roomBindingId,
        threadId:
          row.native_thread_id === null
            ? ThreadId.make(room.room_id)
            : ThreadId.make(row.native_thread_id),
        projectId: roomProjectId,
        turnItemId: TurnItemId.make(row.message_id),
        runId: row.native_run_id === null ? null : RunId.make(row.native_run_id),
        messageId: NativeMessageId.make(row.message_id),
        roomSeq: PositiveInt.make(row.seq),
        sourceRef: {
          sourceId: SourceId.make(row.source_id),
          revision: Revision.make(row.source_revision),
        },
        itemType,
        snippet: buildSearchSnippet(row.body_text, offsets[0]!, input.query.length),
        matchCount: PositiveInt.make(offsets.length),
        anchorId: null,
        createdAt: IsoDateTime.make(row.created_at),
      });
    }
    const page = paginateHits({
      allMatches,
      order: input.order,
      cursor: input.cursor,
      limit: input.limit,
    });
    return {
      conversationId: input.conversationId,
      snapshotVersion: room.revision + rows.length,
      query: input.query,
      totalHits: allMatches.length,
      hits: page.hits,
      hasMore: page.hasMore,
    } satisfies TimelineSearchResponse;
  },
);
