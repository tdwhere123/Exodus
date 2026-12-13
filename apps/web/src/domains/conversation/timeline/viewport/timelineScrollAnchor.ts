import type { LegendListRef } from "@legendapp/list/react";
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { observeResize } from "~/ui/dom/observeResize";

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

  const alignTailToEnd = useEffectEvent(() => {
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
  }, [visible, isAnchoring, anchorToken, tailToken, followTailNonce, cancelScrollHandoff]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- A parked view cannot paint an anchor. Detach observers and its timeout as soon as it hides.
  useLayoutEffect(() => {
    if (!visible || !isAnchoring || anchorToken === null) return;
    const viewport = listRef.current?.getScrollableNode() ?? null;
    const cleanups: Array<() => void> = [];
    if (viewport) {
      cleanups.push(observeResize(viewport, () => syncAnchorLayout()));
      if (viewport.firstElementChild instanceof HTMLElement) {
        cleanups.push(observeResize(viewport.firstElementChild, () => syncAnchorLayout()));
      }
    }
    if (anchorRowElement) {
      cleanups.push(observeResize(anchorRowElement, () => syncAnchorLayout()));
    }
    const timeoutId = window.setTimeout(() => {
      if (abandonedAnchorRef.current === anchorToken) return;
      abandonedAnchorRef.current = anchorToken;
      abandonJump();
    }, ANCHORED_ESCAPE_TIMEOUT_MS);
    return () => {
      window.clearTimeout(timeoutId);
      for (const cleanup of cleanups) cleanup();
    };
  }, [visible, isAnchoring, anchorToken, anchorRowElement, listRef]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Pin tail alignment across content resizes after Return to latest without remounting LegendList.
  useEffect(() => {
    // LegendList owns animated following. An instant resize correction would cancel it.
    if (
      glide ||
      !visible ||
      anchorPhase !== "follow-tail" ||
      tailToken === null ||
      tailToken === "0:0"
    ) {
      return;
    }
    const viewport = listRef.current?.getScrollableNode() ?? null;
    if (!viewport) return;
    let cancelled = false;
    const stopTailPin = () => {
      cancelled = true;
    };
    viewport.addEventListener("wheel", stopTailPin, { passive: true, once: true });
    viewport.addEventListener("pointerdown", stopTailPin, { passive: true, once: true });
    const realign = () => {
      if (!cancelled && !viewportAtEnd(viewport)) {
        alignTailToEnd();
      }
    };
    const stopViewportResize = observeResize(viewport, realign);
    const stopContentResize =
      viewport.firstElementChild instanceof HTMLElement
        ? observeResize(viewport.firstElementChild, realign)
        : undefined;
    return () => {
      stopViewportResize();
      stopContentResize?.();
      viewport.removeEventListener("wheel", stopTailPin);
      viewport.removeEventListener("pointerdown", stopTailPin);
    };
  }, [glide, visible, anchorPhase, tailToken, listRef]);

  return {
    isAnchoring,
    awaitingViewportMount,
    onAnchorRowMount,
    alignAndSettleAnchor,
    clearAnchoredSettlement,
  };
}
