import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { computeFluidTooltipCoords } from '../shell/motion-math.ts'

export { computeFluidTooltipCoords }

export interface RailFluidTooltipState {
  readonly visible: boolean
  readonly gliding: boolean
  readonly label: string
  readonly meta?: string | undefined
  readonly x: number
  readonly y: number
}

const RAIL_COLLAPSED_OFFSET_X = 72

/**
 * Shared collapsed-rail tooltip controller: drives one fixed floating pill
 * via GPU `translate3d(x, y, 0)` with 220ms spring gliding between items.
 */
export function useRailFluidTooltip(
  railRef: RefObject<HTMLElement | null>,
  enabled: boolean,
) {
  const hideTimerRef = useRef(0)
  const activeRef = useRef(false)
  const [state, setState] = useState<RailFluidTooltipState>({
    visible: false,
    gliding: false,
    label: '',
    meta: undefined,
    x: RAIL_COLLAPSED_OFFSET_X,
    y: 0,
  })

  useEffect(() => () => {
    if (typeof window !== 'undefined') window.clearTimeout(hideTimerRef.current)
  }, [])

  useEffect(() => {
    if (!enabled) {
      if (typeof window !== 'undefined') window.clearTimeout(hideTimerRef.current)
      activeRef.current = false
      setState(prev => (prev.visible ? { ...prev, visible: false, gliding: false } : prev))
    }
  }, [enabled])

  const show = useCallback((el: HTMLElement, label: string, meta?: string) => {
    if (!enabled || !railRef.current) return
    if (typeof window !== 'undefined') window.clearTimeout(hideTimerRef.current)
    const railRect = railRef.current.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 900
    const { x, y } = computeFluidTooltipCoords(railRect, elRect, viewportH)
    const wasActive = activeRef.current
    activeRef.current = true
    setState({
      visible: true,
      gliding: wasActive,
      label,
      meta,
      x,
      y,
    })
  }, [enabled, railRef])

  const hide = useCallback(() => {
    if (typeof window === 'undefined') return
    window.clearTimeout(hideTimerRef.current)
    hideTimerRef.current = window.setTimeout(() => {
      activeRef.current = false
      setState(prev => (prev.visible ? { ...prev, visible: false, gliding: false } : prev))
    }, 90)
  }, [])

  return { state, show, hide }
}

export function RailFluidTooltip({
  state,
}: {
  readonly state: RailFluidTooltipState
}) {
  return (
    <div
      className="ex-rail__fluid-tooltip"
      role="tooltip"
      data-rail-fluid-tooltip="true"
      data-visible={state.visible ? 'true' : 'false'}
      data-gliding={state.gliding ? 'true' : 'false'}
      style={{
        '--ex-tip-x': `${state.x}px`,
        '--ex-tip-y': `${state.y}px`,
      } as CSSProperties}
    >
      <span className="ex-rail__fluid-tip-label">{state.label}</span>
      {state.meta && <span className="ex-rail__fluid-tip-meta">{state.meta}</span>}
    </div>
  )
}
