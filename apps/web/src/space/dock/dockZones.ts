export const DOCK_ENTER_THRESHOLD_PX = 28;
export const DOCK_RELEASE_THRESHOLD_PX = 44;
export const DOCK_DRAG_ACTIVATION_PX = 4;

export type DockZoneKind =
  | "activity-tabs"
  | "resources-pane-0-tabs"
  | "resources-pane-1-tabs"
  | "resources-split-end"
  | "resources-split-bottom"
  | "resources-drop"
  | "activity-drop";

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

const ZONE_PRIORITY: Readonly<Record<DockZoneKind, number>> = {
  "activity-tabs": 3,
  "resources-pane-0-tabs": 3,
  "resources-pane-1-tabs": 3,
  "resources-split-end": 2,
  "resources-split-bottom": 2,
  "resources-drop": 2,
  "activity-drop": 1,
};

export function isTabStripZone(kind: DockZoneKind): boolean {
  return (
    kind === "activity-tabs" || kind === "resources-pane-0-tabs" || kind === "resources-pane-1-tabs"
  );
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
    const priorityDiff = ZONE_PRIORITY[b.zone.kind] - ZONE_PRIORITY[a.zone.kind];
    if (priorityDiff !== 0) return priorityDiff;
    const areaA = a.zone.rect.width * a.zone.rect.height;
    const areaB = b.zone.rect.width * b.zone.rect.height;
    return areaA - areaB;
  }

  const distDiff = a.distance - b.distance;
  if (Math.abs(distDiff) > 0.5) return distDiff;
  return ZONE_PRIORITY[b.zone.kind] - ZONE_PRIORITY[a.zone.kind];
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
          ZONE_PRIORITY[directOther.zone.kind] > ZONE_PRIORITY[previousTarget.kind];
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
