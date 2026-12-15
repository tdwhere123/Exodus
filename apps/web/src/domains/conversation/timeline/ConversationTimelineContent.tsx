import { MessageActionHost } from "../history/SelectedMessageActions";
import type {
  ChapterAnchorProjection,
  ConversationReadState,
  ForkAnchorL1,
  RoomMessage,
  TimelineRulerResponse,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { OrchestrationV2RuntimeRequest } from "@exodus/contracts/execution";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import type {
  BotId,
  ConversationId,
  EnvironmentId,
  RoomId,
  RuntimeRequestId,
} from "@exodus/contracts/protocol/identity";
import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";
import type { LegendListRef } from "@legendapp/list/react";
import * as DateTime from "effect/DateTime";
import { T } from "gt-react";
import { AnimatePresence, motion } from "motion/react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";

import { observeResize } from "~/ui/dom/observeResize";
import { useLegendListRef } from "~/ui/hooks/useLegendListRef";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { ArrowDown, WarningCircle } from "~/ui/icons";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { InlineButton } from "~/ui/primitives/button";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";

import { TimelineUnreadDivider, type TimelineWorkerDelegationGroup } from "./TimelineRow";
import type {
  TimelineApprovalResponseInput,
  TimelineRuntimeRequestRespondHandler,
  TimelineUserInputResponseInput,
} from "./TimelineRuntimeRequestCard";
import { useViewportReadCursor } from "./readCursorController";
import { RoomReadNow, useRoomReading } from "./live/useRoomReading";
import type { TimelineQueries, TimelineSearchTransport } from "./timelineQueries";
import {
  buildTimelineRows,
  resolveWindowChapters,
  compareTimelineItems,
  displayRowContainsItem,
  readAnchorKey,
  roomReadAheadGap,
  roomReadAnchor,
  roomTimelineRows,
  timelineItemKey,
  timelineReadAnchor,
  withTimelineViewport,
  type TimelineAnchorTarget,
  type TimelineDiffTarget,
  type TimelineFileTarget,
} from "./timelineState";
import type { TimelineLiveItems } from "./live/timelineLiveItems";
import { useTimelineWindow } from "./useTimelineWindow";
import {
  TimelineDraftNavigationHost,
  TimelineHistoryHost,
  type TimelineAnchorControls,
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

export type TimelineNativeThreadState =
  | { readonly kind: "unbound" }
  | { readonly kind: "loading" }
  | { readonly kind: "absent" }
  | { readonly kind: "error"; readonly message?: string | undefined }
  | { readonly kind: "ready" };

export type TimelineSource =
  | { readonly kind: "loading" | "unbound" }
  | { readonly kind: "error"; readonly onRetry?: (() => void) | undefined }
  | {
      readonly kind: "room";
      readonly roomId?: RoomId | undefined;
      readonly messages: readonly RoomMessage[];
      readonly resolveBotName?: ((botId: BotId) => string | undefined) | undefined;
      readonly renderContent?: ((message: RoomMessage) => ReactNode) | undefined;
      readonly searchTransport?: TimelineSearchTransport | undefined;
    }
  | {
      readonly kind: "native";
      readonly queries: TimelineQueries;
      readonly chapterAnchors?: readonly ChapterAnchorProjection[];
      readonly liveItems?: TimelineLiveItems;
      readonly runtimeRequestStatusById?:
        | ReadonlyMap<RuntimeRequestId, OrchestrationV2RuntimeRequest["status"]>
        | undefined;
      readonly hasActiveBinding?: boolean | undefined;
      readonly activeThreadState?: TimelineNativeThreadState | undefined;
      readonly onRetryActiveThread?: (() => void) | undefined;
      readonly projectName?: (projectId: TimelineWindowItem["projectId"]) => string | undefined;
    };

export interface TimelineSlotControls extends TimelineAnchorControls {
  readonly canOpenAnchor: boolean;
  readonly returnToLatest: () => void;
  readonly isViewingHistory: boolean;
  readonly railPage?: { readonly hasOlder: boolean; readonly hasNewer: boolean };
  readonly visibleDisplayOrderRange: { readonly start: number; readonly end: number } | null;
  readonly roomId?: RoomId | undefined;
  readonly resolveRoomBotName?: ((botId: BotId) => string | undefined) | undefined;
  readonly ruler: TimelineRulerResponse | null;
  readonly searchTransport: TimelineSearchTransport | null;
  readonly notifyUserSent: () => void;
}

export type TimelineSlotRenderer = (controls: TimelineSlotControls) => ReactNode;

export interface TimelineSlotProps {
  readonly renderHeader?: TimelineSlotRenderer | undefined;
  readonly renderComposer?: TimelineSlotRenderer | undefined;
  readonly renderBranchRail?: TimelineSlotRenderer | undefined;
  readonly renderContainer?:
    | ((slots: {
        readonly timeline: ReactNode;
        readonly controls: TimelineSlotControls;
      }) => ReactNode)
    | undefined;
  readonly emptyState?: ReactNode;
  readonly bodyRef?: Ref<HTMLDivElement> | undefined;
  readonly renderRichContentSlot?: ((item: TimelineWindowItem) => ReactNode) | undefined;
  readonly renderWorkerDelegationSlot?:
    | ((group: TimelineWorkerDelegationGroup) => ReactNode)
    | undefined;
  readonly onOpenForkLayer?:
    | ((forkConversationId: ConversationId, anchor: ForkAnchorL1) => void)
    | undefined;
  readonly onRespondRuntimeRequest?: TimelineRuntimeRequestRespondHandler | undefined;
  readonly onRespondApproval?:
    | ((input: TimelineApprovalResponseInput) => Promise<boolean> | boolean | void)
    | undefined;
  readonly onRespondUserInput?:
    | ((input: TimelineUserInputResponseInput) => Promise<boolean> | boolean | void)
    | undefined;
  readonly selectedCommittedTurn?: TimelineWindowItem | null;
  readonly onJumpToDiff?: ((target: TimelineDiffTarget) => void) | undefined;
  readonly onOpenFile?: ((target: TimelineFileTarget) => void) | undefined;
  readonly onOpenAnchor?: ((target: TimelineAnchorTarget) => void) | undefined;
  readonly onOpenHistoryLink?:
    | ((target: HistoryLinkTarget, openAnchor: TimelineSlotControls["openAnchor"]) => void)
    | undefined;
}

interface ConversationTimelineContentProps extends TimelineSlotProps {
  readonly conversationId: ConversationId;
  readonly environmentId: EnvironmentId | null;
  readonly visible: boolean;
  readonly source: TimelineSource;
  readonly readState: ConversationReadState | null;
  readonly dispatch: (envelope: CommandEnvelope) => Promise<CommandReceipt>;
  readonly requestId: () => string;
  /**
   * Null while the environment session's grants are still unknown.
   * Omitted keeps one stable key so a caller that does not track grants still loads.
   */
  readonly retentionKey?: string | null;
  /** Invalidated-history generation. A change refreshes without blanking the window. */
  readonly historyEpoch?: string;
}

const noProjectName = () => undefined;

export function ConversationTimelineContent(props: ConversationTimelineContentProps) {
  return (
    <MountedTimeline {...props} key={JSON.stringify([props.environmentId, props.conversationId])} />
  );
}

function MountedTimeline({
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
  bodyRef,
  renderRichContentSlot,
  renderWorkerDelegationSlot,
  onOpenForkLayer,
  onRespondRuntimeRequest,
  onRespondApproval,
  onRespondUserInput,
  selectedCommittedTurn,
  onJumpToDiff,
  onOpenFile,
  onOpenAnchor,
  onOpenHistoryLink,
}: ConversationTimelineContentProps) {
  const reducedMotion = useExodusReducedMotion();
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
  const timeline = withTimelineViewport({ ...baseWindow, items, anchors }, atEnd);
  const isViewingHistory = source.kind === "room" ? roomJump !== null : timeline.isViewingHistory;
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
        ? buildTimelineRows(timeline, source.projectName ?? noProjectName)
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

  function openAnchor(target: TimelineAnchorTarget, options?: { readonly revealLoaded?: true }) {
    if (!visible) return;
    if ("roomMessageKey" in target) {
      if (source.kind !== "room") return;
      scrollHandoff.cancel();
      setRoomJump({ key: target.roomMessageKey });
      onOpenAnchor?.(target);
      return;
    }
    if (source.kind !== "native") return;
    scrollHandoff.cancel();
    void history.run({ kind: "jump", target, ...options });
    readCursor.refresh();
    onOpenAnchor?.(target);
  }

  function returnToLatest() {
    scrollHandoff.cancel();
    clearAnchoredSettlement();
    setFollowTailNonce((nonce) => nonce + 1);
    if (source.kind === "room") {
      const nextVersion = roomScrollVersion + 1;
      setRoomJump(null);
      setRoomScrollVersion(nextVersion);
      setPosition({ version: nextVersion, atEnd: true });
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
  const historyError = source.kind === "native" && history.failed !== null;
  const historyLoading = source.kind === "native" && !history.settled && !historyError;
  const hasError = source.kind === "error" || historyError || activeThreadError;
  const canRetry =
    Boolean(history.failed) ||
    (source.kind === "error" && Boolean(source.onRetry)) ||
    (source.kind === "native" && activeThreadError && Boolean(source.onRetryActiveThread));

  const handleRetry = () => {
    if (history.failed) void history.run(history.failed);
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
    const viewport = listRef.current?.getScrollableNode();
    if (viewport && scrollHandoff.isClamped(viewport)) return false;
    if (!viewport || viewport.clientHeight === 0) return true;
    // A following list briefly trails its moving end. The read cursor still checks actual visibility.
    const atEndNow =
      viewportAtEnd(viewport) || (glide && listRef.current?.getState().isFollowingEnd === true);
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
  const loadProjectHandoff =
    nativeQueries === undefined
      ? undefined
      : async (
          anchorId: import("@exodus/contracts/protocol/identity").AnchorId,
          signal: AbortSignal,
        ) =>
          (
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
      (source.kind === "native"
        ? source.queries.searchTransport
        : source.kind === "room"
          ? source.searchTransport
          : undefined) ?? null,
    notifyUserSent: () => {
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
  // Navigation reads the current window when clicked. A fresh handler on every
  // timeline update would invalidate Markdown in all visible messages.
  const navigateHistory = useStableCallback((target: HistoryLinkTarget) =>
    onOpenHistoryLink?.(target, openAnchor),
  );
  const openHistoryLink = onOpenHistoryLink ? navigateHistory : undefined;

  const timelineNode = (
    <div
      data-slot="conversation-timeline"
      data-timeline-state={state}
      data-timeline-source-status={sourceStatus}
    >
      {renderHeader?.(controls)}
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
        data-has-composer={hasComposer || undefined}
      >
        <div data-slot="conversation-timeline-body" ref={bodyRef}>
          <TimelineViewport
            rows={rows}
            sourceStatus={sourceStatus}
            emptyState={emptyState}
            visible={visible}
            awaitingViewportMount={awaitingViewportMount}
            onAnchorRowMount={onAnchorRowMount}
            hasComposer={hasComposer}
            isLive={timeline.mode === "live"}
            glide={glide}
            anchorIndex={anchorIndex}
            anchoredKey={anchoredKey}
            latestKey={latestKey}
            highlightedRoomKey={highlightedRoomKey}
            listRef={attachList}
            onLayout={scrollHandoff.onLayout}
            onUserScroll={() => {
              scrollHandoff.cancel();
              if (source.kind === "room") reading.showNow();
            }}
            measureViewport={measureViewport}
            onVisibleRangeChange={publishVisibleRange}
            hasOlder={timeline.hasOlder}
            hasNewer={timeline.hasNewer}
            prefetchCursor={
              source.kind === "native" && history.settled && !isAnchoring
                ? timeline.olderCursor
                : null
            }
            pendingPage={history.pending}
            loadPage={(kind) => void history.run({ kind })}
            markAllRead={() => void markAllRead()}
            markAllDisabled={markingAll || !visible}
            rowProps={{
              selectionConversationId: conversationId,
              environmentId,
              resolveRoomBotName,
              roomInk: reading.ink,
              runtimeRequestStatusById,
              onOpenAnchor: openAnchor,
              loadProjectHandoff,
              onOpenHistoryLink: openHistoryLink,
              onJumpToDiff,
              onOpenFile,
              renderRichContentSlot,
              renderRoomContent: source.kind === "room" ? source.renderContent : undefined,
              renderWorkerDelegationSlot,
              onOpenForkLayer,
              onRespondRuntimeRequest,
              onRespondApproval,
              onRespondUserInput,
              selectedCommittedTurn: selectedCommittedTurn ?? null,
            }}
          />
          {renderBranchRail?.(controls)}
          <AnimatePresence>
            {showReturnToLatest && !isAnchoring ? (
              <motion.button
                key="timeline-return-to-latest"
                data-slot="conversation-timeline-return"
                data-ex-glass="dropdown"
                type="button"
                disabled={history.pending === "latest" || !visible}
                onClick={returnToLatest}
                initial={reducedMotion ? false : { opacity: 0, y: 8, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.96 }}
                transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
              >
                <ArrowDown size={15} aria-hidden="true" />
                <T>Return to latest</T>
              </motion.button>
            ) : null}
          </AnimatePresence>
        </div>
        {hasComposer ? (
          <>
            <ComposerSurface.Veil />
            <div data-slot="conversation-timeline-composer">
              <RoomReadNow reading={reading} resolveName={resolveRoomBotName} />
              {composerNode}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
  const content = openHistoryLink ? (
    <TimelineHistoryHost onOpenHistoryLink={openHistoryLink}>{timelineNode}</TimelineHistoryHost>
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
