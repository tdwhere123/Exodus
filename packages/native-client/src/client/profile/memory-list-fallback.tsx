import { useMemo, useState } from 'react'
import { AlertCircle, Network, Search } from 'lucide-react'
import type { GraphNodeView, MemoryRef } from '@exodus/protocol'
import { formatMemoryTime } from '../shell/memory-popover-query.ts'

export type MemoryGroupId = 'all' | 'user_stated' | 'bot_understanding' | 'shared_knowledge'

const GROUP_SECTIONS: readonly {
  readonly id: Exclude<MemoryGroupId, 'all'>
  readonly label: string
}[] = [
  { id: 'user_stated', label: '我明确说过的' },
  { id: 'bot_understanding', label: 'Bot 长期理解' },
  { id: 'shared_knowledge', label: '共享知识' },
]

export function memoryGroupLabel(group: GraphNodeView['group']): string {
  if (group === 'user_stated') return '我明确说过的'
  if (group === 'bot_understanding') return 'Bot 长期理解'
  if (group === 'shared_knowledge') return '共享知识'
  return '未分类记忆'
}

export function MemoryListFallback({
  nodes,
  focusedRef,
  relationsUnavailable,
  capped,
  canSwitchToGraph,
  onSelectNode,
  onSwitchToGraph,
}: {
  readonly nodes: readonly GraphNodeView[]
  readonly focusedRef: MemoryRef | null
  readonly relationsUnavailable: boolean
  readonly capped: boolean
  readonly canSwitchToGraph: boolean
  readonly onSelectNode: (ref: MemoryRef) => void
  readonly onSwitchToGraph: () => void
}) {
  const [groupFilter, setGroupFilter] = useState<MemoryGroupId>('all')
  const [filterText, setFilterText] = useState('')

  const filtered = useMemo(() => {
    const q = filterText.trim().toLowerCase()
    return nodes.filter(node => {
      if (groupFilter !== 'all' && node.group !== groupFilter) return false
      if (!q) return true
      return node.label.toLowerCase().includes(q) || node.memoryRef.toLowerCase().includes(q)
    })
  }, [nodes, groupFilter, filterText])

  const grouped = useMemo(() => {
    const sections: { readonly id: string; readonly label: string; readonly items: readonly GraphNodeView[] }[] = []
    for (const section of GROUP_SECTIONS) {
      const items = filtered.filter(n => n.group === section.id)
      if (items.length > 0) sections.push({ id: section.id, label: section.label, items })
    }
    const ungrouped = filtered.filter(n => n.group === null)
    if (ungrouped.length > 0) sections.push({ id: 'ungrouped', label: '未分类记忆', items: ungrouped })
    return sections
  }, [filtered])

  return (
    <div className="ex-memory-list-fallback" data-memory-list-fallback="true">
      <div className="ex-memory-list-head">
        <div className="ex-memory-list-filters" role="group" aria-label="自然语言分组筛选">
          <button
            type="button"
            className="ex-memory-filter-chip"
            aria-pressed={groupFilter === 'all'}
            onClick={() => setGroupFilter('all')}
          >
            全部 ({nodes.length})
          </button>
          {GROUP_SECTIONS.map(sec => (
            <button
              key={sec.id}
              type="button"
              className="ex-memory-filter-chip"
              aria-pressed={groupFilter === sec.id}
              data-group-filter={sec.id}
              onClick={() => setGroupFilter(sec.id)}
            >
              {sec.label}
            </button>
          ))}
        </div>

        <div className="ex-memory-list-controls">
          <div className="ex-memory-list-search">
            <Search size={13} strokeWidth={1.5} aria-hidden="true" />
            <input
              type="search"
              className="ex-memory-list-search__input"
              aria-label="筛选记忆列表"
              placeholder="过滤当前列表…"
              value={filterText}
              onChange={e => setFilterText(e.target.value)}
            />
          </div>
          {canSwitchToGraph && (
            <button
              type="button"
              className="ex-memory-tool-btn ex-memory-list-back"
              data-action="switch-memory-graph"
              onClick={onSwitchToGraph}
            >
              <Network size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>返回图谱</span>
            </button>
          )}
        </div>
      </div>

      {relationsUnavailable && (
        <div className="ex-memory-list-banner" role="status" data-relations-unavailable="true">
          <AlertCircle size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>关系暂不可用 · 当前范围无已确认关系边，已自动切换为可检索列表。</span>
        </div>
      )}

      {capped && (
        <div className="ex-memory-list-banner" role="status" data-graph-capped="true">
          <AlertCircle size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>已达上限（60 节点）· 列表中可按分组与关键词快速检索并核查详情。</span>
        </div>
      )}

      {grouped.length === 0 ? (
        <p className="ex-meta-text ex-memory-list-empty">
          {nodes.length === 0 ? '当前范围尚无已形成记忆节点。' : '未找到匹配该筛选条件的记忆节点。'}
        </p>
      ) : (
        <div className="ex-memory-list-groups">
          {grouped.map(section => (
            <div key={section.id} className="ex-memory-list-group" data-memory-group={section.id}>
              <div className="ex-memory-list-group__head">
                <span className="ex-memory-section-eyebrow">{section.label}</span>
                <span className="ex-meta-text ex-tabular">{section.items.length} 条</span>
              </div>
              <div className="ex-memory-list-rows">
                {section.items.map(node => (
                  <button
                    key={node.memoryRef}
                    type="button"
                    className="ex-memory-list-row"
                    data-list-node={node.memoryRef}
                    data-locate-ref={node.memoryRef}
                    data-active={focusedRef === node.memoryRef ? 'true' : 'false'}
                    onClick={() => onSelectNode(node.memoryRef)}
                  >
                    <span className="ex-memory-list-row__label">{node.label}</span>
                    <span className="ex-memory-list-row__meta">
                      <span className="ex-memory-group-tag">
                        {node.layer === 'source' ? '来源层' : node.layer === 'cognition' ? '认知层' : '未分层'}
                      </span>
                      <span className="ex-meta-text ex-tabular">{formatMemoryTime(node.updatedAt)}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
