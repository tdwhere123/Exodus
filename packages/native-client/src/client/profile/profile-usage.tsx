import { useEffect, useState } from 'react'
import type { BotRecord, ExodusHostPort, RoomRecord, WorkItem } from '@exodus/protocol'
import { ProvenanceRibbon } from '../data/provenance-ribbon.tsx'
import { formatModelDisplayName, formatProviderDisplayName } from '../shell/model-label.ts'
import {
  formatReportedTokens, hasMissingTokens, ledgerRowKey, NO_USAGE_FILTERS, sessionKindLabels, tokenColumns,
  type UsageFilters, type UsageRange,
} from './usage-ledger-model.ts'
import { useUsageLedger } from './use-usage-ledger.ts'

const ranges = { day: '日', week: '周', month: '月', all: '全部' } as const

export function ProfileUsage({ hostPort, bots, rooms }: {
  readonly mode: 'live' | 'mock'
  readonly hostPort: ExodusHostPort
  readonly bots: readonly BotRecord[]
  readonly rooms: readonly RoomRecord[]
}) {
  const [range, setRange] = useState<UsageRange>('week')
  const [filters, setFilters] = useState<UsageFilters>(NO_USAGE_FILTERS)
  const [workItems, setWorkItems] = useState<readonly WorkItem[]>([])
  const lookup = useUsageLedger(hostPort, 'all')
  const { ledger, error } = useUsageLedger(hostPort, range, filters)
  const botNames = new Map(bots.map(bot => [bot.botId, bot.lifecycleState === 'deleted_tombstone' ? '已删除' : bot.name]))
  const roomNames = new Map(rooms.map(room => [room.roomId, room.name]))
  const workNames = new Map(workItems.map(work => [work.workItemId, work.title]))

  useEffect(() => {
    let active = true
    void hostPort.request('listWorkItems', {}).then(items => { if (active) setWorkItems(items) }, () => undefined)
    return () => { active = false }
  }, [hostPort])

  const dimensions = ([
    ['providerId', 'Provider / 连接', formatProviderDisplayName], ['modelId', 'Model', formatModelDisplayName],
    ['botId', 'Bot', (id: string) => botNames.get(id) ?? id],
    ['roomId', 'Room', (id: string) => roomNames.get(id as RoomRecord['roomId']) ?? id],
    ['workItemId', 'WorkItem', (id: string) => workNames.get(id as WorkItem['workItemId']) ?? id],
    ['sessionKind', '会话类型', (id: string) => sessionKindLabels[id as keyof typeof sessionKindLabels]],
  ] as const)

  return (
    <div className="ex-profile-stack">
      <div className="ex-usage-toolbar">
        <div className="ex-segmented" role="group" aria-label="统计时间范围">
          {(Object.keys(ranges) as UsageRange[]).map(id => (
            <button key={id} type="button" className="ex-segmented__btn" aria-pressed={range === id} onClick={() => setRange(id)}>
              {ranges[id]}
            </button>
          ))}
        </div>
        <div className="ex-usage-toolbar__meta">
          {ledger?.completeness !== undefined && ledger.completeness !== 'complete' && (
            <span className="ex-usage-pill ex-usage-pill--partial" role="status">统计不完整</span>
          )}
          <ProvenanceRibbon dataSource={hostPort.dataSource} label="用量预览" />
        </div>
      </div>

      <div className="ex-usage-filters" role="group" aria-label="用量筛选条件">
        {dimensions.map(([key, label, display]) => {
          const options = key === 'sessionKind' ? Object.keys(sessionKindLabels) : [...new Set(
            lookup.ledger?.rows.flatMap(row => row[key] === null ? [] : [row[key]]) ?? [],
          )].sort()
          return (
            <select key={key} className="ex-ghost-select ex-select-quiet" aria-label={`按 ${label} 筛选`}
              value={filters[key] ?? ''} onChange={event => {
                const value = event.target.value
                setFilters(current => {
                  const next = { ...current }
                  if (value === '') delete next[key]
                  else Object.assign(next, { [key]: value })
                  return next
                })
              }}>
              <option value="">{label} · 全部</option>
              {options.map(id => <option key={id} value={id}>{display(id)}</option>)}
            </select>
          )
        })}
      </div>
      {error && <p role="alert">无法读取用量 · {error}</p>}
      {!ledger && !error && <p className="ex-meta-text" role="status">正在读取用量</p>}
      {ledger?.incompleteReasons.includes('deleted_sessions_purged') && (
        <p className="ex-meta-text">已删除会话的用量无法统计。</p>
      )}
      {Boolean(ledger?.unreadableSessionCount) && <p className="ex-meta-text">{ledger?.unreadableSessionCount} 个会话的用量无法读取。</p>}
      {ledger && (
        <div className="ex-usage-table-wrap">
          <table className="ex-usage-table">
            <thead><tr>
              <th scope="col">对象与模型</th>
              <th scope="col" className="ex-usage-num">请求数</th>
              {tokenColumns.map(([key, label]) => <th key={key} scope="col" className="ex-usage-num">{label}</th>)}
            </tr></thead>
            <tbody>
              {ledger.rows.length === 0 && (
                <tr><td colSpan={7} className="ex-usage-empty">
                  {ledger.completeness === 'unavailable' ? '用量暂不可读' : '当前筛选条件下暂无记录'}
                </td></tr>
              )}
              {ledger.rows.map(row => (
                <tr key={ledgerRowKey(row)}>
                  <td>
                    <div className="ex-usage-row-title">
                      <span className="ex-usage-row-name">
                        {row.botId ? botNames.get(row.botId) ?? row.botId : '未归因'}
                        {row.roomId && ` · ${roomNames.get(row.roomId) ?? row.roomId}`}
                        {row.workItemId && ` · ${workNames.get(row.workItemId) ?? row.workItemId}`}
                      </span>
                      {hasMissingTokens(row) && <span className="ex-usage-pill ex-usage-pill--partial">统计不完整</span>}
                    </div>
                    <div className="ex-usage-row-sub">
                      {row.providerId ? formatProviderDisplayName(row.providerId) : '未归因'} · {row.modelId ? formatModelDisplayName(row.modelId) : '未归因'} · {sessionKindLabels[row.sessionKind]}
                    </div>
                  </td>
                  <td className="ex-usage-num">{row.requestCount.toLocaleString('en-US')}</td>
                  {tokenColumns.map(([key]) => (
                    <td key={key} className={`ex-usage-num${key === 'total' ? ' ex-usage-total' : ''}`}>
                      {row[key].reportedRequests === 0
                        ? <span className="ex-usage__unreported" title="未上报">—</span>
                        : formatReportedTokens(row[key])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
