import { describe, expect, it, vi } from 'vitest'
import {
  botId,
  memoryRef,
  requestId,
  type GovernanceStatusView,
  type MemoryDetailView,
  type MemorySurfacePort,
} from '@exodus/protocol'
import { unwiredMemorySurface } from '../src/client/data/unwired-surfaces.ts'
import {
  createCorrectionDraft,
  DEFERRED_GOVERNANCE_ACTIONS,
  isGovernanceActionEnabled,
  submitCorrectionDraft,
} from '../src/client/profile/memory-graph-query.ts'

function makeDetail(
  body: string,
  current: GovernanceStatusView['current'],
): MemoryDetailView {
  return {
    memoryRef: memoryRef('mem-1'),
    scope: { kind: 'bot', botId: botId('bot-moss') },
    body,
    updatedAt: 1_760_000_000_000,
    sources: [],
    graph: null,
    grantVersion: 1,
    governance: {
      capabilities: {
        correct: { state: 'available' },
        remember: { state: 'not_wired' },
        retire: { state: 'not_wired' },
        manage_grants: { state: 'not_wired' },
      },
      current,
    },
  }
}

describe('memory correction idempotent receipt flow', () => {
  it('reuses the exact same requestId across retryable rejection and unknown_pending_reconcile', async () => {
    const seenRequestIds: string[] = []
    const submitGovernance = vi.fn<MemorySurfacePort['submitGovernance']>()
      .mockImplementationOnce(async req => {
        seenRequestIds.push(req.requestId)
        return { status: 'rejected', dataSource: 'mock_unwired', requestId: req.requestId, reason: 'retryable_busy' }
      })
      .mockImplementationOnce(async req => {
        seenRequestIds.push(req.requestId)
        return { status: 'unknown_pending_reconcile', dataSource: 'mock_unwired', requestId: req.requestId }
      })
      .mockImplementationOnce(async req => {
        seenRequestIds.push(req.requestId)
        return { status: 'accepted', dataSource: 'mock_unwired', requestId: req.requestId, ref: req.memoryRef }
      })

    const getDetail = vi.fn<MemorySurfacePort['getDetail']>()
      .mockResolvedValueOnce({ status: 'ok', dataSource: 'mock_unwired', value: makeDetail('服务端确认后的正文', { state: 'completed' }) })

    const port: MemorySurfacePort = {
      ...unwiredMemorySurface,
      dataSource: 'mock_unwired',
      submitGovernance,
      getDetail,
    }

    const initial = createCorrectionDraft(memoryRef('mem-1'), '原始正文', () => requestId('req-stable-1'))
    const edited = { ...initial, correctedText: '服务端确认后的正文', note: '修正表述' }

    const first = await submitCorrectionDraft(port, edited)
    expect(first.draft.phase).toBe('retry_needed')
    expect(first.draft.requestId).toBe('req-stable-1')
    expect(first.refreshedDetail).toBeNull()

    const second = await submitCorrectionDraft(port, first.draft)
    expect(second.draft.phase).toBe('unknown_pending_reconcile')
    expect(second.draft.requestId).toBe('req-stable-1')
    expect(second.refreshedDetail).toBeNull()

    const third = await submitCorrectionDraft(port, second.draft)
    expect(third.draft.phase).toBe('completed')
    expect(third.draft.requestId).toBe('req-stable-1')
    expect(third.refreshedDetail?.body).toBe('服务端确认后的正文')
    expect(seenRequestIds).toEqual(['req-stable-1', 'req-stable-1', 'req-stable-1'])
  })

  it('never mutates memory body locally before Alaya confirms completed', async () => {
    const port: MemorySurfacePort = {
      ...unwiredMemorySurface,
      dataSource: 'mock_unwired',
      submitGovernance: async req => ({
        status: 'accepted',
        dataSource: 'mock_unwired',
        requestId: req.requestId,
        ref: req.memoryRef,
      }),
      getDetail: async () => ({
        status: 'ok',
        dataSource: 'mock_unwired',
        value: makeDetail('尚未改写的原始正文', { state: 'accepted' }),
      }),
    }

    const draft = {
      ...createCorrectionDraft(memoryRef('mem-1'), '尚未改写的原始正文', () => requestId('req-async-1')),
      correctedText: '等待异步生效的新正文',
    }
    const outcome = await submitCorrectionDraft(port, draft)

    expect(outcome.draft.phase).toBe('accepted')
    expect(outcome.refreshedDetail?.body).toBe('尚未改写的原始正文')
  })

  it('enables correct and retire only when available and keeps deferred governance actions always disabled', () => {
    const allAvailable: GovernanceStatusView = {
      capabilities: {
        correct: { state: 'available' },
        remember: { state: 'available' },
        retire: { state: 'available' },
        manage_grants: { state: 'available' },
      },
      current: { state: 'idle' },
    }
    const unwiredCorrect: GovernanceStatusView = {
      ...allAvailable,
      capabilities: { ...allAvailable.capabilities, correct: { state: 'not_wired' }, retire: { state: 'not_wired' } },
    }
    const deniedCorrect: GovernanceStatusView = {
      ...allAvailable,
      capabilities: { ...allAvailable.capabilities, correct: { state: 'denied' }, retire: { state: 'denied' } },
    }

    expect(isGovernanceActionEnabled('correct', allAvailable)).toBe(true)
    expect(isGovernanceActionEnabled('correct', unwiredCorrect)).toBe(false)
    expect(isGovernanceActionEnabled('correct', deniedCorrect)).toBe(false)

    expect(isGovernanceActionEnabled('retire', allAvailable)).toBe(true)
    expect(isGovernanceActionEnabled('retire', unwiredCorrect)).toBe(false)
    expect(isGovernanceActionEnabled('retire', deniedCorrect)).toBe(false)

    expect(isGovernanceActionEnabled('remember', allAvailable)).toBe(false)
    expect(isGovernanceActionEnabled('manage_grants', allAvailable)).toBe(false)

    expect(DEFERRED_GOVERNANCE_ACTIONS.map(a => a.action)).toEqual(['remember', 'manage_grants'])
    for (const action of DEFERRED_GOVERNANCE_ACTIONS) {
      expect(action.statusLabel).toBe('待成本评估')
    }
  })
})
