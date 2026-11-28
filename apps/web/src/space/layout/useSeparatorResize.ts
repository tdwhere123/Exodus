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
  restore,
}: {
  readonly engine: SeparatorResizeEngine;
  readonly separatorRef: RefObject<HTMLDivElement | null>;
  readonly enabled: boolean;
  readonly orientation?: ResourcesSplitOrientation;
  readonly restore: () => void;
}) {
  const revisionRef = useRef<number | null>(null);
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
    const finish = () => {
      endFrame = undefined;
      const revision = revisionRef.current;
      if (revision === null) return;
      revisionRef.current = null;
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
    window.addEventListener("pointerup", scheduleFinish, { signal });
    window.addEventListener("pointercancel", scheduleFinish, { signal });
    window.addEventListener("blur", scheduleFinish, { signal });
    return () => {
      observer.disconnect();
      listeners.abort();
      if (endFrame !== undefined) cancelAnimationFrame(endFrame);
      finish();
    };
  }, [enabled, engine, orientation, separatorRef]);
  return revisionRef;
}
