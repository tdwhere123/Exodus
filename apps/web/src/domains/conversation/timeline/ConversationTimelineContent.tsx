import { useClientSettings } from "~/environments/settings/clientSettings";
import { MessageActionHost } from "../history/SelectedMessageActions";
import type { LegendListRef } from "@legendapp/list/react";
import * as DateTime from "effect/DateTime";
import { makeSegmentRestoreEnvelope } from "@exodus/client-runtime/conversation";
import type { BindingId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useLocale } from "gt-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/ui/dom/observeResize";
import { useLegendListRef } from "~/ui/hooks/useLegendListRef";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { WarningCircle } from "~/ui/icons";
import { useExodusReducedMotion } from "~/ui/motion/motionTokens";
import { InlineButton } from "~/ui/primitives/button";

import { TimelineUnreadDivider } from "./TimelineRow";
import { dispatchSegmentEnvelope } from "../header/headerController";
import { useViewportReadCursor } from "./readCursorController";
import { RoomReadNow, useRoomReading } from "./live/useRoomReading";
import {
  buildTimelineRows,
  resolveWindowChapters,
  compareTimelineItems,
  displayRowContainsItem,
  readAnchorKey,
  roomReadAheadGap,
  roomReadAnchor,
  roomTimelineRows,
  latestRetryableErrorKey,
  timelineItemKey,
  timelineReadAnchor,
  withTimelineViewport,
  type TimelineAnchorTarget,
} from "./timelineState";
import { useTimelineWindow } from "./useTimelineWindow";
import {
  TimelineDraftNavigationHost,
  TimelineHistoryHost,
  TimelineReturn,
  useCitationNavigation,
  type TimelineAnchorOptions,
} from "./viewport/TimelineNavigationHost";
import { TimelineViewport, type TimelineSourceStatus } from "./viewport/TimelineViewport";
import { useTimelineScrollAnchor } from "./viewport/timelineScrollAnchor";
import { createTimelineScrollHandoff } from "./viewport/timelineScrollHandoff";
import {
  observeTimelineScrollbar,
  rowIsOnScreen,
  viewportAtEnd,
} from "./viewport/timelineViewportGeometry";
import {
  visibleTimelineRows,
  type DisplayOrderRange,
  type FeedRow,
} from "./viewport/visibleTimelineRows";
import "./timeline.css";

export type {
  TimelineNativeThreadState,
  TimelineSlotControls,
  TimelineSlotProps,
  TimelineSlotRenderer,
  TimelineSource,
} from "./conversationTimelineTypes";
import type {
  ConversationTimelineContentProps,
  TimelineNativeThreadState,
  TimelineSlotControls,
} from "./conversationTimelineTypes";

const noProjectName = () => undefined;

export function ConversationTimelineContent(props: ConversationTimelineContentProps) {
  return (
    <MountedTimeline {...props} key={JSON.stringify([props.environmentId, props.conversationId])} />
  );
}

function MountedTimeline({
  enableMatters,
  conversationId,
  environmentId,
  visible,
  source,
  readState,
  dispatch,
  requestId,
  retentionKey = "",
  historyEpoch = "",
  renderHeader,
  renderComposer,
  renderBranchRail,
  renderContainer,
  emptyState,
  tailContent,
  bodyRef,
  renderRichContentSlot,
  renderWorkerDelegationSlot,
  onOpenForkLayer,
  onRespondRuntimeRequest,
  onRetryRun,
  onRespondApproval,
  onRespondUserInput,
  selectedCommittedTurn,
  onJumpToDiff,
  onOpenFile,
  onOpenAnchor,
  onOpenHistoryLink,
  readHistoryPreview,
}: ConversationTimelineContentProps) {
  const reducedMotion = useExodusReducedMotion();
  const chatWidth = useClientSettings((settings) => settings.chatWidth);
  const committed = readState?.cursor ?? null;
  const history = useTimelineWindow({
    conversationId,
    enabled: source.kind === "native",
    visible,
    queries: source.kind === "native" ? source.queries : undefined,
    liveItems: source.kind === "native" ? source.liveItems : undefined,
    committed,
    retentionKey,
    historyEpoch,
  });
  const [roomScrollVersion, setRoomScrollVersion] = useState(0);
  const [followTailNonce, setFollowTailNonce] = useState(0);
  const [roomJump, setRoomJump] = useState<{ readonly key: string } | null>(null);
  const consumedRoomJump = useRef<typeof roomJump>(null);
  const highlightedRoomKey = roomJump?.key ?? null;
  const scrollVersion = source.kind === "room" ? roomScrollVersion : history.scrollVersion;
  const [position, setPosition] = useState({ version: 0, atEnd: true });
  const [visibleDisplayOrderRange, setVisibleDisplayOrderRange] =
    useState<DisplayOrderRange | null>(null);
  const atEnd = position.version === scrollVersion ? position.atEnd : true;
  const baseWindow = history.window;
  const liveItems = source.kind === "native" ? source.liveItems : undefined;
  const items = liveItems
    ? baseWindow.items.map((row) => {
        const live = liveItems.get(timelineItemKey(row));
        return live &&
          DateTime.toEpochMillis(live.updatedAt) > DateTime.toEpochMillis(row.item.updatedAt)
          ? { ...row, item: live }
          : row;
      })
    : baseWindow.items;
  const anchors =
    source.kind === "native" && source.chapterAnchors
      ? resolveWindowChapters(baseWindow, source.chapterAnchors)
      : baseWindow.anchors;
  const windowWithLive = { ...baseWindow, items, anchors };
  const timeline = withTimelineViewport(windowWithLive, atEnd);
  const isViewingHistory =
    source.kind === "room"
      ? roomJump !== null || Boolean(source.isAnchored) || Boolean(source.hasNewer)
      : timeline.isViewingHistory;
  const showReturnToLatest = isViewingHistory || (source.kind === "room" && !atEnd);

  const roomMessages = source.kind === "room" ? source.messages : [];
  const canAnimateReplies = visible && !!renderComposer && !reducedMotion && !isViewingHistory;
  const reading = useRoomReading(roomMessages, canAnimateReplies, atEnd);
  const latestRoom = roomMessages.findLast((message) => roomReadAnchor(message) !== null);
  const latestItem = items.findLast((item) => timelineReadAnchor(item) !== null);
  const latest = latestRoom
    ? roomReadAnchor(latestRoom)
    : source.kind === "native" && latestItem
      ? timelineReadAnchor(latestItem)
      : null;
  const latestKey = latest ? readAnchorKey(latest) : null;
  const retryableErrorKey =
    source.kind === "native" ? latestRetryableErrorKey(items, timeline.hasNewer) : null;
  const gapAnchor = roomReadAheadGap(roomMessages, latest, readState);
  const committedItem =
    committed?.kind === "timeline_item"
      ? (items.find((item) => timelineItemKey(item) === readAnchorKey(committed)) ??
        history.cursorItem)
      : null;
  const isNewerThanCommitted =
    latest?.kind === "room_seq" && committed?.kind === "room_seq"
      ? latest.roomId === committed.roomId && latest.seq > committed.seq
      : Boolean(latestItem && committedItem && compareTimelineItems(latestItem, committedItem) > 0);

  const listRef = useRef<LegendListRef | null>(null);
  const [scrollHandoff] = useState(createTimelineScrollHandoff);
  const readCursor = useViewportReadCursor(conversationId, {
    visible,
    isViewingHistory,
    latest: gapAnchor ?? latest,
    committed,
    canAdvanceCommitted: gapAnchor !== null || isNewerThanCommitted,
    isLatestInViewport: () => {
      if (reading.pending.length) return false;
      if (source.kind === "native" && history.isReadBlocked()) return false;
      const viewport = listRef.current?.getScrollableNode();
      if (!viewport) return false;
      if (gapAnchor) {
        // Fill just the visible older gap, never advance past it while looking back.
        const gapRow = viewport.querySelector<HTMLElement>(
          `[data-room-row-key="${CSS.escape(readAnchorKey(gapAnchor))}"]`,
        );
        return Boolean(gapRow && rowIsOnScreen(gapRow, viewport));
      }
      const row = viewport.querySelector<HTMLElement>("[data-timeline-latest]");
      return Boolean(
        row &&
        row.dataset.timelineLatest === latestKey &&
        viewportAtEnd(viewport) &&
        rowIsOnScreen(row, viewport),
      );
    },
    dispatch,
    requestId,
  });

  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  const main =
    visible && source.kind === "native" && source.isMainConversation
      ? source.writableMain
      : undefined;
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const switchBack = useStableCallback(async (target: BindingId, from: BindingId) => {
    if (restoring || !main || main.bindingId !== target) return;
    setRestoring(true);
    setRestoreError(null);
    const outcome = await dispatchSegmentEnvelope(
      dispatch,
      makeSegmentRestoreEnvelope({
        requestId: requestId(),
        botId: main.botId,
        bindingId: from,
        expectedVersion: main.version,
      }),
      gt("Segment action failed. Try again."),
    );
    setRestoring(false);
    if (outcome.kind === "switched") return;
    if (outcome.kind === "error" && outcome.errorTag === "permission_denied") {
      setRestoreError(
        zh
          ? gt("无法切回，请检查工作位置锁定和项目权限。")
          : gt("Cannot switch back. Check the work location lock and project access."),
      );
    } else if (outcome.kind === "error") {
      setRestoreError(outcome.message);
    } else if (outcome.kind === "grantRequired" || outcome.kind === "grantPending") {
      setRestoreError(gt("Requires project access"));
    } else {
      setRestoreError(gt("Received an unexpected segment response. Try again."));
    }
  });

  const [markingAll, setMarkingAll] = useState(false);
  const [markAllFailed, setMarkAllFailed] = useState(false);
  async function markAllRead() {
    reading.showNow();
    setMarkingAll(true);
    const result = await readCursor.markAllRead();
    setMarkingAll(false);
    setMarkAllFailed(result === false);
  }

  const displayRows =
    source.kind === "room"
      ? roomTimelineRows(reading.displayed)
      : source.kind === "native"
        ? buildTimelineRows(
            windowWithLive,
            source.projectName ?? noProjectName,
            source.isMainConversation,
          )
        : [];
  const unreadKey = readState?.firstUnreadAnchor
    ? readAnchorKey(readState.firstUnreadAnchor)
    : null;
  const showUnread = (readState?.unreadCount ?? 0) > 0;
  const unreadIndex =
    showUnread && unreadKey !== null ? displayRows.findIndex((row) => row.key === unreadKey) : -1;
  const unreadInWindow = unreadIndex >= 0;
  let rows: readonly FeedRow[] = displayRows;
  if (unreadInWindow) {
    const withUnread: FeedRow[] = displayRows.slice();
    withUnread.splice(unreadIndex, 0, { kind: "unread", key: "unread" });
    rows = withUnread;
  }

  const roomJumpIndex =
    roomJump === null
      ? -1
      : rows.findIndex((row) => row.kind === "room" && row.key === roomJump.key);
  const scrollToRoomRow = useEffectEvent(
    (jump: NonNullable<typeof roomJump>, targetIndex: number) => {
      // Keep the highlight across parking and row reordering. Only a new click owns the scroll.
      if (consumedRoomJump.current === jump) return;
      consumedRoomJump.current = jump;
      scrollHandoff.cancel();
      listRef.current?.scrollToIndex?.({
        index: targetIndex,
        viewPosition: 0.25,
        animated: !reducedMotion,
      });
      const viewport = listRef.current?.getScrollableNode();
      const targetElement = Array.from(
        viewport?.querySelectorAll<HTMLElement>("[data-room-row-key]") ?? [],
      ).find((element) => element.dataset.roomRowKey === jump.key);
      targetElement?.scrollIntoView?.({
        block: "center",
        behavior: reducedMotion ? "instant" : "smooth",
      });
    },
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- scrolls the virtualized Room list to the selected search jump target
  useEffect(() => {
    if (!visible || source.kind !== "room" || roomJump === null || roomJumpIndex < 0) return;
    scrollToRoomRow(roomJump, roomJumpIndex);
  }, [visible, source.kind, roomJump, roomJumpIndex]);

  const {
    setOrigin,
    open: openHistoryLink,
    goBack,
  } = useCitationNavigation(onOpenHistoryLink, openAnchor, visible);
  function openAnchor(target: TimelineAnchorTarget, options?: TimelineAnchorOptions) {
    if (!visible) return;
    if ("roomMessageKey" in target) {
      if (source.kind !== "room") return;
      scrollHandoff.cancel();
      setOrigin(options?.returnTo);
      if (
        source.onJumpToRoomSeq &&
        !rows.some((row) => row.kind === "room" && row.key === target.roomMessageKey)
      ) {
        try {
          const parsed: unknown = JSON.parse(target.roomMessageKey);
          if (Array.isArray(parsed) && typeof parsed[1] === "number" && parsed[1] >= 1) {
            source.onJumpToRoomSeq(parsed[1]);
          }
        } catch {
          // Ignore malformed key
        }
      }
      setRoomJump({ key: target.roomMessageKey });
      onOpenAnchor?.(target);
      return;
    }
    if (source.kind !== "native") return;
    scrollHandoff.cancel();
    setOrigin(options?.returnTo);
    void history.run({
      kind: "jump",
      target,
      ...(options?.revealLoaded ? { revealLoaded: true } : {}),
    });
    readCursor.refresh();
    onOpenAnchor?.(target);
  }

  function returnToLatest() {
    setOrigin(undefined);
    scrollHandoff.cancel();
    clearAnchoredSettlement();
    setFollowTailNonce((nonce) => nonce + 1);
    if (source.kind === "room") {
      const nextVersion = roomScrollVersion + 1;
      setRoomJump(null);
      setRoomScrollVersion(nextVersion);
      setPosition({ version: nextVersion, atEnd: true });
      source.onReturnToLatest?.();
    } else {
      setPosition((previous) => ({ ...previous, atEnd: true }));
      void history.run({ kind: "latest" });
    }
  }

  const anchoredItem =
    timeline.anchoredTargetDisplayOrder === null
      ? undefined
      : items.find((item) => item.displayOrder === timeline.anchoredTargetDisplayOrder);
  const anchoredKey = anchoredItem ? timelineItemKey(anchoredItem) : null;
  const anchorIndex =
    source.kind === "room"
      ? highlightedRoomKey === null
        ? -1
        : rows.findIndex((row) => row.kind === "room" && row.key === highlightedRoomKey)
      : anchoredKey === null
        ? -1
        : rows.findIndex(
            (row) => row.kind !== "unread" && displayRowContainsItem(row, anchoredKey),
          );

  const nativeHasActiveBinding =
    source.kind === "native" ? (source.hasActiveBinding ?? true) : false;
  const activeThreadState: TimelineNativeThreadState | null =
    source.kind === "native"
      ? (source.activeThreadState ??
        (nativeHasActiveBinding ? { kind: "ready" } : { kind: "unbound" }))
      : null;
  const activeThreadError = activeThreadState?.kind === "error";
  const activeThreadLoading = nativeHasActiveBinding && activeThreadState?.kind === "loading";
  const nativeReady =
    source.kind !== "native" ||
    (nativeHasActiveBinding &&
      (activeThreadState?.kind === "ready" || activeThreadState?.kind === "absent"));
  const historyError =
    (source.kind === "native" && history.failed !== null) ||
    (source.kind === "room" && Boolean(source.failedPage));
  const historyLoading = source.kind === "native" && !history.settled && !historyError;
  const hasError = source.kind === "error" || historyError || activeThreadError;
  const canRetry =
    Boolean(history.failed) ||
    (source.kind === "room" && Boolean(source.failedPage) && Boolean(source.onRetryHistory)) ||
    (source.kind === "error" && Boolean(source.onRetry)) ||
    (source.kind === "native" && activeThreadError && Boolean(source.onRetryActiveThread));

  const handleRetry = () => {
    if (history.failed) void history.run(history.failed);
    if (source.kind === "room" && source.failedPage) source.onRetryHistory?.();
    if (source.kind === "error") source.onRetry?.();
    if (source.kind === "native" && activeThreadError) source.onRetryActiveThread?.();
  };

  const anchorToken =
    source.kind === "native" && anchoredKey !== null ? `${scrollVersion}:${anchoredKey}` : null;
  const glide =
    visible &&
    !reducedMotion &&
    timeline.mode === "live" &&
    items.some(({ item }) => item.type === "assistant_message" && item.streaming);
  const {
    isAnchoring,
    awaitingViewportMount,
    onAnchorRowMount,
    onViewportLayout,
    alignAndSettleAnchor,
    clearAnchoredSettlement,
  } = useTimelineScrollAnchor({
    glide,
    listRef,
    visible,
    timelineMode: timeline.mode,
    scrollVersion,
    followTailNonce,
    anchorToken,
    anchoredKey,
    anchorIndex,
    rowCount: rows.length,
    isViewingHistory,
    atEnd,
    cancelScrollHandoff: scrollHandoff.cancel,
    onAbandonUnpaintedJump: () => history.abandonUnpaintedJump(),
  });

  function measureViewport() {
    if (!visible) return false;
    const viewport = listRef.current?.getScrollableNode();
    if (viewport && scrollHandoff.isClamped(viewport)) return false;
    if (!viewport) return true;
    const height = viewport.clientHeight;
    if (height === 0) return true;
    // A following list briefly trails its moving end. The read cursor still checks actual visibility.
    const atEndNow =
      viewportAtEnd(viewport, height) ||
      (glide && listRef.current?.getState().isFollowingEnd === true);
    setPosition((previous) =>
      previous.version === scrollVersion && previous.atEnd === atEndNow
        ? previous
        : { version: scrollVersion, atEnd: atEndNow },
    );
    readCursor.refresh();
    alignAndSettleAnchor();
    return true;
  }
  function publishVisibleRange(next: DisplayOrderRange | null) {
    setVisibleDisplayOrderRange((previous) =>
      previous?.start === next?.start && previous?.end === next?.end ? previous : next,
    );
  }
  const refreshHandoffViewport = useStableCallback((list: LegendListRef) => {
    if (!measureViewport()) return;
    const viewport = list.getScrollableNode();
    const state = list.getState();
    // The native listener will publish the corrected range on the next scroll
    // event if LegendList has not observed the restored DOM offset yet.
    if (viewport && state.data === rows && Math.abs(state.scroll - viewport.scrollTop) < 1) {
      publishVisibleRange(
        visibleTimelineRows(
          rows.slice(Math.max(0, state.start), state.end + 1).map((item) => ({ item })),
        ),
      );
    }
  });
  const attachViewportList = useLegendListRef(listRef, measureViewport, (viewport) => {
    if (!scrollHandoff.isClamped(viewport)) onViewportLayout(viewport);
  });
  const attachList = useStableCallback((list: LegendListRef | null) => {
    const stopViewport = attachViewportList(list);
    const stopScrollbar = observeTimelineScrollbar(list?.getScrollableNode());
    const stopScrollHandoff = list
      ? scrollHandoff.attach(list, () => refreshHandoffViewport(list))
      : undefined;
    return () => {
      stopScrollHandoff?.();
      stopScrollbar?.();
      stopViewport?.();
    };
  });

  const sourceStatus: TimelineSourceStatus = awaitingViewportMount
    ? "loading"
    : rows.length > 0
      ? "ready"
      : hasError
        ? "error"
        : source.kind === "unbound"
          ? "unbound"
          : source.kind === "loading" || historyLoading || activeThreadLoading
            ? "loading"
            : source.kind === "native" && !nativeHasActiveBinding
              ? "unbound"
              : source.kind === "native" && (!history.settled || !nativeReady)
                ? "loading"
                : "valid-empty";

  const state =
    sourceStatus === "error"
      ? "error"
      : sourceStatus === "unbound"
        ? "unbound"
        : sourceStatus === "loading"
          ? "loading"
          : sourceStatus === "valid-empty"
            ? "empty"
            : timeline.mode === "anchored" || roomJump !== null
              ? "history-anchored"
              : "normal";

  const nativeQueries = source.kind === "native" ? source.queries : undefined;
  const stableMeasureViewport = useStableCallback(measureViewport);
  const stablePublishVisibleRange = useStableCallback(publishVisibleRange);
  const stableOnUserScroll = useStableCallback(() => {
    scrollHandoff.cancel();
    if (source.kind === "room") reading.showNow();
  });
  const stableLoadPage = useStableCallback((kind: "older" | "newer") => {
    if (source.kind === "room") {
      if (kind === "older") source.onLoadOlder?.();
      else source.onLoadNewer?.();
    } else {
      void history.run({ kind });
    }
  });
  const stableMarkAllRead = useStableCallback(() => {
    void markAllRead();
  });
  const stableOpenAnchor = useStableCallback(openAnchor);
  const stableOpenHistoryLink = useStableCallback(
    (...args: Parameters<NonNullable<typeof openHistoryLink>>) => openHistoryLink?.(...args),
  );
  const loadProjectHandoffImpl = useStableCallback(
    async (
      anchorId: import("@exodus/contracts/protocol/identity").AnchorId,
      signal: AbortSignal,
    ) => {
      if (nativeQueries === undefined) return undefined;
      return (
        await nativeQueries.windowAround(
          {
            conversationId,
            anchorId,
            includeHandoffDetails: true,
            beforeCount: 0,
            afterCount: 0,
          },
          signal,
        )
      ).handoffDetails;
    },
  );
  const loadProjectHandoff = nativeQueries === undefined ? undefined : loadProjectHandoffImpl;

  const controls: TimelineSlotControls = {
    openAnchor,
    // A native jump can open as soon as queries exist. Waiting for the first window paints that window first.
    canOpenAnchor: source.kind === "room" || source.kind === "native",
    returnToLatest,
    isViewingHistory,
    railPage: { hasOlder: timeline.hasOlder, hasNewer: timeline.hasNewer },
    items,
    visibleDisplayOrderRange,
    ...(source.kind === "room"
      ? { roomId: source.roomId, roomMessages, resolveRoomBotName: source.resolveBotName }
      : {}),
    ruler: source.kind === "native" ? history.ruler : null,
    searchTransport:
      (source.kind === "room" ? source.searchTransport : nativeQueries?.searchTransport) ?? null,
    notifyUserSent: () => {
      setOrigin(undefined);
      scrollHandoff.cancel();
      readCursor.notifyUserSent();
    },
  };
  const resolveRoomBotName = source.kind === "room" ? source.resolveBotName : undefined;
  const runtimeRequestStatusById =
    source.kind === "native" ? source.runtimeRequestStatusById : undefined;
  const composerNode = renderComposer?.(controls) ?? null;
  const hasComposer = composerNode !== null;
  const stageRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- publishes the live composer height for the return control
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const composer = hasComposer
      ? stage.querySelector<HTMLElement>("[data-slot='conversation-timeline-composer']")
      : null;
    const apply = () => {
      stage.style.setProperty("--ex-timeline-composer-block", `${composer?.offsetHeight ?? 0}px`);
    };
    apply();
    if (!composer) return;
    return observeResize(composer, apply);
  }, [hasComposer]);

  const timelineNode = (
    <div
      data-slot="conversation-timeline"
      data-timeline-state={state}
      data-timeline-source-status={sourceStatus}
    >
      {renderHeader?.(controls)}
      {restoreError && (
        <div data-slot="conversation-timeline-page" role="alert">
          <span>{restoreError}</span>
          <InlineButton onClick={() => setRestoreError(null)}>
            <T>Dismiss</T>
          </InlineButton>
        </div>
      )}
      {source.kind === "native" && history.jumpMissed ? (
        <div data-slot="conversation-timeline-page" role="alert">
          <WarningCircle size={16} aria-hidden="true" />
          <span>
            <T>Could not locate that message.</T>
          </span>
        </div>
      ) : null}
      {hasError && (
        <div
          data-slot={rows.length ? "conversation-timeline-page" : "conversation-timeline-state"}
          role="alert"
        >
          <WarningCircle size={16} aria-hidden="true" />
          <span>
            {history.failed?.kind === "older" ? (
              <T>Could not load earlier activity.</T>
            ) : rows.length > 0 && activeThreadError && !historyError ? (
              <T>Could not refresh live conversation updates.</T>
            ) : (
              <T>Could not load the conversation.</T>
            )}
          </span>
          {canRetry && (
            <InlineButton onClick={handleRetry}>
              <T>Retry</T>
            </InlineButton>
          )}
        </div>
      )}
      {showUnread && !unreadInWindow && (
        <TimelineUnreadDivider
          markAllRead={() => void markAllRead()}
          disabled={markingAll || !visible}
        />
      )}
      {markAllFailed && (
        <p data-slot="conversation-timeline-page" role="alert">
          <T>Could not mark messages as read.</T>
        </p>
      )}
      <div
        ref={stageRef}
        data-slot="conversation-timeline-stage"
        data-chat-width={chatWidth}
        data-has-composer={hasComposer || undefined}
      >
        <div data-slot="conversation-timeline-body" ref={bodyRef}>
          <TimelineViewport
            rows={rows}
            enableMatters={enableMatters}
            sourceStatus={sourceStatus}
            emptyState={emptyState}
            tailContent={tailContent}
            visible={visible}
            awaitingViewportMount={awaitingViewportMount}
            onAnchorRowMount={onAnchorRowMount}
            hasComposer={hasComposer}
            isLive={timeline.mode === "live"}
            glide={glide}
            anchorIndex={anchorIndex}
            anchoredKey={anchoredKey}
            latestKey={latestKey}
            retryableErrorKey={retryableErrorKey}
            highlightedRoomKey={highlightedRoomKey}
            listRef={attachList}
            onLayout={scrollHandoff.onLayout}
            onUserScroll={stableOnUserScroll}
            measureViewport={stableMeasureViewport}
            onVisibleRangeChange={stablePublishVisibleRange}
            hasOlder={source.kind === "room" ? Boolean(source.hasOlder) : timeline.hasOlder}
            hasNewer={source.kind === "room" ? Boolean(source.hasNewer) : timeline.hasNewer}
            prefetchCursor={
              source.kind === "native" && history.settled && !isAnchoring
                ? timeline.olderCursor
                : null
            }
            pendingPage={
              source.kind === "room"
                ? source.pendingPage === "older" || source.pendingPage === "newer"
                  ? source.pendingPage
                  : null
                : history.pending
            }
            loadPage={stableLoadPage}
            markAllRead={stableMarkAllRead}
            markAllDisabled={markingAll || !visible}
            rowProps={{
              selectionConversationId: conversationId,
              environmentId,
              resolveRoomBotName,
              roomInk: reading.ink,
              runtimeRequestStatusById,
              onOpenAnchor: stableOpenAnchor,
              loadProjectHandoff,
              writableBindingId: restoring ? undefined : main?.bindingId,
              onSwitchBack: switchBack,
              onOpenHistoryLink: openHistoryLink ? stableOpenHistoryLink : undefined,
              onJumpToDiff,
              onOpenFile,
              renderRichContentSlot,
              renderRoomContent: source.kind === "room" ? source.renderContent : undefined,
              renderWorkerDelegationSlot,
              onOpenForkLayer,
              onRespondRuntimeRequest,
              onRetryRun,
              onRespondApproval,
              onRespondUserInput,
              selectedCommittedTurn: selectedCommittedTurn ?? null,
            }}
          />
          {renderBranchRail?.(controls)}
          <TimelineReturn
            showLatest={showReturnToLatest}
            anchoring={isAnchoring}
            disabled={history.pending === "latest" || !visible}
            onLatest={returnToLatest}
            onCitation={goBack}
          />
        </div>
        {hasComposer ? (
          <div data-slot="conversation-timeline-composer">
            <RoomReadNow reading={reading} resolveName={resolveRoomBotName} />
            {composerNode}
          </div>
        ) : null}
      </div>
    </div>
  );
  const content = openHistoryLink ? (
    <TimelineHistoryHost
      onOpenHistoryLink={openHistoryLink}
      readHistoryPreview={readHistoryPreview}
    >
      {timelineNode}
    </TimelineHistoryHost>
  ) : (
    timelineNode
  );
  return (
    <TimelineDraftNavigationHost
      conversationId={conversationId}
      canJump={visible && controls.canOpenAnchor}
      controls={controls}
    >
      <MessageActionHost>
        {renderContainer ? renderContainer({ timeline: content, controls }) : content}
      </MessageActionHost>
    </TimelineDraftNavigationHost>
  );
}
