import { describe, expect, it, vi } from 'vitest'
import {
  botId,
  MEMORY_RPC_METHODS,
  memoryRef,
  requestId,
  sourceRef,
  type MemoryDetailView,
  type MemoryEngineStatusView,
  type MemoryScope,
  type MemorySurfacePort,
} from '@exodus/protocol'
import type { NativeRpcCaller } from '../src/client/data/host-rpc.ts'
import { createLiveMemorySurface } from '../src/client/data/live-memory-surface.ts'
import { unwiredMemorySurface } from '../src/client/data/unwired-surfaces.ts'
import { createMockMemorySurface } from '../src/client/preview/mock-memory-surface.ts'
import {
  createRetireDraft,
  memoryGraphNotice,
  submitRetireDraft,
} from '../src/client/profile/memory-graph-query.ts'
import { memoryQueryNotice } from '../src/client/shell/memory-popover-query.ts'

const MOSS_SCOPE: MemoryScope = { kind: 'bot', botId: botId('bot-moss') }

const SAMPLE_ENGINE: MemoryEngineStatusView = {
  enabled: true,
  state: 'connected',
  binaryPath: '/opt/alaya/bin/alaya.mjs',
  detectedBinaryPath: '/opt/alaya/bin/alaya.mjs',
  dataDir: '/tmp/exodus-alaya',
  daemonVersion: '0.3.11',
  protocolVersion: '44.0.0',
  message: null,
  updatedAt: 1_760_000_000_000,
}

const SAMPLE_DETAIL: MemoryDetailView = {
  memoryRef: memoryRef('mem-live-1'),
  scope: MOSS_SCOPE,
  body: '主会话偏好浅色薄荷雾界面。',
  updatedAt: 1_760_000_000_000,
  sources: [],
  graph: null,
  grantVersion: 1,
  governance: {
    capabilities: {
      correct: { state: 'available' },
      remember: { state: 'not_wired' },
      retire: { state: 'available' },
      manage_grants: { state: 'not_wired' },
    },
    current: { state: 'idle' },
  },
}

describe('live-memory-surface RPC client & protocol parsing', () => {
  it('calls all 10 MEMORY_RPC_METHODS on /api exodus-memory/* and validates responses', async () => {
    const called: string[] = []
    const rpc: NativeRpcCaller = {
      async call(channel, endpoint) {
        expect(channel).toBe('/api')
        called.push(endpoint)
        const method = endpoint.replace(/^exodus-memory\//, '')
        switch (method) {
          case 'getEngineStatus':
          case 'detectEngine':
          case 'saveEngineConfig':
            return { ok: true, value: { status: 'ok', dataSource: 'live', value: SAMPLE_ENGINE } }
          case 'listRecent':
          case 'search':
            return {
              ok: true,
              value: {
                status: 'ok',
                dataSource: 'live',
                value: {
                  items: [{
                    memoryRef: memoryRef('mem-live-1'),
                    scope: MOSS_SCOPE,
                    excerpt: '薄荷雾界面偏好',
                    updatedAt: 1_760_000_000_000,
                    sourceCount: 1,
                  }],
                  continuation: null,
                  completeness: 'complete',
                  grantVersion: 1,
                },
              },
            }
          case 'getDetail':
            return { ok: true, value: { status: 'ok', dataSource: 'live', value: SAMPLE_DETAIL } }
          case 'getGraph':
            return {
              ok: true,
              value: {
                status: 'ok',
                dataSource: 'live',
                value: {
                  nodes: [{
                    memoryRef: memoryRef('mem-live-1'),
                    label: '薄荷雾偏好',
                    updatedAt: 1_760_000_000_000,
                    layer: 'cognition',
                    group: 'user_stated',
                  }],
                  edges: [],
                  focus: memoryRef('mem-live-1'),
                  continuation: null,
                  completeness: 'complete',
                  grantVersion: 1,
                },
              },
            }
          case 'getSource':
            return {
              ok: true,
              value: {
                status: 'ok',
                dataSource: 'live',
                value: {
                  kind: 'external',
                  sourceRef: sourceRef('src-live-1'),
                  origin: 'codex_cli',
                  originalPath: '/tmp/rollout.jsonl',
                  available: true,
                  excerpt: '只读外部摘录',
                },
              },
            }
          case 'getContextDelivery':
            return { ok: true, value: { status: 'ok', dataSource: 'live', value: { status: 'no_request_yet' } } }
          case 'submitGovernance':
            return {
              ok: true,
              value: {
                status: 'accepted',
                dataSource: 'live',
                requestId: requestId('req-live-1'),
                ref: memoryRef('mem-live-1'),
              },
            }
          default:
            throw new Error(`unexpected method ${method}`)
        }
      },
    }

    const surface = createLiveMemorySurface(rpc)
    expect(surface.dataSource).toBe('live')

    expect((await surface.getEngineStatus!()).status).toBe('ok')
    expect((await surface.detectEngine!()).status).toBe('ok')
    expect((await surface.saveEngineConfig!({ enabled: true, binaryPath: '/opt/alaya/bin/alaya.mjs' })).status).toBe('ok')
    expect((await surface.listRecent(MOSS_SCOPE, 5)).status).toBe('ok')
    expect((await surface.search(MOSS_SCOPE, '薄荷雾', null)).status).toBe('ok')
    expect((await surface.getDetail(memoryRef('mem-live-1'))).status).toBe('ok')
    expect((await surface.getGraph(MOSS_SCOPE, null)).status).toBe('ok')
    expect((await surface.getSource(MOSS_SCOPE, sourceRef('src-live-1'))).status).toBe('ok')
    expect((await surface.getContextDelivery({ kind: 'main', botId: botId('bot-moss') })).status).toBe('ok')
    const receipt = await surface.submitGovernance({
      requestId: requestId('req-live-1'),
      memoryRef: memoryRef('mem-live-1'),
      action: 'retire',
      note: '已过时',
    })
    expect(receipt.status).toBe('accepted')

    expect(called).toEqual(MEMORY_RPC_METHODS.map(m => `exodus-memory/${m}`))
  })

  it('reports a missing memory remote as unavailable across read surfaces', async () => {
    const rpc: NativeRpcCaller = {
      async call() {
        return { ok: false, error: { code: 'gateway/not-found', message: 'not mounted' } }
      },
    }
    const surface = createLiveMemorySurface(rpc)
    const expected = { status: 'unavailable', dataSource: 'live', reason: 'service_unavailable' }

    expect(await surface.getEngineStatus!()).toEqual(expected)
    expect(await surface.listRecent(MOSS_SCOPE, 5)).toEqual(expected)
    expect(await surface.search(MOSS_SCOPE, 'q', null)).toEqual(expected)
    expect(await surface.getDetail(memoryRef('m-1'))).toEqual(expected)
    expect(await surface.getGraph(MOSS_SCOPE, null)).toEqual(expected)
    expect(await surface.getSource(MOSS_SCOPE, sourceRef('s-1'))).toEqual(expected)
    expect(await surface.getContextDelivery({ kind: 'main', botId: botId('bot-moss') })).toEqual(expected)
  })

  it('maps transport failure on submitGovernance to unknown_pending_reconcile and rejects malformed responses', async () => {
    const failingRpc: NativeRpcCaller = {
      async call() {
        throw new Error('socket closed')
      },
    }
    const failingSurface = createLiveMemorySurface(failingRpc)
    expect(await failingSurface.submitGovernance({
      requestId: requestId('req-lost-1'),
      memoryRef: memoryRef('mem-1'),
      action: 'retire',
    })).toEqual({
      status: 'unknown_pending_reconcile',
      dataSource: 'live',
      requestId: requestId('req-lost-1'),
    })

    const badPayloadRpc: NativeRpcCaller = {
      async call() {
        return { ok: true, value: { status: 'ok', dataSource: 'live', value: { enabled: 'bad' } } }
      },
    }
    await expect(createLiveMemorySurface(badPayloadRpc).getEngineStatus!()).resolves.toEqual({
      status: 'unavailable', dataSource: 'live', reason: 'version_mismatch',
    })
  })
})

describe('memory-optional UX notices, engine transitions & soft-retire governance', () => {
  it('distinguishes alaya_not_configured from alaya_not_connected in popover and graph notices', () => {
    expect(memoryQueryNotice({ status: 'unavailable', reason: 'alaya_not_configured', dataSource: 'live' })).toBe('长期记忆未开启')
    expect(memoryQueryNotice({ status: 'unavailable', reason: 'alaya_not_connected', dataSource: 'live' })).toBe('Alaya 未连接')
    expect(memoryGraphNotice({ status: 'unavailable', reason: 'alaya_not_configured', dataSource: 'live' })).toBe('长期记忆未开启')
  })

  it('transitions mock memory engine cleanly between connected, not_configured, degraded, and back', async () => {
    const mock = createMockMemorySurface()
    const initial = await mock.getEngineStatus!()
    expect(initial.status).toBe('ok')
    if (initial.status === 'ok') {
      expect(initial.value.enabled).toBe(true)
      expect(initial.value.state).toBe('connected')
    }
    expect((await mock.getGraph(MOSS_SCOPE, null)).status).toBe('ok')

    // Disable -> calm not_configured across all read surfaces
    const disabled = await mock.saveEngineConfig!({ enabled: false, binaryPath: '/mock/alaya/bin/alaya.mjs' })
    expect(disabled.status).toBe('ok')
    if (disabled.status === 'ok') {
      expect(disabled.value.enabled).toBe(false)
      expect(disabled.value.state).toBe('not_configured')
    }
    expect(await mock.listRecent(MOSS_SCOPE, 5)).toEqual({
      status: 'unavailable',
      dataSource: 'mock_unwired',
      reason: 'alaya_not_configured',
    })
    expect(await mock.getContextDelivery({ kind: 'main', botId: botId('bot-moss') })).toEqual({
      status: 'unavailable',
      dataSource: 'mock_unwired',
      reason: 'alaya_not_configured',
    })

    // Enabling without binary path -> degraded diagnostics
    const degraded = await mock.saveEngineConfig!({ enabled: true, binaryPath: null })
    expect(degraded.status).toBe('ok')
    if (degraded.status === 'ok') expect(degraded.value.state).toBe('degraded')

    // Auto-detect + re-enable -> connected with full graph restored
    const detected = await mock.detectEngine!()
    expect(detected.status).toBe('ok')
    if (detected.status === 'ok') {
      expect(detected.value.detectedBinaryPath).toContain('alaya.mjs')
      expect(detected.value.daemonVersion).toBe('0.3.11')
      expect(detected.value.protocolVersion).toBe('44.0.0')
      const reenabled = await mock.saveEngineConfig!({
        enabled: true,
        binaryPath: detected.value.detectedBinaryPath,
        dataDir: detected.value.dataDir,
      })
      expect(reenabled.status).toBe('ok')
      if (reenabled.status === 'ok') expect(reenabled.value.state).toBe('connected')
    }
    expect((await mock.getGraph(MOSS_SCOPE, null)).status).toBe('ok')
  })

  it('submits idempotent retire governance reusing requestId across retry/reconcile and removes node on completion', async () => {
    const seenIds: string[] = []
    const submitGovernance = vi.fn<MemorySurfacePort['submitGovernance']>()
      .mockImplementationOnce(async req => {
        seenIds.push(req.requestId)
        expect(req.action).toBe('retire')
        return { status: 'rejected', dataSource: 'live', requestId: req.requestId, reason: 'retryable_timeout' }
      })
      .mockImplementationOnce(async req => {
        seenIds.push(req.requestId)
        return { status: 'unknown_pending_reconcile', dataSource: 'live', requestId: req.requestId }
      })
      .mockImplementationOnce(async req => {
        seenIds.push(req.requestId)
        return { status: 'accepted', dataSource: 'live', requestId: req.requestId, ref: req.memoryRef }
      })

    const getDetail = vi.fn<MemorySurfacePort['getDetail']>().mockResolvedValueOnce({
      status: 'ok',
      dataSource: 'live',
      value: {
        ...SAMPLE_DETAIL,
        governance: {
          ...SAMPLE_DETAIL.governance,
          current: { state: 'completed' },
        },
      },
    })

    const port: MemorySurfacePort = { ...unwiredMemorySurface, dataSource: 'live', submitGovernance, getDetail }
    const draft = { ...createRetireDraft(memoryRef('mem-live-1'), () => requestId('req-retire-1')), note: '已过时' }

    const first = await submitRetireDraft(port, draft)
    expect(first.draft.phase).toBe('retry_needed')
    expect(first.draft.requestId).toBe('req-retire-1')

    const second = await submitRetireDraft(port, first.draft)
    expect(second.draft.phase).toBe('unknown_pending_reconcile')
    expect(second.draft.requestId).toBe('req-retire-1')

    const third = await submitRetireDraft(port, second.draft)
    expect(third.draft.phase).toBe('completed')
    expect(seenIds).toEqual(['req-retire-1', 'req-retire-1', 'req-retire-1'])

    // End-to-end against mock surface: retire hides node from subsequent graph/recent queries
    const mock = createMockMemorySurface()
    const detailBefore = await mock.getDetail(memoryRef('mem-mock-2'))
    expect(detailBefore.status).toBe('ok')
    if (detailBefore.status === 'ok') {
      expect(detailBefore.value.governance.capabilities.retire.state).toBe('available')
    }
    const retireOutcome = await submitRetireDraft(mock, createRetireDraft(memoryRef('mem-mock-2')))
    expect(retireOutcome.draft.phase).toBe('completed')

    const recentAfter = await mock.listRecent(MOSS_SCOPE, 10)
    expect(recentAfter.status).toBe('ok')
    if (recentAfter.status === 'ok') {
      expect(recentAfter.value.items.some(i => i.memoryRef === 'mem-mock-2')).toBe(false)
    }
  })
})
