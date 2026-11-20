import {
  contextSnapshotId, memoryRef, memoryScopeForView, nativeRequestId, requestId, sourceRef,
  type ContextDeliveryView, type ConversationViewRef, type MemoryItemView, type MemoryScope,
  type MemorySurfacePort, type SurfaceResult,
} from '@exodus/protocol'
import { MOCK_ROOM_MEMBERS } from './fixtures/scenarios.ts'

const GRANT_VERSION = 1
const SEARCH_PAGE_SIZE = 2

function buildMockMemoryItems(scope: MemoryScope): readonly MemoryItemView[] {
  if (scope.kind === 'room_shared') {
    if (scope.roomId !== 'room-garden') return []
    return [
      {
        memoryRef: memoryRef('mem-room-1'),
        scope,
        excerpt: 'Garden Study 讨论约定：优先沿用薄荷雾浅色中性底与 4px 间距阶梯，保持阅读区克制留白。',
        updatedAt: 1_760_000_000_000,
        sourceCount: 3,
      },
      {
        memoryRef: memoryRef('mem-room-2'),
        scope,
        excerpt: 'Room 共享记忆不包含各成员私库，交叉引用时仅暴露经 Room 授权的共享摘录。',
        updatedAt: 1_759_960_000_000,
        sourceCount: 2,
      },
      {
        memoryRef: memoryRef('mem-room-3'),
        scope,
        excerpt: '共享记忆中保留阅读笔记的来源标识，实际请求按成员分别记录交付片段。',
        updatedAt: null,
        sourceCount: 1,
      },
    ]
  }

  if (scope.kind === 'bot' && scope.botId !== 'bot-moss') return []
  return [
    {
      memoryRef: memoryRef('mem-mock-1'),
      scope,
      excerpt: '薄荷雾浅色系以极淡薄荷绿中性底搭配印象派油画光球，避免高饱和渐变与厚重阴影。记忆保留原有设计约定。',
      updatedAt: 1_760_000_000_000,
      sourceCount: 2,
    },
    {
      memoryRef: memoryRef('mem-mock-2'),
      scope,
      excerpt: '正文引用块默认使用霞鹜文楷（LXGW WenKai），数字计数与记忆更新时间保持等宽对齐。',
      updatedAt: 1_759_940_000_000,
      sourceCount: 1,
    },
    {
      memoryRef: memoryRef('mem-mock-3'),
      scope,
      excerpt: '临时 Worker 独立运行不挂载长期记忆；同身份 Fork 仅在显式分叉时延续当前 Bot 视角。',
      updatedAt: 0,
      sourceCount: 2,
    },
  ]
}

function mockContextDelivery(view: ConversationViewRef): SurfaceResult<ContextDeliveryView> {
  const dataSource = 'mock_unwired' as const
  const scope = memoryScopeForView(view)
  if (!scope || (view.kind === 'room_member' && view.roomId === 'room-garden' && !MOCK_ROOM_MEMBERS.some(member =>
    member.roomId === view.roomId && member.botId === view.botId && member.status === 'active'))) {
    return { status: 'denied', dataSource, reason: 'scope_denied' }
  }
  if (view.kind === 'room_member' && view.roomId === 'room-garden' && view.botId === 'bot-linus') {
    return { status: 'ok', dataSource, value: { status: 'evidence_unavailable', reason: 'snapshot_not_persisted' } }
  }
  const isRoomSample = view.kind === 'room_member' && view.roomId === 'room-garden' && view.botId === 'bot-moss'
  const isMainSample = view.kind === 'main' && view.botId === 'bot-moss'
  const item = buildMockMemoryItems(scope)[0]
  if ((!isRoomSample && !isMainSample) || !item) return { status: 'ok', dataSource, value: { status: 'no_request_yet' } }
  const sample = isRoomSample ? 'garden-moss' : 'main-moss'
  return {
    status: 'ok', dataSource,
    value: {
      status: 'delivered', requestId: requestId(`request-${sample}`), nativeRequestId: nativeRequestId(`native-${sample}`),
      snapshotId: contextSnapshotId(`snapshot-${sample}`), turn: 1,
      entries: [{
        memoryRef: item.memoryRef, scope, excerpt: item.excerpt, sourceRef: sourceRef(`source-${sample}`),
        deliveryRef: `delivery-${sample}`,
        coverage: isRoomSample ? { kind: 'partial', deliveredFragments: 1, totalFragments: 3 } : { kind: 'full' },
      }],
    },
  }
}

export function createMockMemorySurface(): MemorySurfacePort {
  return {
    dataSource: 'mock_unwired',
    async listRecent(scope, limit) {
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: { items: buildMockMemoryItems(scope).slice(0, limit), continuation: null, completeness: 'complete', grantVersion: GRANT_VERSION },
      }
    },
    async search(scope, query, continuation) {
      const q = query.trim().toLowerCase()
      const items = buildMockMemoryItems(scope).filter(item =>
        !q || item.excerpt.toLowerCase().includes(q),
      )
      const cursorFor = (offset: number) => JSON.stringify([scope, q, GRANT_VERSION, offset])
      let offset = 0
      if (continuation !== null) {
        const offsets = items.map((_, index) => index).filter(index => index > 0 && index % SEARCH_PAGE_SIZE === 0)
        const match = offsets.find(candidate => cursorFor(candidate) === continuation)
        if (match === undefined) return { status: 'unavailable', dataSource: 'mock_unwired', reason: 'version_mismatch' }
        offset = match
      }
      const next = offset + SEARCH_PAGE_SIZE
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: {
          items: items.slice(offset, next), continuation: next < items.length ? cursorFor(next) : null,
          completeness: 'complete', grantVersion: GRANT_VERSION,
        },
      }
    },
    async getDetail() {
      return { status: 'unavailable', dataSource: 'mock_unwired', reason: 'service_unavailable' }
    },
    async getGraph(_scope, focus) {
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: { focus, nodes: [], edges: [], continuation: null, completeness: 'complete' },
      }
    },
    async getContextDelivery(view) {
      return mockContextDelivery(view)
    },
    async submitGovernance(request) {
      return { status: 'rejected', dataSource: 'mock_unwired', requestId: request.requestId, reason: 'mock_unwired' }
    },
  }
}
