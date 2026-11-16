import { expect, it } from 'vitest'
import { createBot } from '../src/identity.ts'
import { getBinding, insertBinding, supersedeBinding } from '../src/bindings.ts'
import { HostStore } from '../src/store.ts'

it('validates four distinct binding identity contracts without implementing paused work or Room behavior', () => {
  const store = new HostStore(':memory:')
  try {
    const bot = createBot(store, { name: 'Owner' })
    const other = createBot(store, { name: 'Other' })
    const main = store.transact(() => insertBinding(store, { kind: 'bot_main', botId: bot.botId, dshSessionId: 'main', cwd: null }))
    const room = store.transact(() => insertBinding(store, { kind: 'room_member', botId: bot.botId, roomId: 'room', dshSessionId: 'room-member', cwd: null }))
    const fork = store.transact(() => insertBinding(store, { kind: 'bot_fork', botId: bot.botId, parentBindingId: main.bindingId, cutPointRef: 'closed-cut', dshSessionId: 'fork', cwd: null }))
    const worker = store.transact(() => insertBinding(store, { kind: 'ephemeral_worker', botId: null, callerBotId: bot.botId, workItemId: 'work', dshSessionId: 'worker', cwd: null }))
    expect([main.kind, room.kind, fork.kind, worker.kind]).toEqual(['bot_main', 'room_member', 'bot_fork', 'ephemeral_worker'])
    expect(() => store.transact(() => insertBinding(store, { kind: 'room_member', botId: bot.botId, dshSessionId: 'invalid-room', cwd: null }))).toThrow(/roomId/)
    expect(() => store.transact(() => insertBinding(store, { kind: 'ephemeral_worker', botId: bot.botId, callerBotId: bot.botId, workItemId: 'work', dshSessionId: 'invalid-worker', cwd: null }))).toThrow(/not botId/)
    expect(() => store.transact(() => insertBinding(store, { kind: 'bot_fork', botId: other.botId, parentBindingId: main.bindingId, cutPointRef: 'cut', dshSessionId: 'invalid-fork', cwd: null }))).toThrow(/preserve parent Bot/)
    const next = store.transact(() => supersedeBinding(store, main.bindingId, 'main-successor'))
    expect(next.parentBindingId).toBe(main.bindingId)
    expect(next.botId).toBe(bot.botId)
    expect(getBinding(store, main.bindingId).status).toBe('superseded')
    expect(() => store.transact(() => insertBinding(store, { kind: 'bot_main', botId: other.botId, dshSessionId: 'main', cwd: null }))).toThrow(/UNIQUE/)
  } finally { store.close() }
})
