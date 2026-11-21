import { useEffect, useMemo, useRef, useState, type PointerEvent, type WheelEvent } from 'react'
import { AlertCircle, Filter, List, Minus, Plus, RotateCcw } from 'lucide-react'
import type { BotRecord, MemoryRef, RelationEdgeView } from '@exodus/protocol'
import { resolveAvatarSpec } from '../orb/orb-palette.ts'
import {
  connectedNeighbors,
  GRAPH_CENTER_X,
  GRAPH_CENTER_Y,
  GRAPH_VIEWBOX_HEIGHT,
  GRAPH_VIEWBOX_WIDTH,
  type GraphLayoutResult,
  type PlacedGraphNode,
} from './memory-graph-layout.ts'
import { memoryGroupLabel } from './memory-list-fallback.tsx'

const MIN_ZOOM = 0.5
const MAX_ZOOM = 2.0
const WHEEL_ZOOM_DETENTS = [0.6, 0.8, 1.0, 1.2, 1.4, 1.6, 2.0] as const

function clampZoom(next: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(next * 100) / 100))
}

function stepWheelZoom(current: number, direction: 1 | -1): number {
  if (direction > 0) {
    for (const detent of WHEEL_ZOOM_DETENTS) {
      if (detent > current + 0.005) return detent
    }
    return MAX_ZOOM
  }
  for (let i = WHEEL_ZOOM_DETENTS.length - 1; i >= 0; i -= 1) {
    const detent = WHEEL_ZOOM_DETENTS[i]!
    if (detent < current - 0.005) return detent
  }
  return clampZoom(WHEEL_ZOOM_DETENTS[0])
}

function edgeKeyFor(edge: RelationEdgeView): string {
  return `${edge.from}-${edge.to}-${edge.kind}-${edge.edgeClass}`
}

function edgeLabelText(edge: RelationEdgeView): string {
  const base = edge.edgeClass === 'exploratory' ? `${edge.kind} · 探索性` : edge.kind
  return edge.evidenceCount !== null ? `${base} (${edge.evidenceCount})` : base
}

function estimatePillWidth(text: string): number {
  let units = 0
  for (const ch of text) {
    units += ch.charCodeAt(0) > 255 ? 11.2 : 6.6
  }
  return Math.max(52, Math.round(units + 18))
}

export function MemoryGraphCanvas({
  scopeCaption,
  layout,
  edges,
  focusRef,
  capped,
  expandingRef,
  selectedBot,
  centerTargetRef,
  centerRevision,
  onSelectNode,
  onSwitchToList,
}: {
  readonly scopeCaption: string
  readonly layout: GraphLayoutResult
  readonly edges: readonly RelationEdgeView[]
  readonly focusRef: MemoryRef | null
  readonly capped: boolean
  readonly expandingRef: MemoryRef | null
  readonly selectedBot: BotRecord | null
  readonly centerTargetRef: MemoryRef | null
  readonly centerRevision: number
  readonly onSelectNode: (ref: MemoryRef) => void
  readonly onSwitchToList: () => void
}) {
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [neighborsOnly, setNeighborsOnly] = useState(false)
  const [hoveredNodeRef, setHoveredNodeRef] = useState<string | null>(null)
  const [focusedNodeRef, setFocusedNodeRef] = useState<string | null>(null)
  const [hoveredEdgeKey, setHoveredEdgeKey] = useState<string | null>(null)

  const dragOriginRef = useRef<{
    readonly pointerId: number
    readonly startX: number
    readonly startY: number
    readonly panX: number
    readonly panY: number
  } | null>(null)

  const nodeByRef = useMemo(
    () => new Map<string, PlacedGraphNode>(layout.nodes.map(n => [n.node.memoryRef, n])),
    [layout.nodes],
  )

  useEffect(() => {
    if (!centerTargetRef || centerRevision === 0) return
    const target = nodeByRef.get(centerTargetRef)
    if (!target) return
    setPan({
      x: Math.round((GRAPH_CENTER_X - target.x) * zoom),
      y: Math.round((GRAPH_CENTER_Y - target.y) * zoom),
    })
  }, [centerTargetRef, centerRevision, nodeByRef, zoom])

  const visibleNeighborRefs = useMemo(
    () => (neighborsOnly ? connectedNeighbors(focusRef, edges) : null),
    [neighborsOnly, focusRef, edges],
  )

  const activeNodeRef = hoveredNodeRef ?? focusedNodeRef
  const activeNeighborSet = useMemo(() => {
    if (activeNodeRef) return connectedNeighbors(activeNodeRef as MemoryRef, edges)
    if (hoveredEdgeKey) {
      const matched = edges.find(e => edgeKeyFor(e) === hoveredEdgeKey)
      return matched ? new Set<string>([matched.from, matched.to]) : null
    }
    return null
  }, [activeNodeRef, hoveredEdgeKey, edges])

  const botPalette = useMemo(() => {
    const resolved = resolveAvatarSpec(selectedBot?.avatarSpec)
    if (resolved.kind === 'orb') {
      return { soft: resolved.spec.soft, stroke: resolved.spec.ink }
    }
    return { soft: 'var(--ex-accent-soft)', stroke: 'var(--ex-glaze-moss)' }
  }, [selectedBot])

  const renderedEdges = useMemo(() => {
    const visible: {
      readonly edge: RelationEdgeView
      readonly key: string
      readonly from: PlacedGraphNode
      readonly to: PlacedGraphNode
      readonly revealed: boolean
    }[] = []
    for (const edge of edges) {
      const from = nodeByRef.get(edge.from)
      const to = nodeByRef.get(edge.to)
      if (!from || !to) continue
      if (visibleNeighborRefs && (!visibleNeighborRefs.has(edge.from) || !visibleNeighborRefs.has(edge.to))) {
        continue
      }
      const key = edgeKeyFor(edge)
      const revealed = hoveredEdgeKey === key || activeNodeRef === edge.from || activeNodeRef === edge.to
      visible.push({ edge, key, from, to, revealed })
    }
    // Paint revealed edge pills last so they sit crisply above unrevealed edges.
    visible.sort((a, b) => Number(a.revealed) - Number(b.revealed))
    return visible
  }, [edges, nodeByRef, visibleNeighborRefs, hoveredEdgeKey, activeNodeRef])

  const hasActiveHover = activeNodeRef !== null || hoveredEdgeKey !== null

  const handlePointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return
    const target = event.target as Element | null
    if (target?.closest('[data-graph-node], [data-graph-edge]')) return
    event.currentTarget.setPointerCapture(event.pointerId)
    dragOriginRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      panX: pan.x,
      panY: pan.y,
    }
    setDragging(true)
  }

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const origin = dragOriginRef.current
    if (!origin || origin.pointerId !== event.pointerId) return
    setPan({
      x: Math.round(origin.panX + (event.clientX - origin.startX)),
      y: Math.round(origin.panY + (event.clientY - origin.startY)),
    })
  }

  const handlePointerEnd = (event: PointerEvent<SVGSVGElement>) => {
    const origin = dragOriginRef.current
    if (!origin || origin.pointerId !== event.pointerId) return
    dragOriginRef.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const handleWheel = (event: WheelEvent<SVGSVGElement>) => {
    event.preventDefault()
    if (event.deltaY === 0) return
    setZoom(prev => stepWheelZoom(prev, event.deltaY < 0 ? 1 : -1))
  }

  const handleReset = () => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
    setNeighborsOnly(false)
  }

  const transformAttr = `translate(${GRAPH_CENTER_X + pan.x}, ${GRAPH_CENTER_Y + pan.y}) scale(${zoom}) translate(${-GRAPH_CENTER_X}, ${-GRAPH_CENTER_Y})`

  return (
    <div className="ex-memory-graph-stage" data-memory-graph-canvas="true">
      <div className="ex-memory-graph-caption" aria-live="polite">
        <span>{scopeCaption}</span>
        {expandingRef && <span className="ex-memory-graph-caption__status">· 展开一跳邻域…</span>}
      </div>

      <div className="ex-memory-canvas__tools" role="toolbar" aria-label="图谱画布控制">
        <button
          type="button"
          className="ex-memory-tool-btn"
          aria-pressed={neighborsOnly}
          data-action="toggle-neighbors-only"
          onClick={() => setNeighborsOnly(v => !v)}
        >
          <Filter size={13} strokeWidth={1.5} aria-hidden="true" />
          <span>仅看当前关联</span>
        </button>
        <button
          type="button"
          className="ex-memory-tool-btn"
          data-action="reset-graph-view"
          onClick={handleReset}
        >
          <RotateCcw size={13} strokeWidth={1.5} aria-hidden="true" />
          <span>复位视角</span>
        </button>
        <span className="ex-memory-tool-sep" aria-hidden="true" />
        <button
          type="button"
          className="ex-memory-tool-btn"
          data-action="switch-memory-list"
          onClick={onSwitchToList}
        >
          <List size={13} strokeWidth={1.5} aria-hidden="true" />
          <span>切换列表</span>
        </button>
      </div>

      {capped && (
        <div className="ex-memory-cap-banner" role="status" data-graph-capped="true">
          <AlertCircle size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>已达上限（60 节点）· 切换列表可检索完整范围</span>
          <button type="button" className="ex-memory-cap-banner__btn" onClick={onSwitchToList}>
            切换列表
          </button>
        </div>
      )}

      <svg
        className="ex-memory-svg"
        data-dragging={dragging ? 'true' : 'false'}
        data-pan-x={String(pan.x)}
        data-pan-y={String(pan.y)}
        viewBox={`0 0 ${GRAPH_VIEWBOX_WIDTH} ${GRAPH_VIEWBOX_HEIGHT}`}
        role="group"
        aria-label={scopeCaption}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onWheel={handleWheel}
      >
        <g transform={transformAttr}>
          {renderedEdges.map(({ edge, key, from, to, revealed }) => {
            const midX = (from.x + to.x) / 2
            const midY = (from.y + to.y) / 2
            const label = edgeLabelText(edge)
            const pillW = estimatePillWidth(label)
            const nextRef = edge.to === focusRef ? edge.from : edge.to
            const dimmed = hasActiveHover && !revealed
            return (
              <g
                key={key}
                className="ex-memory-edge-group"
                data-graph-edge="true"
                data-edge-class={edge.edgeClass}
                data-revealed={revealed ? 'true' : 'false'}
                data-dimmed={dimmed ? 'true' : 'false'}
                onPointerEnter={() => setHoveredEdgeKey(key)}
                onPointerLeave={() => setHoveredEdgeKey(prev => (prev === key ? null : prev))}
                onClick={() => onSelectNode(nextRef)}
              >
                <line
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                  className={`ex-memory-edge ex-memory-edge--${edge.edgeClass}`}
                />
                <path d={`M ${from.x} ${from.y} L ${to.x} ${to.y}`} className="ex-memory-edge__hit" />
                <g className="ex-memory-edge-pill" transform={`translate(${midX}, ${midY})`}>
                  <rect
                    x={-pillW / 2}
                    y={-10}
                    width={pillW}
                    height={20}
                    rx={10}
                    className={`ex-memory-edge-pill__bg ex-memory-edge-pill__bg--${edge.edgeClass}`}
                  />
                  <text
                    y={3.5}
                    textAnchor="middle"
                    className={`ex-memory-edge-label ex-memory-edge-label--${edge.edgeClass}`}
                  >
                    {label}
                  </text>
                </g>
              </g>
            )
          })}

          {layout.nodes.map(placed => {
            const { node } = placed
            if (visibleNeighborRefs && !visibleNeighborRefs.has(node.memoryRef)) return null
            const isFocused = focusRef === node.memoryRef
            const isSource = node.layer === 'source'
            const isDimmed = activeNeighborSet !== null && !activeNeighborSet.has(node.memoryRef)
            return (
              <g
                key={node.memoryRef}
                className="ex-memory-node"
                data-graph-node={node.memoryRef}
                data-focused={isFocused ? 'true' : 'false'}
                data-node-layer={node.layer ?? 'unknown'}
                data-dimmed={isDimmed ? 'true' : 'false'}
                data-x={String(placed.x)}
                data-y={String(placed.y)}
                transform={`translate(${placed.x}, ${placed.y})`}
                role="button"
                tabIndex={0}
                aria-label={`${node.label} · ${memoryGroupLabel(node.group)}`}
                onPointerEnter={() => setHoveredNodeRef(node.memoryRef)}
                onPointerLeave={() => setHoveredNodeRef(prev => (prev === node.memoryRef ? null : prev))}
                onFocus={() => setFocusedNodeRef(node.memoryRef)}
                onBlur={() => setFocusedNodeRef(prev => (prev === node.memoryRef ? null : prev))}
                onClick={() => onSelectNode(node.memoryRef)}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelectNode(node.memoryRef)
                  }
                }}
              >
                <circle r={20} className="ex-memory-node__hit" />
                <g className="ex-memory-node__gem">
                  {isFocused ? (
                    <>
                      <circle r={20} className="ex-memory-node__aura" />
                      <circle r={15} className="ex-memory-node__aura-ring" />
                      <circle r={11} className="ex-memory-node__core ex-memory-node__core--focused" />
                      <circle r={8.5} className="ex-memory-node__sheen" />
                    </>
                  ) : isSource ? (
                    <>
                      <circle r={8.5} className="ex-memory-node__core ex-memory-node__core--source" />
                      <circle r={2.5} className="ex-memory-node__source-dot" />
                    </>
                  ) : (
                    <>
                      <circle
                        r={8.5}
                        className="ex-memory-node__core ex-memory-node__core--cognition"
                        style={{ stroke: botPalette.stroke }}
                      />
                      <circle r={3.5} className="ex-memory-node__glaze" style={{ fill: botPalette.soft }} />
                    </>
                  )}
                </g>
                <text y={placed.radius + 18} textAnchor="middle" className="ex-memory-node__label">
                  {node.label}
                </text>
              </g>
            )
          })}
        </g>
      </svg>

      <div className="ex-memory-legend" aria-label="图谱图例">
        <span className="ex-memory-legend__item">
          <span className="ex-memory-legend__line ex-memory-legend__line--assertion" aria-hidden="true" />
          <span>断言</span>
        </span>
        <span className="ex-memory-legend__item">
          <span className="ex-memory-legend__line ex-memory-legend__line--path_projection" aria-hidden="true" />
          <span>路径投影</span>
        </span>
        <span className="ex-memory-legend__item">
          <span className="ex-memory-legend__line ex-memory-legend__line--exploratory" aria-hidden="true" />
          <span>探索性</span>
        </span>
      </div>

      <div className="ex-memory-zoom-pill" role="group" aria-label="图谱缩放控制">
        <button
          type="button"
          className="ex-memory-tool-icon"
          aria-label="缩小图谱"
          data-action="zoom-out"
          onClick={() => setZoom(z => clampZoom(z - 0.2))}
        >
          <Minus size={13} strokeWidth={1.5} aria-hidden="true" />
        </button>
        <span className="ex-memory-zoom-readout ex-tabular" data-zoom-level={String(zoom)}>
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          className="ex-memory-tool-icon"
          aria-label="放大图谱"
          data-action="zoom-in"
          onClick={() => setZoom(z => clampZoom(z + 0.2))}
        >
          <Plus size={13} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
