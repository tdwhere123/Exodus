import "./history.css";

import {
  makeTimelineSearchRequest,
  makeTimelineWindowAroundAnchorRequest,
  makeTimelineWindowAroundTurnItemRequest,
  type TimelineQueryRpcFailure,
  type TimelineQueryTransport,
} from "@exodus/client-runtime/conversation/timeline";
import type {
  TimelineSearchHit,
  TimelineSearchResponse,
  TimelineWindowAroundRequest,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type {
  AnchorId,
  BindingId,
  ConversationId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState, type RefObject } from "react";

import { cn } from "~/ui/cn";
import {
  FindBar,
  collectDomFindRanges,
  stepFindIndex,
  syncDomFindHighlights,
} from "~/ui/overlays/FindBar";

export interface ConversationSearchHit {
  readonly key: string;
  readonly source: "loaded" | "remote";
  readonly conversationId: ConversationId;
  readonly bindingId: BindingId;
  readonly turnItemId: TurnItemId;
  readonly displayOrder: number;
  readonly anchorId: AnchorId | null;
  readonly snippet: string;
  readonly matchCount: number;
  readonly createdAt: string;
}

export type ConversationSearchOrder = "chronological" | "newest_first";

export type ConversationSearchStatus = "idle" | "loading" | "ready" | "empty" | "error";

export interface ConversationSearchBarProps {
  readonly conversationId: ConversationId;
  readonly loadedItems: readonly TimelineWindowItem[];
  readonly searchTransport?: Pick<TimelineQueryTransport<TimelineQueryRpcFailure>, "search"> | null;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly initialQuery?: string;
  readonly order?: ConversationSearchOrder;
  readonly remoteLimit?: number;
  readonly enableKeyboardShortcut?: boolean;
  readonly highlightContainerRef?: RefObject<HTMLElement | null> | undefined;
  readonly className?: string | undefined;
  readonly onOpenChange?: (open: boolean) => void;
  readonly onSelectLoadedHit?: (hit: ConversationSearchHit) => void;
  readonly onJumpToRemoteHit?: (
    request: TimelineWindowAroundRequest,
    hit: ConversationSearchHit,
  ) => void;
  readonly onActiveHitChange?: (hit: ConversationSearchHit | null) => void;
}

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

function fromRemoteSearchHit(hit: TimelineSearchHit): ConversationSearchHit {
  return {
    key: makeConversationSearchHitKey(hit.bindingId, hit.turnItemId),
    source: "remote",
    conversationId: hit.conversationId,
    bindingId: hit.bindingId,
    turnItemId: hit.turnItemId,
    displayOrder: hit.displayOrder,
    anchorId: hit.anchorId,
    snippet: hit.snippet,
    matchCount: hit.matchCount,
    createdAt: hit.createdAt,
  };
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

export function mergeConversationSearchHits(
  localHits: readonly ConversationSearchHit[],
  remoteResponse: TimelineSearchResponse | null,
  order: ConversationSearchOrder = "chronological",
): readonly ConversationSearchHit[] {
  const merged = new Map<string, ConversationSearchHit>();
  for (const hit of localHits) {
    merged.set(hit.key, hit);
  }
  for (const remoteHit of remoteResponse?.hits ?? []) {
    const converted = fromRemoteSearchHit(remoteHit);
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

export function dispatchSearchHitSelection(
  hit: ConversationSearchHit,
  handlers: {
    readonly onSelectLoadedHit?: (hit: ConversationSearchHit) => void;
    readonly onJumpToRemoteHit?: (
      request: TimelineWindowAroundRequest,
      hit: ConversationSearchHit,
    ) => void;
    readonly onActiveHitChange?: (hit: ConversationSearchHit | null) => void;
  },
): TimelineWindowAroundRequest | null {
  handlers.onActiveHitChange?.(hit);
  if (hit.source === "loaded") {
    handlers.onSelectLoadedHit?.(hit);
    return null;
  }
  const request = buildSearchHitJumpRequest(hit);
  handlers.onJumpToRemoteHit?.(request, hit);
  return request;
}

export function executeConversationSearch(input: {
  readonly conversationId: ConversationId;
  readonly query: string;
  readonly loadedItems: readonly TimelineWindowItem[];
  readonly searchTransport?: Pick<TimelineQueryTransport<TimelineQueryRpcFailure>, "search"> | null;
  readonly order?: ConversationSearchOrder;
  readonly limit?: number;
}): Effect.Effect<
  {
    readonly hits: readonly ConversationSearchHit[];
    readonly hasMore: boolean;
  },
  TimelineQueryRpcFailure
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
  readonly hitCount: number;
}): ConversationSearchStatus {
  if (input.query.trim().length === 0) return "idle";
  if (input.remoteError && input.hitCount === 0) return "error";
  if (input.remoteLoading && input.hitCount === 0) return "loading";
  if (input.hitCount === 0) return "empty";
  return "ready";
}

export function ConversationSearchBar({
  conversationId,
  loadedItems,
  searchTransport = null,
  open: controlledOpen,
  defaultOpen = false,
  initialQuery = "",
  order = "chronological",
  remoteLimit = 50,
  enableKeyboardShortcut = true,
  highlightContainerRef,
  className,
  onOpenChange,
  onSelectLoadedHit,
  onJumpToRemoteHit,
  onActiveHitChange,
}: ConversationSearchBarProps) {
  const gt = useGT();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const [query, setQuery] = useState(initialQuery);
  const [activeIndex, setActiveIndex] = useState(0);
  const [focusRequestId, setFocusRequestId] = useState(0);
  const [navigationId, setNavigationId] = useState(0);
  const [retryToken, setRetryToken] = useState(0);
  const [remoteState, setRemoteState] = useState<{
    readonly queryKey: string;
    readonly error: boolean;
    readonly response: TimelineSearchResponse | null;
  }>({
    queryKey: "",
    error: false,
    response: null,
  });
  const requestSequenceRef = useRef(0);

  const isOpen = controlledOpen ?? uncontrolledOpen;
  const trimmedQuery = query.trim();
  const currentQueryKey = `${conversationId}::${order}::${trimmedQuery}::${retryToken}`;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- global Cmd/Ctrl+F listener opens and focuses the search bar
  useEffect(() => {
    if (!enableKeyboardShortcut || typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isConversationSearchShortcut(event)) return;
      event.preventDefault();
      if (controlledOpen === undefined) {
        setUncontrolledOpen(true);
      }
      onOpenChange?.(true);
      setFocusRequestId((current) => current + 1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enableKeyboardShortcut, controlledOpen, onOpenChange]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- executes remote timeline search transport when query changes
  useEffect(() => {
    if (!isOpen || trimmedQuery.length === 0 || !searchTransport) {
      return;
    }
    const sequence = requestSequenceRef.current + 1;
    requestSequenceRef.current = sequence;
    let cancelled = false;
    const request = makeTimelineSearchRequest({
      conversationId,
      query: trimmedQuery,
      limit: remoteLimit,
      order,
    });
    void Effect.runPromise(searchTransport.search(request)).then(
      (response) => {
        if (cancelled || requestSequenceRef.current !== sequence) return;
        setRemoteState({
          queryKey: currentQueryKey,
          error: false,
          response,
        });
      },
      () => {
        if (cancelled || requestSequenceRef.current !== sequence) return;
        setRemoteState({
          queryKey: currentQueryKey,
          error: true,
          response: null,
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [conversationId, currentQueryKey, isOpen, order, remoteLimit, searchTransport, trimmedQuery]);

  const localHits = isOpen ? searchLoadedTimelineItems(loadedItems, trimmedQuery, order) : [];
  const remoteSettled = remoteState.queryKey === currentQueryKey;
  const remoteLoading =
    isOpen && trimmedQuery.length > 0 && searchTransport !== null && !remoteSettled;
  const remoteError = remoteSettled && remoteState.error;
  const mergedHits = mergeConversationSearchHits(
    localHits,
    remoteSettled ? remoteState.response : null,
    order,
  );
  const clampedActiveIndex =
    mergedHits.length === 0 ? 0 : Math.min(Math.max(0, activeIndex), mergedHits.length - 1);
  const status = resolveConversationSearchStatus({
    query: trimmedQuery,
    remoteLoading,
    remoteError,
    hitCount: mergedHits.length,
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- syncs CSS Custom Highlight API ranges without mutating text nodes
  useEffect(() => {
    const container = highlightContainerRef?.current;
    if (!container) return;
    if (!isOpen || trimmedQuery.length === 0) {
      syncDomFindHighlights([], 0);
      return;
    }
    const ranges = collectDomFindRanges(container, trimmedQuery);
    syncDomFindHighlights(ranges, clampedActiveIndex);
    return () => syncDomFindHighlights([], 0);
  }, [clampedActiveIndex, highlightContainerRef, isOpen, trimmedQuery]);

  const selectHitAtIndex = (index: number) => {
    const targetHit = mergedHits[index];
    if (!targetHit) return;
    setActiveIndex(index);
    setNavigationId((current) => current + 1);
    dispatchSearchHitSelection(targetHit, {
      ...(onSelectLoadedHit ? { onSelectLoadedHit } : {}),
      ...(onJumpToRemoteHit ? { onJumpToRemoteHit } : {}),
      ...(onActiveHitChange ? { onActiveHitChange } : {}),
    });
  };

  const handleQueryChange = (nextQuery: string) => {
    setQuery(nextQuery);
    setActiveIndex(0);
    setNavigationId((current) => current + 1);
  };

  const handleClose = () => {
    if (controlledOpen === undefined) {
      setUncontrolledOpen(false);
    }
    onOpenChange?.(false);
    onActiveHitChange?.(null);
  };

  const findBarStatus: "loading" | "error" | null =
    status === "loading" ? "loading" : status === "error" ? "error" : null;

  if (!isOpen) return null;

  return (
    <div
      data-slot="conversation-search-overlay"
      data-search-status={status}
      className={cn(className)}
    >
      <FindBar
        open={isOpen}
        query={query}
        matchCount={mergedHits.length}
        activeIndex={clampedActiveIndex}
        counting={remoteLoading && mergedHits.length > 0}
        status={findBarStatus}
        navigationId={navigationId}
        settled={!remoteLoading}
        focusRequestId={focusRequestId}
        ariaLabel={gt("Search in conversation")}
        placeholder={gt("Search conversation")}
        onRetry={() => setRetryToken((current) => current + 1)}
        onQueryChange={handleQueryChange}
        onNext={() => selectHitAtIndex(stepFindIndex(clampedActiveIndex, mergedHits.length, 1))}
        onPrevious={() =>
          selectHitAtIndex(stepFindIndex(clampedActiveIndex, mergedHits.length, -1))
        }
        onClose={handleClose}
      />

      {trimmedQuery.length > 0 ? (
        <div
          data-slot="conversation-search-results"
          data-ex-glass="dropdown"
          role="region"
          aria-label={gt("Search results")}
        >
          {status === "loading" ? (
            <p data-slot="conversation-search-status">
              <T>Searching conversation history…</T>
            </p>
          ) : null}

          {status === "error" ? (
            <p data-slot="conversation-search-status" data-tone="error">
              <T>Unable to search older history.</T>
            </p>
          ) : null}

          {status === "empty" ? (
            <p data-slot="conversation-search-status">
              <T>No matching messages found.</T>
            </p>
          ) : null}

          {mergedHits.length > 0 ? (
            <ul data-slot="conversation-search-hit-list">
              {mergedHits.map((hit, index) => (
                <li key={hit.key}>
                  <button
                    type="button"
                    data-slot="conversation-search-hit"
                    data-source={hit.source}
                    data-active={index === clampedActiveIndex ? "true" : undefined}
                    onClick={() => selectHitAtIndex(index)}
                  >
                    <span data-slot="conversation-search-hit-snippet">{hit.snippet}</span>
                    <span data-slot="conversation-search-hit-meta">
                      <span>
                        {hit.source === "loaded" ? <T>In view</T> : <T>Earlier history</T>}
                      </span>
                      <span>
                        {hit.matchCount} {hit.matchCount === 1 ? <T>match</T> : <T>matches</T>}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
