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

export interface DragFrameUpdate {
  readonly pointer: DockPoint;
  readonly ghostRect: DockRect | null;
  readonly fusionSource?: DockRect | undefined;
  readonly moving?: { readonly paneId: string; readonly bounds: FloatingBounds } | undefined;
}

export interface DockDragController {
  readonly dragState: ActiveDockDrag | null;
  readonly isDragging: boolean;
  readonly settlingGhost: SettlingDockGhost | null;
  readonly subscribeDragFrame: (listener: (frame: DragFrameUpdate) => void) => () => void;
  readonly startTabDrag: (
    input: StartTabDragInput,
    event: ReactPointerEvent<HTMLElement>,
    revision?: number,
  ) => void;
  readonly registerZone: (kind: DockZoneKind, element: HTMLElement | null) => void;
}

interface ZoneGeometryCache {
  readonly stage: DOMRect | undefined;
  readonly zones: readonly DockZoneRegistration[];
  readonly splitPreviews: Map<DockZoneKind, DockRect>;
  readonly kinds: ReadonlySet<DockZoneKind>;
}

interface DragSession extends StartTabDragInput {
  readonly tabWidth: number;
  readonly grab: DockPoint;
  readonly pointerId: number;
  readonly revision: number;
  readonly origin: DockPoint;
  pointer: DockPoint | null;
  target: DockHitTarget | null;
  geometryCache: ZoneGeometryCache | null;
}

function sameRect(a: DockRect | undefined | null, b: DockRect | undefined | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

function isSameDragStructure(prev: ActiveDockDrag | null, next: ActiveDockDrag): boolean {
  if (!prev) return false;
  if (prev.title !== next.title || prev.icon !== next.icon) return false;
  if (prev.target?.kind !== next.target?.kind) return false;
  if (prev.target?.insertIndex !== next.target?.insertIndex) return false;
  if (prev.command?.kind !== next.command?.kind) return false;
  if (Boolean(prev.fusionSource) !== Boolean(next.fusionSource)) return false;
  if (prev.moving?.paneId !== next.moving?.paneId) return false;
  // Floating preview tracks the cursor imperatively in DockGhost; only size or zone changes need a React commit.
  if (prev.target?.kind === "workspace-float" && next.target?.kind === "workspace-float") {
    return (
      prev.target.previewRect.width === next.target.previewRect.width &&
      prev.target.previewRect.height === next.target.previewRect.height
    );
  }
  if (!sameRect(prev.target?.previewRect, next.target?.previewRect)) return false;
  return true;
}

function captureZoneGeometry(
  session: DragSession,
  elements: ReadonlyMap<DockZoneKind, HTMLElement>,
  { layout, registry, freeformStage }: UseDockDragOptions,
): ZoneGeometryCache {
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
  const kinds = new Set<DockZoneKind>(elements.keys());
  return { stage, zones, splitPreviews: new Map(), kinds };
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
  options: UseDockDragOptions,
): ActiveDockDrag {
  const { layout, registry, reducedMotion } = options;
  const cached = (session.geometryCache ??= captureZoneGeometry(session, elements, options));
  const { stage, zones, splitPreviews } = cached;
  let target = hitTestDockZones(pointer, zones, session.target);
  if (stage && target) {
    const edge = paneEdgeFromZone(target.kind)?.edge;
    const panel = elements.get(target.kind)?.parentElement;
    if (edge && panel) {
      let previewRect = splitPreviews.get(target.kind);
      if (!previewRect) {
        previewRect = splitPreview(panel, edge, session, layout, elements);
        splitPreviews.set(target.kind, previewRect);
      }
      target = { ...target, previewRect };
    }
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
  const frameListenersRef = useRef(new Set<(frame: DragFrameUpdate) => void>());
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
    let moveFrame: number | undefined;
    let pendingPoint: DockPoint | null = null;

    const cancelFrame = () => {
      if (moveFrame !== undefined) {
        cancelAnimationFrame(moveFrame);
        moveFrame = undefined;
      }
      pendingPoint = null;
    };

    const clearSession = () => {
      cancelFrame();
      if (!sessionRef.current) return;
      sessionRef.current = null;
      setDragState(null);
    };

    const refresh = (session: DragSession, pointer: DockPoint, forceState = false) => {
      const measured = measureDrag(session, pointer, zones.current, latest.current);
      session.target = measured.target;
      const frameUpdate: DragFrameUpdate = {
        pointer,
        ghostRect:
          measured.moving && measured.command?.kind === "float-view"
            ? null
            : measured.command && measured.target
              ? measured.target.previewRect
              : null,
        fusionSource: measured.fusionSource,
        moving: measured.moving,
      };
      for (const listener of frameListenersRef.current) listener(frameUpdate);
      // Only re-render the workspace tree when the drop zone/command/fusion mode changes,
      // or when external layout geometry (scroll/resize) forces a fresh snapshot.
      setDragState((prev) =>
        !forceState && isSameDragStructure(prev, measured) ? prev : measured,
      );
    };

    const flushPendingMove = () => {
      moveFrame = undefined;
      const session = sessionRef.current;
      const point = pendingPoint;
      pendingPoint = null;
      if (!session || !point) return;
      session.pointer = point;
      refresh(session, point);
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
        session.pointer = point;
        refresh(session, point, true);
        return;
      }
      pendingPoint = point;
      if (moveFrame === undefined) moveFrame = requestAnimationFrame(flushPendingMove);
    };

    const pointerUp = (event: PointerEvent) => {
      const session = sessionRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      const wasActive = session.pointer !== null;
      clearSession();
      if (!wasActive) return;

      const current = latest.current;
      session.geometryCache = null;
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
      if (!session) return;
      session.geometryCache = null;
      if (session.pointer) refresh(session, session.pointer, true);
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
      cancelFrame();
      listeners.abort();
    };
  }, []);

  const [{ subscribeDragFrame, registerZone }] = useState(() => ({
    subscribeDragFrame: (listener: (frame: DragFrameUpdate) => void) => {
      frameListenersRef.current.add(listener);
      return () => {
        frameListenersRef.current.delete(listener);
      };
    },
    registerZone: (kind: DockZoneKind, element: HTMLElement | null) => {
      const previous = zones.current.get(kind) ?? null;
      if (previous === element) return;
      if (element) zones.current.set(kind, element);
      else zones.current.delete(kind);
      const cache = sessionRef.current?.geometryCache;
      // Only invalidate when a newly mounted zone kind appears (e.g. showDockZones turning on),
      // never on React's ref detach/re-attach cycle for already-measured zones.
      if (cache && element && !cache.kinds.has(kind)) {
        sessionRef.current!.geometryCache = null;
      }
    },
  }));

  return {
    dragState,
    isDragging: dragState !== null,
    settlingGhost,
    subscribeDragFrame,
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
        geometryCache: null,
      };
    },
    registerZone,
  };
}
