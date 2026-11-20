import { expect, it, vi } from 'vitest'
import { botId, memoryRef, memoryScopeForView, roomId, workItemId, type MemoryPage, type MemoryScope, type SurfaceResult } from '@exodus/protocol'
import { unwiredMemorySurface } from '../src/client/data/unwired-surfaces.ts'
import { createMemoryPopoverQuery, formatMemoryTime, memoryQueryNotice } from '../src/client/shell/memory-popover-query.ts'

const bot: MemoryScope = { kind: 'bot', botId: botId('private-bot') }
const room: MemoryScope = { kind: 'room_shared', roomId: roomId('shared-room') }

function page(scope: MemoryScope, grantVersion: number, excerpt: string, continuation: string | null = null): SurfaceResult<MemoryPage> {
  return {
    status: 'ok', dataSource: 'mock_unwired',
    value: { grantVersion, continuation, completeness: 'complete', items: [{
      scope, excerpt, memoryRef: memoryRef(excerpt), updatedAt: 0, sourceCount: null,
    }] },
  }
}

it('drops late responses from superseded scopes and from a view that closes and reopens on the same scope', async () => {
  const pending: Array<(result: SurfaceResult<MemoryPage>) => void> = []
  const controller = createMemoryPopoverQuery({
    ...unwiredMemorySurface, dataSource: 'mock_unwired', listRecent: () => new Promise(resolve => { pending.push(resolve) }),
  })
  const observe = vi.fn<Parameters<typeof controller.start>[2]>()
  const first = controller.start(bot, '', observe)
  const firstRequest = first.loadFirst()
  const second = controller.start(room, '', observe)
  const secondRequest = second.loadFirst()
  second.cancel()
  const reopened = controller.start(room, '', observe)
  const reopenedRequest = reopened.loadFirst()

  pending[2]!(page(room, 7, 'current-room'))
  await reopenedRequest
  pending[1]!(page(room, 5, 'prior-room'))
  pending[0]!(page(bot, 4, 'private-data'))
  await Promise.all([firstRequest, secondRequest])

  const applied = observe.mock.calls.map(([state]) => state).filter(state => state.result)
  expect(applied).toHaveLength(1)
  expect(applied[0]).toMatchObject({
    key: { principal: 'owner:mock_unwired', scopeKey: JSON.stringify(['room_shared', room.roomId]), grantVersion: 7 },
    result: { value: { items: [{ excerpt: 'current-room' }] } },
  })
})

it('clears old rows on a changed grant version and restarts the search once without its old cursor', async () => {
  const search = vi.fn()
    .mockResolvedValueOnce(page(bot, 1, 'old-result', 'page-two'))
    .mockResolvedValueOnce(page(bot, 2, 'stale-page-two'))
    .mockResolvedValueOnce(page(bot, 2, 'fresh-result', 'fresh-two'))
    .mockResolvedValueOnce(page(bot, 2, 'fresh-next-result'))
  const controller = createMemoryPopoverQuery({ ...unwiredMemorySurface, dataSource: 'mock_unwired', search })
  const observe = vi.fn<Parameters<typeof controller.start>[2]>()
  const query = controller.start(bot, 'query', observe)
  await query.loadFirst()
  const first = observe.mock.calls.at(-1)![0]
  await query.loadMore()
  expect(search.mock.calls).toEqual([[bot, 'query', null], [bot, 'query', 'page-two'], [bot, 'query', null]])
  expect(observe.mock.calls.map(([state]) => state)).toContainEqual({
    key: { ...first.key, grantVersion: 2 }, loadingMore: false, result: null,
  })
  expect(observe.mock.calls.at(-1)![0].result).toEqual(page(bot, 2, 'fresh-result', 'fresh-two'))

  await query.loadMore()
  expect(observe.mock.calls.at(-1)![0]).toMatchObject({
    key: { ...first.key, grantVersion: 2 },
    result: { value: { continuation: null, items: [{ excerpt: 'fresh-result' }, { excerpt: 'fresh-next-result' }] } },
  })
})

it('distinguishes denial from an unconnected Alaya, preserves epoch zero, and gives Workers no memory scope', () => {
  expect(memoryQueryNotice({ status: 'denied', reason: 'scope_denied', dataSource: 'live' })).toBe('无权查看此范围')
  expect(memoryQueryNotice({ status: 'unavailable', reason: 'alaya_not_connected', dataSource: 'live' })).toBe('Alaya 未连接')
  expect(formatMemoryTime(null)).toBe('时间未标明')
  expect(formatMemoryTime(0)).toMatch(/^\d\d-\d\d$/)
  expect(memoryScopeForView({ kind: 'worker', workItemId: workItemId('read-only') })).toBeNull()
  expect(memoryScopeForView({ kind: 'room_member', roomId: room.roomId, botId: bot.botId })).toEqual(room)
})
