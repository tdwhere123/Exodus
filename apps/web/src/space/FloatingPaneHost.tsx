import { useGT } from "gt-react";
import { useIsPresent } from "motion/react";
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { observeResize } from "~/ui/dom/observeResize";
import {
  ArrowSquareOut,
  ArrowsInSimple,
  CaretDown,
  CornersIn,
  CornersOut,
  Minus,
  PushPin,
  X,
} from "~/ui/icons";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/ui/overlays/menu";
import {
  clampFloatingBounds,
  floatingOutletSlot,
  type FloatingBounds,
  type FloatingPane,
  type LayoutOutletBinder,
} from "./spaceLayout";
import type { DragFrameUpdate } from "./dock/useDockDrag";

const HANDLES = ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const;
type Handle = (typeof HANDLES)[number];

export interface FloatingPaneChrome {
  readonly paneId: string;
  readonly title: string;
  readonly header: ReactNode;
  readonly onTitleDrag?: (event: ReactPointerEvent<HTMLElement>, bounds: FloatingBounds) => void;
  readonly movingBounds?: FloatingBounds;
  readonly widget?: { readonly expanded: boolean; readonly toggle: () => void } | undefined;
}

export function FloatingPaneHost({
  dockHost,
  panes,
  chrome,
  subscribeDragFrame,
  bindOutlet,
  onFocus,
  onBounds,
  onMinimize,
  onDock,
  onClose,
  onPin,
}: {
  readonly dockHost?: HTMLElement | null | undefined;
  readonly panes: readonly FloatingPane[];
  readonly chrome: ReadonlyMap<string, FloatingPaneChrome>;
  readonly subscribeDragFrame?:
    | ((listener: (frame: DragFrameUpdate) => void) => () => void)
    | undefined;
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
  const paneElsRef = useRef(new Map<string, HTMLElement>());
  const frameRef = useRef<{ width: number; height: number } | null>(null);
  const gesture = useRef<{
    target: HTMLElement;
    pointerId: number;
    paneId: string;
    x: number;
    y: number;
    bounds: FloatingBounds;
    handle?: Handle | undefined;
  } | null>(null);
  const [frame, setFrame] = useState<{ width: number; height: number } | null>(null);
  const [draft, setDraft] = useState<{
    readonly paneId: string;
    readonly bounds: FloatingBounds;
  } | null>(null);
  const draftFrameRef = useRef<number | undefined>(undefined);
  const pendingDraftRef = useRef<{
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
      frameRef.current = { width, height };
      setFrame((current) =>
        current?.width === width && current.height === height ? current : { width, height },
      );
    };
    apply();
    const stop = observeResize(layer, apply);
    const stopDragFrame = subscribeDragFrame?.((update) => {
      const moving = update.moving;
      if (!moving) return;
      const el = paneElsRef.current.get(moving.paneId);
      if (!el) return;
      const currentFrame = frameRef.current;
      const clamped =
        currentFrame && currentFrame.width > 0 && currentFrame.height > 0
          ? clampFloatingBounds(moving.bounds, currentFrame)
          : moving.bounds;
      el.style.transform = `translate3d(${clamped.x}px, ${clamped.y}px, 0)`;
    });
    return () => {
      stop();
      stopDragFrame?.();
      if (draftFrameRef.current !== undefined) {
        cancelAnimationFrame(draftFrameRef.current);
        draftFrameRef.current = undefined;
      }
      pendingDraftRef.current = null;
    };
  }, [subscribeDragFrame]);
  const ordered = [...panes].sort(
    (a, b) => Number(a.pinned) - Number(b.pinned) || a.zIndex - b.zIndex,
  );
  const open = ordered.filter((pane) => !pane.minimized);
  if (draft && !open.some(({ paneId }) => paneId === draft.paneId)) setDraft(null);
  const minimized = ordered
    .filter((pane) => pane.minimized)
    .map(({ paneId }) => ({
      paneId,
      title: chrome.get(paneId)?.title ?? gt("Floating view"),
    }));
  const restore = minimized.length > 0 && (
    <RestoreFloatingView views={minimized} onRestore={onFocus} />
  );

  const viewport = () => {
    const rect = layerRef.current?.getBoundingClientRect();
    return { width: rect?.width ?? 0, height: rect?.height ?? 0 };
  };

  function start(
    event: ReactPointerEvent<HTMLElement>,
    paneId: string,
    bounds: FloatingBounds,
    handle?: Handle,
  ) {
    if (gesture.current?.target.isConnected) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = {
      target: event.currentTarget,
      pointerId: event.pointerId,
      paneId,
      x: event.clientX,
      y: event.clientY,
      bounds,
      handle,
    };
  }

  function track(event: ReactPointerEvent<HTMLElement>) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId || event.target !== current.target)
      return;
    const { paneId, bounds, handle } = current;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    const next = handle
      ? resizeBounds(bounds, handle, dx, dy)
      : { ...bounds, x: bounds.x + dx, y: bounds.y + dy };
    if (event.type === "pointermove") {
      pendingDraftRef.current = { paneId, bounds: next };
      if (draftFrameRef.current === undefined) {
        draftFrameRef.current = requestAnimationFrame(() => {
          draftFrameRef.current = undefined;
          const pending = pendingDraftRef.current;
          pendingDraftRef.current = null;
          if (pending) setDraft(pending);
        });
      }
      return;
    }
    if (draftFrameRef.current !== undefined) {
      cancelAnimationFrame(draftFrameRef.current);
      draftFrameRef.current = undefined;
    }
    pendingDraftRef.current = null;
    gesture.current = null;
    setDraft(null);
    if (event.type === "pointerup" && (dx || dy))
      onBounds(paneId, clampFloatingBounds(next, viewport()));
  }

  return (
    <div
      ref={layerRef}
      data-ex-floating-layer=""
      onPointerMove={track}
      onPointerUp={track}
      onPointerCancel={track}
      onLostPointerCapture={track}
    >
      {open.map((pane) => {
        const controls = chrome.get(pane.paneId);
        const stored =
          controls?.movingBounds ?? (draft?.paneId === pane.paneId ? draft.bounds : pane.bounds);
        const widget = controls?.widget;
        // The expanded rectangle is presentation only. The saved position stays untouched.
        const rect = widget?.expanded
          ? { ...stored, width: Math.max(stored.width, 640), height: Math.max(stored.height, 520) }
          : stored;
        const bounds =
          frame && frame.width > 0 && frame.height > 0 ? clampFloatingBounds(rect, frame) : rect;
        const title = controls?.title ?? gt("Floating view");
        return (
          <section
            key={pane.paneId}
            ref={(el) => {
              if (el) paneElsRef.current.set(pane.paneId, el);
              else paneElsRef.current.delete(pane.paneId);
            }}
            data-ex-floating-pane=""
            data-ex-widget={widget ? (widget.expanded ? "expanded" : "compact") : undefined}
            data-resizing={draft?.paneId === pane.paneId ? "" : undefined}
            data-moving={controls?.movingBounds ? "" : undefined}
            data-pinned={pane.pinned ? "true" : "false"}
            style={{
              transform: `translate3d(${bounds.x}px, ${bounds.y}px, 0)`,
              width: bounds.width,
              height: bounds.height,
              zIndex: pane.pinned ? pane.zIndex + 1000 : pane.zIndex,
            }}
            onPointerDown={() => onFocus(pane.paneId)}
          >
            <header
              data-ex-floating-title=""
              onPointerDown={(event) => {
                if (widget?.expanded || event.button !== 0 || !event.isPrimary) return;
                const target = event.target;
                if (target instanceof Element && target.closest("button")) return;
                event.preventDefault();
                event.stopPropagation();
                onFocus(pane.paneId);
                if (controls?.onTitleDrag) {
                  controls.onTitleDrag(event, bounds);
                  return;
                }
                start(event, pane.paneId, bounds);
              }}
            >
              <span data-ex-floating-title-text="">{title}</span>
              <span data-ex-floating-title-actions="">
                {widget && (
                  <button
                    type="button"
                    aria-label={widget.expanded ? gt("Collapse") : gt("Expand")}
                    aria-expanded={widget.expanded}
                    onClick={widget.toggle}
                  >
                    {widget.expanded ? (
                      <CornersIn size={14} aria-hidden="true" />
                    ) : (
                      <CornersOut size={14} aria-hidden="true" />
                    )}
                  </button>
                )}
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
              {controls?.header}
              <FloatingOutlet paneId={pane.paneId} bindOutlet={bindOutlet} />
            </div>
            {!widget?.expanded &&
              HANDLES.map((handle) => (
                <span
                  key={handle}
                  data-ex-floating-handle={handle}
                  onPointerDown={(event) => {
                    if (event.button !== 0 || !event.isPrimary) return;
                    event.preventDefault();
                    event.stopPropagation();
                    onFocus(pane.paneId);
                    start(event, pane.paneId, bounds, handle);
                  }}
                />
              ))}
          </section>
        );
      })}
      {restore &&
        dockHost !== null &&
        (dockHost ? (
          createPortal(restore, dockHost)
        ) : (
          <div data-ex-floating-dock="">{restore}</div>
        ))}
    </div>
  );
}

function RestoreFloatingView({
  views,
  onRestore,
}: {
  readonly views: readonly { paneId: string; title: string }[];
  readonly onRestore: (paneId: string) => void;
}) {
  const gt = useGT();
  const label = gt("Restore window");
  const first = views[0];
  if (views.length === 1 && first) {
    return (
      <button
        type="button"
        data-ex-restore=""
        aria-label={`${label} ${first.title}`}
        onClick={() => onRestore(first.paneId)}
      >
        <ArrowSquareOut size={14} aria-hidden="true" />
        <span>{first.title}</span>
      </button>
    );
  }
  return (
    <Menu>
      <MenuTrigger data-ex-restore="" aria-label={`${label} (${views.length})`}>
        <ArrowSquareOut size={14} aria-hidden="true" />
        <span>
          {label} · {views.length}
        </span>
        <CaretDown size={12} aria-hidden="true" />
      </MenuTrigger>
      <MenuPopup align="end" aria-label={label} data-ex-glass="dropdown">
        {views.map(({ paneId, title }) => (
          <MenuItem key={paneId} onClick={() => onRestore(paneId)}>
            {title}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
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
