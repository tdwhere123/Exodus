import type { UsageLedgerQuery, UsageLedgerResult, UsageLedgerRow, UsageTokenField } from '@exodus/protocol'

export type UsageRange = 'day' | 'week' | 'month' | 'all'
export type UsageFilters = UsageLedgerQuery['filters']
export const NO_USAGE_FILTERS: UsageFilters = {}
export const tokenColumns = [
  ['input', '输入'], ['output', '输出'], ['cacheRead', '缓存读'], ['cacheWrite', '缓存写'], ['total', '合计'],
] as const
export const sessionKindLabels = { main: 'Main', room: 'Room', fork: 'Fork', worker: 'Worker' } as const

export function buildUsageQuery(
  range: UsageRange, now: Date, filters: UsageFilters = NO_USAGE_FILTERS, includeActivity = false,
): UsageLedgerQuery {
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  if (range === 'week') start.setDate(start.getDate() - (start.getDay() + 6) % 7)
  if (range === 'month') start.setDate(1)
  return {
    sinceMs: range === 'all' ? null : start.getTime(),
    untilMs: now.getTime(), tzOffsetMinutes: now.getTimezoneOffset(), includeActivity, filters,
  }
}

export function formatReportedTokens(field: UsageTokenField): string {
  return field.reportedRequests === 0 ? '—' : field.sum.toLocaleString('en-US')
}

export function hasMissingTokens(row: UsageLedgerResult['totals']): boolean {
  return tokenColumns.some(([field]) => row[field].reportedRequests < row.requestCount)
}

export function ledgerRowKey(row: UsageLedgerRow): string {
  return JSON.stringify([row.sessionKind, row.providerId, row.modelId, row.botId, row.roomId, row.workItemId])
}

export function activityLevels(activity: NonNullable<UsageLedgerResult['activity']>): number[] {
  const counts = activity.map(day => day.requestCount).filter(count => count > 0).sort((a, b) => a - b)
  const thresholds = [0.25, 0.5, 0.75].map(quantile => counts[Math.ceil(counts.length * quantile) - 1] ?? 0)
  return activity.map(({ requestCount }) => requestCount === 0 ? 0 : 1 + thresholds.filter(threshold => threshold < requestCount).length)
}

export type ActivityMonthTick = {
  readonly column: number
  readonly label: string
}

export function buildMonthTicks(
  activity: NonNullable<UsageLedgerResult['activity']>,
): readonly ActivityMonthTick[] {
  const weeks = Math.ceil(activity.length / 7)
  const ticks: (ActivityMonthTick & { readonly leadingPartial?: boolean })[] = []
  let lastMonth = ''
  for (let week = 0; week < weeks; week += 1) {
    const start = week * 7
    const slice = activity.slice(start, start + 7)
    const firstOfMonth = slice.find(entry => entry.day.endsWith('-01'))
    const sample = firstOfMonth ?? (week === 0 ? slice[0] : undefined)
    if (!sample) continue
    const monthKey = sample.day.slice(0, 7)
    if (monthKey === lastMonth) continue
    const monthNum = Number.parseInt(sample.day.slice(5, 7), 10)
    if (Number.isNaN(monthNum)) continue
    const column = week + 1
    // Skip a trailing 1-week stub at the far right edge so month labels never overflow the grid.
    if (firstOfMonth && weeks > 4 && weeks - week < 2) {
      lastMonth = monthKey
      continue
    }
    const prev = ticks[ticks.length - 1]
    if (prev && column - prev.column < 2) {
      if (prev.leadingPartial) {
        ticks[ticks.length - 1] = { column, label: `${monthNum}月` }
      }
      lastMonth = monthKey
      continue
    }
    ticks.push({
      column,
      label: `${monthNum}月`,
      ...(firstOfMonth ? {} : { leadingPartial: true }),
    })
    lastMonth = monthKey
  }
  return ticks.map(({ column, label }) => ({ column, label }))
}
