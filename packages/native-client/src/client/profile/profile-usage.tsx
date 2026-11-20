import { useMemo, useState } from 'react'
import { ProvenanceRibbon, UnwiredNotice } from '../data/provenance-ribbon.tsx'
import { formatModelDisplayName, formatProviderDisplayName } from '../shell/model-label.ts'
import {
  MOCK_USAGE_ROWS,
  type UsageRange,
  type UsageSessionKind,
} from './profile-preview-fixtures.ts'

const RANGE_OPTIONS: readonly { readonly id: UsageRange; readonly label: string }[] = [
  { id: 'day', label: '日' },
  { id: 'week', label: '周' },
  { id: 'month', label: '月' },
  { id: 'all', label: '全部' },
]

const SESSION_KIND_LABELS: Record<UsageSessionKind, string> = {
  all: '全部会话',
  main: 'Main',
  fork: 'Fork',
  worker: 'Worker',
}

function formatCell(value: number | null) {
  if (value === null) {
    return (
      <span className="ex-usage__unreported" title="未上报">
        —
      </span>
    )
  }
  return value.toLocaleString('en-US')
}

export function ProfileUsage({ mode }: { readonly mode: 'live' | 'mock' }) {
  const [range, setRange] = useState<UsageRange>('week')
  const [providerFilter, setProviderFilter] = useState<string>('all')
  const [modelFilter, setModelFilter] = useState<string>('all')
  const [botFilter, setBotFilter] = useState<string>('all')
  const [roomFilter, setRoomFilter] = useState<string>('all')
  const [sessionFilter, setSessionFilter] = useState<UsageSessionKind>('all')

  const providers = useMemo(
    () => [...new Set(MOCK_USAGE_ROWS.map(r => r.providerId))],
    [],
  )
  const models = useMemo(
    () => [...new Set(MOCK_USAGE_ROWS.map(r => r.modelId))],
    [],
  )
  const botNames = useMemo(
    () => [...new Set(MOCK_USAGE_ROWS.map(r => r.botName))],
    [],
  )
  const roomNames = useMemo(
    () => [...new Set(MOCK_USAGE_ROWS.map(r => r.roomName).filter((v): v is string => v !== null))],
    [],
  )

  const filteredRows = useMemo(() => {
    return MOCK_USAGE_ROWS.filter(row => {
      if (!row.ranges.includes(range)) return false
      if (providerFilter !== 'all' && row.providerId !== providerFilter) return false
      if (modelFilter !== 'all' && row.modelId !== modelFilter) return false
      if (botFilter !== 'all' && row.botName !== botFilter) return false
      if (roomFilter !== 'all' && (row.roomName ?? '__none__') !== roomFilter) return false
      if (sessionFilter !== 'all' && row.sessionKind !== sessionFilter) return false
      return true
    })
  }, [range, providerFilter, modelFilter, botFilter, roomFilter, sessionFilter])

  if (mode !== 'mock') {
    return (
      <div className="ex-profile-stack">
        <UnwiredNotice
          reason="usage_port_not_wired"
          title="用量端口尚未接线"
          detail="真实 Token 用量聚合与筛选接口尚未接通。接通后将按真实请求呈现输入、输出、缓存读/写及分维度明细，未上报字段将以「—」标示，不归一化为 0。"
        />
      </div>
    )
  }

  const hasPartial = filteredRows.some(r => r.partial)

  return (
    <div className="ex-profile-stack">
      <div className="ex-usage-toolbar">
        <div className="ex-segmented" role="group" aria-label="统计时间范围">
          {RANGE_OPTIONS.map(opt => (
            <button
              key={opt.id}
              type="button"
              className="ex-segmented__btn"
              aria-pressed={range === opt.id}
              onClick={() => setRange(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="ex-usage-toolbar__meta">
          {hasPartial && (
            <span className="ex-usage-pill ex-usage-pill--partial" title="部分服务商或会话未上报缓存读写明细">
              统计不完整
            </span>
          )}
          <ProvenanceRibbon dataSource="mock_unwired" label="用量预览" />
        </div>
      </div>

      <div className="ex-usage-filters" role="group" aria-label="用量筛选条件">
        <select
          className="ex-ghost-select ex-select-quiet"
          aria-label="按服务商筛选"
          value={providerFilter}
          onChange={e => setProviderFilter(e.target.value)}
        >
          <option value="all">Provider · 全部</option>
          {providers.map(p => (
            <option key={p} value={p}>{formatProviderDisplayName(p)}</option>
          ))}
        </select>

        <select
          className="ex-ghost-select ex-select-quiet"
          aria-label="按模型筛选"
          value={modelFilter}
          onChange={e => setModelFilter(e.target.value)}
        >
          <option value="all">Model · 全部</option>
          {models.map(m => (
            <option key={m} value={m}>{formatModelDisplayName(m)}</option>
          ))}
        </select>

        <select
          className="ex-ghost-select ex-select-quiet"
          aria-label="按 Bot 筛选"
          value={botFilter}
          onChange={e => setBotFilter(e.target.value)}
        >
          <option value="all">Bot · 全部</option>
          {botNames.map(b => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>

        <select
          className="ex-ghost-select ex-select-quiet"
          aria-label="按 Room 筛选"
          value={roomFilter}
          onChange={e => setRoomFilter(e.target.value)}
        >
          <option value="all">Room · 全部</option>
          {roomNames.map(r => (
            <option key={r} value={r}>{r}</option>
          ))}
          <option value="__none__">仅私聊</option>
        </select>

        <select
          className="ex-ghost-select ex-select-quiet"
          aria-label="按会话类型筛选"
          value={sessionFilter}
          onChange={e => setSessionFilter(e.target.value as UsageSessionKind)}
        >
          {(['all', 'main', 'fork', 'worker'] as const).map(kind => (
            <option key={kind} value={kind}>
              会话类型 · {SESSION_KIND_LABELS[kind]}
            </option>
          ))}
        </select>
      </div>

      <div className="ex-usage-table-wrap">
        <table className="ex-usage-table">
          <thead>
            <tr>
              <th scope="col">对象与模型</th>
              <th scope="col" className="ex-usage-num">输入</th>
              <th scope="col" className="ex-usage-num">输出</th>
              <th scope="col" className="ex-usage-num">缓存读</th>
              <th scope="col" className="ex-usage-num">缓存写</th>
              <th scope="col" className="ex-usage-num">合计</th>
            </tr>
          </thead>
          <tbody>
            {filteredRows.length === 0 ? (
              <tr>
                <td colSpan={6} className="ex-usage-empty">当前筛选条件下暂无记录</td>
              </tr>
            ) : (
              filteredRows.map(row => (
                <tr key={row.id}>
                  <td>
                    <div className="ex-usage-row-title">
                      <span className="ex-usage-row-name">{row.label}</span>
                      {row.partial && (
                        <span className="ex-usage-pill ex-usage-pill--partial">统计不完整</span>
                      )}
                    </div>
                    <div className="ex-usage-row-sub">
                      {formatProviderDisplayName(row.providerId)} · {formatModelDisplayName(row.modelId)} · {SESSION_KIND_LABELS[row.sessionKind]}
                    </div>
                  </td>
                  <td className="ex-usage-num">{formatCell(row.inputTokens)}</td>
                  <td className="ex-usage-num">{formatCell(row.outputTokens)}</td>
                  <td className="ex-usage-num">{formatCell(row.cacheReadTokens)}</td>
                  <td className="ex-usage-num">{formatCell(row.cacheWriteTokens)}</td>
                  <td className="ex-usage-num ex-usage-total">{formatCell(row.totalTokens)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
