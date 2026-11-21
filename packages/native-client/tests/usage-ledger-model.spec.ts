import { expect, it } from 'vitest'
import { activityLevels, buildMonthTicks, buildUsageQuery, formatReportedTokens, hasMissingTokens } from '../src/client/profile/usage-ledger-model.ts'

it('uses local calendar boundaries and preserves the selected dimensions', () => {
  const now = new Date(2026, 10, 19, 18, 30)
  expect(buildUsageQuery('day', now).sinceMs).toBe(new Date(2026, 10, 19).getTime())
  expect(buildUsageQuery('week', now).sinceMs).toBe(new Date(2026, 10, 16).getTime())
  expect(buildUsageQuery('month', now).sinceMs).toBe(new Date(2026, 10, 1).getTime())
  expect(buildUsageQuery('all', now, { sessionKind: 'fork' }, true)).toEqual({
    sinceMs: null, untilMs: now.getTime(), tzOffsetMinutes: now.getTimezoneOffset(),
    filters: { sessionKind: 'fork' }, includeActivity: true,
  })
})

it('distinguishes unreported, reported zero, and partial fields and bins actual activity', () => {
  const unreported = { sum: 0, reportedRequests: 0 }
  const reportedZero = { sum: 0, reportedRequests: 1 }
  expect(formatReportedTokens(unreported)).toBe('—')
  expect(formatReportedTokens(reportedZero)).toBe('0')
  expect(hasMissingTokens({
    requestCount: 1, input: reportedZero, output: reportedZero, cacheRead: unreported, cacheWrite: unreported, total: unreported,
  })).toBe(true)
  const activity = [0, 1, 2, 3, 4].map(requestCount => ({ day: '2026-11-19', requestCount }))
  expect(activityLevels(activity)).toEqual([0, 1, 2, 3, 4])
})

it('renders all 12 calendar months without skipping December or colliding ticks', () => {
  const dayMs = 86_400_000
  const startUtc = Date.UTC(2025, 10, 16)
  const activity = Array.from({ length: 53 * 7 }, (_, idx) => ({
    day: new Date(startUtc + idx * dayMs).toISOString().slice(0, 10),
    requestCount: 1,
  }))
  const ticks = buildMonthTicks(activity)
  expect(ticks.map(t => t.label)).toEqual([
    '11月', '12月', '1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月',
  ])
  for (let i = 1; i < ticks.length; i += 1) {
    expect(ticks[i]!.column - ticks[i - 1]!.column).toBeGreaterThanOrEqual(2)
  }

  // When week 0 is a 1-week partial stub right before a full month, replace the stub instead of skipping December.
  const stubStartUtc = Date.UTC(2025, 10, 20)
  const stubActivity = Array.from({ length: 53 * 7 }, (_, idx) => ({
    day: new Date(stubStartUtc + idx * dayMs).toISOString().slice(0, 10),
    requestCount: 1,
  }))
  const stubTicks = buildMonthTicks(stubActivity)
  expect(stubTicks.map(t => t.label)).toContain('12月')
  expect(stubTicks.map(t => t.label)).toHaveLength(12)
  for (let i = 1; i < stubTicks.length; i += 1) {
    expect(stubTicks[i]!.column - stubTicks[i - 1]!.column).toBeGreaterThanOrEqual(2)
  }
})
