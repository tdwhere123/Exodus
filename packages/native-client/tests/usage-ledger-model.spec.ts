import { expect, it } from 'vitest'
import { activityLevels, buildUsageQuery, formatReportedTokens, hasMissingTokens } from '../src/client/profile/usage-ledger-model.ts'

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
