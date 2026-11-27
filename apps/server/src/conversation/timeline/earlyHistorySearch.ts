import { PositiveInt, type ConversationId } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2TurnItem } from "@exodus/contracts/execution";
import type {
  ChapterAnchor,
  TimelineSearchHit,
  TimelineSearchResponse,
} from "@exodus/contracts/conversation";
import { searchableMessageSegments, searchablePlanSegments } from "@exodus/shared/threadFindText";
import { findThreadSearchOccurrences } from "@exodus/shared/threadSearch";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { decodeTurnItemPayload, encodeIdList } from "../../execution/engine/projection/codecs.ts";
import type { ConversationTimelineEntry } from "../chapter/chapterStore.ts";
import type { TimelineWindowCursorPayload } from "./timelineCursor.ts";

const SNIPPET_HALF_WINDOW = 60;

interface TurnPayloadRow {
  readonly turn_item_id: string;
  readonly payload_json: string;
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function extractTurnItemSearchSegments(item: OrchestrationV2TurnItem): ReadonlyArray<string> {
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

export function summarizeTurnItemPreview(item: OrchestrationV2TurnItem, maxChars = 140): string {
  const joined = normalizeWhitespace(extractTurnItemSearchSegments(item).join(" "));
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars - 1).trimEnd()}…`;
}

function buildSearchSnippet(text: string, offset: number, queryLength: number): string {
  const start = Math.max(0, offset - SNIPPET_HALF_WINDOW);
  const end = Math.min(text.length, offset + Math.max(1, queryLength) + SNIPPET_HALF_WINDOW);
  const slice = normalizeWhitespace(text.slice(start, end));
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${slice}${suffix}`;
}

const collectMatchingHits = Effect.fn("ExodusTimelineSearch.collectMatchingHits")(
  function* (input: {
    readonly entries: ReadonlyArray<ConversationTimelineEntry>;
    readonly payloadById: ReadonlyMap<string, string>;
    readonly anchorByBindingAndItem: ReadonlyMap<string, ChapterAnchor>;
    readonly query: string;
  }) {
    const matches: Array<TimelineSearchHit> = [];
    for (const entry of input.entries) {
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
      matches.push({
        displayOrder: entry.displayOrder,
        conversationId: entry.conversationId,
        bindingId: entry.bindingId,
        threadId: entry.threadId,
        projectId: entry.projectId,
        turnItemId: entry.turnItemId,
        runId: entry.runId,
        messageId: entry.messageId,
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

export const searchConversationHistoryInTx = Effect.fn("ExodusTimelineSearch.searchHistoryInTx")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly conversationId: ConversationId;
      readonly snapshotVersion: number;
      readonly entries: ReadonlyArray<ConversationTimelineEntry>;
      readonly anchors: ReadonlyArray<ChapterAnchor>;
      readonly query: string;
      readonly limit: number;
      readonly order: "chronological" | "newest_first";
      readonly cursor: TimelineWindowCursorPayload | null;
    },
  ) {
    if (input.entries.length === 0) {
      return {
        conversationId: input.conversationId,
        snapshotVersion: input.snapshotVersion,
        query: input.query,
        totalHits: 0,
        hits: [],
        hasMore: false,
      } satisfies TimelineSearchResponse;
    }

    const encodedItemIds = encodeIdList(input.entries.map((entry) => entry.turnItemId));
    const payloadRows = yield* sql<TurnPayloadRow>`
    SELECT turn_item_id, payload_json
    FROM orchestration_v2_projection_turn_items
    WHERE turn_item_id IN (SELECT value FROM json_each(${encodedItemIds}))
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

    const allMatches = yield* collectMatchingHits({
      entries: input.entries,
      payloadById,
      anchorByBindingAndItem,
      query: input.query,
    });
    const ordered = input.order === "newest_first" ? [...allMatches].reverse() : allMatches;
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
      conversationId: input.conversationId,
      snapshotVersion: input.snapshotVersion,
      query: input.query,
      totalHits: allMatches.length,
      hits: filtered.slice(0, input.limit),
      hasMore: filtered.length > input.limit,
    } satisfies TimelineSearchResponse;
  },
);
