import { describe, expect, it } from 'vitest'
import {
  botId,
  mockUnwiredPort,
  parseAlertCounts,
  parseAvatarSpec,
  parseCommandEnvelope,
  parseDataSource,
  parseDeliveryState,
  parseEventCursor,
  parseFrozenSendSnapshot,
  parseSessionTranscriptView,
  parseTurnState,
  parseUsage,
  pickIdentityHue,
  refuseUnconnectedMemory,
  snapshotsMatchForSteer,
} from '../src/index.ts'

describe('shared protocol', () => {
  it('rejects mixing model, memory, and mock provenance into TurnState', () => {
    expect(() => parseTurnState('model_unavailable')).toThrow(/not a TurnState/)
    expect(() => parseTurnState('zero_memory_formed')).toThrow(/not a TurnState/)
    expect(() => parseTurnState('mock_unwired')).toThrow(/not a TurnState/)
    expect(parseTurnState('queued')).toBe('queued')
  })

  it('keeps unknown usage distinct from zero and rejects non-counts', () => {
    expect(parseUsage({ kind: 'unknown', reason: 'provider omitted usage' })).toEqual({
      kind: 'unknown',
      reason: 'provider omitted usage',
    })
    expect(() => parseUsage({ kind: 'unknown', reason: 'x', inputTokens: 0 })).toThrow()
    expect(() => parseUsage({ kind: 'known', inputTokens: 0, outputTokens: -1 })).toThrow()
    expect(() => parseUsage({ kind: 'known', inputTokens: 1.5, outputTokens: 1 })).toThrow()
    expect(() => parseUsage({ kind: 'known', inputTokens: Number.NaN, outputTokens: 1 })).toThrow()
  })

  it('parses command envelopes, cursors, and data sources', () => {
    const envelope = parseCommandEnvelope(
      { requestId: 'r1', expectedVersion: null, body: { ok: true } },
      body => body as { ok: boolean },
    )
    expect(envelope.expectedVersion).toBeNull()
    expect(() => parseCommandEnvelope(
      { requestId: 'r1', expectedVersion: -1, body: {} },
      body => body,
    )).toThrow()
    expect(parseEventCursor({ kind: 'resync' })).toEqual({ kind: 'resync' })
    expect(parseDataSource('mock_unwired')).toBe('mock_unwired')
    expect(botId('bot-1')).toBe('bot-1')
    expect(() => botId('')).toThrow()
    expect(() => parseDataSource('live_mock')).toThrow()
  })

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid or unsafe numeric token %s at every numeric boundary',
    value => {
      expect(() => parseUsage({ kind: 'known', inputTokens: value, outputTokens: 0 })).toThrow()
      expect(() => parseUsage({ kind: 'known', inputTokens: 0, outputTokens: value })).toThrow()
      expect(() => parseCommandEnvelope({ requestId: 'r1', expectedVersion: value, body: {} }, body => body)).toThrow()
      expect(() => parseEventCursor({ kind: 'seq', seq: value })).toThrow()
    },
  )

  it('retains exactly representable numeric boundary values', () => {
    for (const value of [0, Number.MAX_SAFE_INTEGER]) {
      expect(parseUsage({ kind: 'known', inputTokens: value, outputTokens: value })).toEqual({
        kind: 'known', inputTokens: value, outputTokens: value,
      })
      expect(parseCommandEnvelope({ requestId: 'r1', expectedVersion: value, body: {} }, body => body).expectedVersion).toBe(value)
      expect(parseEventCursor({ kind: 'seq', seq: value })).toEqual({ kind: 'seq', seq: value })
    }
  })

  it('retains native message identity and rejects missing, cross-Session or unsafe source references', () => {
    const sourceRef = { sessionId: 'native-session', messageId: 'native-message', eventSeq: 9 }
    const message = { role: 'assistant', text: 'reply', sourceKind: 'model', sourceRef }
    const view = { dataSource: 'live', sessionId: 'native-session', messages: [message] }
    expect(parseSessionTranscriptView(view).messages[0]?.sourceRef).toEqual(sourceRef)
    for (const invalid of [undefined, null, { ...sourceRef, sessionId: 'different' },
      { ...sourceRef, messageId: '' }, { ...sourceRef, eventSeq: Number.MAX_SAFE_INTEGER + 1 },
      { ...sourceRef, eventSeq: Number.NaN }, { ...sourceRef, eventSeq: -0 }]) {
      expect(() => parseSessionTranscriptView({ ...view, messages: [{ ...message, sourceRef: invalid }] })).toThrow(/source reference/)
    }
  })

  it('marks the replaceable mock port as mock_unwired with a null session', async () => {
    const port = mockUnwiredPort()
    expect(port.dataSource).toBe('mock_unwired')
    const view = await port.getSessionTranscript()
    expect(view.dataSource).toBe('mock_unwired')
    expect(view.sessionId).toBeNull()
    expect(view.messages).toEqual([])
  })

  it('picks the identity hue farthest from existing unarchived hues', () => {
    expect(pickIdentityHue([])).toBe(0)
    expect(pickIdentityHue([0])).toBe(5)
    expect(parseAvatarSpec({ kind: 'hue', hueIndex: 5 })).toEqual({ kind: 'hue', hueIndex: 5 })
    expect(() => parseAvatarSpec({ kind: 'hue', hueIndex: 10 })).toThrow()
  })

  it('keeps frozen snapshots comparable for Steer without requiring cwd', () => {
    const base = {
      providerId: 'exodus-fake',
      modelId: 'fake-model',
      effort: null,
      cwd: null,
      fileRefs: [],
      bindingId: 'bind-1',
      coordinatorRoleVersion: null,
    }
    const frozen = parseFrozenSendSnapshot(base)
    expect(frozen.cwd).toBeNull()
    expect(snapshotsMatchForSteer(frozen, parseFrozenSendSnapshot({ ...base, cwd: '/tmp' }))).toBe(false)
    expect(parseDeliveryState('unknown_pending_reconcile')).toBe('unknown_pending_reconcile')
    expect(() => parseDeliveryState('queued')).toThrow()
  })

  it('keeps the three alert counts separate and refuses unconnected memory', () => {
    expect(parseAlertCounts({
      unreadMessageState: 1,
      workPendingReview: 0,
      actionRequiredCount: 2,
    })).toEqual({
      unreadMessageState: 1,
      workPendingReview: 0,
      actionRequiredCount: 2,
    })
    expect(() => refuseUnconnectedMemory('recall')).toThrow(/Alaya is not connected/)
  })
})
