import { describe, expect, it, vi } from 'vitest'
import {
  botId,
  memoryRef,
  roomId,
  type GraphSlice,
  type MemoryDetailView,
  type MemoryPage,
  type MemoryScope,
  type SurfaceResult,
} from '@exodus/protocol'
import { unwiredMemorySurface } from '../src/client/data/unwired-surfaces.ts'
import {
  createMemoryGraphController,
  type MemoryGraphState,
} from '../src/client/profile/memory-graph-query.ts'

const botScope: MemoryScope = { kind: 'bot', botId: botId('private-bot') }
const roomScope: MemoryScope = { kind: 'room_shared', roomId: roomId('shared-room') }
const adminScope: MemoryScope = { kind: 'user_admin', lens: { kind: 'all' } }

function graphOk(id: string, grantVersion: number): SurfaceResult<GraphSlice> {
  return {
    status: 'ok',
    dataSource: 'mock_unwired',
    value: {
      nodes: [{
        memoryRef: memoryRef(id),
        label: id,
        updatedAt: 1_760_000_000_000,
        layer: 'cognition',
        group: 'user_stated',
      }],
      edges: [],
      focus: memoryRef(id),
      continuation: null,
      completeness: 'complete',
      grantVersion,
    },
  }
}

function pageOk(scope: MemoryScope, id: string, grantVersion: number): SurfaceResult<MemoryPage> {
  return {
    status: 'ok',
    dataSource: 'mock_unwired',
    value: {
      items: [{
        memoryRef: memoryRef(id),
        scope,
        excerpt: `excerpt-${id}`,
        updatedAt: 1_760_000_000_000,
        sourceCount: 1,
      }],
      continuation: null,
      completeness: 'complete',
      grantVersion,
    },
  }
}

function detailOk(scope: MemoryScope, id: string, grantVersion: number): SurfaceResult<MemoryDetailView> {
  return {
    status: 'ok',
    dataSource: 'mock_unwired',
    value: {
      memoryRef: memoryRef(id),
      scope,
      body: `body-${id}`,
      updatedAt: 1_760_000_000_000,
      sources: [],
      graph: null,
      grantVersion,
      governance: {
        capabilities: {
          correct: { state: 'available' },
          remember: { state: 'not_wired' },
          retire: { state: 'not_wired' },
          manage_grants: { state: 'not_wired' },
        },
        current: { state: 'idle' },
      },
    },
  }
}

describe('memory graph async race and scope guard', () => {
  it('drops late private responses after switching scopes', async () => {
    const pendingGraphs: Array<(res: SurfaceResult<GraphSlice>) => void> = []
    const controller = createMemoryGraphController({
      ...unwiredMemorySurface,
      dataSource: 'mock_unwired',
      getGraph: () => new Promise(resolve => { pendingGraphs.push(resolve) }),
      listRecent: async scope => pageOk(scope, 'recent-1', scope.kind === 'room_shared' ? 3 : 2),
    })

    const states: MemoryGraphState[] = []
    const first = controller.start(botScope, null, s => states.push(s))
    const firstPromise = first.loadInitial()

    const second = controller.start(roomScope, null, s => states.push(s))
    const secondPromise = second.loadInitial()

    pendingGraphs[1]!(graphOk('room-node', 3))
    await secondPromise
    pendingGraphs[0]!(graphOk('private-bot-node', 2))
    await firstPromise

    const latest = states.at(-1)!
    expect(latest.scope).toEqual(roomScope)
    expect(latest.nodes.map(n => n.memoryRef)).toEqual(['room-node'])
    expect(states.some(s => s.nodes.some(n => n.memoryRef === 'private-bot-node'))).toBe(false)
  })

  it('refetches once on grantVersion drift and reports version_mismatch if drift persists', async () => {
    const getGraph = vi.fn()
      .mockResolvedValueOnce(graphOk('v1-node', 1))
      .mockResolvedValueOnce(graphOk('v2-stale-expand', 2))
      .mockResolvedValueOnce(graphOk('v3-still-drifting', 3))

    const controller = createMemoryGraphController({
      ...unwiredMemorySurface,
      dataSource: 'mock_unwired',
      getGraph,
      listRecent: async () => pageOk(botScope, 'r-1', 1),
    })

    const states: MemoryGraphState[] = []
    const session = controller.start(botScope, null, s => states.push(s))
    await session.loadInitial()
    expect(states.at(-1)!.nodes.map(n => n.memoryRef)).toEqual(['v1-node'])

    await session.expandNode(memoryRef('v1-node'))
    expect(getGraph).toHaveBeenCalledTimes(3)
    const finalState = states.at(-1)!
    expect(finalState.graphResult).toEqual({
      status: 'unavailable',
      reason: 'version_mismatch',
      dataSource: 'mock_unwired',
    })
    expect(finalState.nodes).toEqual([])
  })

  it('rejects cross-scope detail and search responses outside user_admin', async () => {
    const controller = createMemoryGraphController({
      ...unwiredMemorySurface,
      dataSource: 'mock_unwired',
      getGraph: async () => graphOk('room-node', 1),
      listRecent: async () => pageOk(roomScope, 'room-node', 1),
      getDetail: async () => detailOk(botScope, 'leaked-private', 1),
      search: async () => pageOk(botScope, 'leaked-search', 1),
    })

    const states: MemoryGraphState[] = []
    const session = controller.start(roomScope, null, s => states.push(s))
    await session.loadInitial()
    await session.loadDetail(memoryRef('leaked-private'))
    await session.search('secret')

    const latest = states.at(-1)!
    expect(latest.detailResult).toEqual({
      status: 'unavailable',
      reason: 'version_mismatch',
      dataSource: 'mock_unwired',
    })
    expect(latest.searchResult).toEqual({
      status: 'unavailable',
      reason: 'version_mismatch',
      dataSource: 'mock_unwired',
    })

    const adminStates: MemoryGraphState[] = []
    const adminSession = controller.start(adminScope, null, s => adminStates.push(s))
    await adminSession.loadDetail(memoryRef('leaked-private'))
    expect(adminStates.at(-1)!.detailResult?.status).toBe('ok')
  })

  it('wipes all private nodes and detail when a denied response arrives', async () => {
    const getGraph = vi.fn()
      .mockResolvedValueOnce(graphOk('private-secret', 1))
      .mockResolvedValueOnce({ status: 'denied', reason: 'grant_revoked', dataSource: 'mock_unwired' })

    const controller = createMemoryGraphController({
      ...unwiredMemorySurface,
      dataSource: 'mock_unwired',
      getGraph,
      listRecent: async () => pageOk(botScope, 'private-secret', 1),
      getDetail: async () => detailOk(botScope, 'private-secret', 1),
    })

    const states: MemoryGraphState[] = []
    const session = controller.start(botScope, null, s => states.push(s))
    await session.loadInitial()
    await session.loadDetail(memoryRef('private-secret'))
    expect(states.at(-1)!.nodes).toHaveLength(1)
    expect(states.at(-1)!.detailResult?.status).toBe('ok')

    await session.expandNode(memoryRef('private-secret'))
    const afterDeny = states.at(-1)!
    expect(afterDeny.graphResult).toEqual({
      status: 'denied',
      reason: 'grant_revoked',
      dataSource: 'mock_unwired',
    })
    expect(afterDeny.nodes).toEqual([])
    expect(afterDeny.edges).toEqual([])
    expect(afterDeny.detailResult).toBeNull()
    expect(afterDeny.recentResult).toBeNull()
  })
})
