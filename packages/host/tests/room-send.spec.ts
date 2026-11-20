import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { botId, parseHostResult } from '@exodus/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { insertBinding, listBindings, supersedeBinding } from '../src/bindings.ts'
import { eventsSince } from '../src/projection.ts'
import { createBot } from '../src/identity.ts'
import { addRoomMember, createRoom, getRoom, handoffCoordinator } from '../src/rooms.ts'
import { cancelRoomDelivery, listRoomMessages, sendRoomMessage } from '../src/room-send.ts'
import { HostStore } from '../src/store.ts'
import { FakeNative } from './fake-native.ts'
import { deferred } from './native-fixture.ts'

const dirs: string[] = []
const stores: HostStore[] = []
const catalog = [{ providerId: 'exodus-fake', modelId: 'fake-model', efforts: ['low', 'high'], defaultEffort: 'low' }]

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function readyBot(store: HostStore, name: string) {
  return createBot(store, {
    name, catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model', defaultEffort: 'low',
  })
}

function setup() {
  const store = new HostStore(':memory:')
  stores.push(store)
  const native = new FakeNative()
  const alpha = readyBot(store, 'Alpha')
  const beta = readyBot(store, 'Beta')
  const gamma = readyBot(store, 'Gamma')
  const created = createRoom(store, {
    requestId: 'room-1', name: 'Ops', initialBotIds: [beta.botId, gamma.botId], coordinatorBotId: alpha.botId,
  })
  return { store, native, alpha, beta, gamma, room: created.room }
}

describe('atomic room send', () => {
  it('does not create member sessions until the first delivery and never uses the main binding', async () => {
    const { store, native, alpha, room } = setup()
    const main = insertBinding(store, { kind: 'bot_main', botId: alpha.botId, dshSessionId: 'main-alpha', cwd: null })
    expect(native.sessions.size).toBe(0)
    const result = await sendRoomMessage(store, native, undefined, {
      requestId: 'send-1', roomId: room.roomId, text: 'status',
    })
    expect(result.kind).toBe('accepted')
    if (result.kind !== 'accepted') throw new Error('expected accepted')
    expect(result.deliveries).toHaveLength(1)
    expect(result.deliveries[0]?.recipientBotId).toBe(alpha.botId)
    expect(result.deliveries[0]?.nativeRequestId).toBe(`send-1:${alpha.botId}`)
    expect(result.deliveries[0]?.deliveryState).toBe('native_accepted')
    expect(JSON.parse((store.db.prepare('SELECT snapshot_json FROM room_deliveries').get() as { snapshot_json: string }).snapshot_json)
      .coordinatorRoleVersion).toBe('0')
    const binding = listBindings(store).find(item => item.kind === 'room_member' && item.botId === alpha.botId)
    expect(binding?.dshSessionId).not.toBe(main.dshSessionId)
    expect(native.promptLog.map(entry => entry.sessionId)).toEqual([binding?.dshSessionId])
  })

  it('delivers explicit multi-bot sends without waking the coordinator', async () => {
    const { store, native, alpha, beta, gamma, room } = setup()
    const result = await sendRoomMessage(store, native, undefined, {
      requestId: 'send-2', roomId: room.roomId, text: '@Beta @Gamma ```\n@Alpha\n```',
    })
    expect(result.kind).toBe('accepted')
    if (result.kind !== 'accepted') throw new Error('expected accepted')
    expect(result.deliveries.map(item => item.recipientBotId).sort()).toEqual([beta.botId, gamma.botId].sort())
    expect(result.deliveries.some(item => item.recipientBotId === alpha.botId)).toBe(false)
    expect(native.promptLog).toHaveLength(2)
    const again = await sendRoomMessage(store, native, undefined, {
      requestId: 'send-2', roomId: room.roomId, text: '@Beta @Gamma ```\n@Alpha\n```',
    })
    expect(again.kind).toBe('accepted')
    expect(native.promptLog).toHaveLength(2)
    await expect(sendRoomMessage(store, native, undefined, {
      requestId: 'send-2', roomId: room.roomId, text: 'different',
    })).rejects.toThrow(/different payload/)
  })

  it('rejects archived rooms, emergency stop, and invalid reply targets', async () => {
    const { store, native, room } = setup()
    store.db.prepare('UPDATE workspace_settings SET global_emergency_stop = 1 WHERE id = 1').run()
    await expect(sendRoomMessage(store, native, undefined, {
      requestId: 'stop', roomId: room.roomId, text: 'hi',
    })).rejects.toThrow(/emergency stop/)
    store.db.prepare('UPDATE workspace_settings SET global_emergency_stop = 0 WHERE id = 1').run()
    store.db.prepare(`UPDATE rooms SET lifecycle_state = 'archived' WHERE room_id = ?`).run(room.roomId)
    await expect(sendRoomMessage(store, native, undefined, {
      requestId: 'arch', roomId: room.roomId, text: 'hi',
    })).rejects.toThrow(/archived/)
  })

  it('invalidates covering summaries when a correction reply is appended', async () => {
    const { store, native, room, alpha } = setup()
    const first = await sendRoomMessage(store, native, undefined, {
      requestId: 'orig', roomId: room.roomId, text: 'plan',
    })
    if (first.kind !== 'accepted') throw new Error('expected accepted')
    const now = Date.now()
    store.db.prepare(`INSERT INTO room_bounded_summaries (
      summary_id, room_id, from_seq, to_seq, source_message_ids_json, source_versions_json, correction_message_ids_json,
      authority_version, generator_bot_id, model_contract_json, summary_text, invalidated, invalidation_reason, created_at
    ) VALUES (?, ?, 0, 0, ?, ?, '[]', 0, ?, ?, 'note', 0, NULL, ?)`).run(
      randomUUID(), room.roomId, JSON.stringify([first.message.roomMessageId]),
      JSON.stringify({ [first.message.roomMessageId]: 1 }), alpha.botId,
      JSON.stringify({ providerId: 'exodus-fake', modelId: 'fake-model', effort: 'low' }), now,
    )
    const correction = await sendRoomMessage(store, native, undefined, {
      requestId: 'fix', roomId: room.roomId, text: 'correction', replyToMessageId: first.message.roomMessageId,
    })
    if (correction.kind !== 'accepted') throw new Error('expected accepted')
    const summary = store.db.prepare(
      'SELECT invalidated, invalidation_reason, correction_message_ids_json FROM room_bounded_summaries',
    ).get() as { invalidated: number, invalidation_reason: string, correction_message_ids_json: string }
    expect(summary.invalidated).toBe(1)
    expect(summary.invalidation_reason).toBe('correction_appended')
    expect(JSON.parse(summary.correction_message_ids_json)).toEqual([correction.message.roomMessageId])
  })

  it('keeps cancellation unknown during native submission and removes its late queued receipt', async () => {
    const { store, native, room } = setup()
    await sendRoomMessage(store, native, undefined, { requestId: 'busy', roomId: room.roomId, text: 'running' })
    const entered = deferred(), release = deferred()
    const prompt = native.prompt.bind(native)
    native.prompt = async input => {
      entered.resolve()
      await release.promise
      return prompt(input)
    }
    const sending = sendRoomMessage(store, native, undefined, { requestId: 'late', roomId: room.roomId, text: 'late' })
    await entered.promise
    const pending = listRoomMessages(store, { roomId: room.roomId }).deliveries.find(d => d.requestId === 'late')!
    const cancelling = cancelRoomDelivery(store, native, { roomId: room.roomId, roomMessageId: pending.roomMessageId })
    try {
      expect(listRoomMessages(store, { roomId: room.roomId }).deliveries.find(d => d.deliveryId === pending.deliveryId))
        .toMatchObject({ deliveryState: 'unknown_pending_reconcile' })
    } finally {
      release.resolve()
    }
    await sending
    expect(await cancelling).toMatchObject({ cancelledDeliveryIds: [pending.deliveryId], alreadyClaimedDeliveryIds: [] })
    expect(native.listQueue(pending.dshSessionId)).toEqual([])
  })

  it.each(['handoff', 'closed binding'] as const)('rejects stale admission after lazy Session creation: %s', async race => {
    const { store, native, room, beta } = setup()
    let text = 'route to the Coordinator'
    if (race === 'closed binding') {
      const prior = await sendRoomMessage(store, native, undefined, { requestId: 'existing', roomId: room.roomId, text: '@Beta initialize' })
      expect(prior.kind).toBe('accepted')
      text = '@Beta @Gamma two targets'
    }
    const entered = deferred(), release = deferred()
    const create = native.createSession.bind(native)
    native.createSession = async (cwd, id) => {
      const created = await create(cwd, id)
      entered.resolve()
      await release.promise
      return created
    }
    const sending = sendRoomMessage(store, native, undefined, { requestId: 'racing', roomId: room.roomId, text })
    await entered.promise
    try {
      if (race === 'handoff') handoffCoordinator(store, room.roomId, beta.botId, room.version)
      else {
        const old = listBindings(store).find(binding => binding.kind === 'room_member' && binding.botId === beta.botId)!
        native.ensureSession('replacement')
        supersedeBinding(store, old.bindingId, 'replacement')
      }
    } finally {
      release.resolve()
    }
    await expect(sending).rejects.toThrow(race === 'handoff' ? /routing changed/ : /binding changed/)
    expect(native.promptLog.some(entry => entry.requestId.startsWith('racing:'))).toBe(false)
    expect(native.sessions.size).toBe(race === 'handoff' ? 0 : 2)
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM room_session_intents').get()).toEqual({ n: 0 })
  })

  it('preserves the fourth submission through Room pages and resync after cancellation', async () => {
    const { store, native, room } = setup()
    await sendRoomMessage(store, native, undefined, { requestId: 'busy', roomId: room.roomId, text: 'running' })
    const input = { requestId: 'fourth', roomId: room.roomId, text: 'retry me' }
    let attempts = 0
    const prompt = native.prompt.bind(native)
    native.prompt = async request => {
      if (++attempts < 4) throw new Error('temporary dispatch failure')
      return prompt(request)
    }
    for (let i = 0; i < 4; i += 1) {
      store.db.prepare('UPDATE outbox SET next_attempt_at = 0 WHERE request_id = ?').run(input.requestId)
      await sendRoomMessage(store, native, undefined, input)
    }
    expect(attempts).toBe(4)
    const delivery = listRoomMessages(store, { roomId: room.roomId }).deliveries.find(d => d.requestId === input.requestId)!
    expect(delivery).toMatchObject({ retryCount: 4, deliveryState: 'native_accepted' })
    await cancelRoomDelivery(store, native, { roomId: room.roomId, roomMessageId: delivery.roomMessageId })
    const page = parseHostResult('roomMessages', listRoomMessages(store, { roomId: room.roomId }))
    expect(page.deliveries.find(d => d.deliveryId === delivery.deliveryId)).toMatchObject({ retryCount: 4, deliveryState: 'cancelled' })
    const events = parseHostResult('events', eventsSince(store, { kind: 'resync' }))
    expect(events).toMatchObject({ kind: 'resync', snapshot: { roomDeliveries: expect.arrayContaining([
      expect.objectContaining({ deliveryId: delivery.deliveryId, retryCount: 4, deliveryState: 'cancelled' }),
    ]) } })
  })

  it('pages messages by seq and reports matching deliveries and read state', async () => {
    const { store, native, room } = setup()
    await sendRoomMessage(store, native, undefined, { requestId: 'a', roomId: room.roomId, text: 'one' })
    await sendRoomMessage(store, native, undefined, { requestId: 'b', roomId: room.roomId, text: 'two' })
    const page = listRoomMessages(store, { roomId: room.roomId, limit: 1 })
    expect(page.messages).toHaveLength(1)
    expect(page.messages[0]?.seq).toBe(0)
    expect(page.hasMore).toBe(true)
    expect(page.deliveries).toHaveLength(1)
    store.db.prepare(`INSERT INTO room_message_read_state (
      room_id, room_message_id, seen_content_version, seen_is_final, updated_at
    ) VALUES (?, ?, 1, 1, ?)`).run(room.roomId, page.messages[0]!.roomMessageId, Date.now())
    const rest = listRoomMessages(store, { roomId: room.roomId, afterSeq: 0 })
    expect(rest.messages.map(item => item.seq)).toEqual([1])
    expect(rest.hasMore).toBe(false)
    const first = listRoomMessages(store, { roomId: room.roomId, limit: 1 })
    expect(first.readStates).toHaveLength(1)
  })

  it('freezes file chips through the same containment and digest as explicit file refs', async () => {
    const { store, native, beta, room } = setup()
    const root = mkdtempSync(join(tmpdir(), 'exodus-room-cwd-'))
    dirs.push(root)
    writeFileSync(join(root, 'note.txt'), 'ok')
    const input = { requestId: 'file', roomId: room.roomId, text: '@Alpha @Ghost @other.txt', mentions: [
      { kind: 'bot' as const, botId: botId(beta.botId) },
      { kind: 'file' as const, path: 'note.txt' },
    ] }
    const result = await sendRoomMessage(store, native, root, input)
    expect(result).toMatchObject({ kind: 'accepted', message: { richAnchors: ['note.txt'] }, deliveries: [{ recipientBotId: beta.botId }] })
    const row = store.db.prepare('SELECT snapshot_json FROM outbox WHERE request_id = ?').get(input.requestId) as { snapshot_json: string }
    expect(JSON.parse(row.snapshot_json).fileRefs).toEqual([{ path: join(root, 'note.txt'), version: expect.stringMatching(/^[a-f0-9]{64}$/) }])
    await expect(sendRoomMessage(store, native, root, { ...input, requestId: 'escape', mentions: [{ kind: 'file', path: '../outside.txt' }] }))
      .rejects.toThrow(/outside the workspace root/)
  })

  it('freezes the coordinator role version from the room at accept time', async () => {
    const { store, native, beta, room } = setup()
    addRoomMember(store, room.roomId, readyBot(store, 'Delta').botId, getRoom(store, room.roomId).room.version)
    const handed = handoffCoordinator(store, room.roomId, beta.botId, getRoom(store, room.roomId).room.version)
    const result = await sendRoomMessage(store, native, undefined, {
      requestId: 'role', roomId: room.roomId, text: 'hi',
    })
    if (result.kind !== 'accepted') throw new Error('expected accepted')
    expect(result.deliveries[0]?.coordinatorRoleVersion).toBe(handed.coordinatorRoleVersion)
    expect(result.deliveries[0]?.recipientBotId).toBe(beta.botId)
  })
})
