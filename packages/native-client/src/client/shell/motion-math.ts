export const SCROLL_RULER_MIN_ITEMS = 4
export const SCROLL_RULER_SIGMA_PX = 36

/**
 * Gaussian wave magnification kernel for the right-edge scroll ruler:
 * `scale(dy) = baseScale + (maxScale - baseScale) * exp(-(dy^2) / (2 * sigma^2))`
 */
export function computeGaussianWaveScale(
  distancePx: number,
  sigmaPx = SCROLL_RULER_SIGMA_PX,
  baseScale = 1,
  maxScale = 2.6,
): number {
  if (!Number.isFinite(distancePx) || sigmaPx <= 0) return baseScale
  const weight = Math.exp(-(distancePx * distancePx) / (2 * sigmaPx * sigmaPx))
  return baseScale + (maxScale - baseScale) * weight
}

/**
 * Distributes turn offsets proportionally in [0, 1], with uniform fallback
 * when scrollHeight is degenerate before layout settles.
 */
export function computeProportionalRatios(
  offsetsPx: readonly number[],
  totalScrollHeight: number,
): readonly number[] {
  const count = offsetsPx.length
  if (count === 0) return []
  if (count === 1) return [0.5]
  if (totalScrollHeight <= 1) {
    return offsetsPx.map((_, idx) => idx / (count - 1))
  }
  const minOffset = offsetsPx[0] ?? 0
  const maxOffset = Math.max(offsetsPx[count - 1] ?? 0, minOffset)
  const span = Math.max(maxOffset - minOffset, 1)
  return offsetsPx.map((offset, idx) => {
    const raw = (offset - minOffset) / span
    const clamped = Math.min(Math.max(raw, 0), 1)
    const uniform = idx / (count - 1)
    return clamped * 0.88 + uniform * 0.12
  })
}

export function findNearestTickIndex(tickYs: readonly number[], pointerY: number): number {
  if (tickYs.length === 0) return -1
  let bestIdx = 0
  let bestDist = Math.abs(tickYs[0]! - pointerY)
  for (let i = 1; i < tickYs.length; i += 1) {
    const dist = Math.abs(tickYs[i]! - pointerY)
    if (dist < bestDist) {
      bestDist = dist
      bestIdx = i
    }
  }
  return bestIdx
}

export function parseTurnPreview(label: string): { readonly speaker: string; readonly snippet: string } {
  const parts = label.split(' · ').map(part => part.trim()).filter(Boolean)
  if (parts.length >= 3) {
    return { speaker: parts[1]!, snippet: parts.slice(2).join(' · ') }
  }
  if (parts.length === 2) {
    return { speaker: parts[0]!, snippet: parts[1]! }
  }
  return { speaker: parts[0] ?? '消息', snippet: '' }
}

export type PresencePhase = 'entering' | 'entered' | 'exiting'

export interface PresenceState {
  readonly mounted: boolean
  readonly phase: PresencePhase
}

export interface PresenceStepResult {
  readonly next: PresenceState
  readonly scheduleEnterFrame: boolean
  readonly scheduleExitMs: number | null
}

/**
 * Pure state machine for two-way enter/exit choreography.
 * Under prefers-reduced-motion (or zero duration), transitions settle immediately.
 */
export function resolvePresenceStep(
  current: PresenceState,
  open: boolean,
  durationMs: number,
  reducedMotion: boolean,
): PresenceStepResult {
  if (open) {
    if (reducedMotion) {
      return {
        next: { mounted: true, phase: 'entered' },
        scheduleEnterFrame: false,
        scheduleExitMs: null,
      }
    }
    if (!current.mounted) {
      return {
        next: { mounted: true, phase: 'entering' },
        scheduleEnterFrame: true,
        scheduleExitMs: null,
      }
    }
    return {
      next: { mounted: true, phase: 'entered' },
      scheduleEnterFrame: false,
      scheduleExitMs: null,
    }
  }

  if (!current.mounted) {
    return {
      next: { mounted: false, phase: 'exiting' },
      scheduleEnterFrame: false,
      scheduleExitMs: null,
    }
  }

  if (reducedMotion || durationMs <= 0) {
    return {
      next: { mounted: false, phase: 'exiting' },
      scheduleEnterFrame: false,
      scheduleExitMs: null,
    }
  }

  return {
    next: { mounted: true, phase: 'exiting' },
    scheduleEnterFrame: false,
    scheduleExitMs: durationMs,
  }
}

export interface RectBox {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export interface FlightDelta {
  readonly dx: number
  readonly dy: number
  readonly sx: number
  readonly sy: number
  readonly shouldAnimate: boolean
}

export interface FlightAnimationSpec {
  readonly keyframes: readonly Record<string, string | number>[]
  readonly durationMs: number
  readonly easing: string
}

export const SHARED_FLIGHT_DURATION_MS = 380
export const SHARED_FLIGHT_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

export function computeFlightDelta(from: RectBox, to: RectBox): FlightDelta {
  if (from.width <= 0 || from.height <= 0 || to.width <= 0 || to.height <= 0) {
    return { dx: 0, dy: 0, sx: 1, sy: 1, shouldAnimate: false }
  }
  const fromCx = from.left + from.width / 2
  const fromCy = from.top + from.height / 2
  const toCx = to.left + to.width / 2
  const toCy = to.top + to.height / 2
  const dx = fromCx - toCx
  const dy = fromCy - toCy
  const sx = from.width / to.width
  const sy = from.height / to.height
  const moved = Math.hypot(dx, dy) > 1.5
  const scaled = Math.abs(sx - 1) > 0.04 || Math.abs(sy - 1) > 0.04
  return { dx, dy, sx, sy, shouldAnimate: moved || scaled }
}

export function buildFlightAnimationSpec(
  delta: FlightDelta,
  options: { readonly durationMs?: number; readonly reducedMotion: boolean },
): FlightAnimationSpec | null {
  if (!delta.shouldAnimate) return null
  if (options.reducedMotion) {
    return {
      keyframes: [{ opacity: 0.35 }, { opacity: 1 }],
      durationMs: 120,
      easing: 'ease-out',
    }
  }
  return {
    keyframes: [
      {
        transform: `translate3d(${delta.dx.toFixed(2)}px, ${delta.dy.toFixed(2)}px, 0) scale(${delta.sx.toFixed(4)}, ${delta.sy.toFixed(4)})`,
      },
      { transform: 'translate3d(0, 0, 0) scale(1, 1)' },
    ],
    durationMs: options.durationMs ?? SHARED_FLIGHT_DURATION_MS,
    easing: SHARED_FLIGHT_EASING,
  }
}

export function formatRollingValue(value: number, maxDisplay?: number): string {
  const safe = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
  if (maxDisplay !== undefined && safe > maxDisplay) return `${maxDisplay}+`
  return String(safe)
}

const RAIL_COLLAPSED_OFFSET_X = 72
const VIEWPORT_EDGE_MARGIN = 18

export function computeFluidTooltipCoords(
  railRect: { readonly right: number },
  targetRect: { readonly top: number; readonly height: number },
  viewportHeight: number,
): { readonly x: number; readonly y: number } {
  const x = railRect.right > 0 ? Math.round(railRect.right + 8) : RAIL_COLLAPSED_OFFSET_X
  const rawY = Math.round(targetRect.top + targetRect.height / 2)
  const maxY = Math.max(VIEWPORT_EDGE_MARGIN, viewportHeight - VIEWPORT_EDGE_MARGIN)
  const y = Math.min(Math.max(rawY, VIEWPORT_EDGE_MARGIN), maxY)
  return { x, y }
}
