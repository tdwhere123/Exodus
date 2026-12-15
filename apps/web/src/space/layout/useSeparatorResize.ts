import { type RefObject, useLayoutEffect, useRef } from "react";

import type { LayoutChange, ResourcesSplitOrientation } from "../spaceLayout";

interface SeparatorResizeEngine {
  readonly emitSurfaceChange: (change: LayoutChange) => void;
  readonly getLatestRevision: () => number;
}

export function useSeparatorResize({
  engine,
  separatorRef,
  enabled,
  orientation,
  collapseAt,
  restore,
}: {
  readonly engine: SeparatorResizeEngine;
  readonly separatorRef: RefObject<HTMLDivElement | null>;
  readonly enabled: boolean;
  readonly orientation?: ResourcesSplitOrientation;
  readonly collapseAt?: number;
  readonly restore: () => void;
}) {
  const revisionRef = useRef<number | null>(null);
  const collapsing = useRef(false);
  const restoreRef = useRef(restore);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps restoration current without interrupting the observed resize
  useLayoutEffect(() => {
    restoreRef.current = restore;
  }, [restore]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- observes the panel library's active hit region beyond the visible hairline
  useLayoutEffect(() => {
    const separator = separatorRef.current;
    if (!enabled || !separator || (orientation && separator.dataset.orientation !== orientation))
      return;

    let endFrame: number | undefined;
    const panel = separator.nextElementSibling;
    const pull = (event: PointerEvent) => {
      if (!event.isPrimary) return;
      if (
        revisionRef.current === null ||
        collapseAt === undefined ||
        !(panel instanceof HTMLElement)
      )
        return;
      const excess = Math.max(
        0,
        event.clientX - (panel.getBoundingClientRect().right - collapseAt),
      );
      collapsing.current = excess >= 40;
      const offset = excess ? `${Math.min(10, excess / 4)}px` : "";
      separator.style.translate = offset;
      panel.style.clipPath = offset ? `inset(0 0 0 ${offset})` : "";
    };
    const clearPull = () => {
      collapsing.current = false;
      if (collapseAt === undefined || !(panel instanceof HTMLElement)) return;
      separator.style.removeProperty("translate");
      panel.style.removeProperty("clip-path");
    };
    const finish = () => {
      endFrame = undefined;
      const revision = revisionRef.current;
      if (revision === null) return;
      revisionRef.current = null;
      clearPull();
      engine.emitSurfaceChange({ kind: "resize", revision, active: false });
      if (revision !== engine.getLatestRevision()) restoreRef.current();
    };
    const scheduleFinish = () => {
      // The panel library can publish its final size at pointerup, before the next paint.
      if (revisionRef.current !== null && endFrame === undefined)
        endFrame = requestAnimationFrame(finish);
    };
    const observer = new MutationObserver(() => {
      if (separator.dataset.separator !== "active") {
        scheduleFinish();
      } else if (revisionRef.current === null) {
        const revision = engine.getLatestRevision();
        revisionRef.current = revision;
        engine.emitSurfaceChange({ kind: "resize", revision, active: true });
      }
    });
    observer.observe(separator, { attributes: true, attributeFilter: ["data-separator"] });
    const listeners = new AbortController();
    const { signal } = listeners;
    if (collapseAt !== undefined) {
      window.addEventListener("pointermove", pull, { signal, capture: true });
    }
    window.addEventListener(
      "pointerup",
      (event) => {
        if (!event.isPrimary) return;
        const revision = revisionRef.current;
        if (collapsing.current && revision !== null && revision === engine.getLatestRevision()) {
          engine.emitSurfaceChange({ kind: "collapse", revision });
        }
        scheduleFinish();
      },
      { signal, capture: true },
    );
    const cancel = () => {
      clearPull();
      scheduleFinish();
    };
    window.addEventListener(
      "pointercancel",
      (event) => {
        if (event.isPrimary) cancel();
      },
      { signal },
    );
    window.addEventListener("blur", cancel, { signal });
    return () => {
      observer.disconnect();
      listeners.abort();
      if (endFrame !== undefined) cancelAnimationFrame(endFrame);
      finish();
    };
  }, [enabled, engine, orientation, separatorRef, collapseAt]);
  return { revisionRef, collapsing };
}
