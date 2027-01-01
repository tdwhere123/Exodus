import { mayReplayPersonalReadBindingInTx } from "../../access/personal-read/personalReadHistory.ts";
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
import * as SqlClient from "effect/sql/SqlClient";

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
import { hasUnsafeHandoffReplay } from "../handoff/handoffEvidence.ts";
import {
  HISTORY_TURN_ITEM_TYPES,
  makeBoundedTimelineHistoryIndexInTx,
  type HistoryContextTarget,
} from "./historyTimelinePaging.ts";
import {
  historyRecordInaccessible,
  invalidRequest,
  type AuthorizedHistoryConversation,
  type BotHistoryError,
} from "./historyScope.ts";

interface TurnPayloadRow {
  readonly turn_item_id: string;
  readonly payload_json: string;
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

interface TimelineHistoryOptions {
  readonly activeProjectIds: ReadonlySet<ProjectId>;
  readonly bindingId?: BindingId;
  readonly from?: IsoDateTime;
  readonly to?: IsoDateTime;
}

const loadAuthorizedTimelineBindingsInTx = Effect.fn("BotHistoryEntries.loadTimelineBindings")(
  function* (
    sql: SqlClient.SqlClient,
    conversation: AuthorizedHistoryConversation,
    options: TimelineHistoryOptions,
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
      ${conversation.safeTopicHistory ? sql`AND status = 'valid'` : sql``}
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
      Effect.gen(function* () {
        const id = BindingId.make(row.binding_id);
        if (
          !(yield* mayReplayPersonalReadBindingInTx(conversation.personalReadCaller, id).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          ))
        )
          return undefined;
        if (
          conversation.safeTopicHistory &&
          (yield* hasUnsafeHandoffReplay(id).pipe(Effect.provideService(SqlClient.SqlClient, sql)))
        )
          return undefined;
        return yield* readBindingMetaInTx(sql, id);
      }),
    );
    return bindingMetas.filter((binding) => binding !== undefined);
  },
);

export const loadTimelineHistoryIndexInTx = Effect.fn("BotHistoryEntries.loadTimelineIndex")(
  function* (
    sql: SqlClient.SqlClient,
    conversation: AuthorizedHistoryConversation,
    options: TimelineHistoryOptions,
  ) {
    const bindings = yield* loadAuthorizedTimelineBindingsInTx(sql, conversation, options);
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
    const entryByKey = new Map(
      entries.map((entry, index) => [positions[index]!.positionKey, entry]),
    );
    return {
      positions,
      read: (selected: ReadonlyArray<HistoryRecordPosition>) =>
        materializeTimelineHistoryRecordsInTx(
          sql,
          conversation,
          selected.map((position) => entryByKey.get(position.positionKey)!),
        ),
    };
  },
);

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

/** The old opaque cursor retains its exact cross-binding display-order key. The SQL
 * pivot must match both that order and its currently readable identity. */
export const readTimelineHistoryPageInTx = Effect.fn("BotHistoryEntries.readTimelinePage")(
  function* (
    sql: SqlClient.SqlClient,
    conversation: AuthorizedHistoryConversation,
    input: TimelineHistoryOptions & {
      readonly positionKey: string | null;
      readonly direction: "older" | "newer";
      readonly limit: number;
    },
  ) {
    const bindings = yield* loadAuthorizedTimelineBindingsInTx(sql, conversation, input);
    const index = yield* makeBoundedTimelineHistoryIndexInTx(
      sql,
      conversation.conversationId,
      bindings,
      input,
    );
    if (index === undefined) return undefined;
    let pivot: number | undefined;
    if (input.positionKey !== null) {
      const match = /^(\d+):/.exec(input.positionKey);
      const order = match === null ? NaN : Number(match[1]);
      if (!Number.isSafeInteger(order) || order < 0)
        return yield* Effect.fail(invalidRequest("History read cursor is no longer accessible."));
      const entry = yield* index.findByOrder(order);
      if (entry === undefined || timelinePosition(entry).positionKey !== input.positionKey)
        return yield* Effect.fail(invalidRequest("History read cursor is no longer accessible."));
      pivot = order;
    }
    const rows = yield* index.readPage({
      ...(pivot === undefined ? {} : { pivot }),
      direction: input.direction,
      limit: input.limit + 1,
    });
    const hasMore = rows.length > input.limit;
    const selected = rows.slice(0, input.limit);
    if (input.direction === "older") selected.reverse();
    return {
      records: yield* materializeTimelineHistoryRecordsInTx(sql, conversation, selected),
      hasOlder: input.direction === "older" ? hasMore : pivot !== undefined,
      hasNewer: input.direction === "newer" ? hasMore : pivot !== undefined,
    };
  },
);

export const readTimelineHistoryContextInTx = Effect.fn("BotHistoryEntries.readTimelineContext")(
  function* (
    sql: SqlClient.SqlClient,
    conversation: AuthorizedHistoryConversation,
    input: TimelineHistoryOptions & {
      readonly target: HistoryContextTarget;
      readonly beforeCount: number;
      readonly afterCount: number;
    },
  ) {
    const bindings = yield* loadAuthorizedTimelineBindingsInTx(sql, conversation, input);
    const index = yield* makeBoundedTimelineHistoryIndexInTx(
      sql,
      conversation.conversationId,
      bindings,
      input,
    );
    if (index === undefined) return undefined;
    const target = yield* index.findTarget(input.target);
    if (target === undefined) return yield* Effect.fail(historyRecordInaccessible());
    const [before, after] = yield* Effect.all([
      index.readPage({
        pivot: target.displayOrder,
        direction: "older",
        limit: input.beforeCount + 1,
      }),
      index.readPage({
        pivot: target.displayOrder,
        direction: "newer",
        limit: input.afterCount + 1,
      }),
    ]);
    const selectedBefore = before.slice(0, input.beforeCount).reverse();
    const selectedAfter = after.slice(0, input.afterCount);
    return {
      targetIndex: selectedBefore.length,
      hasOlder: before.length > input.beforeCount,
      hasNewer: after.length > input.afterCount,
      // Source-based context verifies the exact source and its ACL before hydrating bodies.
      read: () =>
        materializeTimelineHistoryRecordsInTx(sql, conversation, [
          ...selectedBefore,
          target,
          ...selectedAfter,
        ]),
    };
  },
);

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
