import { useConversationClock } from "./useConversationClock";
import "./history.css";

export { conversationSearchOpenAnchor } from "./conversationSearchLogic";

import type { TimelineWindowAroundRequest } from "@exodus/contracts/conversation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useTimelineQueries } from "../timeline/timelineQueries";
import { useOpenMessageDocument } from "./SelectedMessageActions";
import {
  useConversationSearchResults,
  type ConversationSearchInput,
} from "./useConversationSearchResults";
import { T, useGT } from "gt-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

import { cn } from "~/ui/cn";
import { CaretDown, CaretUp, MagnifyingGlass } from "~/ui/icons";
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

import {
  buildSearchHitJumpRequest,
  conversationSearchTimeBounds,
  dispatchSearchHitSelection,
  executeConversationSearch,
  isConversationSearchShortcut,
  mergeConversationSearchHits,
  readMatterHitWindow,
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

export interface ConversationSearchBarProps extends ConversationSearchInput {
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly initialQuery?: string;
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

export function MainMatterFind({
  environmentId,
  matterId,
  ...search
}: Omit<ConversationSearchBarProps, "matter"> & {
  readonly environmentId: EnvironmentId;
  readonly matterId: string;
}) {
  const { windowAround } = useTimelineQueries(environmentId, search.conversationId);
  const openOriginal = useOpenMessageDocument(environmentId);
  return (
    <ConversationSearchBar
      {...search}
      matter={{ id: matterId, readWindow: windowAround, openOriginal }}
    />
  );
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
  loadMore,
  scoped,
  originalError,
  clampedActiveIndex,
  selectHitAtIndex,
}: Pick<
  ReturnType<typeof useConversationSearchResults>,
  "mergedHits" | "status" | "remoteError" | "remoteUnavailable" | "loadMore"
> & {
  readonly scoped: boolean;
  readonly originalError: boolean;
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
          {scoped ? (
            <T>Matter search is unavailable.</T>
          ) : (
            <T>No matches in loaded messages. Full history search is unavailable.</T>
          )}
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

      {originalError && (
        <p data-slot="conversation-search-status" data-tone="error" role="alert">
          <T>The original message revision is unavailable.</T>
        </p>
      )}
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
                    {scoped ? (
                      <T>Open original</T>
                    ) : hit.source === "loaded" ? (
                      <T>In view</T>
                    ) : (
                      <T>Earlier history</T>
                    )}
                  </span>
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
      {loadMore && (
        <Button size="xs" variant="ghost-muted" onClick={loadMore}>
          <T>More matches</T>
        </Button>
      )}
    </div>
  );
}

export function ConversationSearchBar(props: ConversationSearchBarProps) {
  return (
    <ConversationFindSession
      key={JSON.stringify([props.conversationId, props.matter?.id])}
      {...props}
    />
  );
}

function ConversationFindSession(props: ConversationSearchBarProps) {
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
  const [inMatter, setInMatter] = useState(true);
  const matter = isOpen && inMatter ? props.matter : undefined;
  const followContacts = !isOpen && publishedQuery.trim().length > 0;
  const activeQuery = followContacts ? publishedQuery : query;

  const trimmedQuery = activeQuery.trim();
  const bounds = conversationSearchTimeBounds(fromDay, toDay);
  const results = useConversationSearchResults(
    props,
    trimmedQuery,
    isOpen || followContacts,
    bounds,
    matter,
  );
  const { mergedHits, status, remoteLoading, remoteError, invalidRange } = results;
  const clampedActiveIndex = Math.max(0, Math.min(activeIndex, mergedHits.length - 1));
  const hasBounds = bounds.from !== undefined || bounds.to !== undefined;
  useSearchHighlights(
    props.highlightContainerRef,
    (isOpen || followContacts) && !matter && !hasBounds ? trimmedQuery : "",
    clampedActiveIndex,
  );
  const [indexedQuery, setIndexedQuery] = useState(results.queryKey);
  const [originalError, setOriginalError] = useState(false);
  const pending = useRef<{ queryKey: string; controller: AbortController } | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Cancel the old source jump before a new search can be painted.
  useLayoutEffect(() => {
    return () => {
      const request = pending.current;
      if (request?.queryKey !== results.queryKey) return;
      request.controller.abort();
      pending.current = null;
    };
  }, [results.queryKey]);
  if (indexedQuery !== results.queryKey) {
    setIndexedQuery(results.queryKey);
    setOriginalError(false);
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
    if (matter) {
      pending.current?.controller.abort();
      const controller = new AbortController();
      pending.current = { queryKey: results.queryKey, controller };
      setOriginalError(false);
      void readMatterHitWindow(hit, matter.id, matter.readWindow, controller.signal)
        .catch(() => null)
        .then((window) => {
          if (controller.signal.aborted) return;
          if (window && matter.openOriginal) matter.openOriginal(window.source);
          else setOriginalError(true);
        });
      return;
    }
    dispatchSearchHitSelection(hit, props);
  };
  const findBarStatus =
    status === "loading" ? "loading" : status === "error" || remoteError ? "error" : null;

  if (!isOpen && !followContacts) {
    return props.matter ? (
      <div data-slot="conversation-search-navigation">
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt("Search current matter")}
          title={gt("Search current matter")}
          onClick={() => {
            setInMatter(true);
            changeOpen(true);
          }}
        >
          <MagnifyingGlass aria-hidden />
        </Button>
      </div>
    ) : null;
  }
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
        placeholder={matter ? gt("Search current matter") : gt("Search conversation")}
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
      {props.matter && (
        <Button
          size="xs"
          variant="ghost-muted"
          aria-pressed={inMatter}
          onClick={() => setInMatter(!inMatter)}
        >
          <T>Current matter only</T>
        </Button>
      )}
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
          scoped={!!matter}
          originalError={originalError}
          clampedActiveIndex={clampedActiveIndex}
          selectHitAtIndex={selectHitAtIndex}
        />
      ) : null}
    </div>
  );
}
