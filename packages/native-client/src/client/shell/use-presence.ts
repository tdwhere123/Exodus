import { useEffect, useState } from 'react'
import { useReducedMotion } from '../rail/spring.ts'
import {
  resolvePresenceStep,
  type PresencePhase,
  type PresenceState,
  type PresenceStepResult,
} from './motion-math.ts'

export { resolvePresenceStep, type PresencePhase, type PresenceState, type PresenceStepResult }

/**
 * Keeps an overlay mounted briefly while `phase === 'exiting'` so CSS close
 * transitions complete cleanly without blocking input (`pointer-events: none`).
 */
export function usePresence(open: boolean, durationMs = 160): PresenceState {
  const reducedMotion = useReducedMotion()
  const [state, setState] = useState<PresenceState>(() => ({
    mounted: open,
    phase: open ? (reducedMotion ? 'entered' : 'entering') : 'exiting',
  }))

  useEffect(() => {
    let rafId = 0
    let timerId = 0

    setState(current => {
      const step = resolvePresenceStep(current, open, durationMs, reducedMotion)
      if (step.scheduleEnterFrame && typeof window !== 'undefined') {
        rafId = window.requestAnimationFrame(() => {
          setState(latest => (latest.mounted && latest.phase === 'entering'
            ? { mounted: true, phase: 'entered' }
            : latest))
        })
      }
      if (step.scheduleExitMs !== null && typeof window !== 'undefined') {
        timerId = window.setTimeout(() => {
          setState(latest => (latest.phase === 'exiting'
            ? { mounted: false, phase: 'exiting' }
            : latest))
        }, step.scheduleExitMs)
      }
      if (current.mounted === step.next.mounted && current.phase === step.next.phase) {
        return current
      }
      return step.next
    })

    return () => {
      if (rafId && typeof window !== 'undefined') window.cancelAnimationFrame(rafId)
      if (timerId && typeof window !== 'undefined') window.clearTimeout(timerId)
    }
  }, [open, durationMs, reducedMotion])

  return state
}
