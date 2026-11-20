import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { mainBindingForBot } from '../src/bindings.ts'
import { nativeFixture } from './native-fixture.ts'

const fixture = nativeFixture()

it('dispatches profile updates, room alerts, room search, and live event stream cleanup', async () => {
  const { host, ctx, bot } = await fixture()
  const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const invoke = (method: string, request: unknown) => ctx.typertGateway.invoke({
    peer: owner, namespace: 'exodus', method, args: { request },
  })
  try {
    const renamed = await invoke('updateBotProfile', {
      botId: bot.botId,
      expectedVersion: bot.version,
      name: 'Renamed',
      avatarSpec: { kind: 'photo', resourceRef: 'photo-live', crop: { x: 0, y: 0, scale: 1 } },
    }) as { name: string, avatarSpec: unknown, version: number }
    expect(renamed.name).toBe('Renamed')
    expect(renamed.avatarSpec).toEqual({ kind: 'photo', resourceRef: 'photo-live', crop: { x: 0, y: 0, scale: 1 } })

    const created = host.createRoom({ requestId: 'remote-room', name: 'Ops' })
    const now = Date.now()
    host.store.db.prepare(`INSERT INTO room_messages (
      room_message_id, room_id, seq, author_kind, author_id, reply_to_message_id, body, rich_anchors_json,
      content_version, finality_state, created_at, updated_at
    ) VALUES (?, ?, 0, 'bot', ?, NULL, 'remote needle text', '[]', 1, 'committed_complete', ?, ?)`).run(
      randomUUID(), created.room.roomId, bot.botId, now, now,
    )
    const binding = mainBindingForBot(host.store, bot.botId)
    if (binding === undefined) throw new Error('missing Main binding')
    await expect(invoke('alerts', { bindingId: binding.bindingId })).resolves.toMatchObject({
      unreadMessageState: expect.any(Number),
      workPendingReview: expect.any(Number),
      actionRequiredCount: expect.any(Number),
    })
    await expect(invoke('alerts', { scopeKind: 'binding', bindingId: binding.bindingId })).resolves.toMatchObject({
      unreadMessageState: expect.any(Number),
    })
    await expect(invoke('alerts', { scopeKind: 'room', roomId: created.room.roomId })).resolves.toEqual({
      unreadMessageState: 1, workPendingReview: 0, actionRequiredCount: 0,
    })
    const hits = await invoke('searchRoom', { query: 'remote needle', roomId: created.room.roomId }) as { excerpt: string }[]
    expect(hits).toHaveLength(1)
    expect(hits[0]?.excerpt).toContain('remote needle')

    const iterable = await ctx.typertGateway.stream({
      peer: owner, namespace: 'exodus', method: 'watchEvents', args: { request: {} },
    })
    const received: { type: string }[] = []
    let sawFirst: () => void = () => {}
    const first = new Promise<void>(resolve => { sawFirst = resolve })
    const consume = (async () => {
      try {
        for await (const item of iterable as AsyncIterable<{ type: string }>) {
          received.push(item)
          if (received.length === 1) sawFirst()
        }
      } catch { /* peer disposal aborts the carrier */ }
    })()
    await invoke('updateBotProfile', { botId: bot.botId, expectedVersion: renamed.version, name: 'Streamed' })
    await first
    expect(received.some(event => event.type === 'bot/updated')).toBe(true)
    await owner.dispose()
    await consume
    const frozen = received.length
    host.store.transact(() => { host.store.appendEvent('bot/updated', { botId: bot.botId }) })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(received.length).toBe(frozen)
  } finally {
    await owner.dispose().catch(() => undefined)
  }
}, 30_000)
