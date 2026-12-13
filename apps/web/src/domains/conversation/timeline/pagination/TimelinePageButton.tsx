import { T } from "gt-react";
import { useEffectEvent, useLayoutEffect, useRef } from "react";

import { InlineButton } from "~/ui/primitives/button";

/** Observe scrolling only: mounting a short page, repainting it, or an anchor resize must not drain history. */
export function observeEarlierPageApproach(
  viewport: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight" | "addEventListener">,
  currentCursor: () => string | null,
  load: () => void,
) {
  let previousTop = Math.max(0, viewport.scrollTop);
  let requested: string | null = null;
  let gestureCursor: string | null = null;
  const arm = (towardHistory: boolean) => {
    gestureCursor = towardHistory ? currentCursor() : null;
    // Prepending can restore scrollTop before the browser delivers its coalesced scroll event.
    if (gestureCursor) previousTop = Math.max(0, viewport.scrollTop);
  };
  const onWheel = (event: WheelEvent) => {
    arm(event.deltaY < 0);
  };
  const onKey = (event: KeyboardEvent) => {
    arm(
      event.key === "Home" ||
        event.key === "PageUp" ||
        event.key === "ArrowUp" ||
        (event.key === " " && event.shiftKey),
    );
  };
  const onPointer = (event: PointerEvent) => {
    arm(event.pointerType === "touch" || event.target === event.currentTarget);
  };
  const onScroll = () => {
    const top = Math.max(0, viewport.scrollTop);
    const movingEarlier = top < previousTop;
    previousTop = top;
    const height = viewport.clientHeight;
    if (
      !gestureCursor ||
      !movingEarlier ||
      height === 0 ||
      viewport.scrollHeight <= height ||
      top > Math.min(320, height / 2)
    )
      return;
    const cursor = currentCursor();
    if (cursor !== gestureCursor) {
      gestureCursor = null;
      return;
    }
    if (requested === cursor) return;
    requested = cursor;
    gestureCursor = null;
    load();
  };
  const controller = new AbortController();
  const options = { passive: true, signal: controller.signal };
  viewport.addEventListener("wheel", onWheel, options);
  viewport.addEventListener("keydown", onKey, options);
  viewport.addEventListener("pointerdown", onPointer, options);
  viewport.addEventListener("scroll", onScroll, options);
  viewport.addEventListener("scrollend", () => arm(false), options);
  return () => controller.abort();
}

export function TimelinePageButton({
  edge,
  pending,
  disabled,
  onLoad,
  prefetchCursor = null,
}: {
  readonly edge: "older" | "newer";
  readonly pending: string | null;
  readonly disabled: boolean;
  readonly onLoad: () => void;
  readonly prefetchCursor?: string | null;
}) {
  const loading = pending === edge;
  const marker = useRef<HTMLDivElement>(null);
  const currentCursor = useEffectEvent(() => (disabled ? null : prefetchCursor));
  const load = useEffectEvent(onLoad);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- bind a single scroll listener to this window's actual viewport
  useLayoutEffect(() => {
    const viewport = marker.current?.closest<HTMLElement>(
      '[data-slot="conversation-timeline-list"]',
    );
    if (edge !== "older" || !viewport) return;
    return observeEarlierPageApproach(viewport, currentCursor, load);
  }, [edge]);
  return (
    <div ref={marker} data-slot="conversation-timeline-page">
      <InlineButton tone="muted" disabled={disabled} onClick={onLoad}>
        {edge === "older" ? (
          loading ? (
            <T>Loading earlier messages…</T>
          ) : (
            <T>Load earlier messages</T>
          )
        ) : loading ? (
          <T>Loading later messages…</T>
        ) : (
          <T>Load later messages</T>
        )}
      </InlineButton>
    </div>
  );
}
