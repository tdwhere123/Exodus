import type {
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
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import * as DateTime from "effect/DateTime";
import { T, useGT } from "gt-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";

import { MarkdownHostContext } from "~/domains/conversation/markdown/pipeline/markdownHostContext";
import { observeResize } from "~/ui/dom/observeResize";
import { useLegendListRef } from "~/ui/hooks/useLegendListRef";
import { ArrowDown, WarningCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { CRISP_TRANSITION, INSTANT_TRANSITION } from "~/ui/motion/motionTokens";
import { InlineButton } from "~/ui/primitives/button";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";

import { TimelinePageButton } from "./pagination/TimelinePageButton";
import {
  TimelineRow,
  TimelineUnreadDivider,
  type TimelineWorkerDelegationGroup,
} from "./TimelineRow";
import type {
  TimelineApprovalResponseInput,
  TimelineRuntimeRequestRespondHandler,
  TimelineUserInputResponseInput,
} from "./TimelineRuntimeRequestCard";
import { useViewportReadCursor } from "./readCursorController";
import type { TimelineQueries, TimelineSearchTransport } from "./timelineQueries";
import {
  buildTimelineRows,
  compareTimelineItems,
  displayRowContainsItem,
  readAnchorKey,
  roomReadAnchor,
  roomTimelineRows,
  timelineItemKey,
  timelineReadAnchor,
  withTimelineViewport,
  type TimelineAnchorTarget,
  type TimelineDiffTarget,
  type TimelineDisplayRow,
  type TimelineFileTarget,
} from "./timelineState";
import { useTimelineWindow, type TimelineLiveItems } from "./useTimelineWindow";
import "./timeline.css";

export type TimelineNativeThreadState =
  | { readonly kind: "unbound" }
  | { readonly kind: "loading" }
  | { readonly kind: "absent" }
  | { readonly kind: "error"; readonly message?: string | undefined }
  | { readonly kind: "ready" };

type TimelineSourceStatus = "unbound" | "loading" | "error" | "valid-empty" | "ready";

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
      readonly liveItems?: TimelineLiveItems;
      readonly runtimeRequestStatusById?:
        | ReadonlyMap<RuntimeRequestId, OrchestrationV2RuntimeRequest["status"]>
        | undefined;
      readonly hasActiveBinding?: boolean | undefined;
      readonly activeThreadState?: TimelineNativeThreadState | undefined;
      readonly onRetryActiveThread?: (() => void) | undefined;
      readonly projectName?: (projectId: TimelineWindowItem["projectId"]) => string | undefined;
    };

export interface TimelineSlotControls {
  readonly openAnchor: (
    target: TimelineAnchorTarget,
    options?: { readonly revealLoaded?: true },
  ) => void;
  readonly canOpenAnchor: boolean;
  readonly returnToLatest: () => void;
  readonly isViewingHistory: boolean;
  readonly items: readonly TimelineWindowItem[];
  readonly visibleDisplayOrderRange: { readonly start: number; readonly end: number } | null;
  readonly roomMessages?: readonly RoomMessage[] | undefined;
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
  readonly onMarkChapterHere?: ((item: TimelineWindowItem) => void) | undefined;
  readonly onForkFromHere?: ((item: TimelineWindowItem) => void) | undefined;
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

type FeedRow = TimelineDisplayRow | { readonly kind: "unread"; readonly key: "unread" };
const noProjectName = () => undefined;
const viewabilityConfig = { itemVisiblePercentThreshold: 0 };
const feedRowKey = (row: FeedRow) => row.key;

function rowDisplayOrderRange(
  row: FeedRow,
): { readonly start: number; readonly end: number } | null {
  switch (row.kind) {
    case "item":
      return { start: row.item.displayOrder, end: row.item.displayOrder };
    case "changes":
      return { start: row.changes.item.displayOrder, end: row.changes.item.displayOrder };
    case "handoff":
      return row.item ? { start: row.item.displayOrder, end: row.item.displayOrder } : null;
    case "trace": {
      const first = row.items[0];
      const last = row.items.at(-1);
      return first && last ? { start: first.displayOrder, end: last.displayOrder } : null;
    }
    case "fork-anchor":
      return { start: row.anchor.displayOrder, end: row.anchor.displayOrder };
    case "worker-group": {
      const orders = row.anchors.map((anchor) => anchor.displayOrder);
      return orders.length > 0 ? { start: Math.min(...orders), end: Math.max(...orders) } : null;
    }
    case "room":
    case "unread":
      return null;
  }
}

function viewportAtEnd(viewport: HTMLElement) {
  return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 2;
}

function rowIsOnScreen(node: HTMLElement, viewport: HTMLElement) {
  const row = node.getBoundingClientRect();
  const clip = viewport.getBoundingClientRect();
  return (
    node.checkVisibility?.() !== false &&
    Math.min(row.bottom, clip.bottom, window.innerHeight) > Math.max(row.top, clip.top, 0) &&
    Math.min(row.right, clip.right, window.innerWidth) > Math.max(row.left, clip.left, 0)
  );
}

/** After the anchored window is in memory, do not sit on Loading for minutes. */
const ANCHORED_REVEAL_LIMIT_MS = 2000;

function anchorRowIsPaintable(row: HTMLElement, viewport: HTMLElement) {
  if (viewport.clientHeight === 0) return false;
  const box = row.getBoundingClientRect();
  if (box.height < 1 || box.width < 1) return false;
  const hasBody =
    (row.textContent?.trim().length ?? 0) > 0 ||
    row.querySelector("img, canvas, video, svg") !== null;
  return hasBody && rowIsOnScreen(row, viewport);
}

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
  onMarkChapterHere,
  onForkFromHere,
  selectedCommittedTurn,
  onJumpToDiff,
  onOpenFile,
  onOpenAnchor,
  onOpenHistoryLink,
}: ConversationTimelineContentProps) {
  const gt = useGT();
  const reducedMotion = useReducedMotion() === true;
  const markdownHost = use(MarkdownHostContext);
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
  const [roomJump, setRoomJump] = useState<{
    readonly key: string;
    readonly nonce: number;
  } | null>(null);
  const highlightedRoomKey = roomJump?.key ?? null;
  const scrollVersion = source.kind === "room" ? roomScrollVersion : history.scrollVersion;
  const [position, setPosition] = useState({ version: 0, atEnd: true });
  const [visibleDisplayOrderRange, setVisibleDisplayOrderRange] = useState<{
    readonly start: number;
    readonly end: number;
  } | null>(null);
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
  const timeline = withTimelineViewport({ ...baseWindow, items }, atEnd);
  const isViewingHistory = source.kind === "room" ? roomJump !== null : timeline.isViewingHistory;
  const showReturnToLatest = isViewingHistory || (source.kind === "room" && !atEnd);

  const roomMessages = source.kind === "room" ? source.messages : [];
  const latestRoom = roomMessages.findLast((message) => roomReadAnchor(message) !== null);
  const latestItem = items.findLast((item) => timelineReadAnchor(item) !== null);
  const latest =
    source.kind === "room"
      ? latestRoom
        ? roomReadAnchor(latestRoom)
        : null
      : source.kind === "native" && latestItem
        ? timelineReadAnchor(latestItem)
        : null;
  const latestKey = latest ? readAnchorKey(latest) : null;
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
  const readCursor = useViewportReadCursor(conversationId, {
    visible,
    isViewingHistory,
    latest,
    committed,
    isNewerThanCommitted,
    isLatestInViewport: () => {
      if (source.kind === "native" && history.isReadBlocked()) return false;
      const viewport = listRef.current?.getScrollableNode();
      const row = viewport?.querySelector<HTMLElement>("[data-timeline-latest]");
      return Boolean(
        viewport &&
        row &&
        row.dataset.timelineLatest === latestKey &&
        viewportAtEnd(viewport) &&
        rowIsOnScreen(row, viewport),
      );
    },
    dispatch,
    requestId,
  });

  function measureViewport() {
    const viewport = listRef.current?.getScrollableNode();
    if (!viewport || viewport.clientHeight === 0) return;
    const atEndNow = viewportAtEnd(viewport);
    setPosition((previous) =>
      previous.version === scrollVersion && previous.atEnd === atEndNow
        ? previous
        : { version: scrollVersion, atEnd: atEndNow },
    );
    readCursor.refresh();
    revealAnchoredRow();
  }
  const attachList = useLegendListRef(listRef, measureViewport);

  const [markingAll, setMarkingAll] = useState(false);
  const [markAllFailed, setMarkAllFailed] = useState(false);
  async function markAllRead() {
    setMarkingAll(true);
    const result = await readCursor.markAllRead();
    setMarkingAll(false);
    setMarkAllFailed(result === false);
  }

  const displayRows =
    source.kind === "room"
      ? roomTimelineRows(roomMessages)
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
  const scrollToRoomRow = useEffectEvent((targetKey: string, targetIndex: number) => {
    const prefersReducedMotion =
      (typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true) ||
      (typeof document !== "undefined" &&
        document.documentElement.dataset.exReducedMotion === "true");
    listRef.current?.scrollToIndex?.({
      index: targetIndex,
      viewPosition: 0.25,
      animated: !prefersReducedMotion,
    });
    const viewport = listRef.current?.getScrollableNode();
    const targetElement = Array.from(
      viewport?.querySelectorAll<HTMLElement>("[data-room-row-key]") ?? [],
    ).find((element) => element.dataset.roomRowKey === targetKey);
    targetElement?.scrollIntoView?.({
      block: "center",
      behavior: prefersReducedMotion ? "instant" : "smooth",
    });
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- scrolls the virtualized Room list to the selected search jump target
  useEffect(() => {
    if (!visible || source.kind !== "room" || roomJump === null || roomJumpIndex < 0) return;
    scrollToRoomRow(roomJump.key, roomJumpIndex);
  }, [visible, source.kind, roomJump, roomJumpIndex]);

  function openAnchor(target: TimelineAnchorTarget, options?: { readonly revealLoaded?: true }) {
    if (!visible) return;
    if ("roomMessageKey" in target) {
      if (source.kind !== "room") return;
      setRoomJump((previous) => ({
        key: target.roomMessageKey,
        nonce: (previous?.nonce ?? 0) + 1,
      }));
      onOpenAnchor?.(target);
      return;
    }
    if (source.kind !== "native") return;
    void history.run({ kind: "jump", target, ...options });
    readCursor.refresh();
    onOpenAnchor?.(target);
  }

  function returnToLatest() {
    if (source.kind === "room") {
      setRoomJump(null);
      setRoomScrollVersion((version) => version + 1);
    } else {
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
  const [revealedAnchor, setRevealedAnchor] = useState<string | null>(null);
  const holdAnchoredReveal = anchorToken !== null && revealedAnchor !== anchorToken;
  const revealStartedAt = useRef<{ token: string; at: number } | null>(null);
  const abandonedAnchor = useRef<string | null>(null);
  const revealAnchoredRow = useEffectEvent(() => {
    if (!holdAnchoredReveal || anchoredKey === null || anchorToken === null) return;
    const now = Date.now();
    if (revealStartedAt.current?.token !== anchorToken) {
      revealStartedAt.current = { token: anchorToken, at: now };
    }
    if (anchorIndex >= 0) {
      listRef.current?.scrollToIndex?.({
        index: anchorIndex,
        viewPosition: 0.25,
        animated: false,
      });
    }
    const viewport = listRef.current?.getScrollableNode();
    const row = viewport?.querySelector<HTMLElement>(
      `[data-timeline-anchor="${CSS.escape(anchoredKey)}"]`,
    );
    if (viewport && row && anchorRowIsPaintable(row, viewport)) {
      setRevealedAnchor(anchorToken);
      return;
    }
    const startedAt = revealStartedAt.current?.at ?? now;
    if (now - startedAt >= ANCHORED_REVEAL_LIMIT_MS && abandonedAnchor.current !== anchorToken) {
      abandonedAnchor.current = anchorToken;
      history.abandonUnpaintedJump();
    }
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Reveal in layout once the jumped row is paintable, before paint.
  useLayoutEffect(() => {
    revealAnchoredRow();
  }, [holdAnchoredReveal, anchorToken, rows.length]);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- LegendList can move the anchor after layout. Hold again until it is paintable, then escape to latest.
  useEffect(() => {
    if (anchorToken === null) return;
    let frame = 0;
    let stopped = false;
    const tick = () => {
      if (stopped) return;
      if (holdAnchoredReveal) {
        revealAnchoredRow();
        frame = requestAnimationFrame(tick);
        return;
      }
      const viewport = listRef.current?.getScrollableNode();
      const key = anchoredKey;
      const row =
        viewport && key
          ? viewport.querySelector<HTMLElement>(`[data-timeline-anchor="${CSS.escape(key)}"]`)
          : null;
      // The remount layout can see a row before LegendList settles its scroll.
      // A cleared hold at that moment paints a blank body with Return to latest.
      if (
        revealedAnchor === anchorToken &&
        !(viewport && row && anchorRowIsPaintable(row, viewport))
      ) {
        setRevealedAnchor(null);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
    };
  }, [holdAnchoredReveal, anchorToken, revealedAnchor]);

  const sourceStatus: TimelineSourceStatus = holdAnchoredReveal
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
  const loadProjectHandoff = useMemo(
    () =>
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
            ).handoffDetails,
    [nativeQueries, conversationId],
  );

  const controls: TimelineSlotControls = {
    openAnchor,
    // A native jump can open as soon as queries exist. Waiting for the first window paints that window first.
    canOpenAnchor: source.kind === "room" || source.kind === "native",
    returnToLatest,
    isViewingHistory,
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
    notifyUserSent: readCursor.notifyUserSent,
  };
  const resolveRoomBotName = source.kind === "room" ? source.resolveBotName : undefined;
  const runtimeRequestStatusById =
    source.kind === "native" ? source.runtimeRequestStatusById : undefined;
  const composerNode = renderComposer?.(controls) ?? null;
  const stageRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- publishes the live composer height for the return control
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const composer =
      composerNode === null
        ? null
        : stage.querySelector<HTMLElement>("[data-slot='conversation-timeline-composer']");
    const apply = () => {
      stage.style.setProperty("--ex-timeline-composer-block", `${composer?.offsetHeight ?? 0}px`);
    };
    apply();
    if (!composer) return;
    return observeResize(composer, apply);
  }, [composerNode]);
  const openHistoryLink = onOpenHistoryLink
    ? (target: HistoryLinkTarget) => onOpenHistoryLink(target, openAnchor)
    : undefined;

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
        data-has-composer={composerNode !== null ? "true" : undefined}
      >
        <div data-slot="conversation-timeline-body" ref={bodyRef}>
          {holdAnchoredReveal ? (
            <div
              data-slot="conversation-timeline-state"
              style={{ position: "absolute", inset: 0, zIndex: 2 }}
            >
              <Spinner size="sm" aria-hidden="true" />
              <span role="status">
                <T>Loading conversation…</T>
              </span>
            </div>
          ) : null}
          {rows.length === 0 ? (
            sourceStatus === "loading" ? (
              <div data-slot="conversation-timeline-state">
                <Spinner size="sm" aria-hidden="true" />
                <span role="status">
                  <T>Loading conversation…</T>
                </span>
              </div>
            ) : sourceStatus === "unbound" ? (
              (emptyState ?? (
                <p data-slot="conversation-timeline-state" role="status">
                  <T>This conversation does not have an active session yet.</T>
                </p>
              ))
            ) : sourceStatus === "valid-empty" ? (
              (emptyState ?? (
                <p data-slot="conversation-timeline-state">
                  <T>No messages yet.</T>
                </p>
              ))
            ) : (
              <div data-slot="conversation-timeline-state">
                <Spinner size="sm" aria-hidden="true" />
                <span role="status">
                  <T>Loading conversation…</T>
                </span>
              </div>
            )
          ) : (
            <LegendList<FeedRow>
              key={scrollVersion}
              ref={attachList}
              data-slot="conversation-timeline-list"
              {...(holdAnchoredReveal ? { style: { opacity: 0 } } : {})}
              aria-label={gt("Conversation timeline")}
              tabIndex={0}
              data={rows}
              estimatedItemSize={80}
              keyExtractor={feedRowKey}
              initialScrollAtEnd={anchorIndex < 0 && timeline.mode === "live"}
              {...(anchorIndex >= 0
                ? { initialScrollIndex: { index: anchorIndex, viewPosition: 0.25 } }
                : {})}
              maintainScrollAtEnd={timeline.mode === "live" && highlightedRoomKey === null}
              maintainScrollAtEndThreshold={0}
              maintainVisibleContentPosition
              viewabilityConfig={viewabilityConfig}
              onViewableItemsChanged={(info) => {
                measureViewport();
                let start = Number.POSITIVE_INFINITY;
                let end = Number.NEGATIVE_INFINITY;
                for (const token of info.viewableItems) {
                  const range = rowDisplayOrderRange(token.item as FeedRow);
                  if (!range) continue;
                  if (range.start < start) start = range.start;
                  if (range.end > end) end = range.end;
                }
                const nextRange =
                  Number.isFinite(start) && Number.isFinite(end) ? { start, end } : null;
                setVisibleDisplayOrderRange((previous) =>
                  previous?.start === nextRange?.start && previous?.end === nextRange?.end
                    ? previous
                    : nextRange,
                );
              }}
              onScroll={measureViewport}
              ListHeaderComponent={
                timeline.hasOlder ? (
                  <TimelinePageButton
                    edge="older"
                    prefetchCursor={
                      source.kind === "native" && history.settled && !holdAnchoredReveal
                        ? timeline.olderCursor
                        : null
                    }
                    pending={history.pending}
                    disabled={history.pending !== null || !visible}
                    onLoad={() => void history.run({ kind: "older" })}
                  />
                ) : undefined
              }
              ListFooterComponent={
                timeline.hasNewer || composerNode !== null ? (
                  <>
                    {timeline.hasNewer ? (
                      <TimelinePageButton
                        edge="newer"
                        pending={history.pending}
                        disabled={history.pending !== null || !visible}
                        onLoad={() => void history.run({ kind: "newer" })}
                      />
                    ) : null}
                    {composerNode !== null ? (
                      <div data-slot="conversation-timeline-composer-spacer" aria-hidden="true" />
                    ) : null}
                  </>
                ) : undefined
              }
              renderItem={({ item }) => (
                <div
                  data-slot="conversation-timeline-row"
                  data-timeline-anchor={
                    anchoredKey !== null &&
                    item.kind !== "unread" &&
                    displayRowContainsItem(item, anchoredKey)
                      ? anchoredKey
                      : undefined
                  }
                >
                  {item.kind === "unread" ? (
                    <TimelineUnreadDivider
                      markAllRead={() => void markAllRead()}
                      disabled={markingAll || !visible}
                    />
                  ) : (
                    <TimelineRow
                      row={item}
                      visible={visible}
                      selectionConversationId={conversationId}
                      latestKey={item.key === latestKey ? latestKey : undefined}
                      highlighted={item.kind === "room" && item.key === highlightedRoomKey}
                      environmentId={environmentId}
                      resolveRoomBotName={resolveRoomBotName}
                      runtimeRequestStatusById={runtimeRequestStatusById}
                      onOpenAnchor={openAnchor}
                      loadProjectHandoff={loadProjectHandoff}
                      onOpenHistoryLink={openHistoryLink}
                      onJumpToDiff={onJumpToDiff}
                      onOpenFile={onOpenFile}
                      renderRichContentSlot={renderRichContentSlot}
                      renderRoomContent={source.kind === "room" ? source.renderContent : undefined}
                      renderWorkerDelegationSlot={renderWorkerDelegationSlot}
                      onOpenForkLayer={onOpenForkLayer}
                      onRespondRuntimeRequest={onRespondRuntimeRequest}
                      onRespondApproval={onRespondApproval}
                      onRespondUserInput={onRespondUserInput}
                      onMarkChapterHere={onMarkChapterHere}
                      onForkFromHere={onForkFromHere}
                      selectedCommittedTurn={selectedCommittedTurn ?? null}
                    />
                  )}
                </div>
              )}
            />
          )}
          {renderBranchRail?.(controls)}
          <AnimatePresence>
            {showReturnToLatest && !holdAnchoredReveal ? (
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
        {composerNode !== null ? (
          <>
            <ComposerSurface.Veil />
            <div data-slot="conversation-timeline-composer">{composerNode}</div>
          </>
        ) : null}
      </div>
    </div>
  );
  const content = openHistoryLink ? (
    <MarkdownHostContext value={{ ...markdownHost, onOpenHistoryLink: openHistoryLink }}>
      {timelineNode}
    </MarkdownHostContext>
  ) : (
    timelineNode
  );
  return renderContainer ? renderContainer({ timeline: content, controls }) : content;
}
