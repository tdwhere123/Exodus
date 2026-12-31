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
  const streamFollowing = glide && visible && hasRows && anchorPhase === "follow-tail";
  const streamOwner = streamFollowing ? tailToken : null;
  const finishingFollower = useRef<{ token: string; viewport: HTMLElement } | null>(null);
  // One retargetable follower owns the moving live edge instead of queuing a
  // separate native smooth-scroll request for every Markdown height change.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- own the live DOM scroll destination and release immediately on reader input
  useLayoutEffect(() => {
    if (streamOwner === null) return;
    const viewport = listRef.current?.getScrollableNode();
    if (!viewport) return;
    let animation: number | undefined;
    let last = performance.now();
    let following = true;
    let offset = viewport.scrollTop;
    let destination = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    viewport.dataset.streamFollowing = "true";
    function stop() {
      following = false;
      delete viewport!.dataset.streamFollowing;
      if (animation !== undefined) cancelAnimationFrame(animation);
      animation = undefined;
    }
    function schedule() {
      if (!following || animation !== undefined || destination - offset <= 0.5) return;
      last = performance.now();
      animation = requestAnimationFrame(tick);
    }
    function tick(now: number) {
      animation = undefined;
      if (!following) return;
      const elapsed = Math.max(0, Math.min(32, now - last));
      last = now;
      const remaining = destination - offset;
      if (remaining <= 0.5) return;
      const step = Math.min(
        remaining,
        Math.max(1, Math.min((760 * elapsed) / 1000, remaining * (1 - Math.exp(-elapsed / 72)))),
      );
      offset = remaining <= 2 ? destination : Math.round(offset + step);
      viewport!.scrollTop = offset; // a single write, no forced layout read afterwards
      if (destination - offset > 0.5) animation = requestAnimationFrame(tick);
    }
    function retarget() {
      // ResizeObserver runs after layout. Cache the real destination rather than
      // querying scroll geometry in every animation frame.
      destination = Math.max(0, viewport!.scrollHeight - viewport!.clientHeight);
      offset = Math.min(offset, destination);
      schedule();
    }
    function scrolled() {
      const actual = viewport!.scrollTop;
      if (actual + 2 < offset && destination + 2 >= offset) {
        stop();
        return;
      }
      offset = actual;
      schedule();
    }
    const unobserve = observeResize(
      viewport.firstElementChild ? [viewport, viewport.firstElementChild] : viewport,
      retarget,
    );
    viewport.addEventListener("scroll", scrolled, { passive: true });
    const key = (event: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key))
        stop();
    };
    const wheel = (event: WheelEvent) => {
      if (event.deltaY < 0) stop();
    };
    const pointer = (event: PointerEvent) => {
      if (event.target === viewport || event.pointerType === "touch") stop();
    };
    viewport.addEventListener("wheel", wheel, { passive: true });
    viewport.addEventListener("pointerdown", pointer, { passive: true });
    viewport.addEventListener("touchstart", stop, { passive: true });
    viewport.addEventListener("keydown", key);
    schedule();
    return () => {
      // A final packet can increase height immediately before glide becomes
      // false. Preserve only a follower that still owns the edge; an explicit
      // reader gesture already called stop() and must never be overridden.
      if (following) finishingFollower.current = { token: streamOwner, viewport };
      unobserve();
      viewport.removeEventListener("scroll", scrolled);
      stop();
      viewport.removeEventListener("wheel", wheel);
      viewport.removeEventListener("pointerdown", pointer);
      viewport.removeEventListener("touchstart", stop);
      viewport.removeEventListener("keydown", key);
    };
  }, [streamOwner, listRef]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- settle the last live-edge movement once, and cancel immediately on reader intent
  useLayoutEffect(() => {
    const prior = finishingFollower.current;
    finishingFollower.current = null;
    if (!prior || glide || !visible || tailToken !== prior.token) return;
    const viewport = listRef.current?.getScrollableNode();
    if (!viewport || viewport !== prior.viewport || viewportAtEnd(viewport)) return;
    const cancel = () => viewport.scrollTo({ top: viewport.scrollTop, behavior: "instant" });
    const pointer = (event: PointerEvent) => {
      if (event.target === viewport || event.pointerType === "touch") cancel();
    };
    const key = (event: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key))
        cancel();
    };
    viewport.addEventListener("wheel", cancel, { passive: true });
    viewport.addEventListener("touchstart", cancel, { passive: true });
    viewport.addEventListener("pointerdown", pointer, { passive: true });
    viewport.addEventListener("keydown", key);
    // Exactly one native settlement, not a smooth-scroll queue for each token.
    viewport.scrollTo({ top: viewport.scrollHeight - viewport.clientHeight, behavior: "smooth" });
    return () => {
      viewport.removeEventListener("wheel", cancel);
      viewport.removeEventListener("touchstart", cancel);
      viewport.removeEventListener("pointerdown", pointer);
      viewport.removeEventListener("keydown", key);
    };
  }, [glide, visible, tailToken, listRef]);

  const pinnedToken =
    !glide && anchorPhase === "follow-tail" && tailToken !== "0:0" ? tailToken : null;
  const pinCancelled = useRef(false);
  function onViewportLayout(viewport: HTMLElement) {
    // The live follower owns streaming. Never force a reader back down.
    if (
      !visible ||
      glide ||
      anchorPhase !== "follow-tail" ||
      pinCancelled.current ||
      viewportAtEnd(viewport)
    )
      return;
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
    const key = (event: KeyboardEvent) => {
      if (
        event.target === viewport &&
        ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)
      )
        stopTailPin();
    };
    viewport.addEventListener("wheel", stopTailPin, { passive: true, once: true });
    viewport.addEventListener("pointerdown", stopTailPin, { passive: true, once: true });
    viewport.addEventListener("touchstart", stopTailPin, { passive: true, once: true });
    viewport.addEventListener("keydown", key);
    return () => {
      viewport.removeEventListener("wheel", stopTailPin);
      viewport.removeEventListener("pointerdown", stopTailPin);
      viewport.removeEventListener("touchstart", stopTailPin);
      viewport.removeEventListener("keydown", key);
    };
  }, [visible, hasRows, pinnedToken, listRef]);

  return {
    isAnchoring,
    streamFollowing,
    awaitingViewportMount,
    onAnchorRowMount,
    onViewportLayout,
    alignAndSettleAnchor,
    clearAnchoredSettlement,
  };
}
