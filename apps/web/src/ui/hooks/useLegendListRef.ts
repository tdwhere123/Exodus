import type { LegendListRef } from "@legendapp/list/react";
import { type RefObject } from "react";
import { observeResize } from "../dom/observeResize";
import { useStableCallback } from "./useStableCallback";

/** Refresh scroll-derived UI when layout changes without a scroll event. */
export function useLegendListRef(
  listRef: RefObject<LegendListRef | null>,
  onChange: () => void,
  onLayout?: (viewport: HTMLElement) => void,
) {
  const notify = useStableCallback(onChange);
  const layout = useStableCallback((viewport: HTMLElement) => onLayout?.(viewport));
  return (list: LegendListRef | null) => {
    listRef.current = list;
    if (!list) return;
    const state = list.getState();
    const viewport = list.getScrollableNode();
    // LegendList resizes its content container inside its row observer.
    // Read the committed geometry once instead of observing that ancestor.
    let frame: number | undefined;
    const schedule = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (viewport) layout(viewport);
        notify();
      });
    };
    const stops = [
      state.listen("totalSize", schedule),
      state.listen("headerSize", schedule),
      state.listen("footerSize", schedule),
      // Data shrink can clamp the native offset after totalSize has already
      // fired. Subscribe to the edge transitions themselves so the last
      // settled boundary is observed without a polling loop.
      state.listen("isAtStart", schedule),
      state.listen("isAtEnd", schedule),
    ];
    if (viewport) stops.push(observeResize(viewport, schedule));
    notify();
    return () => {
      for (const stop of stops) stop();
      if (frame !== undefined) cancelAnimationFrame(frame);
      listRef.current = null;
    };
  };
}
