import { useRef, useState, useLayoutEffect, type ReactNode, type PointerEvent } from "react";
import { observeResize } from "~/ui/dom/observeResize";
import type { FloatingBounds } from "~/space/spaceLayout";

interface Drag {
  spaceId: string;
  pointerId: number;
  x: number;
  y: number;
  origin: FloatingBounds;
}

export function FloatingComposerFrame({
  spaceId,
  saved,
  onCommit,
  onSnapDock,
  header,
  children,
}: {
  spaceId: string;
  saved: FloatingBounds;
  onCommit: (bounds: FloatingBounds, viewport: { width: number; height: number }) => void;
  onSnapDock?: (() => void) | undefined;
  header: ReactNode;
  children: ReactNode;
}) {
  const drag = useRef<Drag | null>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [frame, setFrame] = useState<{ width: number; height: number; panelHeight: number } | null>(
    null,
  );
  const clampPoint = (candidate: FloatingBounds): FloatingBounds => {
    if (!frame) return candidate;
    const clampedWidth = Math.min(candidate.width, Math.max(1, frame.width - 16));
    return {
      ...candidate,
      width: clampedWidth,
      x: Math.min(Math.max(0, candidate.x), Math.max(0, frame.width - clampedWidth)),
      y: Math.min(Math.max(0, candidate.y), Math.max(0, frame.height - frame.panelHeight)),
    };
  };
  const bounds = clampPoint(saved);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- fits the panel to the live viewport without overwriting its saved position
  useLayoutEffect(() => {
    const layer = layerRef.current;
    const panel = panelRef.current;
    if (!layer || !panel) return;
    const measure = () => {
      const width = layer.clientWidth;
      const height = layer.clientHeight;
      const panelHeight = panel.offsetHeight;
      setFrame((prior) =>
        prior?.width === width && prior.height === height && prior.panelHeight === panelHeight
          ? prior
          : { width, height, panelHeight },
      );
    };
    measure();
    const stopLayer = observeResize(layer, measure);
    const stopPanel = observeResize(panel, measure);
    return () => {
      stopLayer();
      stopPanel();
    };
  }, []);
  function restoreTransform(target: FloatingBounds) {
    if (panelRef.current) {
      panelRef.current.style.transform = `translate3d(${target.x}px, ${target.y}px, 0)`;
    }
  }
  function cancel() {
    drag.current = null;
    restoreTransform(bounds);
  }
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- discard a captured gesture on Space switch without remounting the draft editor
  useLayoutEffect(() => {
    if (drag.current && drag.current.spaceId !== spaceId) {
      drag.current = null;
    }
  }, [spaceId]);
  function move(event: PointerEvent<HTMLElement>, commit: boolean) {
    const active = drag.current;
    if (!active || event.pointerId !== active.pointerId) return;
    const dy = event.clientY - active.y;
    const next = {
      ...active.origin,
      x: active.origin.x + event.clientX - active.x,
      y: active.origin.y + dy,
    };
    if (!commit) {
      const clamped = clampPoint(next);
      restoreTransform(clamped);
      return;
    }
    drag.current = null;
    const layer = layerRef.current;
    const panel = panelRef.current;
    if (
      onSnapDock &&
      layer &&
      panel &&
      dy > 48 &&
      next.y + panel.offsetHeight >= layer.clientHeight - 10
    ) {
      onSnapDock();
      return;
    }
    if (layer && (active.origin.x !== next.x || active.origin.y !== next.y)) {
      onCommit(next, { width: layer.clientWidth, height: layer.clientHeight });
    } else {
      restoreTransform(bounds);
    }
  }

  return (
    <div ref={layerRef} data-slot="floating-composer-layer">
      <section
        ref={panelRef}
        data-slot="floating-composer"
        data-composer-placement="float"
        style={{ transform: `translate3d(${bounds.x}px, ${bounds.y}px, 0)`, width: bounds.width }}
      >
        <header
          data-slot="floating-composer-header"
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0 || drag.current) return;
            if (event.target instanceof Element && event.target.closest("button")) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = {
              spaceId,
              pointerId: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              origin: bounds,
            };
          }}
          onPointerMove={(event) => move(event, false)}
          onPointerUp={(event) => move(event, true)}
          onLostPointerCapture={(event) => {
            if (event.pointerId === drag.current?.pointerId) cancel();
          }}
          onPointerCancel={(event) => {
            if (event.pointerId === drag.current?.pointerId) cancel();
          }}
        >
          {header}
        </header>
        {children}
      </section>
    </div>
  );
}
