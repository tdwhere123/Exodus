import { botId } from '@exodus/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { createBot, setBotLifecycle } from '../src/identity.ts'
import { parseRoomMentionText, resolveRoomSendTargets } from '../src/room-mentions.ts'
import { addRoomMember, createRoom, getRoom, removeRoomMember } from '../src/rooms.ts'
import { HostStore } from '../src/store.ts'

const stores: HostStore[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})

function seed() {
  const store = new HostStore(':memory:')
  stores.push(store)
  const alpha = createBot(store, { name: 'Alpha' })
  const beta = createBot(store, { name: 'Beta' })
  const gamma = createBot(store, { name: 'Gamma' })
  const created = createRoom(store, {
    requestId: 'room-1', name: 'Ops', initialBotIds: [beta.botId, gamma.botId], coordinatorBotId: alpha.botId,
  })
  return { store, alpha, beta, gamma, room: created.room }
}

describe('typed room mentions', () => {
  it('ignores fenced code, inline code, block quotes, emails, and prose at-signs', () => {
    const text = [
      'hello @Alpha',
      '```',
      '@Beta',
      '```',
      '~~~',
      '@Gamma',
      '~~~',
      'use `@Beta` please',
      '> @Beta quoted',
      'email user@example.com and meet @ the door',
    ].join('\n')
    expect(parseRoomMentionText(text)).toEqual([
      { kind: 'bot', botId: 'Alpha', label: 'Alpha' },
    ])
  })

  it('closes inline code only at a backtick run of the same length', () => {
    expect(parseRoomMentionText('use ``inside ``` @Hidden `` then @Beta')).toEqual([
      { kind: 'bot', botId: 'Beta', label: 'Beta' },
    ])
  })

  it('distinguishes file references from bot mentions', () => {
    expect(parseRoomMentionText('see @README.md and @src/main.ts then @Beta')).toEqual([
      { kind: 'file', path: 'README.md', label: 'README.md' },
      { kind: 'file', path: 'src/main.ts', label: 'src/main.ts' },
      { kind: 'bot', botId: 'Beta', label: 'Beta' },
    ])
  })

  it('routes bare text to the coordinator and explicit bots only to named members', () => {
    const { store, room, alpha, beta, gamma } = seed()
    const bare = resolveRoomSendTargets(store, room, { text: 'status please' })
    expect(bare).toMatchObject({ kind: 'ok', botIds: [alpha.botId] })
    const named = resolveRoomSendTargets(store, room, {
      text: '@Beta @Gamma ```\n@Alpha\n``` @README.md',
    })
    expect(named.kind).toBe('ok')
    if (named.kind !== 'ok') throw new Error('expected ok')
    expect(named.botIds).toEqual([beta.botId, gamma.botId])
    expect(named.files.map(item => item.kind === 'file' ? item.path : '')).toEqual(['README.md'])
  })

  it('deduplicates repeated valid bots in first-seen order', () => {
    const { store, room, beta } = seed()
    const result = resolveRoomSendTargets(store, room, {
      text: '@Beta',
      mentions: [{ kind: 'bot', botId: botId(beta.botId) }, { kind: 'bot', botId: botId(beta.botId) }],
    })
    expect(result).toMatchObject({ kind: 'ok', botIds: [beta.botId] })
  })

  it('fails closed for invalid structured chips and never falls back to the coordinator', () => {
    const { store, room, beta, gamma } = seed()
    const missing = resolveRoomSendTargets(store, room, {
      text: 'go',
      mentions: [{ kind: 'bot', botId: botId('missing-bot'), label: 'Ghost' }],
    })
    expect(missing).toMatchObject({
      kind: 'rejected',
      error: { kind: 'room_target_invalid', allInvalid: true },
    })
    if (missing.kind !== 'rejected') throw new Error('expected rejected')
    expect(missing.error.invalidTargets).toEqual([
      { botId: 'missing-bot', label: 'Ghost', reason: 'bot_not_found' },
    ])
    const partial = resolveRoomSendTargets(store, room, {
      text: 'go',
      mentions: [
        { kind: 'bot', botId: botId(beta.botId) },
        { kind: 'bot', botId: botId('missing-bot') },
      ],
    })
    expect(partial).toMatchObject({ kind: 'rejected', error: { allInvalid: false } })
    if (partial.kind !== 'rejected') throw new Error('expected rejected')
    expect(partial.error.invalidTargets.map(item => item.reason)).toEqual(['bot_not_found'])
    setBotLifecycle(store, gamma.botId, 'archived')
    const archived = resolveRoomSendTargets(store, room, {
      text: 'go', mentions: [{ kind: 'bot', botId: botId(gamma.botId) }],
    })
    expect(archived).toMatchObject({ kind: 'rejected', error: { allInvalid: true } })
    if (archived.kind !== 'rejected') throw new Error('expected rejected')
    expect(archived.error.invalidTargets[0]?.reason).toBe('bot_archived')
  })

  it('rejects a removed member chip and throws when no coordinator exists for bare text', () => {
    const { store, room, alpha, beta } = seed()
    const afterRemove = removeRoomMember(store, {
      roomId: room.roomId, botId: beta.botId, expectedVersion: room.version,
    })
    const removed = resolveRoomSendTargets(store, afterRemove.room, {
      text: 'go', mentions: [{ kind: 'bot', botId: botId(beta.botId) }],
    })
    expect(removed).toMatchObject({ kind: 'rejected' })
    if (removed.kind !== 'rejected') throw new Error('expected rejected')
    expect(removed.error.invalidTargets[0]?.reason).toBe('not_room_member')
    const paused = removeRoomMember(store, {
      roomId: room.roomId, botId: alpha.botId, expectedVersion: afterRemove.room.version,
    })
    expect(() => resolveRoomSendTargets(store, paused.room, { text: 'status' })).toThrow(/no active coordinator/)
    addRoomMember(store, room.roomId, beta.botId, paused.room.version)
    const restored = getRoom(store, room.roomId).room
    expect(restored.coordinatorBotId).toBeNull()
  })
})
