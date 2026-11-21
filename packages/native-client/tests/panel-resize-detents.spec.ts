import { describe, expect, it } from 'vitest'
import {
  applyDetentPull,
  CENTER_MIN_READABLE_PX,
  clampRightPanelWidth,
  computeElasticResize,
  damp,
  DETENT_PULL,
  DETENT_RADIUS_PX,
  getRightPanelMaxWidth,
  RAIL_COLLAPSED_WIDTH_PX,
  RAIL_EXPANDED_WIDTH_PX,
  RIGHT_PANEL_DETENTS,
  RIGHT_PANEL_MIN,
  snapToDetent,
} from '../src/client/shell/panel-resize-math.ts'

describe('panel resize anti-squish clamp and detent-dial physics', () => {
  it('enforces CENTER_MIN_READABLE_PX = 440 across 1440, 1280, and 1024 viewports', () => {
    expect(CENTER_MIN_READABLE_PX).toBe(440)

    for (const viewportWidth of [1440, 1280, 1024]) {
      const maxExpanded = getRightPanelMaxWidth(viewportWidth, false)
      expect(maxExpanded).toBeGreaterThanOrEqual(RIGHT_PANEL_MIN)
      expect(maxExpanded).toBeLessThanOrEqual(Math.floor(viewportWidth * 0.58))
      expect(viewportWidth - RAIL_EXPANDED_WIDTH_PX - maxExpanded).toBeGreaterThanOrEqual(CENTER_MIN_READABLE_PX)

      const maxCollapsed = getRightPanelMaxWidth(viewportWidth, true)
      expect(maxCollapsed).toBeGreaterThanOrEqual(maxExpanded)
      expect(maxCollapsed).toBeLessThanOrEqual(Math.floor(viewportWidth * 0.58))
      expect(viewportWidth - RAIL_COLLAPSED_WIDTH_PX - maxCollapsed).toBeGreaterThanOrEqual(CENTER_MIN_READABLE_PX)
    }

    expect(getRightPanelMaxWidth(1440, false)).toBe(736)
    expect(getRightPanelMaxWidth(1440, true)).toBe(835)
    expect(getRightPanelMaxWidth(1280, false)).toBe(576)
    expect(getRightPanelMaxWidth(1024, false)).toBe(320)
    expect(clampRightPanelWidth(1200, 1280, false)).toBe(576)
  })

  it('satisfies damp() monotonicity, sign symmetry, zero origin, and asymptote bound', () => {
    const max = 28
    expect(damp(0, max)).toBe(0)
    expect(damp(100, 0)).toBe(0)

    const samples = [1, 5, 14, 28, 60, 150, 1000]
    let prev = 0
    for (const d of samples) {
      const value = damp(d, max)
      expect(value).toBeGreaterThan(prev)
      expect(value).toBeLessThan(max)
      expect(damp(-d, max)).toBeCloseTo(-value, 10)
      prev = value
    }

    expect(damp(10_000, max)).toBeLessThanOrEqual(max)
    expect(damp(28, max)).toBeCloseTo(max * (1 - Math.exp(-1)), 10)
  })

  it('applies magnetic detent pull within ±14px of [360, 440, 560] and snaps on release', () => {
    expect(RIGHT_PANEL_DETENTS).toEqual([360, 440, 560])
    expect(DETENT_PULL).toBe(0.55)
    expect(DETENT_RADIUS_PX).toBe(14)

    const maxW = getRightPanelMaxWidth(1440, false)

    for (const notch of RIGHT_PANEL_DETENTS) {
      const raw = notch + 10
      const pulled = applyDetentPull(raw, maxW)
      expect(pulled.activeDetent).toBe(notch)
      expect(pulled.pulledWidth).toBe(Math.round(notch + 10 * (1 - DETENT_PULL)))
      expect(Math.abs(pulled.pulledWidth - notch)).toBeLessThan(Math.abs(raw - notch))
      expect(snapToDetent(raw, maxW)).toBe(notch)
      expect(snapToDetent(notch - DETENT_RADIUS_PX, maxW)).toBe(notch)
    }

    // Outside ±14px radius, drag stays linear and release preserves exact width.
    const freeWidth = 500
    expect(applyDetentPull(freeWidth, maxW)).toEqual({ pulledWidth: 500, activeDetent: null })
    expect(snapToDetent(freeWidth, maxW)).toBe(500)

    // Unreachable detents above maxWidth (e.g. 560 at 1024px) are ignored.
    const narrowMax = getRightPanelMaxWidth(1024, false)
    expect(snapToDetent(560, narrowMax)).toBe(narrowMax)
  })

  it('produces signed rubber-band overshoot at min/max boundaries and detent state inside range', () => {
    const minHit = computeElasticResize(RIGHT_PANEL_MIN - 40, 1440)
    expect(minHit.clampedWidth).toBe(RIGHT_PANEL_MIN)
    expect(minHit.boundary).toBe('min')
    expect(minHit.overshootPx).toBeGreaterThan(0)
    expect(minHit.activeDetent).toBeNull()

    const maxW = getRightPanelMaxWidth(1440, false)
    const maxHit = computeElasticResize(maxW + 40, 1440)
    expect(maxHit.clampedWidth).toBe(maxW)
    expect(maxHit.boundary).toBe('max')
    expect(maxHit.overshootPx).toBeLessThan(0)
    expect(maxHit.activeDetent).toBeNull()

    const inDetent = computeElasticResize(448, 1440)
    expect(inDetent.boundary).toBeNull()
    expect(inDetent.overshootPx).toBe(0)
    expect(inDetent.activeDetent).toBe(440)
    expect(inDetent.clampedWidth).toBe(444)
  })
})
