import {
  IsoDateTime,
  type BindingId,
  type ConversationId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionTurnItem } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { encodeIdList } from "../../execution/projection/codecs.ts";
import {
  toVisibleThreadTurnEntry,
  visibleThreadTurnItemsQuery,
  type VisibleThreadTurnRow,
} from "../../execution/projection/timeline/timelineIndex.ts";
import type {
  ConversationBindingMeta,
  ConversationTimelineEntry,
} from "../chapter/chapterStore.ts";

export const HISTORY_TURN_ITEM_TYPES = new Set<ExecutionTurnItem["type"]>([
  "user_message",
  "assistant_message",
  "proposed_plan",
  "system_notice",
  "compaction",
  "handoff",
  "notification",
]);

export interface HistoryContextTarget {
  readonly bindingId?: BindingId;
  readonly turnItemId?: string;
  readonly roomSeq?: number;
  readonly messageId?: string;
}

interface OrderedRow extends VisibleThreadTurnRow {
  readonly display_order: number;
  readonly effective_time_ms: number;
}

// Use SQL timestamp arithmetic only when it is demonstrably equivalent to the existing
// JavaScript Date.parse + lexicographic ordering. Older noncanonical timestamps and
// non-ASCII identifiers fall back to the existing exact cross-binding implementation.
const supportsSqlOrder = Effect.fn("BotHistoryPaging.supportsSqlOrder")(function* (
  sql: SqlClient.SqlClient,
  encodedThreads: string,
) {
  const [unsupported] = yield* sql`
    WITH visible AS (${visibleThreadTurnItemsQuery(sql, encodedThreads)})
    SELECT 1 FROM visible
    WHERE raw_timestamp IS NOT strftime('%Y-%m-%dT%H:%M:%fZ', raw_timestamp)
       OR typeof(raw_timestamp) <> 'text'
       OR instr(turn_item_id, char(0)) <> 0 OR turn_item_id GLOB '*[^ -~]*'
       OR typeof(ordinal) <> 'integer' OR ordinal NOT BETWEEN -9007199254740991 AND 9007199254740991
    LIMIT 1
  `;
  return unsupported === undefined;
});

function rankedHistoryQuery(
  sql: SqlClient.SqlClient,
  bindings: ReadonlyArray<ConversationBindingMeta>,
  encodedThreads: string,
) {
  const ordering = JSON.stringify(
    bindings.map((binding) => [
      binding.threadId,
      binding.bindingId,
      binding.createdAtMs,
      binding.generation,
    ]),
  );
  // Both windows are over *all* visible turn types, including tool rows and tombstoned
  // messages. Filtering history types first would change effective time and old cursors.
  return sql`
    WITH visible AS (${visibleThreadTurnItemsQuery(sql, encodedThreads)}),
    authorized_bindings AS (
      SELECT json_extract(value, '$[0]') AS binding_thread_id,
             json_extract(value, '$[1]') AS binding_id,
             json_extract(value, '$[2]') AS binding_created_at_ms,
             json_extract(value, '$[3]') AS binding_generation
      FROM json_each(${ordering})
    ),
    effective AS (
      SELECT visible.*, b.binding_id, b.binding_created_at_ms, b.binding_generation,
        MAX(MAX(b.binding_created_at_ms, CAST(round(unixepoch(raw_timestamp, 'subsec') * 1000) AS INTEGER)))
          OVER (PARTITION BY visible.thread_id ORDER BY ordinal, turn_item_id ROWS UNBOUNDED PRECEDING)
          AS effective_time_ms
      FROM visible JOIN authorized_bindings b ON b.binding_thread_id = visible.thread_id
    ),
    ordered AS (
      SELECT effective.*, ROW_NUMBER() OVER (
        ORDER BY effective_time_ms, binding_created_at_ms, binding_generation, ordinal, turn_item_id
      ) - 1 AS display_order
      FROM effective
    )`;
}

function eligibleHistoryQuery(
  sql: SqlClient.SqlClient,
  options: { readonly from?: IsoDateTime; readonly to?: IsoDateTime },
) {
  const timeMs = sql`CAST(round(unixepoch(raw_timestamp, 'subsec') * 1000) AS INTEGER)`;
  return sql`
    FROM ordered
    WHERE type IN (SELECT value FROM json_each(${encodeIdList([...HISTORY_TURN_ITEM_TYPES])}))
      AND (message_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM exodus_source_refs AS tombstone
        WHERE tombstone.native_kind = 'thread_message' AND tombstone.deleted_at IS NOT NULL
          AND tombstone.native_scope_id = ordered.thread_id AND tombstone.native_id = ordered.message_id
      ))
      ${options.from === undefined ? sql`` : sql`AND ${timeMs} >= ${Date.parse(options.from)}`}
      ${options.to === undefined ? sql`` : sql`AND ${timeMs} <= ${Date.parse(options.to)}`}
  `;
}

const toConversationEntry = (
  conversationId: ConversationId,
  bindingsByThread: ReadonlyMap<string, ConversationBindingMeta>,
  row: OrderedRow,
): ConversationTimelineEntry => {
  const entry = toVisibleThreadTurnEntry(row);
  const binding = bindingsByThread.get(row.thread_id)!;
  return {
    conversationId,
    displayOrder: row.display_order,
    effectiveTimeMs: row.effective_time_ms,
    bindingId: binding.bindingId,
    bindingGeneration: binding.generation,
    threadId: entry.threadId,
    projectId: binding.projectId,
    turnItemId: entry.turnItemId,
    runId: entry.runId,
    messageId: entry.messageId,
    itemType: entry.itemType,
    itemStatus: entry.itemStatus,
    messageStreaming: entry.messageStreaming,
    ordinal: entry.ordinal,
    updatedAt: entry.updatedAt,
    createdAt: IsoDateTime.make(entry.rawTimestamp),
  };
};

/** Exact metadata ordering in SQLite, bounded result rows and on-demand payload hydration.
 * A cross-binding prefix maximum/rank still has to examine preceding visible metadata.
 * Do not claim that the SQLite scan itself is bounded to the result page size. */
export const makeBoundedTimelineHistoryIndexInTx = Effect.fn("BotHistoryPaging.makeIndex")(
  function* (
    sql: SqlClient.SqlClient,
    conversationId: ConversationId,
    bindings: ReadonlyArray<ConversationBindingMeta>,
    options: { readonly from?: IsoDateTime; readonly to?: IsoDateTime },
  ) {
    const encodedThreads = encodeIdList(bindings.map((binding) => binding.threadId));
    if (!(yield* supportsSqlOrder(sql, encodedThreads))) return undefined;
    const ranked = rankedHistoryQuery(sql, bindings, encodedThreads);
    const eligible = eligibleHistoryQuery(sql, options);
    const byThread = new Map<string, ConversationBindingMeta>(bindings.map((b) => [b.threadId, b]));
    const convert = (row: OrderedRow) => toConversationEntry(conversationId, byThread, row);
    const readPage = Effect.fn("BotHistoryPaging.readPage")(function* (input: {
      readonly pivot?: number;
      readonly direction: "older" | "newer";
      readonly limit: number;
    }) {
      const rows = yield* sql<OrderedRow>`
        ${ranked} SELECT * ${eligible}
        ${input.pivot === undefined ? sql`` : input.direction === "older" ? sql`AND display_order < ${input.pivot}` : sql`AND display_order > ${input.pivot}`}
        ${input.direction === "older" ? sql`ORDER BY display_order DESC` : sql`ORDER BY display_order ASC`}
        LIMIT ${input.limit}
      `;
      return rows.map(convert);
    });
    const findByOrder = Effect.fn("BotHistoryPaging.findByOrder")(function* (displayOrder: number) {
      const [row] = yield* sql<OrderedRow>`
        ${ranked} SELECT * ${eligible} AND display_order = ${displayOrder} LIMIT 1
      `;
      return row === undefined ? undefined : convert(row);
    });
    const findTarget = Effect.fn("BotHistoryPaging.findTarget")(function* (
      target: HistoryContextTarget,
    ) {
      const where =
        target.bindingId !== undefined && target.turnItemId !== undefined
          ? sql`AND binding_id = ${target.bindingId} AND turn_item_id = ${target.turnItemId}`
          : target.roomSeq !== undefined || target.messageId === undefined
            ? sql`AND 0`
            : sql`AND message_id = ${target.messageId} ${target.bindingId === undefined ? sql`` : sql`AND binding_id = ${target.bindingId}`}`;
      const [row] = yield* sql<OrderedRow>`
        ${ranked} SELECT * ${eligible} ${where} ORDER BY display_order ASC LIMIT 1
      `;
      return row === undefined ? undefined : convert(row);
    });
    return { readPage, findByOrder, findTarget };
  },
);
