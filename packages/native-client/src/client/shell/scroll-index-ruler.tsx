import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import { useReducedMotion } from '../rail/spring.ts'
import type { SpineTurnItem } from './center-stream-model.ts'
import {
  computeGaussianWaveScale,
  computeProportionalRatios,
  findNearestTickIndex,
  parseTurnPreview,
  SCROLL_RULER_MIN_ITEMS,
  SCROLL_RULER_SIGMA_PX,
} from './motion-math.ts'

export {
  computeGaussianWaveScale,
  computeProportionalRatios,
  findNearestTickIndex,
  parseTurnPreview,
  SCROLL_RULER_MIN_ITEMS,
  SCROLL_RULER_SIGMA_PX,
}

const TRACK_PAD_PX = 8
const SCROLL_TOP_OFFSET_PX = 18

export interface RulerTick {
  readonly turnId: string
  readonly speaker: string
  readonly snippet: string
  readonly kind: SpineTurnItem['kind']
  /** Target scrollTop inside scrollRef. */
  readonly scrollAt: number
  /** Bottom offset inside scroll content for viewport intersection. */
  readonly endAt: number
  /** Proportional vertical ratio in [0, 1]. */
  readonly ratio: number
}

export interface ScrollIndexRulerProps {
  readonly scrollRef: RefObject<HTMLDivElement | null>
  readonly contentRef: RefObject<HTMLDivElement | null>
  readonly items: readonly SpineTurnItem[]
  readonly scopeKey: string
}

export function ScrollIndexRuler({
  scrollRef,
  contentRef,
  items,
  scopeKey,
}: ScrollIndexRulerProps) {
  const reducedMotion = useReducedMotion()
  const trackRef = useRef<HTMLDivElement>(null)
  const tickRefs = useRef<(HTMLButtonElement | null)[]>([])
  const scrollRafRef = useRef(0)
  const waveRafRef = useRef(0)
  const pointerYRef = useRef<number | null>(null)
  const draggingRef = useRef(false)

  const [ticks, setTicks] = useState<readonly RulerTick[]>([])
  const [trackHeight, setTrackHeight] = useState(240)
  const [activeIndex, setActiveIndex] = useState(0)
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)

  const visible = items.length >= SCROLL_RULER_MIN_ITEMS

  const measure = useCallback(() => {
    const box = scrollRef.current
    const content = contentRef.current
    const track = trackRef.current
    if (!visible || !box || !content || !track) {
      setTicks([])
      return
    }
    const nextTrackH = Math.max(track.clientHeight, 96)
    setTrackHeight(nextTrackH)

    const scrollTop = box.scrollTop
    const maxScroll = Math.max(box.scrollHeight - box.clientHeight, 1)
    const boxTop = box.getBoundingClientRect().top - scrollTop
    const raw: {
      readonly item: SpineTurnItem
      readonly topAbs: number
      readonly height: number
    }[] = []

    for (const item of items) {
      const el = content.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(item.turnId)}"]`)
      if (!el) continue
      const rect = el.getBoundingClientRect()
      raw.push({ item, topAbs: rect.top + scrollTop - boxTop, height: rect.height })
    }

    const ratios = computeProportionalRatios(
      raw.map(entry => entry.topAbs),
      box.scrollHeight,
    )

    const nextTicks: RulerTick[] = raw.map((entry, idx) => {
      const parsed = parseTurnPreview(entry.item.label)
      return {
        turnId: entry.item.turnId,
        speaker: parsed.speaker,
        snippet: parsed.snippet,
        kind: entry.item.kind,
        scrollAt: Math.min(Math.max(entry.topAbs - SCROLL_TOP_OFFSET_PX, 0), maxScroll),
        endAt: entry.topAbs + entry.height,
        ratio: ratios[idx] ?? 0,
      }
    })
    setTicks(nextTicks)
  }, [visible, scrollRef, contentRef, items])

  const tickYs = useMemo(() => {
    const usable = Math.max(trackHeight - TRACK_PAD_PX * 2, 1)
    return ticks.map(tick => TRACK_PAD_PX + tick.ratio * usable)
  }, [ticks, trackHeight])

  const syncActiveFromScroll = useCallback(() => {
    const box = scrollRef.current
    if (!box || ticks.length === 0) return
    const viewTop = box.scrollTop + 36
    let nextActive = 0
    for (let i = 0; i < ticks.length; i += 1) {
      if (ticks[i]!.scrollAt <= viewTop) nextActive = i
      else break
    }
    setActiveIndex(prev => (prev === nextActive ? prev : nextActive))
  }, [scrollRef, ticks])

  useEffect(() => {
    measure()
    if (!visible) return
    const box = scrollRef.current
    const content = contentRef.current
    const track = trackRef.current
    if (!box || !content || !track || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measure())
    observer.observe(box)
    observer.observe(content)
    observer.observe(track)
    return () => observer.disconnect()
  }, [measure, visible, scopeKey, scrollRef, contentRef])

  useEffect(() => {
    syncActiveFromScroll()
    const box = scrollRef.current
    if (!visible || !box) return
    const onScroll = () => {
      if (scrollRafRef.current) return
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = 0
        syncActiveFromScroll()
      })
    }
    box.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      box.removeEventListener('scroll', onScroll)
      if (scrollRafRef.current) {
        window.cancelAnimationFrame(scrollRafRef.current)
        scrollRafRef.current = 0
      }
    }
  }, [syncActiveFromScroll, visible, scrollRef])

  const resetTickScales = useCallback(() => {
    for (let i = 0; i < ticks.length; i += 1) {
      const btn = tickRefs.current[i]
      if (!btn) continue
      const bar = btn.firstElementChild as HTMLElement | null
      if (bar) bar.style.removeProperty('--ex-tick-wave')
    }
  }, [ticks.length])

  const applyGaussianWave = useCallback((pointerY: number | null) => {
    if (pointerY === null || reducedMotion) {
      resetTickScales()
      return
    }
    for (let i = 0; i < tickYs.length; i += 1) {
      const btn = tickRefs.current[i]
      if (!btn) continue
      const bar = btn.firstElementChild as HTMLElement | null
      if (!bar) continue
      const base = i === activeIndex ? 1.55 : 1
      const scale = computeGaussianWaveScale(tickYs[i]! - pointerY, SCROLL_RULER_SIGMA_PX, base, 2.75)
      bar.style.setProperty('--ex-tick-wave', scale.toFixed(3))
    }
  }, [tickYs, activeIndex, reducedMotion, resetTickScales])

  useEffect(() => () => {
    if (waveRafRef.current) window.cancelAnimationFrame(waveRafRef.current)
  }, [])

  const scrollToTick = useCallback((index: number, instant: boolean) => {
    const box = scrollRef.current
    const target = ticks[index]
    if (!box || !target) return
    setActiveIndex(index)
    if (instant || reducedMotion) {
      box.scrollTop = target.scrollAt
      return
    }
    if (typeof box.scrollTo === 'function') {
      box.scrollTo({ top: target.scrollAt, behavior: 'smooth' })
    } else {
      box.scrollTop = target.scrollAt
    }
  }, [scrollRef, ticks, reducedMotion])

  const handlePointerAt = useCallback((clientY: number, scrub: boolean) => {
    const track = trackRef.current
    if (!track || tickYs.length === 0) return
    const rect = track.getBoundingClientRect()
    const localY = Math.min(Math.max(clientY - rect.top, 0), rect.height)
    pointerYRef.current = localY
    const nearest = findNearestTickIndex(tickYs, localY)
    setHoveredIndex(prev => (prev === nearest ? prev : nearest))
    if (!waveRafRef.current) {
      waveRafRef.current = window.requestAnimationFrame(() => {
        waveRafRef.current = 0
        applyGaussianWave(pointerYRef.current)
      })
    }
    if (scrub && nearest >= 0) scrollToTick(nearest, true)
  }, [tickYs, applyGaussianWave, scrollToTick])

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    handlePointerAt(event.clientY, draggingRef.current)
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    draggingRef.current = true
    setDragging(true)
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Synthetic pointer events in tests may not support capture.
    }
    handlePointerAt(event.clientY, true)
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return
    draggingRef.current = false
    setDragging(false)
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // Ignore release when not captured.
    }
  }

  const handlePointerLeave = () => {
    if (draggingRef.current) return
    pointerYRef.current = null
    setHoveredIndex(null)
    resetTickScales()
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (ticks.length === 0) return
    const current = hoveredIndex ?? activeIndex
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      const next = Math.min(ticks.length - 1, current + 1)
      setHoveredIndex(next)
      scrollToTick(next, false)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      const next = Math.max(0, current - 1)
      setHoveredIndex(next)
      scrollToTick(next, false)
    } else if (event.key === 'Home') {
      event.preventDefault()
      setHoveredIndex(0)
      scrollToTick(0, false)
    } else if (event.key === 'End') {
      event.preventDefault()
      const last = ticks.length - 1
      setHoveredIndex(last)
      scrollToTick(last, false)
    }
  }

  if (!visible) return null

  const previewTick = hoveredIndex !== null ? ticks[hoveredIndex] : null
  const previewY = hoveredIndex !== null ? (tickYs[hoveredIndex] ?? 0) : 0

  return (
    <nav
      className="ex-scroll-ruler"
      data-scroll-index-ruler="true"
      data-dragging={dragging ? 'true' : 'false'}
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      aria-label="对话位置刻度条"
    >
      <div
        ref={trackRef}
        className="ex-scroll-ruler__track"
        tabIndex={0}
        role="slider"
        aria-label="拖动或点击跳转对话位置"
        aria-orientation="vertical"
        aria-valuemin={1}
        aria-valuemax={Math.max(ticks.length, 1)}
        aria-valuenow={Math.min(activeIndex + 1, Math.max(ticks.length, 1))}
        onPointerMove={handlePointerMove}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onBlur={handlePointerLeave}
        onKeyDown={handleKeyDown}
      >
        {ticks.map((tick, idx) => {
          const isActive = idx === activeIndex
          const isHovered = idx === hoveredIndex
          return (
            <button
              key={tick.turnId}
              ref={el => { tickRefs.current[idx] = el }}
              type="button"
              tabIndex={-1}
              className="ex-scroll-ruler__tick"
              data-ruler-tick={tick.turnId}
              data-active={isActive ? 'true' : 'false'}
              data-hovered={isHovered ? 'true' : 'false'}
              data-kind={tick.kind}
              aria-label={tick.snippet ? `${tick.speaker} · ${tick.snippet}` : tick.speaker}
              style={{ '--ex-tick-y': `${(tickYs[idx] ?? 0).toFixed(1)}px` } as CSSProperties}
              onClick={event => {
                event.stopPropagation()
                scrollToTick(idx, false)
              }}
            >
              <span className="ex-scroll-ruler__bar" aria-hidden="true" />
            </button>
          )
        })}

        <div
          className="ex-scroll-ruler__preview"
          data-visible={previewTick ? 'true' : 'false'}
          role="status"
          aria-live="polite"
          style={{ '--ex-preview-y': `${previewY.toFixed(1)}px` } as CSSProperties}
        >
          {previewTick && (
            <>
              <span className="ex-scroll-ruler__preview-speaker">{previewTick.speaker}</span>
              {previewTick.snippet && (
                <>
                  <span className="ex-scroll-ruler__preview-sep" aria-hidden="true">·</span>
                  <span className="ex-scroll-ruler__preview-snippet">{previewTick.snippet}</span>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </nav>
  )
}
