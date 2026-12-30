import {
  BotHistoryCursor,
  type BotHistoryEntry,
  type BotHistoryOrder,
  type BotHistorySearchHit,
} from "@exodus/contracts/conversation";
import {
  BotId,
  IsoDateTime,
  PositiveInt,
  Revision,
  SourceId,
  TrimmedNonEmptyString,
  BindingId,
  type ConversationId,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionTurnItem } from "@exodus/contracts/execution";
import type { SourceAuthor } from "@exodus/contracts/source";
import { formatHistoryLinkHref } from "@exodus/shared/historyLinks";
import { findThreadSearchOccurrences } from "@exodus/shared/threadSearch";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { decodeTurnItemPayload, encodeIdList } from "../../execution/projection/codecs.ts";
import {
  buildCrossBindingTimelineEntries,
  readBindingMetaInTx,
  type ConversationTimelineEntry,
} from "../chapter/chapterStore.ts";
import { readVisibleThreadTurnItemsInTx } from "../../execution/projection/timeline/timelineIndex.ts";
import {
  buildSearchSnippet,
  extractTurnItemSearchSegments,
  matchesIsoTimeBounds,
  readThreadMessageSourceRefsInTx,
  readTombstonedThreadMessageKeysInTx,
  validateIsoTimeBounds,
} from "../timeline/earlyHistorySearch.ts";
import {
  invalidRequest,
  type AuthorizedHistoryConversation,
  type BotHistoryError,
} from "./historyScope.ts";

const HISTORY_TURN_ITEM_TYPES = new Set<ExecutionTurnItem["type"]>([
  "user_message",
  "assistant_message",
  "proposed_plan",
  "system_notice",
  "compaction",
  "handoff",
  "notification",
]);

interface TurnPayloadRow {
  readonly turn_item_id: string;
  readonly payload_json: string;
}

interface CommittedRoomMessageRow {
  readonly message_id: string;
  readonly seq: number;
  readonly author_kind: "user" | "bot" | "system";
  readonly author_bot_id: string | null;
  readonly body_text: string;
  readonly source_id: string;
  readonly source_revision: number;
  readonly created_at: string;
}

export interface MaterializedHistoryRecord {
  readonly entry: BotHistoryEntry;
  readonly sortTimeMs: number;
  readonly positionKey: string;
  readonly searchText: string;
}

export interface BotHistorySearchCursorPayload {
  readonly v: 2;
  readonly kind: "search";
  readonly sortTimeMs: number;
  readonly conversationId: string;
  readonly positionKey: string;
  readonly mainScope?: string;
}

export interface BotHistoryReadCursorPayload {
  readonly v: 2;
  readonly kind: "read";
  readonly conversationId: string;
  readonly positionKey: string;
  readonly mainScope?: string;
}

export interface HistoryRecordPosition {
  readonly positionKey: string;
  readonly sortTimeMs: number;
  readonly bindingId: BindingId | null;
  readonly turnItemId: string | null;
  readonly messageId: string | null;
  readonly roomSeq: number | null;
}

const timelinePosition = (entry: ConversationTimelineEntry): HistoryRecordPosition => ({
  positionKey: `${String(entry.displayOrder).padStart(12, "0")}:${entry.bindingId}:${entry.turnItemId}`,
  sortTimeMs: entry.effectiveTimeMs,
  bindingId: entry.bindingId,
  turnItemId: entry.turnItemId,
  messageId: entry.messageId,
  roomSeq: null,
});

const MAX_CURSOR_LENGTH = 4_096;

export function encodeBotHistoryCursor(
  payload: BotHistorySearchCursorPayload | BotHistoryReadCursorPayload,
): BotHistoryCursor {
  return BotHistoryCursor.make(Buffer.from(JSON.stringify(payload), "utf8").toString("base64url"));
}

export function decodeBotHistoryCursor(
  raw: string,
): BotHistorySearchCursorPayload | BotHistoryReadCursorPayload | null {
  if (raw.length === 0 || raw.length > MAX_CURSOR_LENGTH) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || !("v" in parsed) || parsed.v !== 2) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (record.mainScope !== undefined && typeof record.mainScope !== "string") return null;
  const scope = record.mainScope === undefined ? {} : { mainScope: record.mainScope };
  if (
    record.kind === "search" &&
    typeof record.sortTimeMs === "number" &&
    Number.isFinite(record.sortTimeMs) &&
    typeof record.conversationId === "string" &&
    typeof record.positionKey === "string"
  ) {
    return {
      v: 2,
      kind: "search",
      sortTimeMs: record.sortTimeMs,
      conversationId: record.conversationId,
      positionKey: record.positionKey,
      ...scope,
    };
  }
  if (
    record.kind === "read" &&
    typeof record.conversationId === "string" &&
    typeof record.positionKey === "string"
  ) {
    return {
      v: 2,
      kind: "read",
      conversationId: record.conversationId,
      positionKey: record.positionKey,
      ...scope,
    };
  }
  return null;
}

export function validateTimeBounds(
  from: IsoDateTime | undefined,
  to: IsoDateTime | undefined,
): Effect.Effect<void, BotHistoryError> {
  const result = validateIsoTimeBounds(from, to);
  return result.ok ? Effect.void : Effect.fail(invalidRequest(result.reason));
}

function resolveTurnItemAuthor(
  item: ExecutionTurnItem,
  botId: BotId | null,
  senderBotByThreadId: ReadonlyMap<string, BotId>,
): SourceAuthor {
  if (item.type === "user_message") {
    if (item.createdBy === "agent") {
      const senderBotId =
        item.senderThreadId === undefined
          ? undefined
          : senderBotByThreadId.get(item.senderThreadId);
      return senderBotId === undefined ? { kind: "system" } : { kind: "bot", botId: senderBotId };
    }
    if (item.createdBy === "system") return { kind: "system" };
    return { kind: "user" };
  }
  if ((item.type === "assistant_message" || item.type === "proposed_plan") && botId !== null) {
    return { kind: "bot", botId };
  }
  return { kind: "system" };
}

const readSenderBotsByThreadIdInTx = Effect.fn("BotHistoryEntries.readSenderBots")(function* (
  sql: SqlClient.SqlClient,
  threadIds: ReadonlyArray<string>,
) {
  const uniqueIds = [...new Set(threadIds)];
  const map = new Map<string, BotId>();
  if (uniqueIds.length === 0) return map;
  const encoded = encodeIdList(uniqueIds);
  const rows = yield* sql<{ readonly thread_id: string; readonly bot_id: string }>`
    SELECT thread_id, bot_id
    FROM exodus_execution_bindings
    WHERE thread_id IN (SELECT value FROM json_each(${encoded}))
  `;
  for (const row of rows) {
    map.set(row.thread_id, BotId.make(row.bot_id));
  }
  return map;
});

function resolveTurnItemText(item: ExecutionTurnItem): string {
  switch (item.type) {
    case "user_message":
    case "assistant_message":
      return item.text;
    case "proposed_plan":
      return item.markdown;
    case "system_notice":
      return item.message;
    case "compaction":
    case "handoff":
      return item.summary ?? "";
    case "notification":
      return item.detail ? `${item.summary}\n${item.detail}` : item.summary;
    default:
      return extractTurnItemSearchSegments(item).join("\n");
  }
}

const loadTimelineHistoryIndexInTx = Effect.fn("BotHistoryEntries.loadTimelineIndex")(function* (
  sql: SqlClient.SqlClient,
  conversation: AuthorizedHistoryConversation,
  options: {
    readonly activeProjectIds: ReadonlySet<ProjectId>;
    readonly bindingId?: BindingId;
    readonly from?: IsoDateTime;
    readonly to?: IsoDateTime;
  },
) {
  // Resolve permitted segments before reading even timeline metadata. Invalidated historical
  // segments remain readable; project revocation and matter ownership are independent gates.
  const encodedProjects = encodeIdList([...options.activeProjectIds]);
  const location = conversation.topicLocation;
  const bindingRows = yield* sql<{ readonly binding_id: string }>`
    SELECT binding_id FROM exodus_execution_bindings
    WHERE conversation_id = ${conversation.conversationId}
      AND bot_id = ${conversation.botId}
      AND kind = ${conversation.kind === "main" ? "bot_main" : "bot_fork"}
      AND (project_id IS NULL OR project_id IN (SELECT value FROM json_each(${encodedProjects})))
      ${conversation.matterId === undefined ? sql`` : sql`AND matter_id IS ${conversation.matterId}`}
      ${
        location === undefined
          ? sql``
          : sql`AND environment_id = 'local' AND project_id IS ${location.projectId}
        AND (project_id IS NULL OR cwd = ${location.cwd})`
      }
      ${options.bindingId === undefined ? sql`` : sql`AND binding_id = ${options.bindingId}`}
    ORDER BY created_at ASC, generation ASC, binding_id ASC
  `;
  const bindingMetas = yield* Effect.forEach(bindingRows, (row) =>
    readBindingMetaInTx(sql, BindingId.make(row.binding_id)),
  );
  const bindings = bindingMetas.filter((binding) => binding !== undefined);
  const visibleRows = yield* readVisibleThreadTurnItemsInTx(
    sql,
    bindings.map((binding) => binding.threadId),
  );
  const timeline = buildCrossBindingTimelineEntries(
    conversation.conversationId,
    bindings,
    visibleRows,
  );
  const eligible = timeline.filter(
    (entry) =>
      HISTORY_TURN_ITEM_TYPES.has(entry.itemType) &&
      matchesIsoTimeBounds(entry.createdAt, options.from, options.to),
  );
  const tombstonedKeys = yield* readTombstonedThreadMessageKeysInTx(
    sql,
    eligible.flatMap((entry) => (entry.messageId === null ? [] : [entry.messageId])),
  );
  const entries = eligible.filter(
    (entry) =>
      entry.messageId === null || !tombstonedKeys.has(`${entry.threadId}:${entry.messageId}`),
  );
  const positions = entries.map(timelinePosition);
  const entryByKey = new Map(entries.map((entry, index) => [positions[index]!.positionKey, entry]));
  return {
    positions,
    read: (selected: ReadonlyArray<HistoryRecordPosition>) =>
      materializeTimelineHistoryRecordsInTx(
        sql,
        conversation,
        selected.map((position) => entryByKey.get(position.positionKey)!),
      ),
  };
});

const materializeTimelineHistoryRecordsInTx = Effect.fn("BotHistoryEntries.materializeTimeline")(
  function* (
    sql: SqlClient.SqlClient,
    conversation: AuthorizedHistoryConversation,
    eligible: ReadonlyArray<ConversationTimelineEntry>,
  ) {
    if (eligible.length === 0) return [] as ReadonlyArray<MaterializedHistoryRecord>;

    const encodedItemIds = encodeIdList(eligible.map((entry) => entry.turnItemId));
    const payloadRows = yield* sql<TurnPayloadRow>`
    SELECT turn_item_id, payload_json
    FROM exodus_timeline_items
    WHERE turn_item_id IN (SELECT value FROM json_each(${encodedItemIds}))
  `;
    const payloadById = new Map(payloadRows.map((row) => [row.turn_item_id, row.payload_json]));
    const messageIds = eligible
      .map((entry) => entry.messageId)
      .filter((id): id is NonNullable<typeof id> => id !== null);
    const sourceRefs = yield* readThreadMessageSourceRefsInTx(sql, messageIds);

    const decodedEntries: Array<{
      readonly entry: (typeof eligible)[number];
      readonly decoded: ExecutionTurnItem;
    }> = [];
    const agentSenderThreadIds: Array<string> = [];
    for (const entry of eligible) {
      const rawPayload = payloadById.get(entry.turnItemId);
      if (rawPayload === undefined) continue;
      const decoded = yield* decodeTurnItemPayload(rawPayload);
      decodedEntries.push({ entry, decoded });
      if (
        decoded.type === "user_message" &&
        decoded.createdBy === "agent" &&
        decoded.senderThreadId !== undefined
      ) {
        agentSenderThreadIds.push(decoded.senderThreadId);
      }
    }
    const senderBotByThreadId = yield* readSenderBotsByThreadIdInTx(sql, agentSenderThreadIds);

    const records: Array<MaterializedHistoryRecord> = [];
    for (const { entry, decoded } of decodedEntries) {
      const text = resolveTurnItemText(decoded);
      const searchText = extractTurnItemSearchSegments(decoded).join("\n") || text;
      const sourceRef =
        entry.messageId === null
          ? null
          : (sourceRefs.get(`${entry.threadId}:${entry.messageId}`) ?? null);
      const link = TrimmedNonEmptyString.make(
        formatHistoryLinkHref({
          conversationId: conversation.conversationId,
          bindingId: entry.bindingId,
          turnItemId: entry.turnItemId,
          ...(entry.messageId === null ? {} : { messageId: entry.messageId }),
          ...(sourceRef === null
            ? {}
            : { sourceId: sourceRef.sourceId, revision: sourceRef.revision }),
        }),
      );
      records.push({
        entry: {
          conversationId: conversation.conversationId,
          conversationKind: conversation.kind,
          conversationTitle: conversation.title,
          bindingId: entry.bindingId,
          projectId: entry.projectId,
          turnItemId: entry.turnItemId,
          messageId: entry.messageId === null ? null : TrimmedNonEmptyString.make(entry.messageId),
          roomSeq: null,
          author: resolveTurnItemAuthor(decoded, conversation.botId, senderBotByThreadId),
          createdAt: entry.createdAt,
          text,
          sourceRef,
          link,
        },
        sortTimeMs: entry.effectiveTimeMs,
        positionKey: timelinePosition(entry).positionKey,
        searchText,
      });
    }
    return records;
  },
);

const loadRoomHistoryRecordsInTx = Effect.fn("BotHistoryEntries.loadRoom")(function* (
  sql: SqlClient.SqlClient,
  conversation: AuthorizedHistoryConversation,
  options: {
    readonly bindingId?: BindingId;
    readonly from?: IsoDateTime;
    readonly to?: IsoDateTime;
  } = {},
) {
  if (conversation.roomId === null || options.bindingId !== undefined) {
    return [] as ReadonlyArray<MaterializedHistoryRecord>;
  }
  const rows = yield* sql<CommittedRoomMessageRow>`
    SELECT
      m.message_id,
      m.seq,
      m.author_kind,
      m.author_bot_id,
      m.body_text,
      m.source_id,
      s.revision AS source_revision,
      m.created_at
    FROM exodus_room_messages AS m
    JOIN exodus_source_refs AS s
      ON s.source_id = m.source_id
     AND s.owner_kind = 'room'
     AND s.owner_id = m.room_id
     AND s.native_kind = 'room_message'
     AND s.native_scope_id = m.room_id
     AND s.native_id = m.message_id
    WHERE m.room_id = ${conversation.roomId}
      AND m.publication_status = 'committed'
      AND s.publication_status = 'committed'
      AND s.deleted_at IS NULL
    ORDER BY m.seq ASC, m.message_id ASC
  `;

  const records: Array<MaterializedHistoryRecord> = [];
  for (const row of rows) {
    if (!matchesIsoTimeBounds(row.created_at, options.from, options.to)) continue;
    const roomSeq = PositiveInt.make(row.seq);
    const sourceRef = {
      sourceId: SourceId.make(row.source_id),
      revision: Revision.make(row.source_revision),
    };
    const author: SourceAuthor =
      row.author_kind === "bot" && row.author_bot_id !== null
        ? { kind: "bot", botId: BotId.make(row.author_bot_id) }
        : { kind: row.author_kind === "user" ? "user" : "system" };
    const link = TrimmedNonEmptyString.make(
      formatHistoryLinkHref({
        conversationId: conversation.conversationId,
        roomSeq,
        messageId: row.message_id,
        sourceId: sourceRef.sourceId,
        revision: sourceRef.revision,
      }),
    );
    const parsedTime = Date.parse(row.created_at);
    records.push({
      entry: {
        conversationId: conversation.conversationId,
        conversationKind: "room",
        conversationTitle: conversation.title,
        bindingId: null,
        projectId: conversation.projectId,
        turnItemId: null,
        messageId: TrimmedNonEmptyString.make(row.message_id),
        roomSeq,
        author,
        createdAt: IsoDateTime.make(row.created_at),
        text: row.body_text,
        sourceRef,
        link,
      },
      sortTimeMs: Number.isFinite(parsedTime) ? parsedTime : row.seq,
      positionKey: `room:${String(row.seq).padStart(12, "0")}:${row.message_id}`,
      searchText: row.body_text,
    });
  }
  return records;
});

export const loadConversationHistoryIndexInTx = Effect.fn(
  "BotHistoryEntries.loadConversationIndex",
)(function* (
  sql: SqlClient.SqlClient,
  conversation: AuthorizedHistoryConversation,
  options: {
    readonly activeProjectIds: ReadonlySet<ProjectId>;
    readonly bindingId?: BindingId;
    readonly from?: IsoDateTime;
    readonly to?: IsoDateTime;
  },
) {
  if (conversation.kind !== "room") {
    return yield* loadTimelineHistoryIndexInTx(sql, conversation, options);
  }
  const records = yield* loadRoomHistoryRecordsInTx(sql, conversation, options);
  const byKey = new Map(records.map((record) => [record.positionKey, record]));
  return {
    positions: records.map((record): HistoryRecordPosition => ({
      positionKey: record.positionKey,
      sortTimeMs: record.sortTimeMs,
      bindingId: record.entry.bindingId,
      turnItemId: record.entry.turnItemId,
      messageId: record.entry.messageId,
      roomSeq: record.entry.roomSeq,
    })),
    read: (selected: ReadonlyArray<HistoryRecordPosition>) =>
      Effect.succeed(selected.map((position) => byKey.get(position.positionKey)!)),
  };
});

export interface SearchHitRecord {
  readonly hit: BotHistorySearchHit;
  readonly sortTimeMs: number;
  readonly conversationId: ConversationId;
  readonly positionKey: string;
}

export function matchHistoryRecords(
  records: ReadonlyArray<MaterializedHistoryRecord>,
  query: string,
): ReadonlyArray<SearchHitRecord> {
  const matched: Array<SearchHitRecord> = [];
  for (const record of records) {
    if (record.searchText.length === 0) continue;
    const offsets = findThreadSearchOccurrences(record.searchText, query);
    if (offsets.length === 0) continue;
    const { text: _text, ...base } = record.entry;
    matched.push({
      hit: {
        ...base,
        snippet: buildSearchSnippet(record.searchText, offsets[0]!, query.length),
        matchCount: PositiveInt.make(offsets.length),
      },
      sortTimeMs: record.sortTimeMs,
      conversationId: record.entry.conversationId,
      positionKey: record.positionKey,
    });
  }
  return matched;
}

export function compareSearchHitRecords(
  left: Pick<SearchHitRecord, "sortTimeMs" | "conversationId" | "positionKey">,
  right: Pick<SearchHitRecord, "sortTimeMs" | "conversationId" | "positionKey">,
  order: BotHistoryOrder,
): number {
  const dir = order === "newest_first" ? -1 : 1;
  const timeCmp = (left.sortTimeMs - right.sortTimeMs) * dir;
  if (timeCmp !== 0) return timeCmp;
  const convCmp = left.conversationId.localeCompare(right.conversationId) * dir;
  if (convCmp !== 0) return convCmp;
  return left.positionKey.localeCompare(right.positionKey) * dir;
}
