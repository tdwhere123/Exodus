import { expect, it } from 'vitest'
import { HOST_COMMAND_METHODS, parseHostRequest, parseHostResult, parseSkillFilterPolicy } from '../src/index.ts'

it('validates usage ledger filters, time ranges, and reported token evidence', () => {
  const query = { sinceMs: null, untilMs: 100, tzOffsetMinutes: -480, includeActivity: true, filters: { sessionKind: 'room' } }
  expect(parseHostRequest('usageLedger', query)).toEqual(query)
  expect(() => parseHostRequest('usageLedger', { ...query, filters: { providerId: null } })).toThrow()
  expect(() => parseHostRequest('usageLedger', { ...query, sinceMs: 101 })).toThrow(/reversed/)

  const unreported = { sum: 0, reportedRequests: 0 }
  const totals = {
    requestCount: 1, input: { sum: 12, reportedRequests: 1 }, output: unreported,
    cacheRead: unreported, cacheWrite: unreported, total: unreported,
  }
  const row = { ...totals, providerId: 'fake', modelId: null, botId: null, roomId: null, workItemId: null, sessionKind: 'main' }
  const ledger = {
    rows: [row], totals, activity: [{ day: '2024-02-29', requestCount: 1 }], completeness: 'partial',
    incompleteReasons: ['deleted_sessions_purged'], unreadableSessionCount: 0, lastKnownSuccessByProvider: { fake: 90 },
  }
  expect(parseHostResult('usageLedger', ledger)).toEqual(ledger)
  expect(() => parseHostResult('usageLedger', {
    ...ledger, totals: { ...totals, total: { sum: 4, reportedRequests: 0 } },
  })).toThrow(/requires a reporting request/)
  expect(() => parseHostResult('usageLedger', {
    ...ledger, rows: [{ ...row, output: { sum: 2, reportedRequests: 2 } }],
  })).toThrow(/exceed request count/)
  expect(() => parseHostResult('usageLedger', {
    ...ledger, activity: [{ day: '2025-02-29', requestCount: 1 }],
  })).toThrow(/calendar day/)
})

it('admits only declared profile read fields and validates serialized skill policies', () => {
  expect(HOST_COMMAND_METHODS).toEqual(expect.arrayContaining([
    'usageLedger', 'providerDirectory', 'botSkills', 'lifecycleImpact', 'lifecycleOp',
  ]))
  const provider = {
    providerId: 'test', displayName: 'Test', registered: false, declared: true, defaultBaseURL: null,
    nativeAuth: { oauth: false, envNames: ['TEST_KEY'] }, configError: null,
  }
  expect(parseHostResult('providerDirectory', [provider])).toEqual([provider])
  expect(() => parseHostResult('providerDirectory', [{
    ...provider, nativeAuth: { ...provider.nativeAuth, tokenValue: 'secret' },
  }])).toThrow(/undeclared/)
  const policy = parseSkillFilterPolicy('{"mode":"allow","skills":["example"]}')
  expect(parseHostResult('botSkills', { available: [], policy, missing: ['example'] })).toMatchObject({ policy })
  expect(() => parseSkillFilterPolicy('{"mode":"all","skills":[]}')).toThrow(/undeclared/)
  const impact = {
    version: 1, isPrimary: true, primaryCandidates: [], coordinatorRooms: [], memberRooms: [],
    activeWorkItems: [], pendingDeliveryCount: 0, enabledRoutineCount: 0,
  }
  expect(parseHostResult('lifecycleImpact', impact)).toEqual(impact)
  expect(() => parseHostRequest('lifecycleOp', { botId: 'bot-1', kind: 'delete' })).toThrow(/lifecycle op kind/)
  expect(parseHostResult('lifecycleOp', null)).toBeNull()
})
