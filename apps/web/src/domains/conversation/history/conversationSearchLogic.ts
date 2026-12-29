import {
  makeTimelineSearchRequest,
  makeTimelineWindowAroundAnchorRequest,
  makeTimelineWindowAroundTurnItemRequest,
  type TimelineQueryTransport,
} from "@exodus/client-runtime/conversation/timeline";
import type {
  RoomMessage,
  TimelineSearchHit,
  TimelineSearchResponse,
  TimelineWindowAroundRequest,
  TimelineWindowAroundResponse,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import {
  BindingId,
  TurnItemId,
  type AnchorId,
  type BotId,
  type ConversationId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";

import { roomTimelineMessageKey } from "../timeline/timelineState";

export interface ConversationSearchHit {
  readonly sourceRef?: TimelineSearchHit["sourceRef"];
  readonly key: string;
  readonly source: "loaded" | "remote";
  readonly conversationId: ConversationId;
  readonly bindingId: BindingId;
  readonly turnItemId: TurnItemId;
  readonly roomMessageKey?: string | undefined;
  readonly senderLabel?: string | undefined;
  readonly displayOrder: number;
  readonly anchorId: AnchorId | null;
  readonly snippet: string;
  readonly matchCount: number;
  readonly createdAt: string;
}

export type ConversationSearchOrder = "chronological" | "newest_first";

interface SearchTimeBounds {
  readonly from: string | undefined;
  readonly to: string | undefined;
}

export function conversationSearchTimeBounds(fromDay: string, toDay: string): SearchTimeBounds {
  const from = new Date(`${fromDay}T00:00:00`);
  const nextMidnight = new Date(`${toDay}T24:00:00`);
  const to = new Date(nextMidnight.getTime() - 1);
  return {
    from: Number.isFinite(from.getTime()) ? from.toISOString() : undefined,
    to: Number.isFinite(to.getTime()) ? to.toISOString() : undefined,
  };
}

export function filterConversationSearchHits(
  hits: readonly ConversationSearchHit[],
  { from, to }: SearchTimeBounds,
): readonly ConversationSearchHit[] {
  if (from === undefined && to === undefined) return hits;
  const earliest = from === undefined ? -Infinity : Date.parse(from);
  const latest = to === undefined ? Infinity : Date.parse(to);
  return hits.filter(({ createdAt }) => {
    const time = Date.parse(createdAt);
    return time >= earliest && time <= latest;
  });
}

export type ConversationSearchStatus =
  | "idle"
  | "loading"
  | "ready"
  | "empty"
  | "degraded"
  | "error";

const SNIPPET_RADIUS = 44;

function makeConversationSearchHitKey(bindingId: BindingId, turnItemId: TurnItemId): string {
  return `${bindingId}::${turnItemId}`;
}

export function isConversationSearchShortcut(event: {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}): boolean {
  return (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === "f"
  );
}

function extractSearchableText(item: TimelineWindowItem): string {
  if (item.item.type === "user_message" || item.item.type === "assistant_message") {
    const raw = item.item.text.trim();
    return raw.length > 0 ? raw : item.textPreview;
  }
  return item.textPreview;
}

function buildMatchSnippet(text: string, matchStart: number, needleLength: number): string {
  const normalized = text.replace(/\s+/g, " ");
  const start = Math.max(0, matchStart - SNIPPET_RADIUS);
  const end = Math.min(normalized.length, matchStart + needleLength + SNIPPET_RADIUS);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < normalized.length ? "…" : "";
  return `${prefix}${normalized.slice(start, end).trim()}${suffix}`;
}

function sortSearchHits(
  hits: readonly ConversationSearchHit[],
  order: ConversationSearchOrder,
): readonly ConversationSearchHit[] {
  return hits.toSorted((left, right) => {
    const orderDelta =
      order === "newest_first"
        ? right.displayOrder - left.displayOrder
        : left.displayOrder - right.displayOrder;
    return orderDelta || left.key.localeCompare(right.key);
  });
}

export function searchLoadedTimelineItems(
  items: readonly TimelineWindowItem[],
  query: string,
  order: ConversationSearchOrder = "chronological",
): readonly ConversationSearchHit[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [];
  const hits: ConversationSearchHit[] = [];

  for (const item of items) {
    if (item.item.type === "subagent" || item.item.type === "dynamic_tool") {
      continue;
    }
    const text = extractSearchableText(item);
    if (text.length === 0) continue;
    const haystack = text.toLowerCase();
    let offset = haystack.indexOf(needle);
    if (offset === -1) continue;
    const firstOffset = offset;
    let count = 0;
    while (offset !== -1) {
      count += 1;
      offset = haystack.indexOf(needle, offset + needle.length);
    }
    hits.push({
      key: makeConversationSearchHitKey(item.bindingId, item.turnItemId),
      source: "loaded",
      conversationId: item.conversationId,
      bindingId: item.bindingId,
      turnItemId: item.turnItemId,
      displayOrder: item.displayOrder,
      anchorId: null,
      snippet: buildMatchSnippet(text, firstOffset, needle.length),
      matchCount: count,
      createdAt: item.createdAt,
    });
  }

  return sortSearchHits(hits, order);
}

function countOccurrences(haystack: string, needle: string): number {
  let offset = haystack.indexOf(needle);
  let count = 0;
  while (offset !== -1) {
    count += 1;
    offset = haystack.indexOf(needle, offset + needle.length);
  }
  return count;
}

export function searchLoadedRoomMessages(input: {
  readonly conversationId: ConversationId;
  readonly messages: readonly RoomMessage[];
  readonly query: string;
  readonly order?: ConversationSearchOrder;
  readonly resolveBotName?: ((botId: BotId) => string | undefined) | undefined;
}): readonly ConversationSearchHit[] {
  const order = input.order ?? "chronological";
  const needle = input.query.trim().toLowerCase();
  if (needle.length === 0) return [];
  const hits: ConversationSearchHit[] = [];

  for (const message of input.messages) {
    if (message.publicationStatus !== "committed") continue;
    const senderLabel =
      message.author.kind === "bot"
        ? (input.resolveBotName?.(message.author.botId) ?? message.author.botId)
        : message.author.kind === "system"
          ? "System"
          : "You";
    const bodyText = message.bodyText;
    const bodyLower = bodyText.toLowerCase();
    const senderLower = senderLabel.toLowerCase();
    const bodyOffset = bodyLower.indexOf(needle);
    const senderOffset = senderLower.indexOf(needle);
    if (bodyOffset === -1 && senderOffset === -1) continue;

    const matchCount =
      (bodyOffset === -1 ? 0 : countOccurrences(bodyLower, needle)) +
      (senderOffset === -1 ? 0 : countOccurrences(senderLower, needle));
    const roomMessageKey = roomTimelineMessageKey(message.roomId, message.seq);
    const bodySnippet =
      bodyOffset !== -1
        ? buildMatchSnippet(bodyText, bodyOffset, needle.length)
        : buildMatchSnippet(bodyText, 0, Math.min(bodyText.length, SNIPPET_RADIUS));
    const snippet = bodySnippet.length > 0 ? `${senderLabel}: ${bodySnippet}` : senderLabel;

    hits.push({
      key: roomMessageKey,
      source: "loaded",
      conversationId: input.conversationId,
      bindingId: BindingId.make(message.roomId),
      turnItemId: TurnItemId.make(message.messageId),
      roomMessageKey,
      senderLabel,
      displayOrder: message.seq,
      anchorId: null,
      snippet,
      matchCount,
      createdAt: message.createdAt,
    });
  }

  return sortSearchHits(hits, order);
}

function fromRemoteSearchHit(
  hit: TimelineSearchHit,
  roomId?: RoomId,
): ConversationSearchHit | null {
  if (hit.roomSeq !== undefined && roomId === undefined) return null;
  const roomMessageKey =
    hit.roomSeq !== undefined && roomId !== undefined
      ? roomTimelineMessageKey(roomId, hit.roomSeq)
      : undefined;
  return {
    key: roomMessageKey ?? makeConversationSearchHitKey(hit.bindingId, hit.turnItemId),
    source: "remote",
    ...(hit.sourceRef ? { sourceRef: hit.sourceRef } : {}),
    conversationId: hit.conversationId,
    bindingId: hit.bindingId,
    turnItemId: hit.turnItemId,
    roomMessageKey,
    displayOrder: hit.displayOrder,
    anchorId: hit.anchorId,
    snippet: hit.snippet,
    matchCount: hit.matchCount,
    createdAt: hit.createdAt,
  };
}

export function mergeConversationSearchHits(
  localHits: readonly ConversationSearchHit[],
  remoteResponse: TimelineSearchResponse | null,
  order: ConversationSearchOrder = "chronological",
  roomId?: RoomId,
): readonly ConversationSearchHit[] {
  const merged = new Map<string, ConversationSearchHit>();
  for (const hit of localHits) {
    merged.set(hit.key, hit);
  }
  for (const remoteHit of remoteResponse?.hits ?? []) {
    const converted = fromRemoteSearchHit(remoteHit, roomId);
    if (converted === null) continue;
    const existing = merged.get(converted.key);
    if (existing) {
      merged.set(converted.key, {
        ...existing,
        anchorId: existing.anchorId ?? converted.anchorId,
        matchCount: Math.max(existing.matchCount, converted.matchCount),
      });
    } else {
      merged.set(converted.key, converted);
    }
  }
  return sortSearchHits([...merged.values()], order);
}

export function buildSearchHitJumpRequest(
  hit: ConversationSearchHit,
  options?: { readonly beforeCount?: number; readonly afterCount?: number },
): TimelineWindowAroundRequest {
  if (hit.anchorId !== null) {
    return makeTimelineWindowAroundAnchorRequest({
      conversationId: hit.conversationId,
      anchorId: hit.anchorId,
      ...(options?.beforeCount === undefined ? {} : { beforeCount: options.beforeCount }),
      ...(options?.afterCount === undefined ? {} : { afterCount: options.afterCount }),
    });
  }
  return makeTimelineWindowAroundTurnItemRequest({
    conversationId: hit.conversationId,
    bindingId: hit.bindingId,
    turnItemId: hit.turnItemId,
    ...(options?.beforeCount === undefined ? {} : { beforeCount: options.beforeCount }),
    ...(options?.afterCount === undefined ? {} : { afterCount: options.afterCount }),
  });
}

// Search cursors come from the exact turn, never a chapter representative or the live viewport.
export async function readMatterHitWindow(
  hit: Pick<ConversationSearchHit, "conversationId" | "bindingId" | "turnItemId" | "sourceRef">,
  matterId: string,
  readWindow: (
    request: TimelineWindowAroundRequest,
    signal: AbortSignal,
  ) => Promise<TimelineWindowAroundResponse>,
  signal: AbortSignal,
) {
  const { conversationId, bindingId, turnItemId, sourceRef } = hit;
  if (!sourceRef) return null;
  const page = await readWindow(
    makeTimelineWindowAroundTurnItemRequest({
      conversationId,
      matterId,
      bindingId,
      turnItemId,
      beforeCount: 0,
      afterCount: 0,
    }),
    signal,
  );
  const target = page.items.find((row) => row.displayOrder === page.targetDisplayOrder);
  if (
    signal.aborted ||
    page.conversationId !== conversationId ||
    target?.conversationId !== conversationId ||
    target.bindingId !== bindingId ||
    target.turnItemId !== turnItemId ||
    target.sourceRef?.sourceId !== sourceRef.sourceId ||
    target.sourceRef.revision !== sourceRef.revision
  ) {
    return null;
  }
  return { source: target.sourceRef, olderCursor: page.olderCursor, newerCursor: page.newerCursor };
}

export function conversationSearchOpenAnchor(
  openAnchor: (
    target:
      | { readonly anchorId: AnchorId }
      | { readonly bindingId: BindingId; readonly turnItemId: TurnItemId }
      | { readonly roomMessageKey: string },
  ) => void,
) {
  return {
    onSelectLoadedHit(hit: ConversationSearchHit) {
      openAnchor(
        hit.roomMessageKey !== undefined
          ? { roomMessageKey: hit.roomMessageKey }
          : { bindingId: hit.bindingId, turnItemId: hit.turnItemId },
      );
    },
    onJumpToRoomHit(roomMessageKey: string) {
      openAnchor({ roomMessageKey });
    },
    onJumpToRemoteHit(request: TimelineWindowAroundRequest) {
      if ("anchorId" in request) openAnchor({ anchorId: request.anchorId });
      else if ("turnItemId" in request) {
        openAnchor({ bindingId: request.bindingId, turnItemId: request.turnItemId });
      }
    },
  };
}

export function dispatchSearchHitSelection(
  hit: ConversationSearchHit,
  handlers: {
    readonly onSelectLoadedHit?: (hit: ConversationSearchHit) => void;
    readonly onJumpToRoomHit?: (roomMessageKey: string) => void;
    readonly onJumpToRemoteHit?: (
      request: TimelineWindowAroundRequest,
      hit: ConversationSearchHit,
    ) => void;
    readonly onActiveHitChange?: (hit: ConversationSearchHit | null) => void;
  },
): TimelineWindowAroundRequest | null {
  handlers.onActiveHitChange?.(hit);
  if (hit.roomMessageKey !== undefined && handlers.onJumpToRoomHit) {
    handlers.onJumpToRoomHit(hit.roomMessageKey);
    return null;
  }
  if (hit.source === "loaded") {
    handlers.onSelectLoadedHit?.(hit);
    return null;
  }
  if (hit.roomMessageKey !== undefined) return null;
  const request = buildSearchHitJumpRequest(hit);
  handlers.onJumpToRemoteHit?.(request, hit);
  return request;
}

export function executeConversationSearch<E = unknown>(input: {
  readonly conversationId: ConversationId;
  readonly query: string;
  readonly loadedItems: readonly TimelineWindowItem[];
  readonly searchTransport?: Pick<TimelineQueryTransport<E>, "search"> | null;
  readonly order?: ConversationSearchOrder;
  readonly limit?: number;
}): Effect.Effect<
  {
    readonly hits: readonly ConversationSearchHit[];
    readonly hasMore: boolean;
  },
  E
> {
  const order = input.order ?? "chronological";
  const trimmed = input.query.trim();
  const localHits = searchLoadedTimelineItems(input.loadedItems, trimmed, order);
  if (trimmed.length === 0 || !input.searchTransport) {
    return Effect.succeed({ hits: localHits, hasMore: false });
  }
  const request = makeTimelineSearchRequest({
    conversationId: input.conversationId,
    query: trimmed,
    order,
    ...(input.limit === undefined ? {} : { limit: input.limit }),
  });
  return input.searchTransport.search(request).pipe(
    Effect.map((response) => ({
      hits: mergeConversationSearchHits(localHits, response, order),
      hasMore: response.hasMore,
    })),
  );
}

export function resolveConversationSearchStatus(input: {
  readonly query: string;
  readonly remoteLoading: boolean;
  readonly remoteError: boolean;
  readonly remoteUnavailable?: boolean | undefined;
  readonly hitCount: number;
}): ConversationSearchStatus {
  if (input.query.trim().length === 0) return "idle";
  if (input.remoteError && input.hitCount === 0) return "error";
  if (input.remoteLoading && input.hitCount === 0) return "loading";
  if (input.remoteUnavailable && input.hitCount === 0) return "degraded";
  if (input.hitCount === 0) return "empty";
  return "ready";
}
