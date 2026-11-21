import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import {
  canRightSurfacesCoexist,
  CARD_DOCK_MIN_VIEWPORT,
  type PersistedRouteState,
  type SuspendedSurface,
} from './route-state.ts'

export interface RightSurfaceLayoutResult {
  readonly viewportWidth: number
  readonly isCardOverlay: boolean
  readonly suspendedSurface: SuspendedSurface
  readonly onToggleSessionCard: () => void
  readonly onToggleRightPanel: () => void
  readonly onCloseRightPanel: () => void
  readonly onCloseSessionCard: () => void
}

/**
 * Coordinates the two-surface right side (Surface A: Companion Column / Session & Branch Card;
 * Surface B: full-height Right IDE Workbench Panel) across coexistence (>=1040px mainW),
 * last-opened-wins mutual exclusion with auto-restore, and <960px overlay degradation.
 */
export function useRightSurfaceLayout(
  routeState: PersistedRouteState,
  setRouteState: Dispatch<SetStateAction<PersistedRouteState>>,
): RightSurfaceLayoutResult {
  const [viewportWidth, setViewportWidth] = useState<number>(() => (
    typeof window !== 'undefined' ? window.innerWidth : 1440
  ))
  const [suspendedSurface, setSuspendedSurface] = useState<SuspendedSurface>(null)
  const prevViewportRef = useRef<number>(viewportWidth)

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    const prevW = prevViewportRef.current
    prevViewportRef.current = viewportWidth
    if (prevW >= CARD_DOCK_MIN_VIEWPORT && viewportWidth < CARD_DOCK_MIN_VIEWPORT) {
      setRouteState(prev => (prev.sessionCardOpen ? { ...prev, sessionCardOpen: false } : prev))
      return
    }
    if (routeState.sessionCardOpen && routeState.rightPanelOpen) {
      if (!canRightSurfacesCoexist(viewportWidth, routeState.railCollapsed, routeState.rightPanelWidth)) {
        setRouteState(prev => ({ ...prev, sessionCardOpen: false }))
        setSuspendedSurface('session')
      }
    }
  }, [
    viewportWidth,
    routeState.sessionCardOpen,
    routeState.rightPanelOpen,
    routeState.railCollapsed,
    routeState.rightPanelWidth,
    setRouteState,
  ])

  const isCardOverlay = viewportWidth < CARD_DOCK_MIN_VIEWPORT

  const onCloseSessionCard = useCallback(() => {
    setRouteState(prev => ({ ...prev, sessionCardOpen: false }))
  }, [setRouteState])

  const onToggleSessionCard = useCallback(() => {
    if (routeState.sessionCardOpen) {
      const shouldRestorePanel = suspendedSurface === 'panel'
      setRouteState(prev => ({
        ...prev,
        sessionCardOpen: false,
        ...(shouldRestorePanel ? { rightPanelOpen: true } : {}),
      }))
      if (shouldRestorePanel) setSuspendedSurface(null)
      return
    }
    const coexist = canRightSurfacesCoexist(viewportWidth, routeState.railCollapsed, routeState.rightPanelWidth)
    const shouldSuspendPanel = routeState.rightPanelOpen && !coexist
    setRouteState(prev => ({
      ...prev,
      sessionCardOpen: true,
      ...(shouldSuspendPanel ? { rightPanelOpen: false } : {}),
    }))
    setSuspendedSurface(shouldSuspendPanel ? 'panel' : null)
  }, [
    routeState.sessionCardOpen,
    routeState.rightPanelOpen,
    routeState.railCollapsed,
    routeState.rightPanelWidth,
    suspendedSurface,
    viewportWidth,
    setRouteState,
  ])

  const onCloseRightPanel = useCallback(() => {
    const shouldRestoreCard = suspendedSurface === 'session' && !isCardOverlay
    setRouteState(prev => ({
      ...prev,
      rightPanelOpen: false,
      ...(shouldRestoreCard ? { sessionCardOpen: true } : {}),
    }))
    if (suspendedSurface === 'session') setSuspendedSurface(null)
  }, [suspendedSurface, isCardOverlay, setRouteState])

  const onToggleRightPanel = useCallback(() => {
    if (routeState.rightPanelOpen) {
      onCloseRightPanel()
      return
    }
    const coexist = canRightSurfacesCoexist(viewportWidth, routeState.railCollapsed, routeState.rightPanelWidth)
    const shouldSuspendCard = routeState.sessionCardOpen && !coexist
    setRouteState(prev => ({
      ...prev,
      rightPanelOpen: true,
      ...(shouldSuspendCard ? { sessionCardOpen: false } : {}),
    }))
    setSuspendedSurface(shouldSuspendCard ? 'session' : null)
  }, [
    routeState.rightPanelOpen,
    routeState.sessionCardOpen,
    routeState.railCollapsed,
    routeState.rightPanelWidth,
    viewportWidth,
    setRouteState,
    onCloseRightPanel,
  ])

  return {
    viewportWidth,
    isCardOverlay,
    suspendedSurface,
    onToggleSessionCard,
    onToggleRightPanel,
    onCloseRightPanel,
    onCloseSessionCard,
  }
}
