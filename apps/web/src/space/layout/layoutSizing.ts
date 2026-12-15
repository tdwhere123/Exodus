export const DEFAULT_RESOURCES_SPLIT_RATIO = 0.5;
const MIN_RESOURCES_SPLIT_RATIO = 0.25;
const MAX_RESOURCES_SPLIT_RATIO = 0.75;
export const CENTER_ACTIVITY_MIN_WIDTH_PX = 420;
export const RESOURCES_MIN_WIDTH_PX = 280;
export const RESOURCES_DEFAULT_WIDTH_PX = 360;
export const PANEL_SEPARATOR_WIDTH_PX = 1;
export const PANEL_GAP_PX = 4;
export const MIN_DOCKED_WORKSPACE_WIDTH_PX =
  CENTER_ACTIVITY_MIN_WIDTH_PX + RESOURCES_MIN_WIDTH_PX + PANEL_SEPARATOR_WIDTH_PX;

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_RESOURCES_SPLIT_RATIO;
  return Math.min(MAX_RESOURCES_SPLIT_RATIO, Math.max(MIN_RESOURCES_SPLIT_RATIO, ratio));
}

export function clampResourcesWidth(
  preferredWidthPx: number,
  availableWorkspaceWidthPx: number,
): number {
  const safePreferred = Number.isFinite(preferredWidthPx)
    ? Math.round(preferredWidthPx)
    : RESOURCES_DEFAULT_WIDTH_PX;
  if (!Number.isFinite(availableWorkspaceWidthPx) || availableWorkspaceWidthPx <= 0) {
    return Math.max(RESOURCES_MIN_WIDTH_PX, safePreferred);
  }
  const maxWidth = Math.max(
    RESOURCES_MIN_WIDTH_PX,
    availableWorkspaceWidthPx - CENTER_ACTIVITY_MIN_WIDTH_PX - PANEL_SEPARATOR_WIDTH_PX,
  );
  return Math.min(Math.max(safePreferred, RESOURCES_MIN_WIDTH_PX), maxWidth);
}

export function shouldUseSheetPresentation(
  availableWorkspaceWidthPx: number,
  resourcesOpen: boolean,
  minimum = RESOURCES_MIN_WIDTH_PX,
): boolean {
  if (!resourcesOpen) return false;
  if (!Number.isFinite(availableWorkspaceWidthPx) || availableWorkspaceWidthPx <= 0) return false;
  return (
    availableWorkspaceWidthPx < CENTER_ACTIVITY_MIN_WIDTH_PX + minimum + PANEL_SEPARATOR_WIDTH_PX
  );
}
