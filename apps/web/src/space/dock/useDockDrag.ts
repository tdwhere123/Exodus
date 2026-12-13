import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { Icon } from "~/ui/icons";
import {
  clampFloatingBounds,
  DEFAULT_FLOATING_BOUNDS,
  resourcePanes,
  type DockEdge,
  type FloatingBounds,
  type SpaceLayout,
  type ViewRef,
} from "../spaceLayout";
import type { ViewRegistry } from "../viewRegistry";
import {
  canTargetDockZone,
  type DockCommand,
  type DockDragSource,
  resolveDockCommandFromHit,
} from "./dockCommands";
import {
  DOCK_DRAG_ACTIVATION_PX,
  distanceToRect,
  type DockHitTarget,
  type DockPoint,
  type DockRect,
  type DockZoneKind,
  type DockZoneRegistration,
  hitTestDockZones,
  isTabStripZone,
  paneEdgeFromZone,
  resourcePaneTabsZone,
} from "./dockZones";

interface StartTabDragInput {
  readonly floatingBounds?: FloatingBounds;
  readonly viewRef: ViewRef;
  readonly title: string;
  readonly icon: Icon;
  readonly source: DockDragSource;
  readonly includeFiles?: boolean;
}

interface ActiveDockDrag {
  readonly fusionSource?: DockRect;
  readonly moving?: { paneId: string; bounds: FloatingBounds };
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
  readonly reducedMotion?: boolean;
  readonly anchorKey?: string | undefined;
  readonly freeformStage?: React.RefObject<HTMLElement | null> | undefined;
  readonly layout: SpaceLayout;
  readonly revision: number;
  readonly registry: ViewRegistry;
  readonly onCommit: (command: DockCommand, revision: number) => boolean;
}

export interface DockDragController {
  readonly dragState: ActiveDockDrag | null;
  readonly isDragging: boolean;
  readonly settlingGhost: SettlingDockGhost | null;
  readonly startTabDrag: (
    input: StartTabDragInput,
    event: ReactPointerEvent<HTMLElement>,
    revision?: number,
  ) => void;
  readonly registerZone: (kind: DockZoneKind, element: HTMLElement | null) => void;
}

interface DragSession extends StartTabDragInput {
  readonly tabWidth: number;
  readonly grab: DockPoint;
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

function splitPreview(
  panel: HTMLElement,
  edge: DockEdge,
  session: DragSession,
  layout: SpaceLayout,
  elements: ReadonlyMap<DockZoneKind, HTMLElement>,
): DockRect {
  // Removing a sibling's only tab gives the target its parent's space before the split.
  const source = session.source;
  const parent = panel.closest("[data-ex-split-group]");
  const sibling =
    source.container === "resources" &&
    resourcePanes(layout.resources).find((pane, index) =>
      source.paneId ? pane.id === source.paneId : index === source.paneIndex,
    );
  const expands =
    parent &&
    sibling &&
    sibling.views.length === 1 &&
    elements.get(resourcePaneTabsZone(sibling.id))?.closest("[data-ex-split-group]") === parent;
  const area = (expands ? parent : panel).getBoundingClientRect();
  const horizontal = edge === "left" || edge === "right";
  const width = horizontal ? area.width / 2 : area.width;
  const height = horizontal ? area.height : area.height / 2;
  return {
    width,
    height,
    left: area.left + (edge === "right" ? width : 0),
    top: area.top + (edge === "bottom" ? height : 0),
  };
}

// Pull only the painted surface toward the strip. Hit testing stays on the raw pointer.
function fusionSurface(
  session: DragSession,
  pointer: DockPoint,
  stage: DOMRect,
  bounds: FloatingBounds,
  target: DockHitTarget,
): DockRect {
  const floating = session.source.container === "floating";
  // The drag chip includes an icon even when the source strip has only text.
  const width = floating ? bounds.width : Math.max(100, session.tabWidth);
  const height = floating ? bounds.height : 30;
  const left = floating
    ? stage.left + bounds.x
    : Math.max(stage.left, Math.min(stage.right - width, pointer.x - session.grab.x));
  let top = floating ? stage.top + bounds.y : Math.min(stage.bottom - height, pointer.y + 12);
  if (isTabStripZone(target.kind)) {
    const track = target.previewRect;
    const gap = 18;
    const below = track.top + track.height + gap;
    const above = track.top - height - gap;
    if (below + height <= stage.bottom) top = below;
    else if (above >= stage.top) top = above;
  }
  return { left, top, width, height };
}

function measureDrag(
  session: DragSession,
  pointer: DockPoint,
  elements: ReadonlyMap<DockZoneKind, HTMLElement>,
  { layout, registry, freeformStage, reducedMotion }: UseDockDragOptions,
): ActiveDockDrag {
  const stage = freeformStage?.current?.getBoundingClientRect();
  const zones: DockZoneRegistration[] = [];
  for (const [kind, element] of elements) {
    // Direct edge splits from the main column belong to freeform workspaces.
    if (!stage && session.source.container === "activity" && paneEdgeFromZone(kind)) continue;
    if (stage && (kind === "workspace-float" || kind.startsWith("resources-pane-float:"))) continue;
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
  let target = hitTestDockZones(pointer, zones, session.target);
  if (stage && target) {
    const edge = paneEdgeFromZone(target.kind)?.edge;
    const panel = elements.get(target.kind)?.parentElement;
    if (edge && panel)
      target = { ...target, previewRect: splitPreview(panel, edge, session, layout, elements) };
  }
  const bounds =
    stage &&
    clampFloatingBounds(
      {
        ...(session.floatingBounds ?? DEFAULT_FLOATING_BOUNDS),
        x: pointer.x - stage.left - session.grab.x,
        y: pointer.y - stage.top - session.grab.y,
      },
      stage,
    );
  if (!target && stage && bounds && distanceToRect(pointer, stage) === 0) {
    const rect = {
      left: stage.left + bounds.x,
      top: stage.top + bounds.y,
      width: bounds.width,
      height: bounds.height,
    };
    target = {
      kind: "workspace-float",
      rect,
      previewRect: rect,
      floatingBounds: bounds,
      distancePx: 0,
      insertIndex: null,
    };
  }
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
  const fusionSource =
    stage && bounds && target && command && !reducedMotion && command.kind !== "float-view"
      ? fusionSurface(session, pointer, stage, bounds, target)
      : null;
  return {
    title: session.title,
    icon: session.icon,
    pointer,
    target,
    command,
    ...(fusionSource ? { fusionSource } : {}),
    ...(session.source.container === "floating" && bounds && stage
      ? {
          moving: {
            paneId: session.source.paneId,
            bounds: fusionSource ? { ...bounds, y: fusionSource.top - stage.top } : bounds,
          },
        }
      : {}),
  };
}

export function useDockDrag(options: UseDockDragOptions): DockDragController {
  const [dragState, setDragState] = useState<ActiveDockDrag | null>(null);
  const [settlingGhost, setSettlingGhost] = useState<SettlingDockGhost | null>(null);
  const zones = useRef(new Map<DockZoneKind, HTMLElement>());
  const sessionRef = useRef<DragSession | null>(null);
  const latest = useRef(options);
  const settleSequence = useRef(0);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- supplies the committed frame and cancels gestures when their source revision changes
  useLayoutEffect(() => {
    latest.current = options;
    const session = sessionRef.current;
    if (
      session &&
      (session.revision !== options.revision ||
        (session.source.container === "activity" &&
          session.source.anchor &&
          session.viewRef.identityKey !== options.anchorKey))
    ) {
      sessionRef.current = null;
      setDragState(null);
    }
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- expires only the visual drop feedback; command acceptance happens before it mounts
  useEffect(() => {
    if (!settlingGhost) return;
    const timer = setTimeout(() => setSettlingGhost(null), 220);
    return () => clearTimeout(timer);
  }, [settlingGhost]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- owns the pointer gesture outside the originating tab, including after the pointer leaves its strip
  useEffect(() => {
    let suppressClick = false;

    const clearSession = () => {
      if (!sessionRef.current) return;
      sessionRef.current = null;
      setDragState(null);
    };

    const refresh = (session: DragSession, pointer: DockPoint) => {
      const measured = measureDrag(session, pointer, zones.current, latest.current);
      session.target = measured.target;
      // Geometry changes can move the floating/fusion surface without changing the hit target.
      setDragState(measured);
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

      const current = latest.current;
      const { target, command } = measureDrag(
        session,
        { x: event.clientX, y: event.clientY },
        zones.current,
        current,
      );
      if (!target || !command || !current.onCommit(command, session.revision)) return;
      if (session.floatingBounds && command.kind === "float-view") return;
      setSettlingGhost({
        id: ++settleSequence.current,
        rect: target.previewRect,
      });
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
    };
  }, []);

  return {
    dragState,
    isDragging: dragState !== null,
    settlingGhost,
    startTabDrag: (input, event, revision) => {
      if (event.button !== 0 || !event.isPrimary || sessionRef.current) return;
      const rect = event.currentTarget.getBoundingClientRect();
      sessionRef.current = {
        ...input,
        tabWidth: rect.width,
        grab: { x: event.clientX - rect.left, y: event.clientY - rect.top },
        pointerId: event.pointerId,
        revision: revision ?? options.revision,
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
