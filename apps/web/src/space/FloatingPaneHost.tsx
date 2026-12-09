import { useGT } from "gt-react";
import { useIsPresent } from "motion/react";
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { observeResize } from "~/ui/dom/observeResize";
import { ArrowsInSimple, Minus, PushPin, X } from "~/ui/icons";
import {
  clampFloatingBounds,
  floatingOutletSlot,
  type FloatingBounds,
  type FloatingPane,
  type LayoutOutletBinder,
} from "./spaceLayout";

const HANDLES = ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const;
type Handle = (typeof HANDLES)[number];

export interface FloatingPaneChrome {
  readonly paneId: string;
  readonly title: string;
  readonly header: ReactNode;
}

export function FloatingPaneHost({
  panes,
  chrome,
  bindOutlet,
  onFocus,
  onBounds,
  onMinimize,
  onDock,
  onClose,
  onPin,
}: {
  readonly panes: readonly FloatingPane[];
  readonly chrome: ReadonlyMap<string, FloatingPaneChrome>;
  readonly bindOutlet: LayoutOutletBinder;
  readonly onFocus: (paneId: string) => void;
  readonly onBounds: (paneId: string, bounds: FloatingBounds) => void;
  readonly onMinimize: (paneId: string) => void;
  readonly onDock: (paneId: string) => void;
  readonly onClose: (paneId: string) => void;
  readonly onPin: (paneId: string, pinned: boolean) => void;
}) {
  const gt = useGT();
  const layerRef = useRef<HTMLDivElement | null>(null);
  const [frame, setFrame] = useState<{ width: number; height: number } | null>(null);
  const [draft, setDraft] = useState<{
    readonly paneId: string;
    readonly bounds: FloatingBounds;
  } | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- measures the floating layer so a restored pane stays on screen without writing its stored bounds
  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    const apply = () => {
      const rect = layer.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;
      setFrame((current) =>
        current?.width === width && current.height === height ? current : { width, height },
      );
    };
    apply();
    return observeResize(layer, apply);
  }, []);
  const ordered = [...panes].sort(
    (a, b) => Number(a.pinned) - Number(b.pinned) || a.zIndex - b.zIndex,
  );
  const minimized = ordered.filter((pane) => pane.minimized);
  const open = ordered.filter((pane) => !pane.minimized);

  const viewport = () => {
    const rect = layerRef.current?.getBoundingClientRect();
    return { width: rect?.width ?? 0, height: rect?.height ?? 0 };
  };

  const commit = (paneId: string, bounds: FloatingBounds) => {
    setDraft(null);
    onBounds(paneId, clampFloatingBounds(bounds, viewport()));
  };

  return (
    <div ref={layerRef} data-ex-floating-layer="">
      {open.map((pane) => {
        const stored = draft?.paneId === pane.paneId ? draft.bounds : pane.bounds;
        const bounds =
          frame && frame.width > 0 && frame.height > 0
            ? clampFloatingBounds(stored, frame)
            : stored;
        const title = chrome.get(pane.paneId)?.title ?? gt("Floating view");
        return (
          <section
            key={pane.paneId}
            data-ex-floating-pane=""
            data-pinned={pane.pinned ? "true" : "false"}
            style={{
              transform: `translate(${bounds.x}px, ${bounds.y}px)`,
              width: bounds.width,
              height: bounds.height,
              zIndex: pane.pinned ? pane.zIndex + 1000 : pane.zIndex,
            }}
            onPointerDown={() => onFocus(pane.paneId)}
          >
            <header
              data-ex-floating-title=""
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                const target = event.target;
                if (target instanceof Element && target.closest("button")) return;
                event.preventDefault();
                onFocus(pane.paneId);
                trackPointer(event, bounds, (next, done) => {
                  const moved = { ...bounds, x: next.x, y: next.y };
                  if (done) commit(pane.paneId, moved);
                  else setDraft({ paneId: pane.paneId, bounds: moved });
                });
              }}
            >
              <span data-ex-floating-title-text="">{title}</span>
              <span data-ex-floating-title-actions="">
                <button
                  type="button"
                  aria-pressed={pane.pinned}
                  aria-label={pane.pinned ? gt("Unpin") : gt("Pin")}
                  onClick={() => onPin(pane.paneId, !pane.pinned)}
                >
                  <PushPin size={14} weight={pane.pinned ? "fill" : "regular"} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={gt("Minimize")}
                  onClick={() => onMinimize(pane.paneId)}
                >
                  <Minus size={14} weight="regular" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={gt("Dock back")}
                  onClick={() => onDock(pane.paneId)}
                >
                  <ArrowsInSimple size={14} weight="regular" aria-hidden="true" />
                </button>
                <button type="button" aria-label={gt("Close")} onClick={() => onClose(pane.paneId)}>
                  <X size={14} weight="regular" aria-hidden="true" />
                </button>
              </span>
            </header>
            <div data-ex-floating-body="">
              {chrome.get(pane.paneId)?.header}
              <FloatingOutlet paneId={pane.paneId} bindOutlet={bindOutlet} />
            </div>
            {HANDLES.map((handle) => (
              <span
                key={handle}
                data-ex-floating-handle={handle}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  event.stopPropagation();
                  onFocus(pane.paneId);
                  trackPointer(event, bounds, (next, done) => {
                    const resized = resizeBounds(
                      bounds,
                      handle,
                      next.x - bounds.x,
                      next.y - bounds.y,
                    );
                    if (done) commit(pane.paneId, resized);
                    else setDraft({ paneId: pane.paneId, bounds: resized });
                  });
                }}
              />
            ))}
          </section>
        );
      })}
      {minimized.length > 0 ? (
        <div data-ex-floating-dock="">
          {minimized.map((pane) => (
            <button
              key={pane.paneId}
              type="button"
              data-ex-floating-chip=""
              onClick={() => onFocus(pane.paneId)}
            >
              {chrome.get(pane.paneId)?.title ?? gt("Floating view")}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function trackPointer(
  event: ReactPointerEvent<HTMLElement>,
  origin: FloatingBounds,
  update: (point: { readonly x: number; readonly y: number }, done: boolean) => void,
) {
  const startX = event.clientX;
  const startY = event.clientY;
  const target = event.currentTarget;
  target.setPointerCapture(event.pointerId);
  const move = (next: PointerEvent) => {
    update({ x: origin.x + (next.clientX - startX), y: origin.y + (next.clientY - startY) }, false);
  };
  const finish = (next: PointerEvent) => {
    target.removeEventListener("pointermove", move);
    target.removeEventListener("pointerup", finish);
    target.removeEventListener("pointercancel", finish);
    update({ x: origin.x + (next.clientX - startX), y: origin.y + (next.clientY - startY) }, true);
  };
  target.addEventListener("pointermove", move);
  target.addEventListener("pointerup", finish);
  target.addEventListener("pointercancel", finish);
}

function FloatingOutlet({
  paneId,
  bindOutlet,
}: {
  readonly paneId: string;
  readonly bindOutlet: LayoutOutletBinder;
}) {
  const isPresent = useIsPresent();
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const bindRef = useRef(bindOutlet);
  const slot = floatingOutletSlot(paneId);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps the outlet binder current without rebinding the DOM host
  useLayoutEffect(() => {
    bindRef.current = bindOutlet;
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- binds the outlet host on mount and evacuates keep-alive portals before unmount
  useLayoutEffect(() => {
    const element = nodeRef.current;
    if (!isPresent || !element) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) bindRef.current(slot, element);
    });
    return () => {
      cancelled = true;
      bindRef.current(slot, null, element);
    };
  }, [isPresent, slot]);
  return <div data-ex-outlet={`floating-${paneId}`} ref={nodeRef} />;
}

function resizeBounds(
  bounds: FloatingBounds,
  handle: Handle,
  dx: number,
  dy: number,
): FloatingBounds {
  let { x, y, width, height } = bounds;
  if (handle.includes("e")) width += dx;
  if (handle.includes("s")) height += dy;
  if (handle.includes("w")) {
    x += dx;
    width -= dx;
  }
  if (handle.includes("n")) {
    y += dy;
    height -= dy;
  }
  return { x, y, width, height };
}
