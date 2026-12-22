import { useEffect } from "react";

type ResizeListener = (active: boolean) => void;

let resizeActive = false;
const listeners = new Set<ResizeListener>();

export function setWorkspaceResizeActive(active: boolean): void {
  if (resizeActive === active) return;
  resizeActive = active;
  for (const listener of listeners) {
    listener(active);
  }
}

function subscribeWorkspaceResizeActive(listener: ResizeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Locks a heavy reflow-sensitive surface (such as Pierre's wrapped virtualized
 * code/diff viewer) at its pre-drag width while the workspace splitter moves,
 * then releases on the frame after pointerup so text re-wraps once cleanly.
 */
export function useFreezeWidthDuringWorkspaceResize(
  getTarget: () => HTMLElement | null | undefined,
): void {
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- imperative DOM width lock while external panel splitter drags
  useEffect(() => {
    let lockedEl: HTMLElement | null = null;
    let lockedParent: HTMLElement | null = null;
    let savedWidth = "";
    let savedMinWidth = "";
    let savedMaxWidth = "";
    let savedParentOverflowX = "";
    let releaseFrame: number | undefined;

    const unlock = () => {
      if (releaseFrame !== undefined) {
        cancelAnimationFrame(releaseFrame);
        releaseFrame = undefined;
      }
      if (lockedEl) {
        lockedEl.style.width = savedWidth;
        lockedEl.style.minWidth = savedMinWidth;
        lockedEl.style.maxWidth = savedMaxWidth;
        lockedEl = null;
      }
      if (lockedParent) {
        lockedParent.style.overflowX = savedParentOverflowX;
        lockedParent = null;
      }
    };

    const lock = () => {
      if (releaseFrame !== undefined) {
        cancelAnimationFrame(releaseFrame);
        releaseFrame = undefined;
      }
      if (lockedEl) return;
      const target = getTarget();
      if (!target || !target.isConnected) return;
      const width = target.clientWidth;
      if (width <= 0) return;
      lockedEl = target;
      savedWidth = target.style.width;
      savedMinWidth = target.style.minWidth;
      savedMaxWidth = target.style.maxWidth;
      target.style.width = `${width}px`;
      target.style.minWidth = `${width}px`;
      target.style.maxWidth = `${width}px`;
      const parent = target.parentElement;
      if (parent && parent.isConnected) {
        lockedParent = parent;
        savedParentOverflowX = parent.style.overflowX;
        parent.style.overflowX = "clip";
      }
    };

    const handleChange = (active: boolean) => {
      if (active) {
        lock();
      } else if (lockedEl) {
        releaseFrame = requestAnimationFrame(unlock);
      }
    };

    if (resizeActive) lock();
    const unsubscribe = subscribeWorkspaceResizeActive(handleChange);
    return () => {
      unsubscribe();
      unlock();
    };
  }, [getTarget]);
}
