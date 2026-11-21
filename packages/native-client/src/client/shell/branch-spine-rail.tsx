import {
  useCallback, useEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent, type RefObject,
} from 'react'
import {
  buildTrackGeometry, computeLitViewportSegment, MAIN_X,
  type RawTrackMeasurement, type TrackGeometry, type TrackWorkerStub,
} from './branch-track-geometry.ts'
import type { ActiveBranchView } from './branch-view-models.ts'
import type { SpineForkItem, SpineTurnItem, SpineWorkerItem } from './center-stream-model.ts'

export interface BranchSpineRailProps {
  readonly scrollRef: RefObject<HTMLDivElement | null>
  readonly contentRef: RefObject<HTMLDivElement | null>
  readonly items: readonly SpineTurnItem[]
  readonly forks: readonly SpineForkItem[]
  readonly workers?: readonly SpineWorkerItem[] | undefined
  readonly mode: 'main' | 'fork' | 'room'
  readonly originLabel?: string | undefined
  readonly scopeKey: string
  readonly onSelectBranchView?: ((view: ActiveBranchView) => void) | undefined
  readonly onReturnToOrigin?: (() => void) | undefined
}

interface SideActionItem {
  readonly id: string
  readonly kind: 'fork' | 'worker' | 'origin'
  readonly title: string
  readonly meta: string
  readonly y: number
  readonly workerState?: TrackWorkerStub['visualState'] | undefined
  readonly onActivate: () => void
}

const SCROLL_OFFSET_PX = 18
const EMPTY_WORKERS: readonly SpineWorkerItem[] = []

function easeInOutQuart(t: number): number {
  return t < 0.5 ? 8 * t ** 4 : 1 - (-2 * t + 2) ** 4 / 2
}

function WorkerEndpointGlyph({ x, y, state }: {
  readonly x: number; readonly y: number; readonly state: TrackWorkerStub['visualState']
}) {
  if (state === 'waiting_user') {
    return <circle cx={x} cy={y} r={3} className="ex-spine-rail__worker-glyph ex-spine-rail__worker-glyph--waiting" />
  }
  if (state === 'failed') {
    return <circle cx={x} cy={y} r={3} strokeWidth={1.5} className="ex-spine-rail__worker-glyph ex-spine-rail__worker-glyph--failed" />
  }
  if (state === 'unknown_pending_reconcile') {
    return (
      <circle
        cx={x} cy={y} r={3} strokeWidth={1.35} strokeDasharray="2 1.5"
        className="ex-spine-rail__worker-glyph ex-spine-rail__worker-glyph--reconcile"
      />
    )
  }
  if (state === 'running') {
    return (
      <g>
        <circle cx={x} cy={y} r={5.5} className="ex-spine-rail__worker-pulse" />
        <circle cx={x} cy={y} r={2.5} className="ex-spine-rail__worker-glyph ex-spine-rail__worker-glyph--running" />
      </g>
    )
  }
  if (state === 'completed') {
    return <circle cx={x} cy={y} r={2.25} className="ex-spine-rail__worker-glyph ex-spine-rail__worker-glyph--completed" />
  }
  return <circle cx={x} cy={y} r={2.25} strokeWidth={1.25} className="ex-spine-rail__worker-glyph ex-spine-rail__worker-glyph--inactive" />
}

function TrackSvgLayer({
  geometry, mode, expanded, activeIndex, hoveredNodeIndex, hoveredSideId, inViewIndices,
}: {
  readonly geometry: TrackGeometry
  readonly mode: 'main' | 'fork' | 'room'
  readonly expanded: boolean
  readonly activeIndex: number
  readonly hoveredNodeIndex: number | null
  readonly hoveredSideId: string | null
  readonly inViewIndices: ReadonlySet<number>
}) {
  const svgWidth = expanded ? 72 : 40
  return (
    <svg className="ex-spine-rail__svg" width={svgWidth} height={geometry.height} viewBox={`0 0 ${svgWidth} ${geometry.height}`} fill="none">
      <line
        x1={MAIN_X} y1={geometry.mainLineStartY} x2={MAIN_X} y2={geometry.mainLineEndY}
        strokeWidth={1.25} strokeLinecap="round" className="ex-spine-rail__main-line"
      />
      {mode === 'fork' && (
        <path
          d={`M 3 4 C 3 10 ${MAIN_X} 10 ${MAIN_X} ${geometry.mainLineStartY}`}
          strokeWidth={1.25} strokeLinecap="round" className="ex-spine-rail__fork-path"
        />
      )}
      {geometry.forks.map(fork => {
        const tipX = expanded ? fork.expandedTipX : fork.tipX
        const d = expanded ? fork.expandedPathD : fork.pathD
        const lit = hoveredSideId === `fork:${fork.branchId}`
        return (
          <g key={fork.branchId} data-lit={lit ? 'true' : 'false'}>
            <path d={d} pathLength={1} strokeWidth={lit ? 1.6 : 1.25} strokeLinecap="round" className="ex-spine-rail__fork-path" />
            <circle cx={tipX} cy={fork.tipY} r={lit ? 3 : 2.25} className="ex-spine-rail__fork-tip" />
          </g>
        )
      })}
      {geometry.workers.map(worker => {
        const tipX = expanded ? worker.expandedTipX : worker.tipX
        const outD = expanded ? worker.expandedOutPathD : worker.outPathD
        const joinD = expanded ? worker.expandedJoinPathD : worker.joinPathD
        const lit = hoveredSideId === `worker:${worker.workItemId}`
        return (
          <g key={worker.workItemId} data-worker-state={worker.visualState} data-lit={lit ? 'true' : 'false'}>
            <path
              d={outD} strokeWidth={lit ? 1.5 : 1.25} strokeLinecap="round" strokeDasharray="2 2"
              className={worker.visualState === 'running' ? 'ex-spine-rail__worker-path ex-spine-rail__worker-path--running' : 'ex-spine-rail__worker-path'}
            />
            {worker.isCompleted && joinD && (
              <path d={joinD} pathLength={1} strokeWidth={1.25} strokeLinecap="round" className="ex-spine-rail__worker-join" />
            )}
            <WorkerEndpointGlyph x={tipX} y={worker.tipY} state={worker.visualState} />
          </g>
        )
      })}
      {geometry.nodes.map((node, index) => {
        const isCurrent = index === activeIndex
        const isHovered = index === hoveredNodeIndex
        const isInView = inViewIndices.has(index)
        const botColor = !isCurrent && node.kind === 'bot' && node.speakerColor ? { fill: node.speakerColor } : undefined
        const suffix = isCurrent ? '--active' : isInView ? '--in-view' : ''
        return (
          <g key={node.turnId}>
            {(isCurrent || isHovered) && <circle cx={MAIN_X} cy={node.y} r={7} className="ex-spine-rail__node-halo" />}
            {node.kind === 'user' ? (
              <circle
                cx={MAIN_X} cy={node.y} r={isCurrent ? 3.5 : 2.75} strokeWidth={1.5}
                className={suffix ? `ex-spine-rail__node-user ex-spine-rail__node-user${suffix}` : 'ex-spine-rail__node-user'}
              />
            ) : (
              <circle
                cx={MAIN_X} cy={node.y} r={isCurrent ? 3.5 : 2.25} style={botColor}
                className={suffix ? `ex-spine-rail__node-bot ex-spine-rail__node-bot${suffix}` : 'ex-spine-rail__node-bot'}
              />
            )}
          </g>
        )
      })}
    </svg>
  )
}

export function BranchSpineRail({
  scrollRef, contentRef, items, forks, workers = EMPTY_WORKERS, mode,
  originLabel = '原对话', scopeKey, onSelectBranchView, onReturnToOrigin,
}: BranchSpineRailProps) {
  const navRef = useRef<HTMLElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const nodeBtnRefs = useRef<(HTMLButtonElement | null)[]>([])
  const laneBtnRefs = useRef<(HTMLButtonElement | null)[]>([])
  const tweenRef = useRef(0)

  const [measured, setMeasured] = useState<readonly RawTrackMeasurement[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [inViewIndices, setInViewIndices] = useState<ReadonlySet<number>>(() => new Set([0]))
  const [expanded, setExpanded] = useState(false)
  const [hoveredNodeIndex, setHoveredNodeIndex] = useState<number | null>(null)
  const [hoveredSideId, setHoveredSideId] = useState<string | null>(null)
  const [trackHeight, setTrackHeight] = useState(280)

  const visibleForks = useMemo(() => (mode === 'main' ? forks : []), [mode, forks])
  const visibleWorkers = useMemo(() => (mode === 'fork' ? EMPTY_WORKERS : workers), [mode, workers])

  const measure = useCallback(() => {
    const box = scrollRef.current
    const content = contentRef.current
    const track = trackRef.current
    if (!box || !content || !track || items.length === 0) {
      setMeasured([])
      return
    }
    const height = Math.max(track.clientHeight, 120)
    setTrackHeight(height)
    const scrollTop = box.scrollTop
    const maxScroll = Math.max(box.scrollHeight - box.clientHeight, 1)
    const boxTop = box.getBoundingClientRect().top - scrollTop
    const totalScrollHeight = Math.max(box.scrollHeight, 1)

    const nextMeasured: RawTrackMeasurement[] = []
    for (const item of items) {
      const el = content.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(item.turnId)}"]`)
      if (!el) continue
      const rect = el.getBoundingClientRect()
      const topAbs = rect.top + scrollTop - boxTop
      nextMeasured.push({
        turnId: item.turnId,
        label: item.label,
        kind: item.kind,
        speakerColor: item.speakerColor,
        at: Math.min(Math.max(topAbs - SCROLL_OFFSET_PX, 0), maxScroll),
        endAt: topAbs + rect.height,
        pos: Math.min(Math.max(topAbs / totalScrollHeight, 0.02), 0.96),
      })
    }
    setMeasured(nextMeasured)
  }, [scrollRef, contentRef, items])

  const geometry = useMemo(
    () => buildTrackGeometry({ trackHeight, measured, forks: visibleForks, workers: visibleWorkers }),
    [trackHeight, measured, visibleForks, visibleWorkers],
  )
  const litSegment = useMemo(
    () => computeLitViewportSegment(geometry.nodes, inViewIndices, activeIndex),
    [geometry.nodes, inViewIndices, activeIndex],
  )

  const syncViewportState = useCallback(() => {
    const box = scrollRef.current
    if (!box || geometry.nodes.length === 0) return
    const viewTop = box.scrollTop
    const viewBottom = viewTop + box.clientHeight
    const nextInView = new Set<number>()
    let nextActive = 0
    geometry.nodes.forEach((node, index) => {
      if (node.at <= viewTop + 28) nextActive = index
      if (node.endAt >= viewTop && node.at <= viewBottom) nextInView.add(index)
    })
    setActiveIndex(prev => (prev === nextActive ? prev : nextActive))
    setInViewIndices(nextInView)
  }, [scrollRef, geometry.nodes])

  useEffect(() => {
    measure()
    const box = scrollRef.current
    const content = contentRef.current
    const track = trackRef.current
    if (!box || !content || !track) return
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => measure()) : null
    observer?.observe(box); observer?.observe(content); observer?.observe(track)
    return () => observer?.disconnect()
  }, [measure, scopeKey, scrollRef, contentRef])

  useEffect(() => {
    syncViewportState()
    const box = scrollRef.current
    if (!box) return
    const onScroll = () => syncViewportState()
    const stopTween = () => { cancelAnimationFrame(tweenRef.current); tweenRef.current = 0 }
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

  const jumpToNode = useCallback((index: number) => {
    const box = scrollRef.current
    const target = geometry.nodes[index]
    if (!box || !target) return
    cancelAnimationFrame(tweenRef.current)
    const from = box.scrollTop
    const to = target.at
    const reduceMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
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
  }, [scrollRef, geometry.nodes])

  const sideActions = useMemo<readonly SideActionItem[]>(() => {
    if (mode === 'fork') {
      return [{
        id: '__origin_main__', kind: 'origin', title: `返回 ${originLabel}`,
        meta: '主线对话', y: 16, onActivate: () => onReturnToOrigin?.(),
      }]
    }
    const forkViewMap = new Map(visibleForks.map(fork => [fork.branchId, fork.targetView]))
    const workerViewMap = new Map(visibleWorkers.map(worker => [worker.workItemId, worker.targetView]))
    const combined: SideActionItem[] = []
    for (const fork of geometry.forks) {
      const targetView = forkViewMap.get(fork.branchId)
      if (targetView) {
        combined.push({
          id: `fork:${fork.branchId}`, kind: 'fork', title: fork.title, meta: fork.meta,
          y: fork.tipY, onActivate: () => onSelectBranchView?.(targetView),
        })
      }
    }
    for (const worker of geometry.workers) {
      const targetView = workerViewMap.get(worker.workItemId)
      if (targetView) {
        combined.push({
          id: `worker:${worker.workItemId}`, kind: 'worker', title: worker.title, meta: worker.statusLabel,
          y: worker.tipY, workerState: worker.visualState, onActivate: () => onSelectBranchView?.(targetView),
        })
      }
    }
    combined.sort((a, b) => a.y - b.y)
    let lastLabelY = -Infinity
    return combined.map(entry => {
      const clampedY = Math.min(Math.max(entry.y, lastLabelY + 36, 14), Math.max(geometry.height - 34, 14))
      lastLabelY = clampedY
      return { ...entry, y: clampedY }
    })
  }, [mode, originLabel, onReturnToOrigin, geometry.forks, geometry.workers, geometry.height, visibleForks, visibleWorkers, onSelectBranchView])

  const handleNodeKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      const next = Math.min(index + 1, geometry.nodes.length - 1)
      nodeBtnRefs.current[next]?.focus(); setHoveredNodeIndex(next)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      const next = Math.max(index - 1, 0)
      nodeBtnRefs.current[next]?.focus(); setHoveredNodeIndex(next)
    } else if (event.key === 'ArrowRight' && sideActions.length > 0) {
      event.preventDefault(); setExpanded(true)
      window.requestAnimationFrame(() => laneBtnRefs.current[0]?.focus())
    } else if (event.key === 'Escape') {
      event.preventDefault(); setExpanded(false); setHoveredNodeIndex(null); setHoveredSideId(null)
    }
  }

  const handleLaneKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault(); laneBtnRefs.current[Math.min(index + 1, sideActions.length - 1)]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault(); laneBtnRefs.current[Math.max(index - 1, 0)]?.focus()
    } else if (event.key === 'ArrowLeft' || event.key === 'Escape') {
      event.preventDefault(); setExpanded(false); setHoveredSideId(null)
      nodeBtnRefs.current[Math.max(0, activeIndex)]?.focus()
    }
  }

  if (items.length === 0) return null
  const hoveredNode = hoveredNodeIndex !== null ? geometry.nodes[hoveredNodeIndex] : null

  return (
    <nav
      ref={navRef}
      className="ex-spine-rail"
      aria-label="对话轨道"
      data-branch-spine-rail="true"
      data-mode={mode}
      data-expanded={expanded ? 'true' : 'false'}
      onPointerEnter={() => setExpanded(true)}
      onPointerLeave={() => { setExpanded(false); setHoveredNodeIndex(null); setHoveredSideId(null) }}
      onBlur={event => {
        if (!navRef.current?.contains(event.relatedTarget as Node | null)) {
          setExpanded(false); setHoveredNodeIndex(null); setHoveredSideId(null)
        }
      }}
    >
      <div ref={trackRef} className="ex-spine-rail__track">
        <div className="ex-spine-rail__canvas" aria-hidden="true">
          {litSegment.visible && (
            <span
              className="ex-spine-rail__lit-bar"
              style={{ transform: `translateY(${litSegment.y}px) scaleY(${litSegment.height})` }}
            />
          )}
          <TrackSvgLayer
            geometry={geometry} mode={mode} expanded={expanded} activeIndex={activeIndex}
            hoveredNodeIndex={hoveredNodeIndex} hoveredSideId={hoveredSideId} inViewIndices={inViewIndices}
          />
        </div>

        {geometry.nodes.map((node, index) => {
          const isCurrent = index === activeIndex
          const state = isCurrent ? 'active' : inViewIndices.has(index) ? 'in-view' : 'rest'
          return (
            <button
              key={node.turnId}
              ref={el => { nodeBtnRefs.current[index] = el }}
              type="button"
              className="ex-spine-rail__node-btn"
              data-state={state}
              data-track-node-index={index}
              aria-label={`定位到第 ${index + 1} 轮：${node.label}`}
              aria-current={isCurrent ? 'location' : undefined}
              tabIndex={isCurrent ? 0 : -1}
              style={{ transform: `translateY(${node.y}px) translateY(-50%)` }}
              onPointerEnter={() => setHoveredNodeIndex(index)}
              onFocus={() => { setExpanded(true); setHoveredNodeIndex(index) }}
              onKeyDown={event => handleNodeKeyDown(index, event)}
              onClick={() => jumpToNode(index)}
            />
          )
        })}

        {expanded && hoveredNode && hoveredSideId === null && (
          <div
            className="ex-spine-rail__preview"
            style={{ transform: `translateY(${Math.min(Math.max(hoveredNode.y, 16), Math.max(geometry.height - 24, 16))}px) translateY(-50%)` }}
            aria-hidden="true"
          >
            {hoveredNode.label}
          </div>
        )}

        {sideActions.length > 0 && (
          <div className="ex-spine-rail__lanes" aria-hidden={!expanded}>
            {sideActions.map((entry, idx) => (
              <div
                key={entry.id}
                className="ex-spine-rail__lane-item"
                data-lane-kind={entry.kind}
                data-worker-state={entry.workerState}
                data-highlighted={hoveredSideId === entry.id ? 'true' : 'false'}
                style={{ transform: `translateY(${entry.y}px) translateY(-50%)`, '--ex-branch-delay': `${idx * 32}ms` } as CSSProperties}
              >
                <button
                  ref={el => { laneBtnRefs.current[idx] = el }}
                  type="button"
                  className="ex-spine-rail__lane-btn"
                  tabIndex={expanded ? 0 : -1}
                  onPointerEnter={() => setHoveredSideId(entry.id)}
                  onPointerLeave={() => setHoveredSideId(null)}
                  onFocus={() => { setExpanded(true); setHoveredSideId(entry.id) }}
                  onKeyDown={event => handleLaneKeyDown(idx, event)}
                  onClick={entry.onActivate}
                >
                  <span className="ex-spine-rail__lane-title">{entry.title}</span>
                  <span className="ex-spine-rail__lane-meta ex-tabular">{entry.meta}</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </nav>
  )
}
