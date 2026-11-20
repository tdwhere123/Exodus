import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import type { ActiveBranchView } from './branch-view-models.ts'
import type { SpineForkItem, SpineTurnItem } from './center-stream-model.ts'

export interface BranchSpineRailProps {
  readonly scrollRef: RefObject<HTMLDivElement | null>
  readonly contentRef: RefObject<HTMLDivElement | null>
  readonly items: readonly SpineTurnItem[]
  readonly forks: readonly SpineForkItem[]
  readonly mode: 'main' | 'fork' | 'room'
  readonly originLabel?: string | undefined
  readonly scopeKey: string
  readonly onSelectBranchView?: ((view: ActiveBranchView) => void) | undefined
  readonly onReturnToOrigin?: (() => void) | undefined
}

interface MeasuredTick {
  readonly turnId: string
  readonly label: string
  readonly kind: 'user' | 'bot'
  readonly at: number
  readonly endAt: number
  readonly pos: number
}

interface MergedTickView {
  readonly turnId: string
  readonly turnIds: readonly string[]
  readonly label: string
  readonly kind: 'user' | 'bot'
  readonly at: number
  readonly endAt: number
  readonly pos: number
  readonly topPx: number
}

const MIN_TICK_GAP_PX = 3
const SCROLL_OFFSET_PX = 18

function easeInOutQuart(t: number): number {
  return t < 0.5 ? 8 * t ** 4 : 1 - (-2 * t + 2) ** 4 / 2
}

export function BranchSpineRail({
  scrollRef,
  contentRef,
  items,
  forks,
  mode,
  originLabel = '原对话',
  scopeKey,
  onSelectBranchView,
  onReturnToOrigin,
}: BranchSpineRailProps) {
  const navRef = useRef<HTMLElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const tickBtnRefs = useRef<(HTMLButtonElement | null)[]>([])
  const branchBtnRefs = useRef<(HTMLButtonElement | null)[]>([])
  const tweenRef = useRef(0)

  const [ticks, setTicks] = useState<readonly MergedTickView[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [inViewIndices, setInViewIndices] = useState<ReadonlySet<number>>(() => new Set([0]))
  const [expanded, setExpanded] = useState(false)
  const [hoveredTickIndex, setHoveredTickIndex] = useState<number | null>(null)
  const [hoveredBranchId, setHoveredBranchId] = useState<string | null>(null)
  const [trackHeight, setTrackHeight] = useState(280)

  const visibleForks = useMemo(
    () => (mode === 'main' ? forks : []),
    [mode, forks],
  )

  const measure = useCallback(() => {
    const box = scrollRef.current
    const content = contentRef.current
    const track = trackRef.current
    if (!box || !content || !track || items.length === 0) {
      setTicks([])
      return
    }

    const height = Math.max(track.clientHeight, 120)
    setTrackHeight(height)
    const scrollTop = box.scrollTop
    const maxScroll = Math.max(box.scrollHeight - box.clientHeight, 1)
    const boxTop = box.getBoundingClientRect().top - scrollTop
    const totalScrollHeight = Math.max(box.scrollHeight, 1)

    const measured: MeasuredTick[] = []
    for (const item of items) {
      const el = content.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(item.turnId)}"]`)
      if (!el) continue
      const rect = el.getBoundingClientRect()
      const topAbs = rect.top + scrollTop - boxTop
      const at = Math.min(Math.max(topAbs - SCROLL_OFFSET_PX, 0), maxScroll)
      const endAt = topAbs + rect.height
      const pos = Math.min(Math.max(topAbs / totalScrollHeight, 0.02), 0.96)
      measured.push({
        turnId: item.turnId,
        label: item.label,
        kind: item.kind,
        at,
        endAt,
        pos,
      })
    }

    const merged: MergedTickView[] = []
    for (const m of measured) {
      const topPx = m.pos * height
      const last = merged[merged.length - 1]
      if (last && topPx - last.topPx < MIN_TICK_GAP_PX) {
        merged[merged.length - 1] = {
          ...last,
          turnIds: [...last.turnIds, m.turnId],
          endAt: Math.max(last.endAt, m.endAt),
        }
      } else {
        merged.push({
          turnId: m.turnId,
          turnIds: [m.turnId],
          label: m.label,
          kind: m.kind,
          at: m.at,
          endAt: m.endAt,
          pos: m.pos,
          topPx,
        })
      }
    }
    setTicks(merged)
  }, [scrollRef, contentRef, items])

  const syncViewportState = useCallback(() => {
    const box = scrollRef.current
    if (!box || ticks.length === 0) return
    const viewTop = box.scrollTop
    const viewBottom = viewTop + box.clientHeight
    const nextInView = new Set<number>()
    let nextActive = 0

    ticks.forEach((tick, index) => {
      if (tick.at <= viewTop + 28) nextActive = index
      if (tick.endAt >= viewTop && tick.at <= viewBottom) nextInView.add(index)
    })

    setActiveIndex(prev => (prev === nextActive ? prev : nextActive))
    setInViewIndices(nextInView)
  }, [scrollRef, ticks])

  useEffect(() => {
    measure()
    const box = scrollRef.current
    const content = contentRef.current
    const track = trackRef.current
    if (!box || !content || !track) return

    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => measure())
      : null
    observer?.observe(box)
    observer?.observe(content)
    observer?.observe(track)
    return () => observer?.disconnect()
  }, [measure, scopeKey, scrollRef, contentRef])

  useEffect(() => {
    syncViewportState()
    const box = scrollRef.current
    if (!box) return
    const onScroll = () => syncViewportState()
    const stopTween = () => {
      cancelAnimationFrame(tweenRef.current)
      tweenRef.current = 0
    }
    box.addEventListener('scroll', onScroll, { passive: true })
    box.addEventListener('wheel', stopTween, { passive: true })
    box.addEventListener('touchstart', stopTween, { passive: true })
    return () => {
      stopTween()
      box.removeEventListener('scroll', onScroll)
      box.removeEventListener('wheel', stopTween)
      box.removeEventListener('touchstart', stopTween)
    }
  }, [syncViewportState, scrollRef])

  const jumpToTick = useCallback((index: number) => {
    const box = scrollRef.current
    const target = ticks[index]
    if (!box || !target) return
    cancelAnimationFrame(tweenRef.current)
    const from = box.scrollTop
    const to = target.at
    const reduceMotion = typeof window !== 'undefined'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduceMotion || Math.abs(to - from) < 2) {
      box.scrollTop = to
      return
    }
    const duration = Math.min(Math.max(240 + Math.abs(to - from) * 0.12, 260), 560)
    const begin = performance.now()
    const step = (now: number) => {
      const t = Math.min((now - begin) / duration, 1)
      box.scrollTop = from + (to - from) * easeInOutQuart(t)
      tweenRef.current = t < 1 ? requestAnimationFrame(step) : 0
    }
    tweenRef.current = requestAnimationFrame(step)
  }, [scrollRef, ticks])

  const forkBindings = useMemo(() => {
    if (mode === 'fork') {
      return [{
        branchId: '__origin_main__',
        title: `返回 ${originLabel}`,
        meta: '主线对话',
        anchorTopPx: 14,
        onActivate: () => onReturnToOrigin?.(),
      }]
    }
    return visibleForks.map((fork, idx) => {
      const matchedTick = fork.cutPointTurnId
        ? ticks.find(t => t.turnIds.includes(fork.cutPointTurnId!))
        : undefined
      const fallbackTick = ticks[Math.min(idx + 1, Math.max(0, ticks.length - 1))]
      const anchorTopPx = (matchedTick ?? fallbackTick)?.topPx ?? (36 + idx * 54)
      return {
        branchId: fork.branchId,
        title: fork.title,
        meta: `${fork.turnCount} 轮 · ${fork.updatedAtLabel}`,
        anchorTopPx,
        onActivate: () => onSelectBranchView?.(fork.targetView),
      }
    })
  }, [mode, originLabel, onReturnToOrigin, visibleForks, ticks, onSelectBranchView])

  const forkAnchorTurnIds = useMemo(() => {
    const set = new Set<string>()
    if (mode !== 'main') return set
    visibleForks.forEach((fork, idx) => {
      const matched = fork.cutPointTurnId
        ? ticks.find(t => t.turnIds.includes(fork.cutPointTurnId!))
        : undefined
      const target = matched ?? ticks[Math.min(idx + 1, Math.max(0, ticks.length - 1))]
      if (target) set.add(target.turnId)
    })
    return set
  }, [mode, visibleForks, ticks])

  const handleTickKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      const next = Math.min(index + 1, ticks.length - 1)
      tickBtnRefs.current[next]?.focus()
      setHoveredTickIndex(next)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      const next = Math.max(index - 1, 0)
      tickBtnRefs.current[next]?.focus()
      setHoveredTickIndex(next)
    } else if (event.key === 'ArrowRight' && forkBindings.length > 0) {
      event.preventDefault()
      setExpanded(true)
      window.requestAnimationFrame(() => branchBtnRefs.current[0]?.focus())
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setExpanded(false)
      setHoveredTickIndex(null)
      setHoveredBranchId(null)
    }
  }

  const handleBranchKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      branchBtnRefs.current[Math.min(index + 1, forkBindings.length - 1)]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      branchBtnRefs.current[Math.max(index - 1, 0)]?.focus()
    } else if (event.key === 'ArrowLeft' || event.key === 'Escape') {
      event.preventDefault()
      setExpanded(false)
      setHoveredBranchId(null)
      tickBtnRefs.current[Math.max(0, activeIndex)]?.focus()
    }
  }

  if (items.length === 0) return null

  const activeTick = hoveredTickIndex !== null ? ticks[hoveredTickIndex] : null

  return (
    <nav
      ref={navRef}
      className="ex-spine-rail"
      aria-label="对话轨道"
      data-branch-spine-rail="true"
      data-mode={mode}
      data-expanded={expanded ? 'true' : 'false'}
      onPointerEnter={() => setExpanded(true)}
      onPointerLeave={() => {
        setExpanded(false)
        setHoveredTickIndex(null)
        setHoveredBranchId(null)
      }}
      onBlur={event => {
        if (!navRef.current?.contains(event.relatedTarget as Node | null)) {
          setExpanded(false)
          setHoveredTickIndex(null)
          setHoveredBranchId(null)
        }
      }}
    >
      <div ref={trackRef} className="ex-spine-rail__track">
        <span className="ex-spine-rail__line" aria-hidden="true" />

        {mode === 'fork' && (
          <svg
            className="ex-spine-rail__origin-hook"
            viewBox="0 0 16 18"
            width={16}
            height={18}
            fill="none"
            aria-hidden="true"
          >
            <path d="M2 2 C2 10 8.5 10 8.5 18" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
          </svg>
        )}

        {ticks.map((tick, index) => {
          const isCurrent = index === activeIndex
          const isInView = inViewIndices.has(index)
          const hasFork = forkAnchorTurnIds.has(tick.turnId)
          const state = isCurrent ? 'active' : isInView ? 'in-view' : 'rest'

          return (
            <button
              key={tick.turnId}
              ref={el => { tickBtnRefs.current[index] = el }}
              type="button"
              className="ex-spine-rail__tick"
              data-state={state}
              data-tick-index={index}
              aria-label={`定位到第 ${index + 1} 轮：${tick.label}`}
              aria-current={isCurrent ? 'location' : undefined}
              tabIndex={index === activeIndex ? 0 : -1}
              style={{ top: `${tick.topPx.toFixed(1)}px` }}
              onPointerEnter={() => setHoveredTickIndex(index)}
              onFocus={() => {
                setExpanded(true)
                setHoveredTickIndex(index)
              }}
              onKeyDown={event => handleTickKeyDown(index, event)}
              onClick={() => jumpToTick(index)}
            >
              <span className="ex-spine-rail__bar" aria-hidden="true" />
              {hasFork && <span className="ex-spine-rail__fork-dot" aria-hidden="true" />}
            </button>
          )
        })}

        {expanded && activeTick && hoveredBranchId === null && (
          <div
            className="ex-spine-rail__preview"
            style={{ top: `${Math.min(Math.max(activeTick.topPx, 12), trackHeight - 24).toFixed(1)}px` }}
            aria-hidden="true"
          >
            {activeTick.label}
          </div>
        )}

        {forkBindings.length > 0 && (
          <div className="ex-spine-rail__branches" aria-hidden={!expanded}>
            {forkBindings.map((branch, idx) => {
              const isFocusedBranch = hoveredBranchId === branch.branchId
              const topPx = Math.min(Math.max(branch.anchorTopPx, 10), Math.max(trackHeight - 44, 16))
              const staggerStyle = {
                top: `${topPx.toFixed(1)}px`,
                '--ex-branch-delay': `${idx * 30}ms`,
              } as CSSProperties

              return (
                <div
                  key={branch.branchId}
                  className="ex-spine-rail__branch"
                  data-branch-id={branch.branchId}
                  data-highlighted={isFocusedBranch ? 'true' : 'false'}
                  style={staggerStyle}
                >
                  <svg
                    className="ex-spine-rail__arc"
                    viewBox="0 0 22 26"
                    width={22}
                    height={26}
                    fill="none"
                    aria-hidden="true"
                  >
                    <path d="M1 1 C15 1 15 10 15 24" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
                  </svg>
                  <button
                    ref={el => { branchBtnRefs.current[idx] = el }}
                    type="button"
                    className="ex-spine-rail__branch-btn"
                    tabIndex={expanded ? 0 : -1}
                    onPointerEnter={() => setHoveredBranchId(branch.branchId)}
                    onPointerLeave={() => setHoveredBranchId(null)}
                    onFocus={() => {
                      setExpanded(true)
                      setHoveredBranchId(branch.branchId)
                    }}
                    onKeyDown={event => handleBranchKeyDown(idx, event)}
                    onClick={branch.onActivate}
                  >
                    <span className="ex-spine-rail__branch-title">{branch.title}</span>
                    <span className="ex-spine-rail__branch-meta ex-tabular">{branch.meta}</span>
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </nav>
  )
}
