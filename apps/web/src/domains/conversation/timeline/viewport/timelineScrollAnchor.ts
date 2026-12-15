import type { LegendListRef } from "@legendapp/list/react";
import { type RefObject, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/ui/dom/observeResize";
import { useStableCallback } from "~/ui/hooks/useStableCallback";

import { anchorRowIsPaintable, viewportAtEnd } from "./timelineViewportGeometry";

export type ScrollAnchorPhase = "follow-tail" | "reading-history" | "anchoring" | "anchored";

/** After an anchored window is in memory, escape to latest if the viewport remains unpaintable. */
const ANCHORED_ESCAPE_TIMEOUT_MS = 2000;

export function useTimelineScrollAnchor({
  glide,
  listRef,
  visible,
  timelineMode,
  scrollVersion,
  followTailNonce,
  anchorToken,
  anchoredKey,
  anchorIndex,
  rowCount,
  isViewingHistory,
  atEnd,
  cancelScrollHandoff,
  onAbandonUnpaintedJump,
}: {
  readonly glide: boolean;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly visible: boolean;
  readonly timelineMode: "live" | "anchored";
  readonly scrollVersion: number;
  readonly followTailNonce: number;
  readonly anchorToken: string | null;
  readonly anchoredKey: string | null;
  readonly anchorIndex: number;
  readonly rowCount: number;
  readonly isViewingHistory: boolean;
  readonly atEnd: boolean;
  readonly cancelScrollHandoff: () => void;
  readonly onAbandonUnpaintedJump: () => void;
}) {
  const [settledAnchor, setSettledAnchor] = useState<string | null>(null);
  const [viewportMeasurable, setViewportMeasurable] = useState(true);
  const [anchorRowElement, setAnchorRowElement] = useState<HTMLDivElement | null>(null);
  const abandonedAnchorRef = useRef<string | null>(null);
  const lastTailScroll = useRef({ token: "0:0", nonce: 0 });

  const anchorPhase: ScrollAnchorPhase =
    anchorToken !== null
      ? settledAnchor === anchorToken
        ? "anchored"
        : "anchoring"
      : isViewingHistory || !atEnd
        ? "reading-history"
        : "follow-tail";
  const isAnchoring = anchorPhase === "anchoring";
  const awaitingViewportMount = isAnchoring && !viewportMeasurable;
  const tailToken =
    anchorToken === null && timelineMode === "live" ? `${scrollVersion}:${followTailNonce}` : null;

  function alignAndSettleAnchor() {
    if (!visible || anchoredKey === null || anchorToken === null || settledAnchor === anchorToken)
      return;
    const viewport = listRef.current?.getScrollableNode();
    const measurable = Boolean(viewport && viewport.clientHeight > 0);
    setViewportMeasurable((previous) => (previous === measurable ? previous : measurable));
    if (!viewport || !measurable) return;

    if (anchorIndex >= 0 && anchorIndex < rowCount) {
      cancelScrollHandoff();
      listRef.current?.scrollToIndex?.({
        index: anchorIndex,
        viewPosition: 0.25,
        animated: false,
      });
    }
    const row =
      anchorRowElement ??
      viewport.querySelector<HTMLElement>(`[data-timeline-anchor="${CSS.escape(anchoredKey)}"]`);
    if (row && anchorRowIsPaintable(row, viewport)) {
      setSettledAnchor(anchorToken);
    }
  }
  const syncAnchorLayout = useEffectEvent(alignAndSettleAnchor);
  const abandonJump = useEffectEvent(onAbandonUnpaintedJump);

  const alignTailToEnd = useStableCallback(() => {
    if (anchorIndex >= 0 || timelineMode !== "live") return;
    listRef.current?.scrollToEnd?.({ animated: false });
    const viewport = listRef.current?.getScrollableNode();
    if (viewport && !viewportAtEnd(viewport)) {
      viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    }
  });

  function onAnchorRowMount(node: HTMLDivElement | null) {
    setAnchorRowElement((previous) => (previous === node ? previous : node));
    if (node !== null) {
      alignAndSettleAnchor();
    }
  }

  function clearAnchoredSettlement() {
    setSettledAnchor(null);
    setViewportMeasurable(true);
  }

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Align jumped anchor in layout before paint and restore tail without remounting LegendList.
  useLayoutEffect(() => {
    if (visible && isAnchoring && anchorToken !== null) {
      syncAnchorLayout();
      return;
    }
    if (tailToken !== null && lastTailScroll.current.token !== tailToken) {
      if (lastTailScroll.current.nonce !== followTailNonce) cancelScrollHandoff();
      lastTailScroll.current = { token: tailToken, nonce: followTailNonce };
      alignTailToEnd();
    }
  }, [
    visible,
    isAnchoring,
    anchorToken,
    tailToken,
    followTailNonce,
    cancelScrollHandoff,
    alignTailToEnd,
  ]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- A parked view cannot paint an anchor. Detach observers and its timeout as soon as it hides.
  useLayoutEffect(() => {
    if (!visible || !isAnchoring || anchorToken === null) return;
    const stop = anchorRowElement
      ? observeResize(anchorRowElement, () => syncAnchorLayout())
      : null;
    const timeoutId = window.setTimeout(() => {
      if (abandonedAnchorRef.current === anchorToken) return;
      abandonedAnchorRef.current = anchorToken;
      abandonJump();
    }, ANCHORED_ESCAPE_TIMEOUT_MS);
    return () => {
      window.clearTimeout(timeoutId);
      stop?.();
    };
  }, [visible, isAnchoring, anchorToken, anchorRowElement]);

  const hasRows = rowCount > 0;
  const pinnedToken =
    !glide && anchorPhase === "follow-tail" && tailToken !== "0:0" ? tailToken : null;
  const pinCancelled = useRef(false);
  function onViewportLayout(viewport: HTMLElement) {
    // LegendList owns animated following. Never force a reader back down.
    if (!visible || glide || isAnchoring || pinCancelled.current || viewportAtEnd(viewport)) return;
    if (pinnedToken !== null || listRef.current?.getState().isFollowingEnd) alignTailToEnd();
  }

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- User input releases the pin until the next explicit tail alignment.
  useLayoutEffect(() => {
    if (!visible || !hasRows || pinnedToken === null) return;
    const viewport = listRef.current?.getScrollableNode() ?? null;
    if (!viewport) return;
    pinCancelled.current = false;
    const stopTailPin = () => {
      pinCancelled.current = true;
    };
    viewport.addEventListener("wheel", stopTailPin, { passive: true, once: true });
    viewport.addEventListener("pointerdown", stopTailPin, { passive: true, once: true });
    return () => {
      viewport.removeEventListener("wheel", stopTailPin);
      viewport.removeEventListener("pointerdown", stopTailPin);
    };
  }, [visible, hasRows, pinnedToken, listRef]);

  return {
    isAnchoring,
    awaitingViewportMount,
    onAnchorRowMount,
    onViewportLayout,
    alignAndSettleAnchor,
    clearAnchoredSettlement,
  };
}
