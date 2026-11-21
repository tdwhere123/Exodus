import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import {
  buildFlightAnimationSpec,
  computeFlightDelta,
  SHARED_FLIGHT_DURATION_MS,
  SHARED_FLIGHT_EASING,
  type FlightDelta,
  type RectBox,
} from './motion-math.ts'

export {
  buildFlightAnimationSpec,
  computeFlightDelta,
  SHARED_FLIGHT_DURATION_MS,
  SHARED_FLIGHT_EASING,
  type FlightDelta,
  type RectBox,
}

const RECT_FRESHNESS_MS = 1200
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

interface StoredIdentityRect {
  readonly rect: RectBox
  readonly el: HTMLElement | null
  readonly capturedAt: number
}

const lastRectByKey = new Map<string, StoredIdentityRect>()
const liveElementsByKey = new Map<string, HTMLElement>()
let captureHooksInstalled = false

function readElementRect(el: HTMLElement): RectBox | null {
  const r = el.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return null
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

/** Snapshots all currently mounted `[data-shared-identity]` elements before layout transitions. */
export function snapshotLiveSharedIdentities(now = Date.now()): void {
  for (const [key, el] of liveElementsByKey) {
    if (!el.isConnected) continue
    const rect = readElementRect(el)
    if (rect) lastRectByKey.set(key, { rect, el, capturedAt: now })
  }
}

export function recordSharedIdentityRect(
  key: string,
  rect: RectBox,
  el: HTMLElement | null = null,
  now = Date.now(),
): void {
  if (rect.width <= 0 || rect.height <= 0) return
  lastRectByKey.set(key, { rect, el, capturedAt: now })
}

export function clearSharedIdentityRegistry(): void {
  lastRectByKey.clear()
  liveElementsByKey.clear()
}

function ensureCaptureListeners(): void {
  if (captureHooksInstalled || typeof document === 'undefined' || typeof window === 'undefined') return
  captureHooksInstalled = true
  const refresh = () => snapshotLiveSharedIdentities()
  document.addEventListener('pointerdown', refresh, { capture: true, passive: true })
  document.addEventListener('keydown', refresh, { capture: true, passive: true })
  window.addEventListener('resize', refresh, { passive: true })
}

function isReducedMotionActive(): boolean {
  return typeof window !== 'undefined'
    && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}

/**
 * Runs a GPU-only WAAPI FLIP flight from `from` to `el`'s committed rect.
 * Under `prefers-reduced-motion: reduce`, drops translation/scale in favor of
 * a short opacity cross-settle (<= 150ms).
 */
export function playSharedIdentityFlight(
  el: HTMLElement,
  from: RectBox,
  options: { readonly durationMs?: number; readonly reducedMotion?: boolean } = {},
): Animation | null {
  if (typeof el.animate !== 'function') return null
  const to = readElementRect(el)
  if (!to) return null
  const delta = computeFlightDelta(from, to)
  const spec = buildFlightAnimationSpec(delta, {
    ...(options.durationMs !== undefined ? { durationMs: options.durationMs } : {}),
    reducedMotion: options.reducedMotion ?? isReducedMotionActive(),
  })
  if (!spec) return null

  return el.animate(spec.keyframes as Keyframe[], {
    duration: spec.durationMs,
    easing: spec.easing,
    fill: 'none',
  })
}

/**
 * Registers an identity element (e.g. `bot:<botId>` or `room:<roomId>`) for
 * cross-container FLIP flight between the floating center header and the
 * Companion Column stage.
 */
export function useSharedIdentityFlight(
  sharedKey: string | null,
  ref: RefObject<HTMLElement | null>,
): void {
  useIsomorphicLayoutEffect(() => {
    if (!sharedKey) return
    const el = ref.current
    if (!el) return
    ensureCaptureListeners()

    const now = Date.now()
    const previous = lastRectByKey.get(sharedKey)
    let anim: Animation | null = null
    if (
      previous
      && previous.el !== el
      && now - previous.capturedAt <= RECT_FRESHNESS_MS
    ) {
      anim = playSharedIdentityFlight(el, previous.rect)
    }

    liveElementsByKey.set(sharedKey, el)
    const currentRect = readElementRect(el)
    if (currentRect) lastRectByKey.set(sharedKey, { rect: currentRect, el, capturedAt: now })

    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          const updated = readElementRect(el)
          if (updated) lastRectByKey.set(sharedKey, { rect: updated, el, capturedAt: Date.now() })
        })
      : null
    observer?.observe(el)

    return () => {
      observer?.disconnect()
      if (el.isConnected) {
        const finalRect = readElementRect(el)
        if (finalRect) lastRectByKey.set(sharedKey, { rect: finalRect, el, capturedAt: Date.now() })
      }
      if (liveElementsByKey.get(sharedKey) === el) liveElementsByKey.delete(sharedKey)
      anim?.cancel()
    }
  }, [sharedKey, ref])
}

/**
 * Animates Room member orb reordering when switching the focused Room member
 * (`primary` <-> `secondary` cluster) via WAAPI FLIP.
 */
export function useRoomMemberFocusFlip(
  containerRef: RefObject<HTMLElement | null>,
  focusKey: string,
): void {
  const prevRectsRef = useRef<Map<string, RectBox>>(new Map())

  useIsomorphicLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return
    const nodes = container.querySelectorAll<HTMLElement>('[data-stage-bot]')
    const prevRects = prevRectsRef.current
    const animations: Animation[] = []

    if (prevRects.size > 0) {
      nodes.forEach(node => {
        const id = node.dataset.stageBot
        if (!id) return
        const from = prevRects.get(id)
        if (!from) return
        const anim = playSharedIdentityFlight(node, from, { durationMs: 360 })
        if (anim) animations.push(anim)
      })
    }

    const nextRects = new Map<string, RectBox>()
    nodes.forEach(node => {
      const id = node.dataset.stageBot
      if (!id) return
      const rect = readElementRect(node)
      if (rect) nextRects.set(id, rect)
    })
    prevRectsRef.current = nextRects

    return () => {
      animations.forEach(anim => anim.cancel())
    }
  }, [containerRef, focusKey])
}
