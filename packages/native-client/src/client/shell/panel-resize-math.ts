export const RIGHT_PANEL_DEFAULT = 440
export const RIGHT_PANEL_MIN = 320
export const CENTER_MIN_READABLE_PX = 440
export const RAIL_EXPANDED_WIDTH_PX = 264
export const RAIL_COLLAPSED_WIDTH_PX = 64
export const RIGHT_PANEL_MAX_OVERSHOOT = 28
export const RIGHT_PANEL_DETENTS: readonly number[] = [360, 440, 560]
export const DETENT_PULL = 0.55
export const DETENT_RADIUS_PX = 14

export type ResizeBoundary = 'min' | 'max' | null

export type ElasticResizeState = {
  readonly clampedWidth: number
  readonly overshootPx: number
  readonly boundary: ResizeBoundary
  readonly activeDetent: number | null
}

export type DetentPullResult = {
  readonly pulledWidth: number
  readonly activeDetent: number | null
}

export function getRightPanelMaxWidth(viewportWidth: number, railCollapsed = false): number {
  const railW = railCollapsed ? RAIL_COLLAPSED_WIDTH_PX : RAIL_EXPANDED_WIDTH_PX
  return Math.max(
    RIGHT_PANEL_MIN,
    Math.min(
      Math.floor(viewportWidth * 0.58),
      viewportWidth - railW - CENTER_MIN_READABLE_PX,
    ),
  )
}

export function clampRightPanelWidth(
  rawWidth: number,
  viewportWidth: number,
  railCollapsed = false,
): number {
  const maxWidth = getRightPanelMaxWidth(viewportWidth, railCollapsed)
  return Math.max(RIGHT_PANEL_MIN, Math.min(maxWidth, Math.round(rawWidth)))
}

export function getDefaultRightPanelWidth(viewportWidth: number, railCollapsed = false): number {
  return clampRightPanelWidth(RIGHT_PANEL_DEFAULT, viewportWidth, railCollapsed)
}

/**
 * Signed exponential rubber-band damping adapted from detent-dial physics:
 * damp(d, max) = max * (1 - exp(-|d| / max)) * sign(d).
 * Smoothly flattens pointer travel past min/max bounds instead of hitting a wall.
 */
export function damp(distance: number, maxOvershoot = RIGHT_PANEL_MAX_OVERSHOOT): number {
  if (distance === 0 || maxOvershoot <= 0) return 0
  return maxOvershoot * (1 - Math.exp(-Math.abs(distance) / maxOvershoot)) * Math.sign(distance)
}

export function dampOvershoot(distance: number, max = RIGHT_PANEL_MAX_OVERSHOOT): number {
  if (distance <= 0 || max <= 0) return 0
  return damp(distance, max)
}

export function findNearestDetent(
  width: number,
  maxWidth: number,
  detents: readonly number[] = RIGHT_PANEL_DETENTS,
  radiusPx = DETENT_RADIUS_PX,
): number | null {
  let nearest: number | null = null
  let bestDelta = Infinity
  for (const notch of detents) {
    if (notch < RIGHT_PANEL_MIN || notch > maxWidth) continue
    const delta = Math.abs(width - notch)
    if (delta <= radiusPx && delta < bestDelta) {
      bestDelta = delta
      nearest = notch
    }
  }
  return nearest
}

export function applyDetentPull(
  width: number,
  maxWidth: number,
  detents: readonly number[] = RIGHT_PANEL_DETENTS,
): DetentPullResult {
  const nearest = findNearestDetent(width, maxWidth, detents)
  if (nearest === null) {
    return { pulledWidth: Math.round(width), activeDetent: null }
  }
  const pulled = nearest + (width - nearest) * (1 - DETENT_PULL)
  return {
    pulledWidth: Math.max(RIGHT_PANEL_MIN, Math.min(maxWidth, Math.round(pulled))),
    activeDetent: nearest,
  }
}

export function snapToDetent(
  rawWidth: number,
  maxWidth: number,
  detents: readonly number[] = RIGHT_PANEL_DETENTS,
): number {
  const clamped = Math.max(RIGHT_PANEL_MIN, Math.min(maxWidth, rawWidth))
  const nearest = findNearestDetent(clamped, maxWidth, detents)
  return nearest ?? Math.round(clamped)
}

export function computeElasticResize(
  rawWidth: number,
  viewportWidth: number,
  maxOvershoot = RIGHT_PANEL_MAX_OVERSHOOT,
  railCollapsed = false,
): ElasticResizeState {
  const maxWidth = getRightPanelMaxWidth(viewportWidth, railCollapsed)
  if (rawWidth < RIGHT_PANEL_MIN) {
    return {
      clampedWidth: RIGHT_PANEL_MIN,
      overshootPx: Math.round(damp(RIGHT_PANEL_MIN - rawWidth, maxOvershoot) * 10) / 10,
      boundary: 'min',
      activeDetent: null,
    }
  }
  if (rawWidth > maxWidth) {
    return {
      clampedWidth: maxWidth,
      overshootPx: Math.round(damp(maxWidth - rawWidth, maxOvershoot) * 10) / 10,
      boundary: 'max',
      activeDetent: null,
    }
  }
  const { pulledWidth, activeDetent } = applyDetentPull(rawWidth, maxWidth)
  return {
    clampedWidth: pulledWidth,
    overshootPx: 0,
    boundary: null,
    activeDetent,
  }
}
