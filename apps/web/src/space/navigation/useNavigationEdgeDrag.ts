import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

import type { DockRect } from "../dock/dockZones";
import type { DockEdge } from "../spaceLayout";

const DRAG_THRESHOLD_PX = 10;
const RAIL_EXPANDED_WIDTH = 248;
const RAIL_COLLAPSED_WIDTH = 54;
const TOP_ISLAND_HEIGHT = 30;
const TOP_ISLAND_MAX_WIDTH = 260;
const BOTTOM_DOCK_HEIGHT = 52;
const BOTTOM_DOCK_MAX_WIDTH = 440;
const EDGE_INSET = 8;

export interface NavigationEdgeDragState {
  readonly active: boolean;
  readonly targetEdge: DockEdge | null;
  readonly ghostRect: DockRect | null;
  readonly startDrag: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly wasRecentlyDragging: () => boolean;
}

type WorkspaceRectLike = Pick<DOMRect, "left" | "top" | "right" | "bottom" | "width" | "height">;

export function resolveNavigationDropEdge(
  clientX: number,
  clientY: number,
  workspaceRect: WorkspaceRectLike,
  currentEdge: DockEdge,
): DockEdge {
  if (workspaceRect.width <= 0 || workspaceRect.height <= 0) return currentEdge;
  const nx = Math.max(0, Math.min(1, (clientX - workspaceRect.left) / workspaceRect.width));
  const ny = Math.max(0, Math.min(1, (clientY - workspaceRect.top) / workspaceRect.height));

  // Neutral center keeps the current edge until the pointer steers toward a workspace edge.
  if (nx > 0.28 && nx < 0.72 && ny > 0.26 && ny < 0.74) return currentEdge;

  if (ny <= 0.24 && ny <= nx && ny <= 1 - nx) return "top";
  if (1 - ny <= 0.24 && 1 - ny <= nx && 1 - ny <= 1 - nx) return "bottom";
  return nx < 0.5 ? "left" : "right";
}

export function computeNavigationGhostRect(
  edge: DockEdge,
  workspaceRect: WorkspaceRectLike,
  expanded: boolean,
): DockRect {
  const railWidth = Math.min(
    expanded ? RAIL_EXPANDED_WIDTH : RAIL_COLLAPSED_WIDTH,
    Math.max(54, workspaceRect.width - 64),
  );
  if (edge === "left") {
    return {
      left: workspaceRect.left + EDGE_INSET,
      top: workspaceRect.top + EDGE_INSET,
      width: railWidth,
      height: Math.max(120, workspaceRect.height - EDGE_INSET * 2),
    };
  }
  if (edge === "right") {
    return {
      left: workspaceRect.right - railWidth - EDGE_INSET,
      top: workspaceRect.top + EDGE_INSET,
      width: railWidth,
      height: Math.max(120, workspaceRect.height - EDGE_INSET * 2),
    };
  }
  if (edge === "top") {
    const topWidth = Math.max(180, Math.min(TOP_ISLAND_MAX_WIDTH, workspaceRect.width - 120));
    return {
      left: workspaceRect.left + (workspaceRect.width - topWidth) / 2,
      top: Math.max(4, workspaceRect.top - 34),
      width: topWidth,
      height: TOP_ISLAND_HEIGHT,
    };
  }
  const dockWidth = Math.max(240, Math.min(BOTTOM_DOCK_MAX_WIDTH, workspaceRect.width - 48));
  return {
    left: workspaceRect.left + (workspaceRect.width - dockWidth) / 2,
    top: workspaceRect.bottom - BOTTOM_DOCK_HEIGHT - 8,
    width: dockWidth,
    height: BOTTOM_DOCK_HEIGHT,
  };
}

interface ActiveDragSession {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  active: boolean;
  targetEdge: DockEdge;
  workspaceRect: DOMRect | null;
}

interface DragPreview {
  readonly targetEdge: DockEdge;
  readonly ghostRect: DockRect;
}

export function useNavigationEdgeDrag({
  workspaceRef,
  currentEdge,
  expanded,
  disabled = false,
  onCommitEdge,
}: {
  readonly workspaceRef: RefObject<HTMLDivElement | null>;
  readonly currentEdge: DockEdge;
  readonly expanded: boolean;
  readonly disabled?: boolean;
  readonly onCommitEdge: (edge: DockEdge) => void;
}): NavigationEdgeDragState {
  const [tracking, setTracking] = useState(false);
  const [preview, setPreview] = useState<DragPreview | null>(null);
  const sessionRef = useRef<ActiveDragSession | null>(null);
  const lastDragEndRef = useRef(0);
  const latestRef = useRef({ onCommitEdge, expanded, workspaceRef });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps latest edge drag props for active window pointer listeners
  useEffect(() => {
    latestRef.current = { onCommitEdge, expanded, workspaceRef };
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- tracks pointer movement across the window during edge-dock drags
  useEffect(() => {
    if (!tracking) return;
    const finish = (didDrag: boolean) => {
      if (didDrag) lastDragEndRef.current = performance.now();
      sessionRef.current = null;
      setPreview(null);
      setTracking(false);
    };
    const onMove = (event: PointerEvent) => {
      const session = sessionRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      const dx = event.clientX - session.startX;
      const dy = event.clientY - session.startY;
      if (!session.active && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      if (session.workspaceRect === null) {
        session.workspaceRect =
          latestRef.current.workspaceRef.current?.getBoundingClientRect() ?? null;
      }
      const rect = session.workspaceRect;
      if (!rect) return;
      const wasActive = session.active;
      session.active = true;
      const targetEdge = resolveNavigationDropEdge(event.clientX, event.clientY, rect, currentEdge);
      if (wasActive && session.targetEdge === targetEdge) return;
      session.targetEdge = targetEdge;
      const ghostRect = computeNavigationGhostRect(targetEdge, rect, latestRef.current.expanded);
      setPreview((prev) =>
        prev &&
        prev.targetEdge === targetEdge &&
        prev.ghostRect.left === ghostRect.left &&
        prev.ghostRect.top === ghostRect.top &&
        prev.ghostRect.width === ghostRect.width &&
        prev.ghostRect.height === ghostRect.height
          ? prev
          : { targetEdge, ghostRect },
      );
    };
    const onResize = () => {
      if (sessionRef.current) sessionRef.current.workspaceRect = null;
    };
    const onEnd = (event: PointerEvent) => {
      const session = sessionRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      const didDrag = session.active;
      if (didDrag && session.targetEdge !== currentEdge) {
        latestRef.current.onCommitEdge(session.targetEdge);
      }
      finish(didDrag);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      finish(Boolean(sessionRef.current?.active));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
  }, [currentEdge, tracking]);

  return {
    active: preview !== null,
    targetEdge: preview?.targetEdge ?? null,
    ghostRect: preview?.ghostRect ?? null,
    wasRecentlyDragging: () => performance.now() - lastDragEndRef.current < 260,
    startDrag: (event) => {
      if (disabled || event.button !== 0) return;
      sessionRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        active: false,
        targetEdge: currentEdge,
        workspaceRect: null,
      };
      setTracking(true);
    },
  };
}
