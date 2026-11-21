import { useMemo, useReducer, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, ExternalLink, FileText, Search } from 'lucide-react'
import type { RichUiColumnSpec, RichUiItemView, RichUiScalar, RichUiView } from '@exodus/protocol'
import { RichUiActionStatus, RichUiCardFrame } from './rich-ui-card-frame.tsx'
import { requestRightPreview } from '../shell/right-preview-channel.ts'
import { useRichUiAction } from './use-rich-ui-action.ts'
import { useRichUiDataset } from './use-rich-ui-dataset.ts'

type TableLocalState = {
  readonly sortCol: string | null
  readonly sortDir: 'asc' | 'desc'
  readonly filter: string
}

type TableLocalAction =
  | { readonly type: 'toggle_sort', readonly col: string }
  | { readonly type: 'set_filter', readonly filter: string }

function tableReducer(state: TableLocalState, action: TableLocalAction): TableLocalState {
  if (action.type === 'set_filter') return { ...state, filter: action.filter }
  if (state.sortCol !== action.col) return { ...state, sortCol: action.col, sortDir: 'asc' }
  if (state.sortDir === 'asc') return { ...state, sortDir: 'desc' }
  return { ...state, sortCol: null, sortDir: 'asc' }
}

function formatCell(cell: RichUiScalar | undefined): string {
  if (cell === null || cell === undefined) return '—'
  if (typeof cell === 'boolean') return cell ? '是' : '否'
  return String(cell)
}

function formatMarkdownTable(
  columns: readonly RichUiColumnSpec[],
  rows: readonly (readonly RichUiScalar[])[],
): string {
  if (columns.length === 0) return '暂无列定义'
  const header = `| ${columns.map(c => c.name.replace(/\|/g, '\\|')).join(' | ')} |`
  const divider = `| ${columns.map(c => (c.kind === 'number' ? '---:' : '---')).join(' | ')} |`
  const body = rows.slice(0, 50).map(row =>
    `| ${columns.map((_, idx) => formatCell(row[idx]).replace(/\|/g, '\\|')).join(' | ')} |`,
  )
  return [header, divider, ...body].join('\n')
}

function compareCells(a: RichUiScalar | undefined, b: RichUiScalar | undefined): number {
  if (a === b) return 0
  if (a === null || a === undefined) return 1
  if (b === null || b === undefined) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), 'zh-CN', { numeric: true })
}

export function RichUiTableView({
  view,
  item,
  actionSchemaSupported,
}: {
  readonly view: RichUiView
  readonly item: RichUiItemView
  readonly actionSchemaSupported: boolean
}) {
  const { state: ds, goNext, goPrev } = useRichUiDataset(view.viewId, item.itemId, item.dataset, 20)
  const [local, dispatch] = useReducer(tableReducer, { sortCol: null, sortDir: 'asc', filter: '' })
  const action = useRichUiAction({
    viewId: view.viewId,
    itemId: item.itemId,
    sourceVersion: item.dataset?.sourceVersion ?? null,
    actionSchemaVersion: view.actionSchemaVersion,
  })

  const columns = item.dataset?.columns ?? []
  const degradedReason = ds.status === 'stale' ? 'source_stale' : ds.status === 'denied' ? ds.reason : null

  const displayedRows = useMemo(() => {
    const query = local.filter.trim().toLowerCase()
    let rows = ds.rows
    if (query.length > 0) {
      rows = rows.filter(row => row.some(cell => formatCell(cell).toLowerCase().includes(query)))
    }
    if (local.sortCol !== null) {
      const colIdx = columns.findIndex(c => c.name === local.sortCol)
      if (colIdx >= 0) {
        const factor = local.sortDir === 'asc' ? 1 : -1
        rows = [...rows].sort((a, b) => compareCells(a[colIdx], b[colIdx]) * factor)
      }
    }
    return rows
  }, [columns, ds.rows, local.filter, local.sortCol, local.sortDir])

  const canContinue = item.interactive && actionSchemaSupported && ds.status === 'ok'

  const quoteSummary = () => {
    const title = item.title ?? '数据表'
    const parts = [title, `当前页 ${displayedRows.length} 行`]
    if (ds.status === 'ok' && ds.total !== null) parts.push(`共 ${ds.total} 行`)
    if (local.filter.trim()) parts.push(`筛选「${local.filter.trim()}」`)
    if (local.sortCol) parts.push(`按 ${local.sortCol} ${local.sortDir === 'asc' ? '升序' : '降序'}`)
    return parts.join(' · ')
  }

  const previewContent = () => formatMarkdownTable(columns, displayedRows)

  return (
    <RichUiCardFrame view={view} item={item} degradedReason={degradedReason} quoteSummary={quoteSummary} previewContent={previewContent}>
      <div className="ex-rui-table-wrap">
        <div className="ex-rui-table-toolbar">
          <label className="ex-rui-filter-box">
            <Search size={13} strokeWidth={1.5} aria-hidden="true" />
            <input
              type="search"
              className="ex-rui-filter-input"
              placeholder="本地筛选当前页…"
              aria-label="筛选表格"
              value={local.filter}
              onChange={ev => dispatch({ type: 'set_filter', filter: ev.target.value })}
            />
          </label>
          <span className="ex-rui-table-count ex-tabular">
            显示 {displayedRows.length} 行
            {ds.status === 'ok' && ds.total !== null ? ` / 共 ${ds.total} 行` : ''}
          </span>
        </div>

        <div className="ex-rui-table-scroll">
          {ds.status === 'loading' && ds.rows.length === 0 ? (
            <div className="ex-rui-empty">正在读取数据…</div>
          ) : columns.length === 0 ? (
            <div className="ex-rui-empty">暂无列定义</div>
          ) : (
            <table className="ex-rui-table">
              <thead>
                <tr>
                  {columns.map(col => {
                    const active = local.sortCol === col.name
                    return (
                      <th key={col.name} scope="col" className={col.kind === 'number' ? 'ex-rui-num' : undefined}>
                        <button
                          type="button"
                          className="ex-rui-sort-btn"
                          onClick={() => dispatch({ type: 'toggle_sort', col: col.name })}
                        >
                          <span>{col.name}</span>
                          {active
                            ? (local.sortDir === 'asc'
                              ? <ArrowUp size={12} strokeWidth={1.5} aria-hidden="true" />
                              : <ArrowDown size={12} strokeWidth={1.5} aria-hidden="true" />)
                            : <ArrowUpDown size={12} strokeWidth={1.5} aria-hidden="true" />}
                        </button>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {displayedRows.length === 0 ? (
                  <tr>
                    <td colSpan={columns.length} className="ex-rui-empty-cell">无匹配记录</td>
                  </tr>
                ) : (
                  displayedRows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {columns.map((col, cIdx) => (
                        <td
                          key={col.name}
                          className={col.kind === 'number' ? 'ex-rui-num ex-tabular' : undefined}
                        >
                          {formatCell(row[cIdx])}
                        </td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>

        <footer className="ex-rui-footer">
          <div className="ex-rui-pager">
            {ds.status === 'ok' && (ds.offset > 0 || ds.nextOffset !== null) && (
              <>
                <button type="button" className="ex-rui-btn-ghost" disabled={ds.offset === 0} onClick={goPrev}>
                  <ChevronLeft size={13} strokeWidth={1.5} aria-hidden="true" />
                  <span>上一页</span>
                </button>
                <span className="ex-rui-pager__info ex-tabular">
                  {ds.offset + 1}–{ds.offset + ds.rows.length}
                  {ds.total !== null ? ` / ${ds.total}` : ''}
                </span>
                <button type="button" className="ex-rui-btn-ghost" disabled={ds.nextOffset === null} onClick={goNext}>
                  <span>下一页</span>
                  <ChevronRight size={13} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </>
            )}
          </div>
          <div className="ex-rui-footer__actions">
            <RichUiActionStatus phase={action.phase} onReconcile={action.reconcile} onReset={action.reset} />
            {item.interactive && (
              <button
                type="button"
                className="ex-rui-btn-primary"
                aria-busy={action.busy}
                disabled={!canContinue || action.busy}
                onClick={() => action.submit('continue', {
                  sortBy: local.sortCol,
                  sortDir: local.sortCol ? local.sortDir : null,
                  filter: local.filter.trim() || null,
                  offset: ds.status === 'ok' ? ds.offset : 0,
                })}
              >
                让 Bot 根据当前结果继续
              </button>
            )}
          </div>
        </footer>
      </div>
    </RichUiCardFrame>
  )
}

export function RichUiMetricView({
  view,
  item,
}: {
  readonly view: RichUiView
  readonly item: RichUiItemView
}) {
  const { state: ds } = useRichUiDataset(view.viewId, item.itemId, item.dataset, 12)
  const degradedReason = ds.status === 'stale' ? 'source_stale' : ds.status === 'denied' ? ds.reason : null
  const cols = item.dataset?.columns ?? []
  const labelIdx = item.fields?.label ? Math.max(0, cols.findIndex(c => c.name === item.fields?.label)) : 0
  const valIdx = item.fields?.value ? Math.max(0, cols.findIndex(c => c.name === item.fields?.value)) : Math.min(1, Math.max(0, cols.length - 1))

  const entries = ds.rows.map((row, idx) => ({
    label: formatCell(row[labelIdx] ?? `指标 ${idx + 1}`),
    value: formatCell(row[valIdx]),
    note: cols.length > 2 ? formatCell(row[2]) : null,
  }))

  const quoteSummary = () => {
    const title = item.title ?? '关键指标'
    const top = entries.slice(0, 4).map(e => `${e.label}: ${e.value}`).join('；')
    return top ? `${title}｜${top}` : title
  }

  return (
    <RichUiCardFrame view={view} item={item} degradedReason={degradedReason} quoteSummary={quoteSummary}>
      {entries.length === 0 ? (
        <div className="ex-rui-empty">{ds.status === 'loading' ? '正在读取指标…' : '暂无指标数据'}</div>
      ) : (
        <div className="ex-rui-metrics">
          {entries.map((entry, idx) => (
            <div key={idx} className="ex-rui-metric">
              <span className="ex-rui-metric__label">{entry.label}</span>
              <span className="ex-rui-metric__value ex-tabular">{entry.value}</span>
              {entry.note && entry.note !== '—' && <span className="ex-rui-metric__note">{entry.note}</span>}
            </div>
          ))}
        </div>
      )}
    </RichUiCardFrame>
  )
}

export function RichUiCompareView({
  view,
  item,
  actionSchemaSupported,
}: {
  readonly view: RichUiView
  readonly item: RichUiItemView
  readonly actionSchemaSupported: boolean
}) {
  const { state: ds } = useRichUiDataset(view.viewId, item.itemId, item.dataset, 30)
  const [focusIdx, setFocusIdx] = useState<number | null>(null)
  const action = useRichUiAction({
    viewId: view.viewId,
    itemId: item.itemId,
    sourceVersion: item.dataset?.sourceVersion ?? null,
    actionSchemaVersion: view.actionSchemaVersion,
  })
  const cols = item.dataset?.columns ?? []
  const degradedReason = ds.status === 'stale' ? 'source_stale' : ds.status === 'denied' ? ds.reason : null
  const canContinue = item.interactive && actionSchemaSupported && ds.status === 'ok'

  const quoteSummary = () => {
    const title = item.title ?? '方案对比'
    const focused = focusIdx !== null && ds.rows[focusIdx] ? `已标记第 ${focusIdx + 1} 项 (${formatCell(ds.rows[focusIdx]![0])})` : `共 ${ds.rows.length} 项对比`
    return `${title}｜${focused}`
  }

  const previewContent = () => formatMarkdownTable(cols, ds.rows)

  return (
    <RichUiCardFrame view={view} item={item} degradedReason={degradedReason} quoteSummary={quoteSummary} previewContent={previewContent}>
      {cols.length === 0 || ds.rows.length === 0 ? (
        <div className="ex-rui-empty">{ds.status === 'loading' ? '正在加载对比项…' : '暂无对比数据'}</div>
      ) : (
        <div className="ex-rui-compare">
          <div className="ex-rui-table-scroll">
            <table className="ex-rui-table">
              <thead>
                <tr>
                  {cols.map(col => <th key={col.name} scope="col">{col.name}</th>)}
                </tr>
              </thead>
              <tbody>
                {ds.rows.map((row, rIdx) => (
                  <tr
                    key={rIdx}
                    className={focusIdx === rIdx ? 'ex-rui-row--selected' : undefined}
                    onClick={() => setFocusIdx(prev => (prev === rIdx ? null : rIdx))}
                  >
                    {cols.map((col, cIdx) => (
                      <td key={col.name} className={col.kind === 'number' ? 'ex-rui-num ex-tabular' : undefined}>
                        {formatCell(row[cIdx])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {item.interactive && (
            <footer className="ex-rui-footer">
              <span className="ex-rui-hint">
                {focusIdx !== null ? `已选中第 ${focusIdx + 1} 行（本地标记）` : '点击行可本地高亮，不触发模型'}
              </span>
              <div className="ex-rui-footer__actions">
                <RichUiActionStatus phase={action.phase} onReconcile={action.reconcile} onReset={action.reset} />
                <button
                  type="button"
                  className="ex-rui-btn-primary"
                  aria-busy={action.busy}
                  disabled={!canContinue || action.busy}
                  onClick={() => action.submit('continue', {
                    selectedRow: focusIdx,
                    selectedLabel: focusIdx !== null && ds.rows[focusIdx] ? formatCell(ds.rows[focusIdx]![0]) : null,
                  })}
                >
                  让 Bot 根据当前结果继续
                </button>
              </div>
            </footer>
          )}
        </div>
      )}
    </RichUiCardFrame>
  )
}

export function RichUiExcerptView({
  view,
  item,
}: {
  readonly view: RichUiView
  readonly item: RichUiItemView
}) {
  const text = typeof item.params.text === 'string' ? item.params.text : ''
  const quoteSummary = () => `${item.title ?? '来源摘录'}：${text.slice(0, 280)}`
  const previewContent = () => text.split(/\r\n?|\n/).map(line => `> ${line}`).join('\n')

  return (
    <RichUiCardFrame view={view} item={item} quoteSummary={quoteSummary} previewContent={previewContent}>
      <blockquote className="ex-rui-excerpt">
        <p className="ex-rui-excerpt__text">{text}</p>
      </blockquote>
    </RichUiCardFrame>
  )
}

export function RichUiDocumentPreviewView({
  view,
  item,
}: {
  readonly view: RichUiView
  readonly item: RichUiItemView
}) {
  const displayName = typeof item.params.displayName === 'string'
    ? item.params.displayName
    : item.dataset?.displayName ?? '文档'
  const range = item.params.range as { startLine?: number, endLine?: number } | undefined
  const startLine = typeof range?.startLine === 'number' ? range.startLine : 1
  const endLine = typeof range?.endLine === 'number' ? range.endLine : null
  const { state: ds } = useRichUiDataset(view.viewId, item.itemId, item.dataset, 8)
  const degradedReason = ds.status === 'stale' ? 'source_stale' : ds.status === 'denied' ? ds.reason : null

  const rangeLabel = endLine !== null ? `L${startLine}–L${endLine}` : (item.dataset?.rowCount ? `共 ${item.dataset.rowCount} 行` : '只读预览')
  const quoteSummary = () => `${displayName} (${rangeLabel})`
  const previewContent = () => {
    const lines = ds.status === 'ok' && ds.rows.length > 0
      ? ds.rows.map(row => `${formatCell(row[0])}  ${formatCell(row[1])}`).join('\n')
      : `${displayName} (${rangeLabel})`
    return `### ${displayName} (${rangeLabel})\n\n\`\`\`\n${lines}\n\`\`\``
  }

  const openInRightPanel = () => {
    requestRightPreview({
      key: `${view.viewId}:${item.itemId}`,
      title: item.title ?? displayName,
      subtitle: rangeLabel,
      kind: 'rich_ui',
      content: previewContent(),
    })
  }

  return (
    <RichUiCardFrame view={view} item={item} degradedReason={degradedReason} quoteSummary={quoteSummary} previewContent={previewContent}>
      <div className="ex-rui-doc">
        <div className="ex-rui-doc__head">
          <div className="ex-rui-doc__file">
            <FileText size={16} strokeWidth={1.5} aria-hidden="true" />
            <span className="ex-rui-doc__name">{displayName}</span>
            <span className="ex-rui-doc__range ex-tabular">{rangeLabel}</span>
          </div>
          <button
            type="button"
            className="ex-rui-btn-ghost"
            data-rich-ui-action="open-doc-right-panel"
            onClick={openInRightPanel}
          >
            <span>在右侧面板打开</span>
            <ExternalLink size={13} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
        {ds.status === 'ok' && ds.rows.length > 0 && (
          <pre className="ex-rui-doc__snippet ex-tabular">
            {ds.rows.slice(0, 6).map((row, idx) => (
              <div key={idx} className="ex-rui-doc__line">
                <span className="ex-rui-doc__ln">{formatCell(row[0])}</span>
                <span>{formatCell(row[1])}</span>
              </div>
            ))}
          </pre>
        )}
      </div>
    </RichUiCardFrame>
  )
}
