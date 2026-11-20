import { memoryRef, type MemoryItemView, type MemoryScope, type MemorySurfacePort } from '@exodus/protocol'

function buildMockMemoryItems(scope: MemoryScope): readonly MemoryItemView[] {
  if (scope.kind === 'room_shared') {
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
    ]
  }

  return [
    {
      memoryRef: memoryRef('mem-mock-1'),
      scope,
      excerpt: '薄荷雾浅色系以极淡薄荷绿中性底搭配印象派油画光球，避免高饱和渐变与厚重阴影。',
      updatedAt: 1_760_000_000_000,
      sourceCount: 2,
    },
    {
      memoryRef: memoryRef('mem-mock-2'),
      scope,
      excerpt: '正文引用块默认使用霞鹜文楷（LXGW WenKai），数字计数与时间保持等宽对齐。',
      updatedAt: 1_759_940_000_000,
      sourceCount: 1,
    },
    {
      memoryRef: memoryRef('mem-mock-3'),
      scope,
      excerpt: '临时 Worker 独立运行不挂载长期记忆；同身份 Fork 仅在显式分叉时延续当前 Bot 视角。',
      updatedAt: 1_759_890_000_000,
      sourceCount: 2,
    },
  ]
}

export function createMockMemorySurface(): MemorySurfacePort {
  return {
    dataSource: 'mock_unwired',
    async listRecent(scope, limit) {
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: buildMockMemoryItems(scope).slice(0, limit),
      }
    },
    async search(scope, query) {
      const q = query.trim().toLowerCase()
      const items = buildMockMemoryItems(scope).filter(item =>
        !q || item.excerpt.toLowerCase().includes(q),
      )
      return {
        status: 'ok',
        dataSource: 'mock_unwired',
        value: { items, continuation: null, completeness: 'complete' },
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
    async getContextDelivery() {
      return { status: 'ok', dataSource: 'mock_unwired', value: { status: 'no_request_yet' } }
    },
    async submitGovernance(request) {
      return { status: 'rejected', dataSource: 'mock_unwired', requestId: request.requestId, reason: 'mock_unwired' }
    },
  }
}
