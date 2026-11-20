import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** Subscribes to prefers-reduced-motion so live media changes apply immediately. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined'
    && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  )

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => setReduced(query.matches)
    sync()
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [])

  return reduced
}

/* Calibrated damping-ratio mapping (0: heavy ~0.85, 50: ~0.41, 100: lively ~0.20). */
function springOf(tune: number): { readonly k: number; readonly d: number } {
  const t = clamp(tune, 0, 100) / 100
  return {
    k: 0.08 + t * 0.16,
    d: 0.62 + t * 0.2,
  }
}

/**
 * Frame-rate-independent velocity spring that raises damping by 60fps-normalized
 * dt and parks its rAF loop as soon as position and velocity settle below 0.02.
 */
export function useSpring(target: number, tune = 60, instant = false): number {
  const [value, setValue] = useState(target)
  const curRef = useRef(target)
  const velRef = useRef(0)
  const rafRef = useRef(0)

  useEffect(() => {
    if (instant) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
      curRef.current = target
      velRef.current = 0
      setValue(target)
      return
    }

    const { k, d } = springOf(tune)
    let prev = 0
    const tick = (now: number) => {
      const dt = prev ? clamp((now - prev) / 16.67, 0, 2.5) : 1
      prev = now
      velRef.current += (target - curRef.current) * k * dt
      velRef.current *= Math.pow(d, dt)
      curRef.current += velRef.current * dt

      if (Math.abs(target - curRef.current) < 0.02 && Math.abs(velRef.current) < 0.02) {
        curRef.current = target
        velRef.current = 0
        setValue(target)
        rafRef.current = 0
        return
      }

      setValue(curRef.current)
      rafRef.current = requestAnimationFrame(tick)
    }

    rafRef.current = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
    }
  }, [target, tune, instant])

  return value
}

/**
 * Critically damped liquid spring (stiffness 420, damping 30, mass 0.5 -> ζ ≈ 1.03):
 * settles in ~180–200ms with zero overshoot so morphing corner radii never dip/wobble.
 */
export const LIQUID_STILL = {
  stiffness: 420,
  damping: 30,
  mass: 0.5,
} as const

export type PhysicsSpringConfig = {
  readonly stiffness: number
  readonly damping: number
  readonly mass: number
}

/**
 * Continuous-time spring integrated with small substeps (<= 4ms) for unconditional
 * stability across high stiffness / low mass regimes, parking rAF once settled.
 */
export function usePhysicsSpring(
  target: number,
  config: PhysicsSpringConfig = LIQUID_STILL,
  instant = false,
): number {
  const [value, setValue] = useState(target)
  const curRef = useRef(target)
  const velRef = useRef(0)
  const rafRef = useRef(0)

  useEffect(() => {
    if (instant) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
      curRef.current = target
      velRef.current = 0
      setValue(target)
      return
    }

    if (Math.abs(target - curRef.current) < 0.0005 && Math.abs(velRef.current) < 0.002) {
      curRef.current = target
      velRef.current = 0
      setValue(target)
      return
    }

    const { stiffness, damping, mass } = config
    let prev = 0
    const tick = (now: number) => {
      const rawDt = prev ? Math.min((now - prev) / 1000, 0.032) : 1 / 60
      prev = now
      const steps = Math.max(1, Math.ceil(rawDt / 0.004))
      const h = rawDt / steps
      let x = curRef.current
      let v = velRef.current
      for (let i = 0; i < steps; i += 1) {
        const accel = (stiffness * (target - x) - damping * v) / mass
        v += accel * h
        x += v * h
      }
      curRef.current = x
      velRef.current = v

      if (Math.abs(target - x) < 0.0008 && Math.abs(v) < 0.004) {
        curRef.current = target
        velRef.current = 0
        setValue(target)
        rafRef.current = 0
        return
      }

      setValue(x)
      rafRef.current = requestAnimationFrame(tick)
    }

    rafRef.current = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
    }
  }, [target, config.stiffness, config.damping, config.mass, instant])

  return value
}

/**
 * Measures pointer proximity from an unmoving outer frame and writes --ex-lx /
 * --ex-ly directly onto the inner element via rAF without React re-renders.
 */
export function useMagneticLean(
  frameRef: RefObject<HTMLElement | null>,
  targetRef: RefObject<HTMLElement | null>,
  options: {
    readonly disabled?: boolean
    readonly radius?: number
    readonly maxPull?: number
  } = {},
): void {
  const { disabled = false, radius = 92, maxPull = 3.5 } = options

  useEffect(() => {
    const target = targetRef.current
    if (!target) return
    if (disabled) {
      target.style.setProperty('--ex-lx', '0px')
      target.style.setProperty('--ex-ly', '0px')
      return
    }

    const frame = frameRef.current
    if (!frame) return

    let raf = 0
    let lean = { x: 0, y: 0 }

    const publish = () => {
      raf = 0
      const el = targetRef.current
      if (!el) return
      el.style.setProperty('--ex-lx', `${lean.x.toFixed(2)}px`)
      el.style.setProperty('--ex-ly', `${lean.y.toFixed(2)}px`)
    }

    const reset = () => {
      if (lean.x === 0 && lean.y === 0) return
      lean = { x: 0, y: 0 }
      if (!raf) raf = requestAnimationFrame(publish)
    }

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      const rect = frame.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return
      const scale = rect.width / (frame.offsetWidth || rect.width) || 1
      const dx = (event.clientX - (rect.left + rect.width / 2)) / scale
      const dy = (event.clientY - (rect.top + rect.height / 2)) / scale
      const dist = Math.hypot(dx, dy)
      if (dist > radius) {
        reset()
        return
      }
      const pull = Math.pow(1 - dist / radius, 1.4) * maxPull
      lean = {
        x: (dx / (dist || 1)) * pull,
        y: (dy / (dist || 1)) * pull,
      }
      if (!raf) raf = requestAnimationFrame(publish)
    }

    document.addEventListener('pointermove', onPointerMove, { passive: true })
    document.addEventListener('pointerleave', reset)
    return () => {
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerleave', reset)
      cancelAnimationFrame(raf)
      target.style.setProperty('--ex-lx', '0px')
      target.style.setProperty('--ex-ly', '0px')
    }
  }, [frameRef, targetRef, disabled, radius, maxPull])
}

type FluidTipState = {
  readonly visible: boolean
  readonly label: string
  readonly meta?: string | undefined
  readonly targetY: number
  readonly targetW: number
  readonly shouldGlide: boolean
}

/**
 * Shared collapsed-rail tooltip controller: snaps on first reveal and glides
 * vertically + resizes width via velocity springs when moving between items.
 */
export function useFluidTooltip(
  railRef: RefObject<HTMLElement | null>,
  measureRef: RefObject<HTMLSpanElement | null>,
  enabled: boolean,
  reducedMotion: boolean,
) {
  const hideTimerRef = useRef(0)
  const activeRef = useRef(false)
  const [state, setState] = useState<FluidTipState>({
    visible: false,
    label: '',
    meta: undefined,
    targetY: 0,
    targetW: 88,
    shouldGlide: false,
  })

  useEffect(() => () => {
    window.clearTimeout(hideTimerRef.current)
  }, [])

  useEffect(() => {
    if (!enabled) {
      window.clearTimeout(hideTimerRef.current)
      activeRef.current = false
      setState(prev => (prev.visible ? { ...prev, visible: false, shouldGlide: false } : prev))
    }
  }, [enabled])

  useLayoutEffect(() => {
    if (!enabled || !state.visible || !measureRef.current) return
    const measure = () => {
      if (!measureRef.current) return
      const width = Math.max(56, Math.ceil(measureRef.current.offsetWidth) + 20)
      setState(prev => (prev.targetW === width ? prev : { ...prev, targetW: width }))
    }
    measure()
    void document.fonts?.ready.then(measure).catch(() => {})
  }, [enabled, state.visible, state.label, state.meta, measureRef])

  const show = useCallback((el: HTMLElement, label: string, meta?: string) => {
    if (!enabled || !railRef.current) return
    window.clearTimeout(hideTimerRef.current)
    const railRect = railRef.current.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    const targetY = Math.round(elRect.top - railRect.top + elRect.height / 2)
    const wasActive = activeRef.current
    activeRef.current = true
    setState(prev => ({
      visible: true,
      label,
      meta,
      targetY,
      targetW: prev.targetW,
      shouldGlide: wasActive,
    }))
  }, [enabled, railRef])

  const hide = useCallback(() => {
    window.clearTimeout(hideTimerRef.current)
    hideTimerRef.current = window.setTimeout(() => {
      activeRef.current = false
      setState(prev => ({ ...prev, visible: false, shouldGlide: false }))
    }, 90)
  }, [])

  const y = useSpring(state.targetY, 64, !state.shouldGlide || reducedMotion)
  const width = useSpring(state.targetW, 70, !state.shouldGlide || reducedMotion)

  return {
    visible: state.visible,
    label: state.label,
    meta: state.meta,
    y,
    width,
    show,
    hide,
  }
}
