import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Folder, Search } from 'lucide-react'
import type { ImportCandidateStatus, ImportSessionCandidate } from '@exodus/protocol'
import {
  excludeVisibleSessions,
  isSelectableCandidate,
  projectCheckState,
  toggleProjectCollapsed,
  toggleProjectSelection,
  toggleSessionSelection,
  type ImportSelectionState,
  type ProjectCheckState,
} from './import-selection.ts'
import { RedactedTextInline } from './import-redaction-review.tsx'

function TriStateCheckbox({
  state,
  label,
  disabled,
  onToggle,
}: {
  readonly state: ProjectCheckState
  readonly label: string
  readonly disabled?: boolean
  readonly onToggle: () => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'indeterminate'
  }, [state])
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={state === 'checked'}
      disabled={disabled}
      aria-label={label}
      onChange={onToggle}
    />
  )
}

function candidateBadge(status: ImportCandidateStatus): { readonly label: string; readonly tone: string } {
  switch (status) {
    case 'new':
      return { label: '新发现', tone: 'new' }
    case 'changed':
      return { label: '有更新', tone: 'new' }
    case 'imported_unchanged':
      return { label: '已导入·无变化', tone: 'neutral' }
    case 'needs_confirmation':
      return { label: '需确认', tone: 'warn' }
    case 'withdrawn':
      return { label: '已撤回', tone: 'neutral' }
    case 'unparseable':
      return { label: '解析异常', tone: 'fail' }
  }
}

export function ImportSessionTree({
  candidates,
  selection,
  onChangeSelection,
}: {
  readonly candidates: readonly ImportSessionCandidate[]
  readonly selection: ImportSelectionState
  readonly onChangeSelection: (next: ImportSelectionState) => void
}) {
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | ImportCandidateStatus>('all')

  const filteredCandidates = useMemo(() => {
    const q = search.trim().toLowerCase()
    return candidates.filter(item => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false
      if (!q) return true
      const textPreview = item.preview.map(s => (s.kind === 'text' ? s.text : '')).join(' ').toLowerCase()
      return (
        item.title.toLowerCase().includes(q)
        || item.projectLabel.toLowerCase().includes(q)
        || textPreview.includes(q)
      )
    })
  }, [candidates, search, statusFilter])

  const groupedAll = useMemo(() => {
    const map = new Map<string, ImportSessionCandidate[]>()
    for (const item of candidates) {
      const list = map.get(item.projectLabel) ?? []
      list.push(item)
      map.set(item.projectLabel, list)
    }
    return map
  }, [candidates])

  const groupedVisible = useMemo(() => {
    const map = new Map<string, ImportSessionCandidate[]>()
    for (const item of filteredCandidates) {
      const list = map.get(item.projectLabel) ?? []
      list.push(item)
      map.set(item.projectLabel, list)
    }
    return [...map.entries()]
  }, [filteredCandidates])

  const counts = useMemo(() => {
    let selectedCount = 0
    for (const item of candidates) {
      if (isSelectableCandidate(item) && selection.selectedKeys.has(item.sessionKey)) selectedCount += 1
    }
    return {
      discovered: candidates.length,
      selected: selectedCount,
      excluded: candidates.length - selectedCount,
    }
  }, [candidates, selection])

  return (
    <div className="ex-import-tree-wrap" data-import-tree="true">
      <div className="ex-import-summary">
        <span className="ex-mono ex-import-counts" data-import-counts="true">
          发现 {counts.discovered} · 已选 {counts.selected} · 排除 {counts.excluded}
        </span>
        <div className="ex-import-filters">
          <div className="ex-import-search-box">
            <Search size={16} strokeWidth={1.5} className="ex-import-search-box__icon" aria-hidden="true" />
            <input
              type="search"
              className="ex-input ex-import-filter-search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="筛选项目或会话内容…"
              aria-label="筛选扫描结果"
            />
          </div>
          <select
            className="ex-input ex-import-filter-status"
            value={statusFilter}
            aria-label="按状态筛选"
            onChange={e => setStatusFilter(e.target.value as 'all' | ImportCandidateStatus)}
          >
            <option value="all">全部状态</option>
            <option value="new">新发现</option>
            <option value="changed">有更新</option>
            <option value="needs_confirmation">需确认</option>
            <option value="imported_unchanged">已导入·无变化</option>
            <option value="unparseable">解析异常</option>
          </select>
          <button
            type="button"
            className="ex-btn ex-btn--secondary"
            data-action="exclude-visible"
            onClick={() => onChangeSelection(excludeVisibleSessions(selection, filteredCandidates))}
          >
            排除当前显示项
          </button>
        </div>
      </div>

      <div className="ex-import-tree">
        {groupedVisible.map(([projectLabel, visibleRows]) => {
          const allProjectRows = groupedAll.get(projectLabel) ?? visibleRows
          const check = projectCheckState(selection, allProjectRows)
          const collapsed = selection.collapsedProjects.has(projectLabel)
          const hasSelectable = allProjectRows.some(isSelectableCandidate)

          return (
            <div key={projectLabel} className="ex-import-project" data-import-project={projectLabel}>
              <div className="ex-import-project__head">
                <TriStateCheckbox
                  state={check}
                  disabled={!hasSelectable}
                  label={`选择项目 ${projectLabel}`}
                  onToggle={() => onChangeSelection(toggleProjectSelection(selection, allProjectRows))}
                />
                <button
                  type="button"
                  className="ex-rail__icon-btn ex-import-project__toggle"
                  aria-expanded={!collapsed}
                  aria-label={collapsed ? `展开 ${projectLabel}` : `折叠 ${projectLabel}`}
                  onClick={() => onChangeSelection(toggleProjectCollapsed(selection, projectLabel))}
                >
                  {collapsed ? <ChevronRight size={16} strokeWidth={1.5} /> : <ChevronDown size={16} strokeWidth={1.5} />}
                </button>
                <Folder size={16} strokeWidth={1.5} className="ex-import-project__folder" aria-hidden="true" />
                <span className="ex-ui-label ex-import-project__name">{projectLabel}</span>
                <span className="ex-mono ex-meta-text ex-tabular">{visibleRows.length} 条</span>
              </div>

              {!collapsed && (
                <div className="ex-import-project__rows">
                  {visibleRows.map(candidate => {
                    const selectable = isSelectableCandidate(candidate)
                    const checked = selection.selectedKeys.has(candidate.sessionKey)
                    const badge = candidateBadge(candidate.status)
                    return (
                      <label
                        key={candidate.sessionKey}
                        className="ex-import-candidate"
                        data-candidate={candidate.sessionKey}
                        data-selected={checked ? 'true' : 'false'}
                        data-selectable={selectable ? 'true' : 'false'}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!selectable}
                          onChange={() => onChangeSelection(toggleSessionSelection(selection, candidate.sessionKey))}
                        />
                        <div className="ex-import-candidate__body">
                          <div className="ex-import-candidate__head">
                            <span className="ex-ui-label ex-import-candidate__title">
                              {candidate.title || candidate.sessionKey}
                            </span>
                            <span className={`ex-import-pill ex-import-pill--${badge.tone}`}>
                              {badge.label}
                            </span>
                            {candidate.messageCount !== null && (
                              <span className="ex-mono ex-meta-text ex-tabular">
                                {candidate.messageCount} 条消息
                              </span>
                            )}
                          </div>
                          <div className="ex-meta-text ex-import-candidate__preview">
                            <RedactedTextInline spans={candidate.preview} />
                          </div>
                        </div>
                      </label>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
        {groupedVisible.length === 0 && (
          <p className="ex-meta-text ex-import-tree__empty">
            当前筛选条件下无匹配会话，原有已选集合保持不变。
          </p>
        )}
      </div>
    </div>
  )
}
