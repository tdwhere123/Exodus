import { useCallback, useEffect, useRef, useState } from 'react'

export const RIGHT_PANEL_DEFAULT = 440
export const RIGHT_PANEL_MIN = 320
export const RIGHT_PANEL_MAX_OVERSHOOT = 28

export type ResizeBoundary = 'min' | 'max' | null

export type ElasticResizeState = {
  readonly clampedWidth: number
  readonly overshootPx: number
  readonly boundary: ResizeBoundary
}

export function getDefaultRightPanelWidth(viewportWidth: number): number {
  return clampRightPanelWidth(RIGHT_PANEL_DEFAULT, viewportWidth)
}

export function getRightPanelMaxWidth(viewportWidth: number): number {
  return Math.max(RIGHT_PANEL_MIN, Math.floor(viewportWidth * 0.6))
}

export function clampRightPanelWidth(rawWidth: number, viewportWidth: number): number {
  const maxWidth = getRightPanelMaxWidth(viewportWidth)
  return Math.max(RIGHT_PANEL_MIN, Math.min(maxWidth, Math.round(rawWidth)))
}

/**
 * Exponential rubber-band damping: damp(d, max) = max * (1 - exp(-d / max)).
 * Smoothly flattens pointer travel past min/max bounds instead of hitting a hard stop.
 */
export function dampOvershoot(distance: number, max = RIGHT_PANEL_MAX_OVERSHOOT): number {
  if (distance <= 0 || max <= 0) return 0
  return max * (1 - Math.exp(-distance / max))
}

export function computeElasticResize(
  rawWidth: number,
  viewportWidth: number,
  maxOvershoot = RIGHT_PANEL_MAX_OVERSHOOT,
): ElasticResizeState {
  const maxWidth = getRightPanelMaxWidth(viewportWidth)
  if (rawWidth < RIGHT_PANEL_MIN) {
    return {
      clampedWidth: RIGHT_PANEL_MIN,
      overshootPx: Math.round(dampOvershoot(RIGHT_PANEL_MIN - rawWidth, maxOvershoot) * 10) / 10,
      boundary: 'min',
    }
  }
  if (rawWidth > maxWidth) {
    return {
      clampedWidth: maxWidth,
      overshootPx: -Math.round(dampOvershoot(rawWidth - maxWidth, maxOvershoot) * 10) / 10,
      boundary: 'max',
    }
  }
  return {
    clampedWidth: Math.round(rawWidth),
    overshootPx: 0,
    boundary: null,
  }
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Tracks rubber-band overshoot on the separator during pointer drag so RightPanel
 * gets elastic boundary resistance and spring snap-back without altering AppShell props.
 */
export function useElasticOvershoot(width: number) {
  const [overshootPx, setOvershootPx] = useState(0)
  const [boundary, setBoundary] = useState<ResizeBoundary>(null)
  const cleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => () => cleanupRef.current?.(), [])

  const trackOvershoot = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    cleanupRef.current?.()

    const startX = event.clientX
    const startWidth = width
    const reduced = prefersReducedMotion()

    const onPointerMove = (moveEvent: PointerEvent) => {
      const delta = startX - moveEvent.clientX
      const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1440
      const elastic = computeElasticResize(startWidth + delta, viewportWidth)
      setBoundary(elastic.boundary)
      setOvershootPx(reduced ? 0 : elastic.overshootPx)
    }

    const settle = () => {
      setOvershootPx(0)
      setBoundary(null)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', settle)
      window.removeEventListener('pointercancel', settle)
      cleanupRef.current = null
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', settle)
    window.addEventListener('pointercancel', settle)
    cleanupRef.current = settle
  }, [width])

  return { overshootPx, boundary, trackOvershoot }
}

export function usePanelResize(
  width: number,
  onChangeWidth: (next: number) => void,
) {
  const [dragging, setDragging] = useState(false)
  const [overshootPx, setOvershootPx] = useState(0)
  const [boundary, setBoundary] = useState<ResizeBoundary>(null)

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = width
    const reduced = prefersReducedMotion()
    setDragging(true)

    const onPointerMove = (moveEvent: PointerEvent) => {
      const delta = startX - moveEvent.clientX
      const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1440
      const elastic = computeElasticResize(startWidth + delta, viewportWidth)
      setBoundary(elastic.boundary)
      setOvershootPx(reduced ? 0 : elastic.overshootPx)
      onChangeWidth(elastic.clampedWidth)
    }

    const onPointerUp = () => {
      setDragging(false)
      setOvershootPx(0)
      setBoundary(null)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
  }, [width, onChangeWidth])

  return { dragging, overshootPx, boundary, onPointerDown }
}
