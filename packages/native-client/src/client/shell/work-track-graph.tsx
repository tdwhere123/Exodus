/**
 * Co-Axial Non-Crossing Topology Canvas with Node-Height Frosted-Glass Typography.
 * Multi-lane DFS layout & cubic Bezier fork geometry adapted from kokonut:ai-branches
 * (@kokonutui, MIT License, see repository NOTICE). Main spine sits co-axially at x=44
 * beneath the primary Bot orb, while borderless text appears at node cy in the right stageX column.
 */
import { useMemo, useState, type CSSProperties } from 'react'
import {
  AlertCircle,
  Check,
  Clock,
  GitBranch,
  HelpCircle,
  LoaderCircle,
  Square,
} from 'lucide-react'
import type { BotRecord } from '@exodus/protocol'
import { resolveAvatarSpec } from '../orb/orb-palette.ts'
import {
  isBranchViewActive,
  type ActiveBranchView,
  type StatusTone,
  type TopologyEdge,
  type TopologyGraphModel,
  type TopologyNode,
} from './branch-view-models.ts'

export interface WorkTrackGraphProps {
  readonly graph: TopologyGraphModel
  readonly bots: readonly BotRecord[]
  readonly activeBranchView: ActiveBranchView
  readonly hoveredWorkItemId?: string | null | undefined
  readonly onHoverWorkItem?: ((workItemId: string | null) => void) | undefined
  readonly onSelectBranchView: (view: ActiveBranchView) => void
}

const CARD_WIDTH = 288
const MAIN_X = 44
const ROW = 32
const PAD_TOP = 18
const PAD_BOTTOM = 18
const NOW_OFFSET_Y = 26

function StatusGlyph({ tone, label }: { readonly tone: StatusTone; readonly label?: string | undefined }) {
  if (label === '已停止') return <Square size={11} strokeWidth={1.5} aria-hidden="true" />
  switch (tone) {
    case 'running':
      return <LoaderCircle size={11} strokeWidth={1.5} className="ex-topo__glyph-spin" aria-hidden="true" />
    case 'waiting':
      return <Clock size={11} strokeWidth={1.5} aria-hidden="true" />
    case 'failed':
      return <AlertCircle size={11} strokeWidth={1.5} aria-hidden="true" />
    case 'completed':
      return <Check size={11} strokeWidth={1.5} aria-hidden="true" />
    case 'unknown':
      return <HelpCircle size={11} strokeWidth={1.5} aria-hidden="true" />
  }
}

function edgePath(a: { x: number; y: number }, b: { x: number; y: number }): string {
  if (a.x === b.x) return `M ${a.x} ${a.y} L ${b.x} ${b.y}`
  const span = Math.max(ROW, b.y - a.y)
  return `M ${a.x} ${a.y} C ${a.x} ${a.y + span * 0.68} ${b.x} ${b.y - span * 0.68} ${b.x} ${b.y}`
}

export function WorkTrackGraph({
  graph,
  bots,
  activeBranchView,
  hoveredWorkItemId,
  onHoverWorkItem,
  onSelectBranchView,
}: WorkTrackGraphProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null)

  const botMap = useMemo(() => new Map(bots.map(b => [b.botId, b])), [bots])
  const nodeMap = useMemo(() => new Map(graph.nodes.map(n => [n.id, n])), [graph.nodes])

  const externalHoveredNode = useMemo(() => {
    if (!hoveredWorkItemId) return null
    return graph.nodes.find(n => n.kind === 'worker' && n.workItemId === hoveredWorkItemId) ?? null
  }, [graph.nodes, hoveredWorkItemId])

  // Active branch anchor node (only non-null when viewing an active Fork or Worker in Center)
  const activeBranchNode = useMemo(() => {
    if (activeBranchView.kind === 'main') return null
    const matching = graph.nodes.filter(n => isBranchViewActive(n, activeBranchView))
    return matching[matching.length - 1] ?? null
  }, [graph.nodes, activeBranchView])

  const focusedNode = useMemo(() => {
    if (hoveredId && nodeMap.has(hoveredId)) return nodeMap.get(hoveredId) ?? null
    if (externalHoveredNode) return externalHoveredNode
    return activeBranchNode
  }, [hoveredId, nodeMap, externalHoveredNode, activeBranchNode])

  const hasFocus = focusedNode !== null

  const focusPathIds = useMemo(() => {
    const set = new Set<string>()
    if (!focusedNode) return set
    let cursor: string | null = focusedNode.id
    while (cursor) {
      set.add(cursor)
      cursor = nodeMap.get(cursor)?.parentId ?? null
    }
    if (focusedNode.kind === 'fork' && focusedNode.branchId) {
      for (const n of graph.nodes) {
        if (n.kind === 'fork' && n.branchId === focusedNode.branchId) set.add(n.id)
      }
    }
    return set
  }, [focusedNode, nodeMap, graph.nodes])

  const activePathIds = useMemo(() => {
    const set = new Set<string>()
    for (const node of graph.nodes) {
      if (isBranchViewActive(node, activeBranchView)) {
        let cursor: string | null = node.id
        while (cursor) {
          set.add(cursor)
          cursor = nodeMap.get(cursor)?.parentId ?? null
        }
      }
    }
    return set
  }, [graph.nodes, nodeMap, activeBranchView])

  // Co-axial geometry: Main at x=44, side lanes pitch 22px (compress to 16px if >3 side lanes)
  const lanePitch = graph.layout.lanes <= 4 ? 22 : 16
  const maxVisibleLaneX = MAIN_X + Math.max(0, graph.layout.lanes - 1) * lanePitch
  const stageX = maxVisibleLaneX + 16

  const pointOf = (id: string) => {
    const coord = graph.layout.coords[id] ?? { row: 0, lane: 0 }
    return {
      x: MAIN_X + coord.lane * lanePitch,
      y: PAD_TOP + coord.row * ROW,
      row: coord.row,
      lane: coord.lane,
    }
  }

  // Quiet "此刻" anchor at the tail of the active writable path (Main or Fork; hidden on read-only Worker)
  const nowAnchor = useMemo(() => {
    if (activeBranchView.kind === 'worker' || graph.nodes.length === 0) return null
    const candidates = activeBranchView.kind === 'fork'
      ? graph.nodes.filter(n => n.kind === 'fork' && n.branchId === activeBranchView.branchId)
      : graph.nodes.filter(n => n.kind === 'main')
    if (candidates.length === 0) return null
    let deepest = candidates[0]!
    let deepestRow = graph.layout.coords[deepest.id]?.row ?? 0
    for (const node of candidates) {
      const r = graph.layout.coords[node.id]?.row ?? 0
      if (r >= deepestRow) {
        deepest = node
        deepestRow = r
      }
    }
    const coord = graph.layout.coords[deepest.id] ?? { row: 0, lane: 0 }
    const tailX = MAIN_X + coord.lane * lanePitch
    const tailY = PAD_TOP + coord.row * ROW
    const graphBottomY = PAD_TOP + Math.max(0, graph.layout.rows - 1) * ROW
    return {
      tailNodeId: deepest.id,
      x: tailX,
      tailY,
      y: Math.max(tailY, graphBottomY) + NOW_OFFSET_Y,
    }
  }, [activeBranchView, graph.nodes, graph.layout.coords, graph.layout.rows, lanePitch])

  const maxNodeY = PAD_TOP + Math.max(0, graph.layout.rows - 1) * ROW
  const svgHeight = Math.max(maxNodeY, nowAnchor ? nowAnchor.y : maxNodeY) + PAD_BOTTOM

  const botInkColor = (ownerBotId: string): string | undefined => {
    const bot = botMap.get(ownerBotId)
    if (!bot) return undefined
    const resolved = resolveAvatarSpec(bot.avatarSpec)
    return resolved.kind === 'orb' ? resolved.spec.ink : undefined
  }

  const { dimmedEdges, sharpEdges, dimmedNodes, sharpNodes } = useMemo(() => {
    if (!hasFocus) {
      return {
        dimmedEdges: [] as TopologyEdge[],
        sharpEdges: graph.edges,
        dimmedNodes: [] as TopologyNode[],
        sharpNodes: graph.nodes,
      }
    }
    const isSharpEdge = (e: TopologyEdge) => focusPathIds.has(e.fromId) && focusPathIds.has(e.toId)
    return {
      dimmedEdges: graph.edges.filter(e => !isSharpEdge(e)),
      sharpEdges: graph.edges.filter(isSharpEdge),
      dimmedNodes: graph.nodes.filter(n => !focusPathIds.has(n.id)),
      sharpNodes: graph.nodes.filter(n => focusPathIds.has(n.id)),
    }
  }, [hasFocus, graph.edges, graph.nodes, focusPathIds])

  const focusedPoint = focusedNode ? pointOf(focusedNode.id) : null
  const textTopY = focusedPoint
    ? Math.max(20, Math.min(svgHeight - 22, focusedPoint.y))
    : 0
  const nowOnFocusedPath = Boolean(nowAnchor && (!hasFocus || focusPathIds.has(nowAnchor.tailNodeId)))
  const hideNowLabelForText = Boolean(
    focusedPoint && nowAnchor && Math.abs(textTopY - nowAnchor.y) < 28,
  )

  const renderEdge = (edge: TopologyEdge, emphasized: boolean) => {
    const a = pointOf(edge.fromId)
    const b = pointOf(edge.toId)
    const isWorker = edge.kind === 'worker'
    const isFork = edge.kind === 'fork'
    const onActive = activePathIds.has(edge.fromId) && activePathIds.has(edge.toId)
    const lit = hasFocus ? emphasized : onActive
    const customInk = !lit && (isFork || isWorker) ? botInkColor(edge.ownerBotId) : undefined

    return (
      <path
        key={edge.id}
        d={edgePath(a, b)}
        className={[
          'ex-topo__edge',
          lit ? 'ex-topo__edge--active' : 'ex-topo__edge--inactive',
          isWorker ? 'ex-topo__edge--worker' : '',
          isFork ? 'ex-topo__edge--fork' : '',
        ].filter(Boolean).join(' ')}
        style={customInk ? { '--ex-topo-bot-ink': customInk } as CSSProperties : undefined}
        strokeDasharray={isWorker ? '3 3' : undefined}
        strokeWidth={lit ? 2 : 1.5}
        data-edge-kind={edge.kind}
      />
    )
  }

  const renderNode = (node: TopologyNode) => {
    const p = pointOf(node.id)
    const isFocused = focusedNode?.id === node.id
    const isSelected = isBranchViewActive(node, activeBranchView)
    const isLit = hasFocus ? focusPathIds.has(node.id) : activePathIds.has(node.id)
    const customInk = botInkColor(node.ownerBotId)

    // 18px miniature dashed WorkerOrb SVG ring + inner 6px semantic status dot
    if (node.kind === 'worker') {
      const tone = node.statusTone ?? 'unknown'
      return (
        <g
          key={node.id}
          className="ex-topo__worker-node"
          data-tone={tone}
          data-selected={isSelected ? 'true' : 'false'}
          data-focused={isFocused ? 'true' : 'false'}
          style={customInk ? { '--ex-topo-bot-ink': customInk } as CSSProperties : undefined}
        >
          {isFocused && (
            <circle
              cx={p.x}
              cy={p.y}
              r={11.5}
              className={`ex-topo__focus-halo ex-topo__focus-halo--${tone}`}
            />
          )}
          <circle
            cx={p.x}
            cy={p.y}
            r={8.2}
            strokeDasharray="2 2"
            strokeWidth={1.5}
            className={`ex-topo__worker-ring ex-topo__worker-ring--${tone}`}
            data-selected={isSelected ? 'true' : 'false'}
          />
          <circle
            cx={p.x}
            cy={p.y}
            r={3}
            className={`ex-topo__worker-core ex-topo__worker-core--${tone}`}
          />
        </g>
      )
    }

    // Main/Fork nodes: r=5 solid active, r=4 hollow (stroke-width 1.5) inactive
    const isSolid = isLit || isFocused || isSelected
    const r = isSolid ? 5 : 4

    return (
      <g
        key={node.id}
        className="ex-topo__dot-wrap"
        data-focused={isFocused ? 'true' : 'false'}
      >
        {isFocused && (
          <circle cx={p.x} cy={p.y} r={8.5} className="ex-topo__focus-halo ex-topo__focus-halo--branch" />
        )}
        <circle
          cx={p.x}
          cy={p.y}
          r={r}
          strokeWidth={1.5}
          className={[
            'ex-topo__dot',
            node.kind === 'fork' ? 'ex-topo__dot--fork' : 'ex-topo__dot--main',
            node.speakerKind === 'user' ? 'ex-topo__dot--user' : '',
          ].filter(Boolean).join(' ')}
          style={customInk ? { '--ex-topo-bot-ink': customInk } as CSSProperties : undefined}
          data-active={isLit ? 'true' : 'false'}
          data-selected={isSelected ? 'true' : 'false'}
        />
      </g>
    )
  }

  const renderNowSvg = () => {
    if (!nowAnchor) return null
    return (
      <g className="ex-topo__now" data-topo-now="true">
        <line
          x1={nowAnchor.x}
          y1={nowAnchor.tailY + 5}
          x2={nowAnchor.x}
          y2={nowAnchor.y - 5.5}
          className="ex-topo__now-stem"
          strokeWidth={1.5}
        />
        <circle
          cx={nowAnchor.x}
          cy={nowAnchor.y}
          r={5.5}
          strokeWidth={1.5}
          className="ex-topo__now-ring"
        />
      </g>
    )
  }

  return (
    <section
      className="ex-topo"
      aria-label="分支与委派拓扑图"
      data-work-track-graph="true"
      data-frosted-focus={hasFocus ? 'true' : 'false'}
    >
      {graph.nodes.length === 0 ? (
        <div className="ex-topo__empty">
          <GitBranch size={14} strokeWidth={1.5} aria-hidden="true" />
          <span className="ex-meta-text">暂无分支或委派</span>
        </div>
      ) : (
        <div
          className="ex-topo__scroll"
          onClick={event => {
            if ((event.target as HTMLElement).closest('[data-topo-node]')) return
            setHoveredId(null)
            onHoverWorkItem?.(null)
            if (activeBranchView.kind === 'main' && activeBranchView.focusTurnId) {
              onSelectBranchView({ kind: 'main' })
            }
          }}
        >
          <div className="ex-topo__canvas" style={{ height: svgHeight }}>
            <svg
              aria-hidden="true"
              className="ex-topo__svg"
              width={CARD_WIDTH}
              height={svgHeight}
              viewBox={`0 0 ${CARD_WIDTH} ${svgHeight}`}
            >
              {(dimmedEdges.length + dimmedNodes.length > 0 || (nowAnchor && !nowOnFocusedPath)) && (
                <g className="ex-topo__layer ex-topo__layer--dimmed" data-frosted="true">
                  {dimmedEdges.map(e => renderEdge(e, false))}
                  {dimmedNodes.map(renderNode)}
                  {nowAnchor && !nowOnFocusedPath && renderNowSvg()}
                </g>
              )}

              <g className="ex-topo__layer ex-topo__layer--sharp">
                {sharpEdges.map(e => renderEdge(e, true))}
                {sharpNodes.map(renderNode)}
                {nowAnchor && nowOnFocusedPath && renderNowSvg()}
              </g>
            </svg>

            {nowAnchor && (
              <span
                className="ex-topo__now-label"
                data-dimmed={!nowOnFocusedPath ? 'true' : 'false'}
                data-hidden={hideNowLabelForText ? 'true' : 'false'}
                style={{ left: nowAnchor.x + 12, top: nowAnchor.y }}
                aria-hidden="true"
              >
                此刻
              </span>
            )}

            {graph.nodes.map(node => {
              const p = pointOf(node.id)
              const isSelected = isBranchViewActive(node, activeBranchView)
              return (
                <button
                  key={node.id}
                  type="button"
                  className="ex-topo__hit"
                  style={{ left: p.x, top: p.y }}
                  data-topo-node={node.id}
                  data-node-kind={node.kind}
                  data-work-item-id={node.workItemId}
                  data-selected={isSelected ? 'true' : 'false'}
                  aria-current={isSelected ? 'step' : undefined}
                  aria-label={`${node.roleLabel}${node.statusLabel ? ` · ${node.statusLabel}` : ''}：${node.title}`}
                  onPointerEnter={() => {
                    setHoveredId(node.id)
                    if (node.kind === 'worker' && node.workItemId) onHoverWorkItem?.(node.workItemId)
                  }}
                  onPointerLeave={() => {
                    setHoveredId(prev => (prev === node.id ? null : prev))
                    if (node.kind === 'worker') onHoverWorkItem?.(null)
                  }}
                  onFocus={() => {
                    setHoveredId(node.id)
                    if (node.kind === 'worker' && node.workItemId) onHoverWorkItem?.(node.workItemId)
                  }}
                  onBlur={() => {
                    setHoveredId(prev => (prev === node.id ? null : prev))
                    if (node.kind === 'worker') onHoverWorkItem?.(null)
                  }}
                  onClick={event => {
                    event.stopPropagation()
                    setHoveredId(null)
                    onHoverWorkItem?.(null)
                    onSelectBranchView(node.targetView)
                  }}
                />
              )
            })}

            {focusedNode && focusedPoint && (
              <div
                key={focusedNode.id}
                className="ex-topo__direct-text"
                style={{ left: stageX, top: textTopY }}
                data-topo-direct-text="true"
                data-focus-node={focusedNode.id}
                data-focus-kind={focusedNode.kind}
                role="status"
                aria-live="polite"
              >
                <p className="ex-topo__direct-title">{focusedNode.title}</p>
                <p className="ex-topo__direct-meta">
                  <span>{focusedNode.roleLabel}</span>
                  {focusedNode.statusLabel && focusedNode.statusTone && (
                    <>
                      <span className="ex-topo__direct-sep" aria-hidden="true">·</span>
                      <span className={`ex-topo__direct-status ex-topo__direct-status--${focusedNode.statusTone}`}>
                        <StatusGlyph tone={focusedNode.statusTone} label={focusedNode.statusLabel} />
                        <span>{focusedNode.statusLabel}</span>
                      </span>
                    </>
                  )}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
