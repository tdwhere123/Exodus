import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { Icon } from "~/ui/icons";
import type { SpaceLayout, ViewRef } from "../spaceLayout";
import type { ViewRegistry } from "../viewRegistry";
import {
  canTargetDockZone,
  type DockCommand,
  type DockSourceLocation,
  resolveDockCommandFromHit,
} from "./dockCommands";
import {
  DOCK_DRAG_ACTIVATION_PX,
  type DockHitTarget,
  type DockPoint,
  type DockRect,
  type DockZoneKind,
  type DockZoneRegistration,
  hitTestDockZones,
  isSameDockHitTarget,
  isTabStripZone,
} from "./dockZones";

interface StartTabDragInput {
  readonly viewRef: ViewRef;
  readonly title: string;
  readonly icon: Icon;
  readonly source: DockSourceLocation;
  readonly includeFiles?: boolean;
}

interface ActiveDockDrag {
  readonly title: string;
  readonly icon: Icon;
  readonly pointer: DockPoint;
  readonly target: DockHitTarget | null;
  readonly command: DockCommand | null;
}

interface SettlingDockGhost {
  readonly id: number;
  readonly rect: DockRect;
}

interface UseDockDragOptions {
  readonly layout: SpaceLayout;
  readonly revision: number;
  readonly registry: ViewRegistry;
  readonly onCommit: (command: DockCommand, revision: number) => boolean;
}

export interface DockDragController {
  readonly dragState: ActiveDockDrag | null;
  readonly isDragging: boolean;
  readonly settlingGhost: SettlingDockGhost | null;
  readonly startTabDrag: (input: StartTabDragInput, event: ReactPointerEvent<HTMLElement>) => void;
  readonly registerZone: (kind: DockZoneKind, element: HTMLElement | null) => void;
}

interface DragSession extends StartTabDragInput {
  readonly pointerId: number;
  readonly revision: number;
  readonly origin: DockPoint;
  pointer: DockPoint | null;
  target: DockHitTarget | null;
}

function toDockRect({ left, top, width, height }: DOMRect): DockRect {
  return { left, top, width, height };
}

function readTabZone(element: HTMLElement) {
  const tabRects: DockRect[] = [];
  const tabKeys: string[] = [];
  for (const node of element.querySelectorAll<HTMLElement>("[data-dock-before-key]")) {
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    tabRects.push(toDockRect(rect));
    tabKeys.push(node.dataset.dockBeforeKey!);
  }
  return {
    tabRects,
    tabKeys,
    direction: getComputedStyle(element).direction === "rtl" ? ("rtl" as const) : ("ltr" as const),
  };
}

function measureDrag(
  session: DragSession,
  pointer: DockPoint,
  elements: ReadonlyMap<DockZoneKind, HTMLElement>,
  { layout, registry }: UseDockDragOptions,
): ActiveDockDrag {
  const zones: DockZoneRegistration[] = [];
  for (const [kind, element] of elements) {
    if (
      !element.isConnected ||
      !canTargetDockZone(session.viewRef, session.source, kind, layout, registry)
    ) {
      continue;
    }
    const rect = toDockRect(element.getBoundingClientRect());
    if (rect.width <= 0 || rect.height <= 0) continue;
    zones.push({ kind, rect, ...(isTabStripZone(kind) ? readTabZone(element) : {}) });
  }
  const target = hitTestDockZones(pointer, zones, session.target);
  session.target = target;
  const command = target
    ? resolveDockCommandFromHit(
        session.viewRef,
        session.source,
        target,
        layout,
        registry,
        session.includeFiles,
      )
    : null;
  return { title: session.title, icon: session.icon, pointer, target, command };
}

function useDockDragEvents(
  sessionRef: React.RefObject<DragSession | null>,
  zones: React.RefObject<Map<DockZoneKind, HTMLElement>>,
  options: React.RefObject<UseDockDragOptions>,
  setDragState: React.Dispatch<React.SetStateAction<ActiveDockDrag | null>>,
  setSettlingGhost: React.Dispatch<React.SetStateAction<SettlingDockGhost | null>>,
) {
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- owns the pointer gesture outside the originating tab, including after the pointer leaves its strip
  useEffect(() => {
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let suppressClick = false;

    const clearSession = () => {
      if (!sessionRef.current) return;
      sessionRef.current = null;
      setDragState(null);
    };

    const refresh = (session: DragSession, pointer: DockPoint) => {
      const measured = measureDrag(session, pointer, zones.current, options.current);
      setDragState((previous) =>
        previous &&
        previous.pointer.x === pointer.x &&
        previous.pointer.y === pointer.y &&
        isSameDockHitTarget(previous.target, measured.target) &&
        Boolean(previous.command) === Boolean(measured.command)
          ? previous
          : measured,
      );
    };

    const pointerMove = (event: PointerEvent) => {
      const session = sessionRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      const point = { x: event.clientX, y: event.clientY };
      if (
        !session.pointer &&
        Math.hypot(point.x - session.origin.x, point.y - session.origin.y) < DOCK_DRAG_ACTIVATION_PX
      )
        return;
      if (!session.pointer) {
        suppressClick = true;
        clearTimeout(settleTimer);
        setSettlingGhost(null);
      }
      session.pointer = point;
      refresh(session, point);
    };

    const pointerUp = (event: PointerEvent) => {
      const session = sessionRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      clearSession();
      if (!session.pointer) return;

      const current = options.current;
      const { target, command } = measureDrag(
        session,
        { x: event.clientX, y: event.clientY },
        zones.current,
        current,
      );
      if (!target || !command || !current.onCommit(command, session.revision)) return;
      setSettlingGhost((previous) => ({
        id: (previous?.id ?? 0) + 1,
        rect: target.previewRect,
      }));
      settleTimer = setTimeout(() => setSettlingGhost(null), 220);
    };

    const onGeometryChange = () => {
      const session = sessionRef.current;
      if (session?.pointer) refresh(session, session.pointer);
    };

    const cancelPointer = (event: PointerEvent) => {
      if (event.pointerId === sessionRef.current?.pointerId) clearSession();
    };
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !sessionRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      clearSession();
    };
    const resetClick = (event: PointerEvent) => {
      if (event.isPrimary) suppressClick = false;
    };
    const preventDragClick = (event: MouseEvent) => {
      if (event.detail === 0 || !suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    const listeners = new AbortController();
    const { signal } = listeners;
    window.addEventListener("pointerdown", resetClick, { signal, capture: true });
    window.addEventListener("click", preventDragClick, { signal, capture: true });
    window.addEventListener("pointermove", pointerMove, { signal });
    window.addEventListener("pointerup", pointerUp, { signal });
    window.addEventListener("pointercancel", cancelPointer, { signal });
    window.addEventListener("keydown", cancelOnEscape, { signal, capture: true });
    window.addEventListener("blur", clearSession, { signal });
    window.addEventListener("scroll", onGeometryChange, { signal, capture: true, passive: true });
    window.addEventListener("resize", onGeometryChange, { signal });
    return () => {
      listeners.abort();
      clearTimeout(settleTimer);
    };
  }, [options, sessionRef, setDragState, setSettlingGhost, zones]);
}

export function useDockDrag(options: UseDockDragOptions): DockDragController {
  const [dragState, setDragState] = useState<ActiveDockDrag | null>(null);
  const [settlingGhost, setSettlingGhost] = useState<SettlingDockGhost | null>(null);
  const zones = useRef(new Map<DockZoneKind, HTMLElement>());
  const session = useRef<DragSession | null>(null);
  const latest = useRef(options);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- supplies the committed frame and cancels gestures when their source revision changes
  useLayoutEffect(() => {
    latest.current = options;
    if (session.current && session.current.revision !== options.revision) {
      session.current = null;
      setDragState(null);
    }
  });

  useDockDragEvents(session, zones, latest, setDragState, setSettlingGhost);

  return {
    dragState,
    isDragging: dragState !== null,
    settlingGhost,
    startTabDrag: (input, event) => {
      if (event.button !== 0 || !event.isPrimary || session.current) return;
      session.current = {
        ...input,
        pointerId: event.pointerId,
        revision: options.revision,
        origin: { x: event.clientX, y: event.clientY },
        pointer: null,
        target: null,
      };
    },
    registerZone: (kind, element) => {
      if (element) zones.current.set(kind, element);
      else zones.current.delete(kind);
    },
  };
}
