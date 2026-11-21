import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildFlightAnimationSpec,
  computeFlightDelta,
  computeFluidTooltipCoords,
  computeGaussianWaveScale,
  computeProportionalRatios,
  findNearestTickIndex,
  formatRollingValue,
  parseTurnPreview,
  resolvePresenceStep,
  SCROLL_RULER_MIN_ITEMS,
  SCROLL_RULER_SIGMA_PX,
  SHARED_FLIGHT_DURATION_MS,
  SHARED_FLIGHT_EASING,
} from '../src/client/shell/motion-math.ts'

describe('Gaussian scroll-index ruler math', () => {
  it('peaks at dy = 0, decays symmetrically by exp(-0.5) at ±sigma, and settles toward baseScale', () => {
    const peak = computeGaussianWaveScale(0, SCROLL_RULER_SIGMA_PX, 1, 2.6)
    expect(peak).toBeCloseTo(2.6, 5)

    const plusSigma = computeGaussianWaveScale(SCROLL_RULER_SIGMA_PX, SCROLL_RULER_SIGMA_PX, 1, 2.6)
    const minusSigma = computeGaussianWaveScale(-SCROLL_RULER_SIGMA_PX, SCROLL_RULER_SIGMA_PX, 1, 2.6)
    expect(plusSigma).toBeCloseTo(minusSigma, 6)
    expect(plusSigma).toBeCloseTo(1 + 1.6 * Math.exp(-0.5), 5)

    const far = computeGaussianWaveScale(240, SCROLL_RULER_SIGMA_PX, 1, 2.6)
    expect(far).toBeCloseTo(1, 3)
    expect(SCROLL_RULER_MIN_ITEMS).toBe(4)
  })

  it('distributes turn offsets proportionally and selects the nearest tick accurately', () => {
    const ratios = computeProportionalRatios([0, 120, 640, 1000], 1200)
    expect(ratios).toHaveLength(4)
    expect(ratios[0]).toBe(0)
    expect(ratios[3]).toBe(1)
    expect(ratios[1]!).toBeLessThan(ratios[2]!)
    // Gap between 120 and 640 is much larger than gap between 0 and 120.
    expect(ratios[2]! - ratios[1]!).toBeGreaterThan(ratios[1]! - ratios[0]!)

    const fallback = computeProportionalRatios([0, 0, 0, 0], 0)
    expect(fallback).toEqual([0, 1 / 3, 2 / 3, 1])

    expect(findNearestTickIndex([10, 48, 120, 210], 55)).toBe(1)
    expect(findNearestTickIndex([10, 48, 120, 210], 195)).toBe(3)
    expect(findNearestTickIndex([], 40)).toBe(-1)
  })

  it('extracts speaker and snippet for the frosted hover preview pill', () => {
    expect(parseTurnPreview('2 · 澄明 · 先把核心接口边界收紧')).toEqual({
      speaker: '澄明',
      snippet: '先把核心接口边界收紧',
    })
    expect(parseTurnPreview('你 · 好的')).toEqual({ speaker: '你', snippet: '好的' })
  })
})

describe('usePresence enter/exit lifecycle and reduced-motion settle', () => {
  it('transitions entering -> entered -> exiting -> unmounted under normal motion', () => {
    const enter = resolvePresenceStep({ mounted: false, phase: 'exiting' }, true, 160, false)
    expect(enter.next).toEqual({ mounted: true, phase: 'entering' })
    expect(enter.scheduleEnterFrame).toBe(true)
    expect(enter.scheduleExitMs).toBeNull()

    const exit = resolvePresenceStep({ mounted: true, phase: 'entered' }, false, 160, false)
    expect(exit.next).toEqual({ mounted: true, phase: 'exiting' })
    expect(exit.scheduleEnterFrame).toBe(false)
    expect(exit.scheduleExitMs).toBe(160)

    const reopenMidExit = resolvePresenceStep({ mounted: true, phase: 'exiting' }, true, 160, false)
    expect(reopenMidExit.next).toEqual({ mounted: true, phase: 'entered' })
    expect(reopenMidExit.scheduleExitMs).toBeNull()
  })

  it('settles immediately without exit delay when prefers-reduced-motion is active', () => {
    const openStep = resolvePresenceStep({ mounted: false, phase: 'exiting' }, true, 160, true)
    expect(openStep.next).toEqual({ mounted: true, phase: 'entered' })
    expect(openStep.scheduleEnterFrame).toBe(false)

    const closeStep = resolvePresenceStep({ mounted: true, phase: 'entered' }, false, 160, true)
    expect(closeStep.next).toEqual({ mounted: false, phase: 'exiting' })
    expect(closeStep.scheduleExitMs).toBeNull()
  })
})

describe('shared-element identity flight geometry and WAAPI FLIP spec', () => {
  it('calculates center-to-center delta and scale ratio between header and companion stage', () => {
    const from = { left: 420, top: 28, width: 56, height: 56 }
    const to = { left: 940, top: 44, width: 64, height: 64 }
    const delta = computeFlightDelta(from, to)
    // Center of from: (448, 56); center of to: (972, 76) => dx = -524, dy = -20
    expect(delta.dx).toBe(-524)
    expect(delta.dy).toBe(-20)
    expect(delta.sx).toBeCloseTo(56 / 64, 5)
    expect(delta.sy).toBeCloseTo(56 / 64, 5)
    expect(delta.shouldAnimate).toBe(true)

    const tiny = computeFlightDelta(
      { left: 100, top: 100, width: 56, height: 56 },
      { left: 100.5, top: 100.5, width: 56, height: 56 },
    )
    expect(tiny.shouldAnimate).toBe(false)

    const empty = computeFlightDelta(
      { left: 0, top: 0, width: 0, height: 0 },
      { left: 100, top: 100, width: 64, height: 64 },
    )
    expect(empty.shouldAnimate).toBe(false)
  })

  it('produces GPU transform WAAPI FLIP normally and opacity-only <=150ms under reduced motion', () => {
    const delta = computeFlightDelta(
      { left: 420, top: 28, width: 56, height: 56 },
      { left: 940, top: 44, width: 64, height: 64 },
    )

    const normal = buildFlightAnimationSpec(delta, { reducedMotion: false })
    expect(normal).not.toBeNull()
    expect(String(normal!.keyframes[0]?.transform)).toContain('translate3d(-524.00px, -20.00px, 0)')
    expect(String(normal!.keyframes[0]?.transform)).toContain('scale(0.8750, 0.8750)')
    expect(normal!.durationMs).toBe(SHARED_FLIGHT_DURATION_MS)
    expect(normal!.easing).toBe(SHARED_FLIGHT_EASING)

    const reduced = buildFlightAnimationSpec(delta, { reducedMotion: true })
    expect(reduced).not.toBeNull()
    expect(reduced!.keyframes[0]?.transform).toBeUndefined()
    expect(reduced!.keyframes[0]?.opacity).toBeDefined()
    expect(reduced!.durationMs).toBeLessThanOrEqual(150)
  })
})

describe('locked-width Name <-> Memory morph, rolling counter, and fluid rail tooltip', () => {
  it('enforces inline-grid stacked dual-span NameMemoryMorph structure for zero width jitter', () => {
    const stageSrc = readFileSync(
      resolve(import.meta.dirname, '../src/client/shell/liquid-peer-stage.tsx'),
      'utf8',
    )
    const stageCss = readFileSync(
      resolve(import.meta.dirname, '../src/client/shell/liquid-peer-stage.css'),
      'utf8',
    )

    expect(stageSrc).toContain('data-name-morph="true"')
    expect(stageSrc).toContain('ex-name-morph__primary')
    expect(stageSrc).toContain('ex-name-morph__alt')
    expect(stageCss).toContain('display: inline-grid;')
    expect(stageCss).toContain('grid-area: 1 / 1;')
    expect(stageCss).toContain('transform: translate3d(0, -100%, 0);')
    expect(stageCss).toContain('transform: translate3d(0, 100%, 0);')
  })

  it('formats rolling counters accurately and clamps fluid tooltip coordinates to viewport bounds', () => {
    expect(formatRollingValue(3)).toBe('3')
    expect(formatRollingValue(0)).toBe('0')
    expect(formatRollingValue(120, 99)).toBe('99+')

    expect(computeFluidTooltipCoords({ right: 64 }, { top: 200, height: 46 }, 900)).toEqual({ x: 72, y: 223 })
    expect(computeFluidTooltipCoords({ right: 64 }, { top: 890, height: 40 }, 900)).toEqual({ x: 72, y: 882 })
  })
})
