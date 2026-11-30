import "./history.css";

import { makeTimelineSearchRequest } from "@exodus/client-runtime/conversation/timeline";
import type {
  RoomMessage,
  TimelineSearchResponse,
  TimelineWindowAroundRequest,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { BotId, ConversationId } from "@exodus/contracts/protocol/identity";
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

import type { TimelineSearchTransport } from "../timeline/timelineQueries";
import {
  buildSearchHitJumpRequest,
  dispatchSearchHitSelection,
  executeConversationSearch,
  isConversationSearchShortcut,
  mergeConversationSearchHits,
  resolveConversationSearchStatus,
  searchLoadedRoomMessages,
  searchLoadedTimelineItems,
  type ConversationSearchHit,
  type ConversationSearchOrder,
  type ConversationSearchStatus,
} from "./conversationSearchLogic";

export {
  buildSearchHitJumpRequest,
  dispatchSearchHitSelection,
  executeConversationSearch,
  isConversationSearchShortcut,
  mergeConversationSearchHits,
  resolveConversationSearchStatus,
  searchLoadedRoomMessages,
  searchLoadedTimelineItems,
  type ConversationSearchHit,
  type ConversationSearchOrder,
  type ConversationSearchStatus,
};

export interface ConversationSearchBarProps {
  readonly conversationId: ConversationId;
  readonly loadedItems: readonly TimelineWindowItem[];
  readonly roomMessages?: readonly RoomMessage[] | undefined;
  readonly resolveRoomBotName?: ((botId: BotId) => string | undefined) | undefined;
  readonly searchTransport?: TimelineSearchTransport | null;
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

export function ConversationSearchBar({
  conversationId,
  loadedItems,
  roomMessages,
  resolveRoomBotName,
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

  const isRoomSearch = roomMessages !== undefined;
  const localHits = isOpen
    ? isRoomSearch
      ? searchLoadedRoomMessages({
          conversationId,
          messages: roomMessages,
          query: trimmedQuery,
          order,
          resolveBotName: resolveRoomBotName,
        })
      : searchLoadedTimelineItems(loadedItems, trimmedQuery, order)
    : [];
  const remoteUnavailable = !isRoomSearch && searchTransport === null;
  const remoteSettled = remoteState.queryKey === currentQueryKey;
  const remoteLoading = isOpen && trimmedQuery.length > 0 && !remoteUnavailable && !remoteSettled;
  const remoteError = !remoteUnavailable && remoteSettled && remoteState.error;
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
    remoteUnavailable,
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
    status === "loading" ? "loading" : status === "error" || remoteError ? "error" : null;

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
            <p data-slot="conversation-search-status" data-tone="error" role="alert">
              <T>Unable to search older history.</T>
            </p>
          ) : null}

          {status === "degraded" ? (
            <p data-slot="conversation-search-status" data-tone="degraded" role="status">
              <T>No matches in loaded messages. Full history search is unavailable.</T>
            </p>
          ) : null}

          {status === "empty" ? (
            <p data-slot="conversation-search-status">
              <T>No matching messages found.</T>
            </p>
          ) : null}

          {mergedHits.length > 0 && remoteError ? (
            <p data-slot="conversation-search-status" data-tone="error" role="alert">
              <T>Showing loaded matches only. Unable to search older history.</T>
            </p>
          ) : null}

          {mergedHits.length > 0 && remoteUnavailable ? (
            <p data-slot="conversation-search-status" data-tone="degraded" role="status">
              <T>Showing loaded matches only. Full history search is unavailable.</T>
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
