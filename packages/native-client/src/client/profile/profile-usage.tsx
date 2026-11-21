import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { RotateCcw } from 'lucide-react'
import type { BotRecord, ExodusHostPort, RoomRecord, WorkItem } from '@exodus/protocol'
import { ProvenanceRibbon } from '../data/provenance-ribbon.tsx'
import { BotOrb } from '../orb/bot-orb.tsx'
import { formatModelDisplayName, formatProviderDisplayName } from '../shell/model-label.ts'
import { useSlidingIndicator } from '../theme/use-sliding-indicator.ts'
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
  const segmentedRef = useRef<HTMLDivElement>(null)
  const { rect: segIndicator, registerItem: registerRangeBtn } = useSlidingIndicator(segmentedRef, range)
  const lookup = useUsageLedger(hostPort, 'all')
  const { ledger, error } = useUsageLedger(hostPort, range, filters)

  const botById = useMemo(() => new Map(bots.map(bot => [bot.botId, bot])), [bots])
  const botNames = useMemo(
    () => new Map(bots.map(bot => [bot.botId, bot.lifecycleState === 'deleted_tombstone' ? '已删除' : bot.name])),
    [bots],
  )
  const roomNames = useMemo(() => new Map(rooms.map(room => [room.roomId, room.name])), [rooms])
  const workNames = useMemo(() => new Map(workItems.map(work => [work.workItemId, work.title])), [workItems])

  useEffect(() => {
    let active = true
    void hostPort.request('listWorkItems', {}).then(items => { if (active) setWorkItems(items) }, () => undefined)
    return () => { active = false }
  }, [hostPort])

  const dimensions = ([
    ['providerId', '服务商', 'Provider / 连接', formatProviderDisplayName],
    ['modelId', '模型', 'Model', formatModelDisplayName],
    ['botId', 'Bot', 'Bot', (id: string) => botNames.get(id) ?? id],
    ['roomId', 'Room', 'Room', (id: string) => roomNames.get(id as RoomRecord['roomId']) ?? id],
    ['workItemId', '工作项', 'WorkItem', (id: string) => workNames.get(id as WorkItem['workItemId']) ?? id],
    ['sessionKind', '类型', '会话类型', (id: string) => sessionKindLabels[id as keyof typeof sessionKindLabels]],
  ] as const)

  const hasActiveFilters = Object.keys(filters).length > 0
  const maxRowTotal = useMemo(() => {
    if (!ledger) return 0
    let max = 0
    for (const row of ledger.rows) {
      if (row.total.reportedRequests > 0 && row.total.sum > max) {
        max = row.total.sum
      }
    }
    return max
  }, [ledger])

  return (
    <div className="ex-profile-stack">
      <div className="ex-usage-controls">
        <div className="ex-usage-toolbar">
          <div
            ref={segmentedRef}
            className="ex-usage-segmented"
            data-indicator-ready={segIndicator.ready ? 'true' : 'false'}
            role="group"
            aria-label="统计时间范围"
          >
            {segIndicator.ready && (
              <span
                className="ex-usage-segmented__pill"
                aria-hidden="true"
                style={{
                  '--ex-seg-x': `${segIndicator.x}px`,
                  '--ex-seg-w': `${segIndicator.width}px`,
                } as CSSProperties}
              />
            )}
            {(Object.keys(ranges) as UsageRange[]).map(id => (
              <button
                key={id}
                ref={registerRangeBtn(id)}
                type="button"
                className="ex-usage-segmented__btn"
                aria-pressed={range === id}
                onClick={() => setRange(id)}
              >
                {ranges[id]}
              </button>
            ))}
          </div>
          <div className="ex-usage-toolbar__meta">
            {ledger?.completeness !== undefined && ledger.completeness !== 'complete' && (
              <span className="ex-usage-partial-badge" role="status">
                <span className="ex-usage-partial-dot" aria-hidden="true" />
                统计不完整
              </span>
            )}
            <ProvenanceRibbon dataSource={hostPort.dataSource} label="用量预览" />
          </div>
        </div>

        <div className="ex-usage-filters" role="group" aria-label="用量筛选条件">
          {dimensions.map(([key, shortLabel, ariaDim, display]) => {
            const options = key === 'sessionKind' ? Object.keys(sessionKindLabels) : [...new Set(
              lookup.ledger?.rows.flatMap(row => row[key] === null ? [] : [row[key]]) ?? [],
            )].sort()
            const currentValue = filters[key] ?? ''
            return (
              <select
                key={key}
                className="ex-usage-select ex-select-quiet"
                data-active={currentValue ? 'true' : 'false'}
                aria-label={`按 ${ariaDim} 筛选`}
                value={currentValue}
                onChange={event => {
                  const value = event.target.value
                  setFilters(current => {
                    const next = { ...current }
                    if (value === '') delete next[key]
                    else Object.assign(next, { [key]: value })
                    return next
                  })
                }}
              >
                <option value="">{shortLabel}</option>
                {options.map(id => <option key={id} value={id}>{display(id)}</option>)}
              </select>
            )
          })}
          {hasActiveFilters && (
            <button
              type="button"
              className="ex-usage-reset"
              onClick={() => setFilters(NO_USAGE_FILTERS)}
            >
              <RotateCcw size={13} strokeWidth={1.5} aria-hidden="true" />
              <span>重置</span>
            </button>
          )}
        </div>
      </div>

      {error && <p className="ex-profile-editor__error" role="alert">无法读取用量 · {error}</p>}
      {!ledger && !error && (
        <div className="ex-skeleton-group" role="status" aria-label="正在读取用量">
          <span className="ex-sr-only">正在读取用量</span>
          <span className="ex-skeleton ex-skeleton--block" aria-hidden="true" />
          <span className="ex-skeleton ex-skeleton--line" aria-hidden="true" />
          <span className="ex-skeleton ex-skeleton--line-short" aria-hidden="true" />
        </div>
      )}
      {(ledger?.incompleteReasons.includes('deleted_sessions_purged') || Boolean(ledger?.unreadableSessionCount)) && (
        <div className="ex-usage-notes">
          {ledger?.incompleteReasons.includes('deleted_sessions_purged') && (
            <p className="ex-meta-text ex-usage-notice">已删除会话的用量无法统计。</p>
          )}
          {Boolean(ledger?.unreadableSessionCount) && (
            <p className="ex-meta-text ex-usage-notice">{ledger?.unreadableSessionCount} 个会话的用量无法读取。</p>
          )}
        </div>
      )}

      {ledger && (
        <div className="ex-usage-table-wrap">
          <table className="ex-usage-table">
            <thead>
              <tr>
                <th scope="col" className="ex-usage-subject-col">对象与模型</th>
                <th scope="col" className="ex-usage-num">请求数</th>
                {tokenColumns.map(([key, label]) => (
                  <th key={key} scope="col" className="ex-usage-num">{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ledger.rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="ex-usage-empty">
                    {ledger.completeness === 'unavailable' ? '用量暂不可读' : '当前筛选条件下暂无记录'}
                  </td>
                </tr>
              )}
              {ledger.rows.map(row => {
                const bot = row.botId ? botById.get(row.botId) : undefined
                const missing = hasMissingTokens(row)
                const totalShare = row.total.reportedRequests > 0 && row.total.sum > 0 && maxRowTotal > 0
                  ? Math.max(6, Math.round((row.total.sum / maxRowTotal) * 100))
                  : null
                return (
                  <tr key={ledgerRowKey(row)}>
                    <td className="ex-usage-subject-col">
                      <div className="ex-usage-subject">
                        {bot && (
                          <BotOrb
                            botId={bot.botId}
                            name={bot.name}
                            avatarSpec={bot.avatarSpec}
                            lifecycle={bot.lifecycleState}
                            readiness={bot.readinessState}
                            size={24}
                            decorative
                          />
                        )}
                        <div className="ex-usage-subject__text">
                          <div className="ex-usage-row-name">
                            {row.botId ? botNames.get(row.botId) ?? row.botId : '未归因'}
                            {row.roomId && ` · ${roomNames.get(row.roomId) ?? row.roomId}`}
                            {row.workItemId && ` · ${workNames.get(row.workItemId) ?? row.workItemId}`}
                          </div>
                          <div className="ex-usage-row-sub">
                            <span>
                              {row.providerId ? formatProviderDisplayName(row.providerId) : '未归因'} · {row.modelId ? formatModelDisplayName(row.modelId) : '未归因'} · {sessionKindLabels[row.sessionKind]}
                            </span>
                            {missing && (
                              <span className="ex-usage-partial-cue" title="部分字段未上报">
                                <span className="ex-usage-partial-dot" aria-hidden="true" />
                                <span>统计不完整</span>
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="ex-usage-num">{row.requestCount.toLocaleString('en-US')}</td>
                    {tokenColumns.map(([key]) => (
                      <td key={key} className={`ex-usage-num${key === 'total' ? ' ex-usage-total' : ''}`}>
                        {row[key].reportedRequests === 0 ? (
                          <span className="ex-usage__unreported" title="未上报">—</span>
                        ) : key === 'total' && totalShare !== null ? (
                          <div className="ex-usage-total-cell">
                            <span>{formatReportedTokens(row[key])}</span>
                            <span className="ex-usage-total-bar" aria-hidden="true">
                              <span className="ex-usage-total-bar__fill" style={{ width: `${totalShare}%` }} />
                            </span>
                          </div>
                        ) : (
                          formatReportedTokens(row[key])
                        )}
                      </td>
                    ))}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
