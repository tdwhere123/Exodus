import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent, type RefObject,
} from 'react'
import {
  buildBackgroundRows, buildForegroundRows, buildTrackGeometry, computeLitViewportSegment,
  MAIN_X, PARENT_LANE_X, WORKER_LANE_X,
  type RawTrackMeasurement, type TrackGeometry,
} from './branch-track-geometry.ts'
import { BranchTrackPanel, type TrackPanelReadout } from './branch-track-panel.tsx'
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
  /** Fork mode: title of the foreground lane the user is currently walking. */
  readonly currentLabel?: string | undefined
  readonly scopeKey: string
  readonly onSelectBranchView?: ((view: ActiveBranchView) => void) | undefined
  readonly onReturnToOrigin?: (() => void) | undefined
}

const SCROLL_OFFSET_PX = 18
const EMPTY_WORKERS: readonly SpineWorkerItem[] = []

function easeInOutQuart(t: number): number {
  return t < 0.5 ? 8 * t ** 4 : 1 - (-2 * t + 2) ** 4 / 2
}

/** Rest layer: the current foreground spine plus at most two non-colliding cues. */
function TrackSvgLayer({
  geometry, activeIndex, focusNodeIndex, highlightTurnId, hoveredSideId, inViewIndices,
}: {
  readonly geometry: TrackGeometry
  readonly activeIndex: number
  readonly focusNodeIndex: number | null
  readonly highlightTurnId: string | null
  readonly hoveredSideId: string | null
  readonly inViewIndices: ReadonlySet<number>
}) {
  const lane = geometry.backgroundLane
  const laneLit = Boolean(lane && hoveredSideId && lane.workItemIds.some(id => hoveredSideId === `worker:${id}`))
  return (
    <svg className="ex-spine-rail__svg" width={28} height={geometry.height} viewBox={`0 0 28 ${geometry.height}`} fill="none">
      {geometry.parentCut && (
        <g data-track-parent-cut="true">
          <path d={geometry.parentCut.parentPathD} className="ex-spine-rail__parent-lane" />
          <path d={geometry.parentCut.branchPathD} className="ex-spine-rail__parent-branch" />
          <circle cx={PARENT_LANE_X} cy={geometry.parentCut.cutY} r={2.25} className="ex-spine-rail__cut-dot" />
        </g>
      )}
      <line
        x1={MAIN_X} y1={geometry.mainLineStartY} x2={MAIN_X} y2={geometry.mainLineEndY}
        strokeLinecap="round" className="ex-spine-rail__main-line"
      />
      {geometry.forkMarks.map(mark => {
        const lit = Boolean(hoveredSideId && mark.branchIds.some(id => hoveredSideId === `fork:${id}`))
        return (
          <g key={mark.anchorTurnId} data-track-fork-mark={mark.anchorTurnId} data-lit={lit ? 'true' : 'false'}>
            <path d={mark.pathD} strokeLinecap="round" className="ex-spine-rail__fork-mark" />
            <circle cx={mark.tipX} cy={mark.tipY} r={lit ? 2.6 : 2} className="ex-spine-rail__fork-tip" />
          </g>
        )
      })}
      {lane && (
        <g data-track-background-lane={lane.state} data-lit={laneLit ? 'true' : 'false'}>
          <path d={lane.outPathD} strokeDasharray="2 2" strokeLinecap="round" className="ex-spine-rail__worker-out" />
          <path d={lane.runPathD} strokeDasharray="2 2" strokeLinecap="round" className="ex-spine-rail__worker-run" />
          {lane.state === 'running' && <circle cx={WORKER_LANE_X} cy={lane.endY} r={5} className="ex-spine-rail__worker-pulse" />}
          <circle
            cx={WORKER_LANE_X} cy={lane.endY} r={2.5}
            strokeDasharray={lane.state === 'unknown_pending_reconcile' ? '2 1.5' : undefined}
            className="ex-track-worker-glyph" data-state={lane.state}
          />
        </g>
      )}
      {geometry.nodes.map((node, index) => {
        const isCurrent = index === activeIndex
        const isFocused = index === focusNodeIndex || (highlightTurnId !== null && node.turnIds.includes(highlightTurnId))
        const state = isCurrent ? 'active' : inViewIndices.has(index) ? 'in-view' : 'rest'
        const botColor = !isCurrent && node.kind === 'bot' && node.speakerColor ? { fill: node.speakerColor } : undefined
        return (
          <g key={node.turnId}>
            {(isCurrent || isFocused) && <circle cx={MAIN_X} cy={node.y} r={6.5} className="ex-spine-rail__node-halo" />}
            <circle
              cx={MAIN_X} cy={node.y} r={isCurrent ? 3.25 : node.kind === 'user' ? 2.6 : 2.2}
              strokeWidth={node.kind === 'user' ? 1.4 : 0} style={botColor}
              className={`ex-spine-rail__node ex-spine-rail__node--${node.kind}`} data-state={state}
            />
          </g>
        )
      })}
    </svg>
  )
}

export function BranchSpineRail({
  scrollRef, contentRef, items, forks, workers = EMPTY_WORKERS, mode,
  originLabel = '原对话', currentLabel = '当前分支', scopeKey, onSelectBranchView, onReturnToOrigin,
}: BranchSpineRailProps) {
  const navRef = useRef<HTMLElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const nodeBtnRefs = useRef<(HTMLButtonElement | null)[]>([])
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([])
  const panelRef = useRef<HTMLDivElement>(null)
  const tweenRef = useRef(0)

  const [measured, setMeasured] = useState<readonly RawTrackMeasurement[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [inViewIndices, setInViewIndices] = useState<ReadonlySet<number>>(() => new Set([0]))
  const [expanded, setExpanded] = useState(false)
  const [focusNodeIndex, setFocusNodeIndex] = useState<number | null>(null)
  const [hoveredSideId, setHoveredSideId] = useState<string | null>(null)
  const [trackHeight, setTrackHeight] = useState(280)
  const [panelHeight, setPanelHeight] = useState(0)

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
    setTrackHeight(Math.max(track.clientHeight, 120))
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
        pos: Math.min(Math.max(topAbs / totalScrollHeight, 0), 1),
      })
    }
    setMeasured(nextMeasured)
  }, [scrollRef, contentRef, items])

  const geometry = useMemo(
    () => buildTrackGeometry({ trackHeight, measured, forks: visibleForks, workers: visibleWorkers, mode }),
    [trackHeight, measured, visibleForks, visibleWorkers, mode],
  )
  const litSegment = useMemo(
    () => computeLitViewportSegment(geometry.nodes, inViewIndices, activeIndex),
    [geometry.nodes, inViewIndices, activeIndex],
  )
  const foregroundRows = useMemo(
    () => buildForegroundRows({ mode, nodes: geometry.nodes, forks: visibleForks, originLabel, currentLabel }),
    [mode, geometry.nodes, visibleForks, originLabel, currentLabel],
  )
  const backgroundRows = useMemo(
    () => buildBackgroundRows(geometry.nodes, visibleWorkers),
    [geometry.nodes, visibleWorkers],
  )
  const actionableIds = useMemo(
    () => [...foregroundRows.filter(row => !row.current).map(row => row.id), ...backgroundRows.map(row => row.id)],
    [foregroundRows, backgroundRows],
  )

  // The frosted backing hugs whichever is taller: the spine or the panel content.
  useLayoutEffect(() => {
    if (!expanded) return
    const panel = panelRef.current
    if (panel) setPanelHeight(panel.scrollHeight)
  }, [expanded, foregroundRows, backgroundRows])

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

  const activateRow = useCallback((id: string) => {
    if (id === '__origin__') { onReturnToOrigin?.(); return }
    if (id.startsWith('fork:')) {
      const target = visibleForks.find(fork => `fork:${fork.branchId}` === id)
      if (target) onSelectBranchView?.(target.targetView)
      return
    }
    if (id.startsWith('worker:')) {
      const target = visibleWorkers.find(worker => `worker:${worker.workItemId}` === id)
      if (target) onSelectBranchView?.(target.targetView)
    }
  }, [onReturnToOrigin, onSelectBranchView, visibleForks, visibleWorkers])

  const collapse = () => { setExpanded(false); setFocusNodeIndex(null); setHoveredSideId(null) }

  const handleNodeKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = event.key === 'ArrowDown'
        ? Math.min(index + 1, geometry.nodes.length - 1)
        : Math.max(index - 1, 0)
      nodeBtnRefs.current[next]?.focus(); setFocusNodeIndex(next)
    } else if (event.key === 'ArrowRight' && actionableIds.length > 0) {
      event.preventDefault(); setExpanded(true)
      window.requestAnimationFrame(() => rowRefs.current[0]?.focus())
    } else if (event.key === 'Escape') {
      event.preventDefault(); collapse()
    }
  }

  const handleRowKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault(); rowRefs.current[Math.min(index + 1, actionableIds.length - 1)]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault(); rowRefs.current[Math.max(index - 1, 0)]?.focus()
    } else if (event.key === 'ArrowLeft' || event.key === 'Escape') {
      event.preventDefault(); setHoveredSideId(null)
      nodeBtnRefs.current[Math.max(0, activeIndex)]?.focus()
      if (event.key === 'Escape') collapse()
    }
  }

  if (items.length === 0) return null
  const readoutIndex = focusNodeIndex ?? activeIndex
  const readoutNode = geometry.nodes[readoutIndex]
  const readout: TrackPanelReadout | null = readoutNode
    // Chat labels already lead with their ordinal ("3 · 你：…"); the readout shows it once.
    ? { index: readoutIndex + 1, total: geometry.nodes.length, label: readoutNode.label.replace(/^\d+\s*·\s*/, '') }
    : null
  const hoveredRow = [...foregroundRows, ...backgroundRows].find(row => row.id === hoveredSideId)
  const backingHeight = Math.min(geometry.height, Math.max(geometry.mainLineEndY + 16, panelHeight))

  return (
    <nav
      ref={navRef}
      className="ex-spine-rail"
      aria-label="对话轨道"
      data-branch-spine-rail="true"
      data-mode={mode}
      data-expanded={expanded ? 'true' : 'false'}
      style={{ '--ex-track-backing-h': `${backingHeight}px` } as CSSProperties}
      onPointerEnter={() => setExpanded(true)}
      onPointerLeave={collapse}
      onBlur={event => {
        if (!navRef.current?.contains(event.relatedTarget as Node | null)) collapse()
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
            geometry={geometry} activeIndex={activeIndex} focusNodeIndex={focusNodeIndex}
            highlightTurnId={hoveredRow?.anchorTurnId ?? null} hoveredSideId={hoveredSideId} inViewIndices={inViewIndices}
          />
        </div>

        {geometry.nodes.map((node, index) => {
          const isCurrent = index === activeIndex
          return (
            <button
              key={node.turnId}
              ref={el => { nodeBtnRefs.current[index] = el }}
              type="button"
              className="ex-spine-rail__node-btn"
              data-state={isCurrent ? 'active' : inViewIndices.has(index) ? 'in-view' : 'rest'}
              data-track-node-index={index}
              aria-label={`定位到第 ${index + 1} 处：${node.label}`}
              aria-current={isCurrent ? 'location' : undefined}
              tabIndex={isCurrent ? 0 : -1}
              style={{ transform: `translateY(${node.y}px) translateY(-50%)` }}
              onPointerEnter={() => setFocusNodeIndex(index)}
              onFocus={() => { setExpanded(true); setFocusNodeIndex(index) }}
              onKeyDown={event => handleNodeKeyDown(index, event)}
              onClick={() => jumpToNode(index)}
            />
          )
        })}

        <BranchTrackPanel
          expanded={expanded} readout={readout} foreground={foregroundRows} background={backgroundRows}
          hoveredId={hoveredSideId} rowRefs={rowRefs} panelRef={panelRef} onHover={setHoveredSideId}
          onActivate={activateRow} onRowKeyDown={handleRowKeyDown}
        />
      </div>
    </nav>
  )
}
