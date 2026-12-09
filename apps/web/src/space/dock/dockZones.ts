export const DOCK_ENTER_THRESHOLD_PX = 28;
export const DOCK_RELEASE_THRESHOLD_PX = 44;
export const DOCK_DRAG_ACTIVATION_PX = 4;

export type DockEdge = "top" | "right" | "bottom" | "left";

export type DockZoneKind =
  | "activity-tabs"
  | "resources-pane-0-tabs"
  | "resources-pane-1-tabs"
  | "resources-split-end"
  | "resources-split-bottom"
  | "resources-drop"
  | "activity-drop"
  | "workspace-float"
  | `resources-pane-tabs:${string}`
  | `resources-pane-edge:${string}:${DockEdge}`
  | `resources-pane-float:${string}`
  | `floating-tabs:${string}`;

export function resourcePaneTabsZone(paneId: string): DockZoneKind {
  return `resources-pane-tabs:${paneId}`;
}

export function resourcePaneEdgeZone(paneId: string, edge: DockEdge): DockZoneKind {
  return `resources-pane-edge:${paneId}:${edge}`;
}

export function resourcePaneFloatZone(paneId: string): DockZoneKind {
  return `resources-pane-float:${paneId}`;
}

export function paneIdFromTabsZone(kind: string): string | null {
  const prefix = "resources-pane-tabs:";
  return kind.startsWith(prefix) && kind.length > prefix.length ? kind.slice(prefix.length) : null;
}

export function paneEdgeFromZone(
  kind: string,
): { readonly paneId: string; readonly edge: DockEdge } | null {
  const prefix = "resources-pane-edge:";
  if (!kind.startsWith(prefix)) return null;
  const rest = kind.slice(prefix.length);
  const index = rest.lastIndexOf(":");
  if (index <= 0) return null;
  const edge = rest.slice(index + 1);
  if (edge !== "top" && edge !== "right" && edge !== "bottom" && edge !== "left") return null;
  return { paneId: rest.slice(0, index), edge };
}

export interface DockRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface DockPoint {
  readonly x: number;
  readonly y: number;
}

export interface DockZoneRegistration {
  readonly kind: DockZoneKind;
  readonly rect: DockRect;
  readonly previewRect?: DockRect;
  readonly tabRects?: readonly DockRect[];
  readonly tabKeys?: readonly string[];
  readonly direction?: "ltr" | "rtl";
}

export interface DockHitTarget {
  readonly kind: DockZoneKind;
  readonly rect: DockRect;
  readonly previewRect: DockRect;
  readonly insertIndex: number | null;
  readonly insertBeforeKey?: string | undefined;
  readonly distancePx: number;
}

interface DockHitTestOptions {
  readonly enterThresholdPx?: number;
  readonly releaseThresholdPx?: number;
}

export function isTabStripZone(kind: DockZoneKind): boolean {
  return (
    kind === "activity-tabs" ||
    kind === "resources-pane-0-tabs" ||
    kind === "resources-pane-1-tabs" ||
    kind.startsWith("resources-pane-tabs:") ||
    kind.startsWith("floating-tabs:")
  );
}

function zonePriority(kind: DockZoneKind): number {
  if (isTabStripZone(kind)) return 3;
  if (
    kind === "resources-split-end" ||
    kind === "resources-split-bottom" ||
    kind === "resources-drop" ||
    kind.startsWith("resources-pane-edge:")
  ) {
    return 2;
  }
  if (kind === "activity-drop" || kind.startsWith("resources-pane-float:")) return 1;
  return 0;
}

export function distanceToRect(point: DockPoint, rect: DockRect): number {
  const right = rect.left + rect.width;
  const bottom = rect.top + rect.height;
  const dx = Math.max(rect.left - point.x, 0, point.x - right);
  const dy = Math.max(rect.top - point.y, 0, point.y - bottom);
  return Math.hypot(dx, dy);
}

export function computeTabInsertIndex(
  pointerX: number,
  tabRects: readonly DockRect[],
  direction: "ltr" | "rtl" = "ltr",
): number {
  for (let index = 0; index < tabRects.length; index += 1) {
    const tab = tabRects[index]!;
    const midpoint = tab.left + tab.width / 2;
    if (direction === "rtl" ? pointerX > midpoint : pointerX < midpoint) {
      return index;
    }
  }
  return tabRects.length;
}

function buildHitTarget(
  zone: DockZoneRegistration,
  point: DockPoint,
  distancePx: number,
): DockHitTarget {
  const insertIndex = isTabStripZone(zone.kind)
    ? computeTabInsertIndex(point.x, zone.tabRects ?? [], zone.direction)
    : null;
  return {
    kind: zone.kind,
    rect: zone.rect,
    previewRect: zone.previewRect ?? zone.rect,
    insertIndex,
    ...(zone.tabKeys ? { insertBeforeKey: zone.tabKeys[insertIndex ?? zone.tabKeys.length] } : {}),
    distancePx,
  };
}

function compareCandidates(
  a: { readonly zone: DockZoneRegistration; readonly distance: number },
  b: { readonly zone: DockZoneRegistration; readonly distance: number },
): number {
  const aInside = a.distance === 0;
  const bInside = b.distance === 0;
  if (aInside !== bInside) return aInside ? -1 : 1;

  if (aInside && bInside) {
    const priorityDiff = zonePriority(b.zone.kind) - zonePriority(a.zone.kind);
    if (priorityDiff !== 0) return priorityDiff;
    const areaA = a.zone.rect.width * a.zone.rect.height;
    const areaB = b.zone.rect.width * b.zone.rect.height;
    return areaA - areaB;
  }

  const distDiff = a.distance - b.distance;
  if (Math.abs(distDiff) > 0.5) return distDiff;
  return zonePriority(b.zone.kind) - zonePriority(a.zone.kind);
}

/**
 * Hit-tests a pointer coordinate against registered dock zones using magnetic
 * hysteresis so border jitter never causes landing targets to flicker.
 */
export function hitTestDockZones(
  point: DockPoint,
  zones: readonly DockZoneRegistration[],
  previousTarget: DockHitTarget | null,
  options?: DockHitTestOptions,
): DockHitTarget | null {
  const enterThreshold = options?.enterThresholdPx ?? DOCK_ENTER_THRESHOLD_PX;
  const releaseThreshold = options?.releaseThresholdPx ?? DOCK_RELEASE_THRESHOLD_PX;

  const measured = zones
    .filter((zone) => zone.rect.width > 0 && zone.rect.height > 0)
    .map((zone) => ({ zone, distance: distanceToRect(point, zone.rect) }));

  if (measured.length === 0) return null;

  if (previousTarget) {
    const previousEntry = measured.find((entry) => entry.zone.kind === previousTarget.kind);
    if (previousEntry && previousEntry.distance <= releaseThreshold) {
      const directOther = measured
        .filter((entry) => entry.zone.kind !== previousTarget.kind && entry.distance === 0)
        .sort(compareCandidates)[0];
      if (directOther) {
        const takesPrecedence =
          previousEntry.distance > 0 ||
          zonePriority(directOther.zone.kind) > zonePriority(previousTarget.kind);
        if (takesPrecedence) {
          return buildHitTarget(directOther.zone, point, directOther.distance);
        }
      }
      return buildHitTarget(previousEntry.zone, point, previousEntry.distance);
    }
  }

  const candidates = measured
    .filter((entry) => entry.distance <= enterThreshold)
    .sort(compareCandidates);
  const best = candidates[0];
  if (!best) return null;
  return buildHitTarget(best.zone, point, best.distance);
}

export function isSameDockHitTarget(a: DockHitTarget | null, b: DockHitTarget | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.kind === b.kind &&
    a.insertIndex === b.insertIndex &&
    a.insertBeforeKey === b.insertBeforeKey &&
    a.previewRect.left === b.previewRect.left &&
    a.previewRect.top === b.previewRect.top &&
    a.previewRect.width === b.previewRect.width &&
    a.previewRect.height === b.previewRect.height
  );
}
