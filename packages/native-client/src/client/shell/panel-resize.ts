import { useCallback, useEffect, useRef, useState } from 'react'
import {
  computeElasticResize,
  getRightPanelMaxWidth,
  RIGHT_PANEL_MAX_OVERSHOOT,
  snapToDetent,
  type ResizeBoundary,
} from './panel-resize-math.ts'

export {
  applyDetentPull,
  CENTER_MIN_READABLE_PX,
  clampRightPanelWidth,
  computeElasticResize,
  damp,
  dampOvershoot,
  DETENT_PULL,
  DETENT_RADIUS_PX,
  findNearestDetent,
  getDefaultRightPanelWidth,
  getRightPanelMaxWidth,
  RAIL_COLLAPSED_WIDTH_PX,
  RAIL_EXPANDED_WIDTH_PX,
  RIGHT_PANEL_DEFAULT,
  RIGHT_PANEL_DETENTS,
  RIGHT_PANEL_MAX_OVERSHOOT,
  RIGHT_PANEL_MIN,
  snapToDetent,
  type DetentPullResult,
  type ElasticResizeState,
  type ResizeBoundary,
} from './panel-resize-math.ts'

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function readRailCollapsedFromDom(): boolean {
  if (typeof document === 'undefined') return false
  return Boolean(document.querySelector('.ex-rail[data-collapsed="true"]'))
}

/**
 * Tracks rubber-band overshoot and magnetic detent engagement on the separator
 * during pointer drag without altering AppShell props.
 */
export function useElasticOvershoot(width: number) {
  const [overshootPx, setOvershootPx] = useState(0)
  const [boundary, setBoundary] = useState<ResizeBoundary>(null)
  const [activeDetent, setActiveDetent] = useState<number | null>(null)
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
      const elastic = computeElasticResize(
        startWidth + delta,
        viewportWidth,
        RIGHT_PANEL_MAX_OVERSHOOT,
        readRailCollapsedFromDom(),
      )
      setBoundary(elastic.boundary)
      setActiveDetent(elastic.activeDetent)
      setOvershootPx(reduced ? 0 : elastic.overshootPx)
    }

    const settle = () => {
      setOvershootPx(0)
      setBoundary(null)
      setActiveDetent(null)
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

  return { overshootPx, boundary, activeDetent, trackOvershoot }
}

export function usePanelResize(
  width: number,
  onChangeWidth: (next: number) => void,
) {
  const [dragging, setDragging] = useState(false)
  const [overshootPx, setOvershootPx] = useState(0)
  const [boundary, setBoundary] = useState<ResizeBoundary>(null)
  const [activeDetent, setActiveDetent] = useState<number | null>(null)

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = width
    const reduced = prefersReducedMotion()
    let latestRawWidth = startWidth
    setDragging(true)

    const onPointerMove = (moveEvent: PointerEvent) => {
      const delta = startX - moveEvent.clientX
      latestRawWidth = startWidth + delta
      const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1440
      const elastic = computeElasticResize(
        latestRawWidth,
        viewportWidth,
        RIGHT_PANEL_MAX_OVERSHOOT,
        readRailCollapsedFromDom(),
      )
      setBoundary(elastic.boundary)
      setActiveDetent(elastic.activeDetent)
      setOvershootPx(reduced ? 0 : elastic.overshootPx)
      onChangeWidth(elastic.clampedWidth)
    }

    const onPointerUp = () => {
      const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1440
      const maxWidth = getRightPanelMaxWidth(viewportWidth, readRailCollapsedFromDom())
      onChangeWidth(snapToDetent(latestRawWidth, maxWidth))
      setDragging(false)
      setOvershootPx(0)
      setBoundary(null)
      setActiveDetent(null)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
  }, [width, onChangeWidth])

  return { dragging, overshootPx, boundary, activeDetent, onPointerDown }
}
