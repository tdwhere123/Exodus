import type { OrbMotionTempo, OrbWeatherMood } from './orb-appearance.ts'
import type { IdentityHueSpec } from './orb-palette.ts'
import type { OrbSeed } from './orb-seed.ts'
import { disableOrbShader, isOrbShaderActive, renderShaderOrbFrame } from './orb-shader.ts'
import { renderWeatherOrbFrame } from './weather-canvas.ts'

// Software GL (e.g. SwiftShader) can stall the shared loop; past this smoothed per-tick cost
// every orb is routed to the cheaper Canvas 2D painter for the rest of the page lifetime.
const SHADER_TICK_BUDGET_MS = 22
const SHADER_COST_SMOOTHING = 0.15

export type WeatherOrbRegistration = {
  readonly element: HTMLElement
  readonly canvas: HTMLCanvasElement
  readonly size: number
  readonly spec: IdentityHueSpec
  readonly seed: OrbSeed
  readonly mood: OrbWeatherMood
  readonly tempo: OrbMotionTempo
  readonly staticPreview: boolean
}

type TrackedEntry = WeatherOrbRegistration & {
  offscreen: boolean
  lastPaintedMs: number
}

const ACTIVE_INTERVAL_MS = 16
const SLOW_INTERVAL_MS = 33

const entries = new Map<HTMLElement, TrackedEntry>()
let observer: IntersectionObserver | null = null
let motionQuery: MediaQueryList | null = null
let listenersAttached = false
let rafId: number | null = null
let lastFrameTs = 0
let reducedMotion = false
let documentHidden = false
let shaderTickCostMs = 0
let shaderTickSamples = 0

function paintEntry(entry: TrackedEntry, timeMs: number): void {
  if (renderShaderOrbFrame(entry.canvas, entry.size, entry.spec, entry.seed, entry.mood, timeMs)) return
  renderWeatherOrbFrame(entry.canvas, entry.size, entry.spec, entry.seed, entry.mood, timeMs)
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : 0
}

function noteShaderTickCost(costMs: number): void {
  shaderTickCostMs += (costMs - shaderTickCostMs) * SHADER_COST_SMOOTHING
  shaderTickSamples += 1
  if (shaderTickSamples >= 20 && shaderTickCostMs > SHADER_TICK_BUDGET_MS) {
    disableOrbShader('slow_frames')
    repaintAllStatic()
  }
}

function isEntryAnimatable(entry: TrackedEntry): boolean {
  if (entry.staticPreview || entry.tempo === 'paused') return false
  if (entry.offscreen || documentHidden || reducedMotion) return false
  return true
}

function hasAnyActiveTempo(): boolean {
  for (const entry of entries.values()) {
    if (isEntryAnimatable(entry) && entry.tempo === 'active') return true
  }
  return false
}

function stopLoop(): void {
  if (rafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(rafId)
  }
  rafId = null
}

function tick(now: number): void {
  rafId = null
  if (documentHidden || reducedMotion) return

  const minIntervalMs = hasAnyActiveTempo() ? ACTIVE_INTERVAL_MS : SLOW_INTERVAL_MS
  if (now - lastFrameTs >= minIntervalMs) {
    lastFrameTs = now
    const usingShader = isOrbShaderActive()
    const startedAt = nowMs()
    let animatableCount = 0
    let paintedCount = 0
    for (const entry of entries.values()) {
      if (!isEntryAnimatable(entry)) continue
      animatableCount += 1
      const entryInterval = entry.tempo === 'active' ? ACTIVE_INTERVAL_MS : SLOW_INTERVAL_MS
      if (now - entry.lastPaintedMs < entryInterval) continue
      entry.lastPaintedMs = now
      paintedCount += 1
      paintEntry(entry, now)
    }
    if (animatableCount === 0) return
    if (usingShader && paintedCount > 0) noteShaderTickCost(nowMs() - startedAt)
  } else {
    let anyAnimatable = false
    for (const entry of entries.values()) {
      if (isEntryAnimatable(entry)) {
        anyAnimatable = true
        break
      }
    }
    if (!anyAnimatable) return
  }

  if (typeof requestAnimationFrame === 'function') {
    rafId = requestAnimationFrame(tick)
  }
}

function syncScheduler(): void {
  if (typeof requestAnimationFrame !== 'function') return
  let anyAnimatable = false
  for (const entry of entries.values()) {
    if (isEntryAnimatable(entry)) {
      anyAnimatable = true
      break
    }
  }
  if (!anyAnimatable) {
    stopLoop()
    return
  }
  if (rafId === null) {
    rafId = requestAnimationFrame(tick)
  }
}

function repaintAllStatic(): void {
  for (const entry of entries.values()) {
    paintEntry(entry, isEntryAnimatable(entry) ? nowMs() : 0)
  }
}

function syncEnvironmentFlags(): void {
  if (typeof document !== 'undefined') {
    documentHidden = document.hidden || document.visibilityState === 'hidden'
    document.documentElement.dataset.exWindowHidden = documentHidden ? 'true' : 'false'
  }
  if (motionQuery) {
    reducedMotion = motionQuery.matches
  }
}

function ensureAmbientListeners(): void {
  if (listenersAttached || typeof window === 'undefined' || typeof document === 'undefined') return
  listenersAttached = true

  if (typeof window.matchMedia === 'function') {
    motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onMotionChange = () => {
      syncEnvironmentFlags()
      if (reducedMotion) {
        stopLoop()
        repaintAllStatic()
      } else {
        syncScheduler()
      }
    }
    if (typeof motionQuery.addEventListener === 'function') {
      motionQuery.addEventListener('change', onMotionChange)
    }
  }

  syncEnvironmentFlags()

  document.addEventListener('visibilitychange', () => {
    syncEnvironmentFlags()
    if (documentHidden) {
      stopLoop()
    } else {
      syncScheduler()
    }
  })

  if (typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(ioEntries => {
      for (const ioEntry of ioEntries) {
        const target = ioEntry.target as HTMLElement
        const offscreen = !ioEntry.isIntersecting
        target.dataset.offscreen = offscreen ? 'true' : 'false'
        const tracked = entries.get(target)
        if (tracked) {
          tracked.offscreen = offscreen
        }
      }
      syncScheduler()
    })
  }
}

/** Register a weather orb canvas with the single shared rAF scheduler and paint frame 0 synchronously. */
export function registerWeatherOrb(reg: WeatherOrbRegistration): () => void {
  ensureAmbientListeners()
  const existing = entries.get(reg.element)
  const offscreen = existing ? existing.offscreen : reg.element.dataset.offscreen === 'true'
  if (!existing && reg.element.dataset.offscreen !== 'true') {
    reg.element.dataset.offscreen = 'false'
  }

  const tracked: TrackedEntry = { ...reg, offscreen, lastPaintedMs: 0 }
  entries.set(reg.element, tracked)
  observer?.observe(reg.element)

  // Paint synchronously on mount/update so screenshots never flash blank; paused orbs use the
  // deterministic t=0 frame, animated ones start at the live clock to avoid a first-tick jump.
  const initialTime = isEntryAnimatable(tracked) ? nowMs() : 0
  tracked.lastPaintedMs = initialTime
  paintEntry(tracked, initialTime)
  syncScheduler()

  return () => {
    entries.delete(reg.element)
    observer?.unobserve(reg.element)
    if (entries.size === 0) {
      stopLoop()
    } else {
      syncScheduler()
    }
  }
}
