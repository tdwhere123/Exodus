import { useEffect, useMemo, useState } from 'react'
import { List, Minus, Network, Plus, RotateCcw } from 'lucide-react'
import {
  botId,
  roomId,
  type BotRecord,
  type MemoryItemView,
  type MemoryScope,
  type MemorySurfacePort,
} from '@exodus/protocol'
import { ProvenanceRibbon, UnwiredNotice } from '../data/provenance-ribbon.tsx'
import { resolveAvatarSpec } from '../orb/orb-palette.ts'
import { buildMockMemoryGraph, type MockGraphNode } from './profile-preview-fixtures.ts'

type ScopeKind = 'bot' | 'room_shared' | 'user_admin'
type CanvasViewMode = 'graph' | 'list'

function formatMemoryTime(updatedAt: number | null): string {
  if (!updatedAt) return '时间未记录'
  const d = new Date(updatedAt)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function ProfileMemory({
  mode,
  bots,
  memoryPort,
}: {
  readonly mode: 'live' | 'mock'
  readonly bots: readonly BotRecord[]
  readonly memoryPort: MemorySurfacePort
}) {
  const activeBots = useMemo(
    () => bots.filter(b => b.lifecycleState === 'active'),
    [bots],
  )
  const [scopeKind, setScopeKind] = useState<ScopeKind>('bot')
  const [selectedBotId, setSelectedBotId] = useState<string>(() => activeBots[0]?.botId ?? '')
  const [viewMode, setViewMode] = useState<CanvasViewMode>('graph')
  const [zoom, setZoom] = useState(1)
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null)
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null)
  const [recentItems, setRecentItems] = useState<readonly MemoryItemView[]>([])

  const effectiveBotId = activeBots.some(b => b.botId === selectedBotId)
    ? selectedBotId
    : (activeBots[0]?.botId ?? '')
  const selectedBot = useMemo(
    () => activeBots.find(b => b.botId === effectiveBotId) ?? activeBots[0] ?? null,
    [activeBots, effectiveBotId],
  )

  const activeScope: MemoryScope = useMemo(() => {
    if (scopeKind === 'room_shared') {
      return { kind: 'room_shared', roomId: roomId('room-garden') }
    }
    if (scopeKind === 'user_admin') {
      return { kind: 'user_admin', lens: { kind: 'all' } }
    }
    if (effectiveBotId) {
      return { kind: 'bot', botId: botId(effectiveBotId) }
    }
    return { kind: 'user_admin', lens: { kind: 'all' } }
  }, [scopeKind, effectiveBotId])

  useEffect(() => {
    let active = true
    void Promise.all([
      memoryPort.getGraph(activeScope, null),
      memoryPort.listRecent(activeScope, 5),
    ]).then(([graphRes, recentRes]) => {
      if (!active) return
      if (graphRes.status === 'unavailable') {
        setUnavailableReason(graphRes.reason)
      } else {
        setUnavailableReason(null)
      }
      if (recentRes.status === 'ok') {
        setRecentItems(recentRes.value.items)
      } else {
        setRecentItems([])
      }
    })
    return () => { active = false }
  }, [memoryPort, activeScope])

  const mockCluster = useMemo(
    () => (mode === 'mock' ? buildMockMemoryGraph(scopeKind, selectedBot, activeBots) : null),
    [mode, scopeKind, selectedBot, activeBots],
  )

  useEffect(() => {
    setFocusedNodeId(mockCluster?.nodes[0]?.id ?? null)
  }, [mockCluster])

  const botById = useMemo(() => new Map(bots.map(b => [b.botId, b])), [bots])
  const nodeColorFor = (node: MockGraphNode): { fill: string; stroke: string } => {
    const owner = node.ownerBotId ? botById.get(node.ownerBotId) : selectedBot
    const resolved = resolveAvatarSpec(owner?.avatarSpec)
    if (resolved.kind === 'orb') {
      return { fill: resolved.spec.soft, stroke: resolved.spec.ink }
    }
    return { fill: 'var(--ex-accent-soft)', stroke: 'var(--ex-accent-strong)' }
  }

  const focusedNode = mockCluster?.nodes.find(n => n.id === focusedNodeId) ?? mockCluster?.nodes[0] ?? null
  const isUnwired = unavailableReason !== null

  return (
    <div className="ex-profile-stack">
      <div className="ex-memory-bar">
        <div className="ex-memory-scopes" role="group" aria-label="记忆查看范围">
          <div className="ex-memory-bot-scope" data-active={scopeKind === 'bot' ? 'true' : 'false'}>
            <button
              type="button"
              className="ex-memory-scope-btn"
              aria-pressed={scopeKind === 'bot'}
              onClick={() => setScopeKind('bot')}
            >
              {activeBots.length > 1 ? 'Bot' : (selectedBot ? selectedBot.name : '主 Bot')}
            </button>
            {activeBots.length > 1 && (
              <select
                className="ex-memory-bot-select ex-select-quiet"
                aria-label="切换查看的 Bot 记忆范围"
                value={effectiveBotId}
                onChange={e => {
                  setSelectedBotId(e.target.value)
                  setScopeKind('bot')
                }}
              >
                {activeBots.map(b => (
                  <option key={b.botId} value={b.botId}>{b.name}</option>
                ))}
              </select>
            )}
          </div>

          <button
            type="button"
            className="ex-memory-scope-btn"
            aria-pressed={scopeKind === 'room_shared'}
            onClick={() => setScopeKind('room_shared')}
          >
            共享范围
          </button>

          <button
            type="button"
            className="ex-memory-scope-btn"
            aria-pressed={scopeKind === 'user_admin'}
            onClick={() => setScopeKind('user_admin')}
          >
            管理视角
          </button>
        </div>

        <ProvenanceRibbon dataSource={memoryPort.dataSource} label="Alaya 记忆网络" />
      </div>

      {scopeKind === 'user_admin' && (
        <p className="ex-memory-hint">管理视角仅用于使用者只读核查，不会扩大任一 Bot 的召回权限。</p>
      )}

      <div className="ex-memory-canvas" data-view={viewMode}>
        <div className="ex-memory-canvas__tools" role="toolbar" aria-label="图谱画布控制">
          <button
            type="button"
            className="ex-memory-tool-btn"
            aria-pressed={viewMode === 'graph'}
            aria-label="图谱视图"
            onClick={() => setViewMode('graph')}
          >
            <Network size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>图谱</span>
          </button>
          <button
            type="button"
            className="ex-memory-tool-btn"
            aria-pressed={viewMode === 'list'}
            aria-label="列表视图"
            onClick={() => setViewMode('list')}
          >
            <List size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>列表</span>
          </button>
          {viewMode === 'graph' && !isUnwired && (
            <>
              <span className="ex-memory-tool-sep" aria-hidden="true" />
              <button
                type="button"
                className="ex-memory-tool-icon"
                aria-label="缩小图谱"
                onClick={() => setZoom(z => Math.max(0.75, Number((z - 0.15).toFixed(2))))}
              >
                <Minus size={14} strokeWidth={1.5} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="ex-memory-tool-icon"
                aria-label="放大图谱"
                onClick={() => setZoom(z => Math.min(1.45, Number((z + 0.15).toFixed(2))))}
              >
                <Plus size={14} strokeWidth={1.5} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="ex-memory-tool-icon"
                aria-label="重置缩放"
                onClick={() => setZoom(1)}
              >
                <RotateCcw size={13} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </>
          )}
        </div>

        {isUnwired ? (
          <div className="ex-memory-canvas__empty">
            <UnwiredNotice
              reason={unavailableReason}
              title="Alaya 记忆网络未接线"
              detail="当前 Alaya 图谱与记忆治理接口处于未接线状态。接入后将按一跳邻域展示真实节点、关系与只读来源，不渲染模拟节点。"
            />
          </div>
        ) : viewMode === 'list' ? (
          <div className="ex-memory-list-fallback">
            {(mockCluster?.nodes ?? []).length === 0 ? (
              <p className="ex-meta-text">当前范围尚无已形成记忆节点。</p>
            ) : (
              mockCluster!.nodes.map(node => (
                <div key={node.id} className="ex-memory-list-row">
                  <div className="ex-memory-list-row__top">
                    <span className="ex-ui-label">{node.label}</span>
                    <span className="ex-memory-group-tag">{node.groupLabel}</span>
                  </div>
                  <p className="ex-meta-text ex-memory-list-row__excerpt">{node.excerpt}</p>
                </div>
              ))
            )}
          </div>
        ) : mockCluster ? (
          <div className="ex-memory-graph-stage">
            <span className="ex-memory-graph-caption">{mockCluster.scopeTitle}</span>
            <svg
              className="ex-memory-svg"
              viewBox="0 0 760 360"
              role="img"
              aria-label={mockCluster.scopeTitle}
              style={{ transform: `scale(${zoom})` }}
            >
              {mockCluster.edges.map(edge => {
                const from = mockCluster.nodes.find(n => n.id === edge.from)
                const to = mockCluster.nodes.find(n => n.id === edge.to)
                if (!from || !to) return null
                const midX = (from.x + to.x) / 2
                const midY = (from.y + to.y) / 2 - 6
                return (
                  <g key={edge.id}>
                    <line
                      x1={from.x}
                      y1={from.y}
                      x2={to.x}
                      y2={to.y}
                      className="ex-memory-edge"
                    />
                    <text x={midX} y={midY} textAnchor="middle" className="ex-memory-edge-label">
                      {edge.relationLabel}
                    </text>
                  </g>
                )
              })}

              {mockCluster.nodes.map(node => {
                const palette = nodeColorFor(node)
                const isFocused = focusedNode?.id === node.id
                return (
                  <g
                    key={node.id}
                    className="ex-memory-node"
                    data-focused={isFocused ? 'true' : 'false'}
                    transform={`translate(${node.x}, ${node.y})`}
                    role="button"
                    tabIndex={0}
                    aria-label={`${node.label}：${node.groupLabel}`}
                    onClick={() => setFocusedNodeId(node.id)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        setFocusedNodeId(node.id)
                      }
                    }}
                  >
                    {isFocused && (
                      <circle r={node.radius + 6} className="ex-memory-node__halo" />
                    )}
                    <circle
                      r={node.radius}
                      fill={palette.fill}
                      stroke={palette.stroke}
                      strokeWidth={1.5}
                    />
                    <text y={node.radius + 16} textAnchor="middle" className="ex-memory-node__label">
                      {node.label}
                    </text>
                  </g>
                )
              })}
            </svg>

            {focusedNode && (
              <div className="ex-memory-focus-card" role="status">
                <div className="ex-memory-focus-card__head">
                  <span className="ex-ui-label">{focusedNode.label}</span>
                  <span className="ex-memory-group-tag">{focusedNode.groupLabel}</span>
                </div>
                <p className="ex-meta-text ex-memory-focus-card__excerpt">{focusedNode.excerpt}</p>
              </div>
            )}
          </div>
        ) : (
          <div className="ex-memory-canvas__empty">
            <p className="ex-meta-text">当前范围内暂无可展开的记忆图谱节点。</p>
          </div>
        )}
      </div>

      <section className="ex-profile-section" aria-label="近期记忆">
        <div className="ex-profile-section__head">
          <h3 className="ex-profile-section__title">近期记忆</h3>
          <span className="ex-meta-text ex-tabular">{recentItems.length} 条</span>
        </div>

        {recentItems.length === 0 ? (
          <p className="ex-meta-text ex-profile-empty-inline">
            {isUnwired ? 'Alaya 未连接，暂无近期记忆可展示。' : '当前范围内暂无近期记忆记录。'}
          </p>
        ) : (
          <div className="ex-editorial-list">
            {recentItems.map(item => (
              <div key={item.memoryRef} className="ex-editorial-row">
                <div className="ex-memory-recent-row">
                  <p className="ex-memory-recent-row__excerpt">{item.excerpt}</p>
                  <div className="ex-memory-recent-row__meta ex-tabular">
                    <span>{formatMemoryTime(item.updatedAt)}</span>
                    {item.sourceCount !== null && <span>{item.sourceCount} 处来源</span>}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
