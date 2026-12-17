import { useConversationClock } from "./useConversationClock";
import "./history.css";

export { conversationSearchOpenAnchor } from "./conversationSearchLogic";

import { makeTimelineSearchRequest } from "@exodus/client-runtime/conversation/timeline";
import type {
  RoomMessage,
  TimelineSearchResponse,
  TimelineWindowAroundRequest,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { BotId, ConversationId, RoomId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useState, useSyncExternalStore, type RefObject } from "react";

import { cn } from "~/ui/cn";
import { CaretDown, CaretUp } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  FindBar,
  collectDomFindRanges,
  formatFindCount,
  stepFindIndex,
  syncDomFindHighlights,
} from "~/ui/overlays/FindBar";

import {
  readConversationSearchQuery,
  requestConversationSearchFocus,
  subscribeConversationSearch,
} from "./historyNavigation";

import type { TimelineSearchTransport } from "../timeline/timelineQueries";
import {
  buildSearchHitJumpRequest,
  conversationSearchTimeBounds,
  dispatchSearchHitSelection,
  executeConversationSearch,
  filterConversationSearchHits,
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
  readonly roomId?: RoomId | undefined;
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
  readonly onJumpToRoomHit?: (roomMessageKey: string) => void;
  readonly onJumpToRemoteHit?: (
    request: TimelineWindowAroundRequest,
    hit: ConversationSearchHit,
  ) => void;
  readonly onActiveHitChange?: (hit: ConversationSearchHit | null) => void;
}

function useConversationSearchResults(
  {
    conversationId,
    roomId,
    loadedItems,
    roomMessages,
    resolveRoomBotName,
    searchTransport = null,
    order = "chronological",
    remoteLimit = 50,
  }: ConversationSearchBarProps,
  query: string,
  isOpen: boolean,
  { from, to }: ReturnType<typeof conversationSearchTimeBounds>,
) {
  const [retryToken, setRetryToken] = useState(0);
  const [remoteState, setRemoteState] = useState<{
    readonly queryKey: string;
    readonly error: boolean;
    readonly response: TimelineSearchResponse | null;
  }>({ queryKey: "", error: false, response: null });
  const invalidRange = from !== undefined && to !== undefined && Date.parse(from) > Date.parse(to);
  const queryKey = JSON.stringify([
    conversationId,
    order,
    query,
    from,
    to,
    remoteLimit,
    retryToken,
  ]);
  const enabled = isOpen && !invalidRange && query.length > 0;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Execute the timeline query and cancel it when the filter or conversation changes.
  useEffect(() => {
    if (!enabled || !searchTransport) return;
    const controller = new AbortController();
    const request = makeTimelineSearchRequest({
      conversationId,
      query,
      limit: remoteLimit,
      order,
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
    });
    void Effect.runPromise(searchTransport.search(request), { signal: controller.signal }).then(
      (response) => {
        if (!controller.signal.aborted) setRemoteState({ queryKey, error: false, response });
      },
      () => {
        if (!controller.signal.aborted) setRemoteState({ queryKey, error: true, response: null });
      },
    );
    return () => controller.abort();
  }, [conversationId, enabled, from, order, query, queryKey, remoteLimit, searchTransport, to]);

  const localHits = !enabled
    ? []
    : roomMessages === undefined
      ? searchLoadedTimelineItems(loadedItems, query, order)
      : searchLoadedRoomMessages({
          conversationId,
          messages: roomMessages,
          query,
          order,
          resolveBotName: resolveRoomBotName,
        });
  const remoteUnavailable = searchTransport === null;
  const remoteSettled = remoteState.queryKey === queryKey;
  const remoteLoading = enabled && searchTransport !== null && !remoteSettled;
  const remoteError = enabled && searchTransport !== null && remoteSettled && remoteState.error;
  const mergedHits = mergeConversationSearchHits(
    filterConversationSearchHits(localHits, { from, to }),
    enabled && !remoteUnavailable && remoteSettled ? remoteState.response : null,
    order,
    roomId,
  );
  const status = resolveConversationSearchStatus({
    query,
    remoteLoading,
    remoteError,
    remoteUnavailable,
    hitCount: mergedHits.length,
  });
  return {
    mergedHits,
    status,
    invalidRange,
    remoteError,
    remoteLoading,
    remoteUnavailable,
    retry: () => setRetryToken((current) => current + 1),
  };
}

function useSearchDisclosure({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  enableKeyboardShortcut = true,
}: ConversationSearchBarProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const changeOpen = (open: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(open);
    onOpenChange?.(open);
  };

  const focusSearch = useEffectEvent(() => {
    requestConversationSearchFocus();
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- The workspace owns the global Cmd/Ctrl+F shortcut while visible.
  useEffect(() => {
    if (!enableKeyboardShortcut) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !isConversationSearchShortcut(event))
        return;
      event.preventDefault();
      focusSearch();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enableKeyboardShortcut]);

  return { isOpen: controlledOpen ?? uncontrolledOpen, changeOpen };
}

function useSearchHighlights(
  containerRef: ConversationSearchBarProps["highlightContainerRef"],
  query: string,
  activeIndex: number,
) {
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Synchronize CSS Custom Highlight API ranges without mutating text nodes.
  useEffect(() => {
    const container = containerRef?.current;
    if (!container || !query) return;
    syncDomFindHighlights(collectDomFindRanges(container, query), activeIndex);
    return () => syncDomFindHighlights([], 0);
  }, [activeIndex, containerRef, query]);
}

function SearchDateFilter({
  fromDay,
  toDay,
  updateRange,
}: {
  readonly fromDay: string;
  readonly toDay: string;
  readonly updateRange: (fromDay: string, toDay: string) => void;
}) {
  return (
    <details data-slot="conversation-search-dates" data-ex-glass="dropdown">
      <summary>{fromDay || toDay ? <T>Date range applied</T> : <T>Date range</T>}</summary>
      <div data-slot="conversation-search-date-fields">
        <label>
          <T>Start date</T>
          <Input
            type="date"
            value={fromDay}
            onChange={(event) => updateRange(event.target.value, toDay)}
          />
        </label>
        <label>
          <T>End date</T>
          <Input
            type="date"
            value={toDay}
            onChange={(event) => updateRange(fromDay, event.target.value)}
          />
        </label>
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={!fromDay && !toDay}
          onClick={() => updateRange("", "")}
        >
          <T>Clear</T>
        </Button>
      </div>
    </details>
  );
}

function ConversationSearchResults({
  mergedHits,
  status,
  remoteError,
  remoteUnavailable,
  clampedActiveIndex,
  selectHitAtIndex,
}: Pick<
  ReturnType<typeof useConversationSearchResults>,
  "mergedHits" | "status" | "remoteError" | "remoteUnavailable"
> & {
  readonly clampedActiveIndex: number;
  readonly selectHitAtIndex: (index: number) => void;
}) {
  const gt = useGT();
  const { locale, hourCycle } = useConversationClock();
  const dateFormat = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    hourCycle,
  });
  return (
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
                  <span>{hit.source === "loaded" ? <T>In view</T> : <T>Earlier history</T>}</span>
                  {Number.isFinite(Date.parse(hit.createdAt)) && (
                    <time dateTime={hit.createdAt}>
                      {dateFormat.format(new Date(hit.createdAt))}
                    </time>
                  )}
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
  );
}

export function ConversationSearchBar(props: ConversationSearchBarProps) {
  const gt = useGT();
  const { isOpen, changeOpen } = useSearchDisclosure(props);
  const publishedQuery = useSyncExternalStore(
    subscribeConversationSearch,
    readConversationSearchQuery,
    readConversationSearchQuery,
  );
  const [query, setQuery] = useState(props.initialQuery ?? "");
  const [{ fromDay, toDay }, setRange] = useState({ fromDay: "", toDay: "" });
  const [activeIndex, setActiveIndex] = useState(0);
  const [navigationId, setNavigationId] = useState(0);
  const followContacts = !isOpen && publishedQuery.trim().length > 0;
  const activeQuery = followContacts ? publishedQuery : query;

  const trimmedQuery = activeQuery.trim();
  const bounds = conversationSearchTimeBounds(fromDay, toDay);
  const results = useConversationSearchResults(
    props,
    trimmedQuery,
    isOpen || followContacts,
    bounds,
  );
  const { mergedHits, status, remoteLoading, remoteError, invalidRange } = results;
  const clampedActiveIndex = Math.max(0, Math.min(activeIndex, mergedHits.length - 1));
  const hasBounds = bounds.from !== undefined || bounds.to !== undefined;
  useSearchHighlights(
    props.highlightContainerRef,
    (isOpen || followContacts) && !hasBounds ? trimmedQuery : "",
    clampedActiveIndex,
  );
  const [indexedQuery, setIndexedQuery] = useState(trimmedQuery);
  if (indexedQuery !== trimmedQuery) {
    setIndexedQuery(trimmedQuery);
    setActiveIndex(0);
  }

  const changeActiveIndex = (index: number) => {
    setActiveIndex(index);
    setNavigationId((current) => current + 1);
  };
  const selectHitAtIndex = (index: number) => {
    const hit = mergedHits[index];
    if (!hit) return;
    changeActiveIndex(index);
    dispatchSearchHitSelection(hit, props);
  };
  const findBarStatus =
    status === "loading" ? "loading" : status === "error" || remoteError ? "error" : null;

  if (!isOpen && !followContacts) return null;
  const stepMatch = (delta: number) =>
    selectHitAtIndex(stepFindIndex(clampedActiveIndex, mergedHits.length, delta));
  if (followContacts) {
    // The sidebar owns global search feedback. Only show actionable in-chat navigation here.
    if (mergedHits.length === 0) return null;
    return (
      <div
        data-slot="conversation-search-navigation"
        data-search-status={status}
        role="group"
        aria-label={gt("Matches in this conversation")}
        className={cn(props.className)}
      >
        <span aria-live="polite" className="sr-only">
          {formatFindCount(clampedActiveIndex, mergedHits.length)}
        </span>
        <span aria-hidden="true">{formatFindCount(clampedActiveIndex, mergedHits.length)}</span>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Previous match")}
          onClick={() => stepMatch(-1)}
        >
          <CaretUp aria-hidden />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Next match")}
          onClick={() => stepMatch(1)}
        >
          <CaretDown aria-hidden />
        </Button>
      </div>
    );
  }
  return (
    <div
      data-slot="conversation-search-overlay"
      data-search-status={status}
      className={cn(props.className)}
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
        ariaLabel={gt("Search in conversation")}
        placeholder={gt("Search conversation")}
        onRetry={results.retry}
        onQueryChange={(nextQuery) => {
          setQuery(nextQuery);
          changeActiveIndex(0);
        }}
        onNext={() => selectHitAtIndex(stepFindIndex(clampedActiveIndex, mergedHits.length, 1))}
        onPrevious={() =>
          selectHitAtIndex(stepFindIndex(clampedActiveIndex, mergedHits.length, -1))
        }
        onClose={() => {
          changeOpen(false);
          props.onActiveHitChange?.(null);
        }}
      />
      <SearchDateFilter
        fromDay={fromDay}
        toDay={toDay}
        updateRange={(fromDay, toDay) => {
          setRange({ fromDay, toDay });
          changeActiveIndex(0);
        }}
      />
      {invalidRange ? (
        <div
          data-slot="conversation-search-results"
          data-ex-glass="dropdown"
          role="region"
          aria-label={gt("Search results")}
        >
          <p data-slot="conversation-search-status" data-tone="error" role="alert">
            <T>Choose an end date on or after the start date.</T>
          </p>
        </div>
      ) : trimmedQuery.length > 0 ? (
        <ConversationSearchResults
          {...results}
          clampedActiveIndex={clampedActiveIndex}
          selectHitAtIndex={selectHitAtIndex}
        />
      ) : null}
    </div>
  );
}
