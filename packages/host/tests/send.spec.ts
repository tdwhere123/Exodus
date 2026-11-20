import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { insertBinding } from '../src/bindings.ts'
import { HostNativeDelivery } from '../src/delivery-port.ts'
import { createBot, updateBotDefaults } from '../src/identity.ts'
import { archiveBot } from '../src/lifecycle.ts'
import { acceptSend, dispatchOrReconcile, getAcceptedRequest, reconcileSend } from '../src/send.ts'
import { HostStore } from '../src/store.ts'
import { editQueuedText, refuseQueuedSteerConversion, setEmergencyStop, stopCurrentTurn } from '../src/queue.ts'
import { FakeNative } from './fake-native.ts'

const dirs: string[] = []
const catalog = [{ providerId: 'exodus-fake', modelId: 'fake-model', efforts: ['low', 'high'], defaultEffort: 'low' }]

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'exodus-send-'))
  dirs.push(dir)
  const store = new HostStore(join(dir, 'exodus.sqlite'))
  const native = new FakeNative()
  const bot = createBot(store, {
    name: 'Sender',
    catalog,
    defaultProviderId: 'exodus-fake',
    defaultModelId: 'fake-model',
    defaultEffort: 'low',
  })
  return { dir, store, native, bot }
}

describe('frozen send and delivery', () => {
  it.each(['unknown', 'accepted'] as const)('retains archive cancellation after a late %s dispatch result', async kind => {
    const { store, native, bot } = setup()
    const session = await native.createSession(null)
    store.transact(() => insertBinding(store, { kind: 'bot_main', botId: bot.botId, dshSessionId: session, cwd: null }))
    const port = new HostNativeDelivery(store, native)
    let signalEntered!: () => void, allowResult!: () => void
    const entered = new Promise<void>(resolve => { signalEntered = resolve })
    const release = new Promise<void>(resolve => { allowResult = resolve })
    const input = { requestId: 'late-result', botId: bot.botId, text: 'retired dispatch' }
    const sending = acceptSend(store, native, undefined, input, {
      reconcile: port.reconcile.bind(port),
      async submit(delivery) {
        const receipt = await port.submit(delivery)
        signalEntered()
        await release
        return kind === 'accepted' ? receipt : { kind: 'unknown' }
      },
    })
    await entered
    try { await archiveBot(store, native, bot.botId, null) } finally { allowResult() }
    const receiptRef = kind === 'accepted' ? `native:${session}:${input.requestId}` : null
    await expect(sending).resolves.toMatchObject({ deliveryState: 'cancelled', receiptRef })
    expect(getAcceptedRequest(store, input.requestId)).toMatchObject({ deliveryState: 'cancelled', receiptRef })
    expect(store.db.prepare('SELECT delivery_state, receipt_ref, lease_version, text FROM outbox WHERE request_id = ?').get(input.requestId))
      .toEqual({ delivery_state: 'cancelled', receipt_ref: receiptRef, lease_version: 2, text: '' })
    expect(store.db.prepare("SELECT 1 FROM event_log WHERE type = 'send/native-accepted'").get()).toBeUndefined()
    store.close()
  })

  it('keeps sibling deliveries for one request on independent dispatch leases', async () => {
    const { store, native, bot } = setup()
    const firstSession = await native.createSession(null)
    const secondSession = await native.createSession(null)
    const first = insertBinding(store, { kind: 'bot_main', botId: bot.botId, dshSessionId: firstSession, cwd: null })
    const second = insertBinding(store, { kind: 'bot_fork', botId: bot.botId, dshSessionId: secondSession, cwd: null, parentBindingId: first.bindingId, cutPointRef: 'closed' })
    native.unknownLookup = true
    await acceptSend(store, native, undefined, { requestId: 'parent-request', botId: bot.botId, text: 'deliver separately' })
    const { delivery_id: firstId } = store.db.prepare('SELECT delivery_id FROM outbox').get() as { delivery_id: string }
    store.db.prepare(`
      INSERT INTO outbox (delivery_id, request_id, binding_id, dsh_session_id, native_request_id, payload_digest,
        snapshot_json, text, mode, delivery_state, retry_count, lease_version, created_at, updated_at)
      SELECT 'second-delivery', request_id, ?, ?, 'second-native-id', payload_digest,
        json_set(snapshot_json, '$.bindingId', ?), text, mode, 'pending_dispatch', 1, 9, created_at, updated_at
      FROM outbox WHERE delivery_id = ?
    `).run(second.bindingId, secondSession, second.bindingId, firstId)
    native.unknownLookup = false
    const port = new HostNativeDelivery(store, native)
    const [firstResult, secondResult] = await Promise.all([
      dispatchOrReconcile(store, port, firstId),
      dispatchOrReconcile(store, port, 'second-delivery'),
    ])
    expect(firstResult).toMatchObject({ bindingId: first.bindingId, deliveryState: 'native_accepted' })
    expect(secondResult).toMatchObject({ bindingId: second.bindingId, deliveryState: 'native_accepted' })
    expect(native.promptLog.map(entry => [entry.sessionId, entry.requestId]))
      .toEqual([[firstSession, 'parent-request'], [secondSession, 'second-native-id']])
    expect(store.db.prepare('SELECT lease_version, retry_count FROM outbox WHERE delivery_id = ?').get('second-delivery'))
      .toEqual({ lease_version: 10, retry_count: 2 })
    expect(store.db.prepare('SELECT lease_version, retry_count FROM accepted_requests').get())
      .toEqual({ lease_version: 2, retry_count: 1 })
    store.close()
  })

  it('returns the original frozen receipt when defaults change before an identical retry', async () => {
    const { store, native, bot } = setup()
    const sessionId = await native.createSession(null)
    store.transact(() => insertBinding(store, {
      kind: 'bot_main', botId: bot.botId, dshSessionId: sessionId, cwd: null,
    }))
    const first = await acceptSend(store, native, undefined, {
      requestId: 'req-1', botId: bot.botId, text: 'hello',
    })
    expect(first.snapshot.effort).toBe('low')
    updateBotDefaults(store, bot.botId, {
      expectedVersion: bot.version,
      defaultEffort: 'high',
      catalog,
    })
    const again = await acceptSend(store, native, undefined, {
      requestId: 'req-1', botId: bot.botId, text: 'hello',
    })
    expect(again.receiptRef).toBe(first.receiptRef)
    expect(again.snapshot.effort).toBe('low')
    const stored = store.db.prepare('SELECT text FROM accepted_requests WHERE request_id = ?').get('req-1') as { text: string }
    expect(stored.text).toBe('')
    await expect(acceptSend(store, native, undefined, {
      requestId: 'req-1', botId: bot.botId, text: 'tampered',
    })).rejects.toThrow(/different payload/)
    store.close()
  })

  it('reconciles from native evidence without a second prompt after a lost receipt', async () => {
    const { store, native, bot } = setup()
    const sessionId = await native.createSession(null)
    store.transact(() => insertBinding(store, {
      kind: 'bot_main', botId: bot.botId, dshSessionId: sessionId, cwd: null,
    }))
    native.failNextPrompt = true
    expect(await acceptSend(store, native, undefined, {
      requestId: 'lost-1', botId: bot.botId, text: 'crash',
    })).toMatchObject({ deliveryState: 'unknown_pending_reconcile', receiptRef: null })
    expect(getAcceptedRequest(store, 'lost-1')?.deliveryState).toBe('unknown_pending_reconcile')
    const recovered = await reconcileSend(store, native, 'lost-1')
    expect(recovered.deliveryState).toBe('native_accepted')
    expect(native.promptLog.filter(entry => entry.requestId === 'lost-1')).toHaveLength(1)
    native.unknownLookup = true
    await expect(reconcileSend(store, native, 'lost-1')).resolves.toMatchObject({ deliveryState: 'native_accepted' })
    store.close()
  })

  it('edits unclaimed items by version, refuses claimed edits, and stops a captured Turn', async () => {
    const { store, native, bot } = setup()
    const sessionId = await native.createSession(null)
    const binding = store.transact(() => insertBinding(store, {
      kind: 'bot_main', botId: bot.botId, dshSessionId: sessionId, cwd: null,
    }))
    native.sessions.get(sessionId)!.status = 'running'
    native.sessions.get(sessionId)!.turn = 1
    await acceptSend(store, native, undefined, { requestId: 'q1', botId: bot.botId, text: 'one' })
    await acceptSend(store, native, undefined, { requestId: 'q2', botId: bot.botId, text: 'two' })
    const queued = native.listQueue(sessionId).find(item => item.itemId === 'q2')
    if (queued === undefined) throw new Error('missing queued item')
    await editQueuedText(store, native, {
      bindingId: binding.bindingId, itemId: 'q2', expectedVersion: queued.version, text: 'two-edited',
    })
    expect(native.listQueue(sessionId).find(item => item.itemId === 'q2')?.text).toBe('two-edited')
    await expect(editQueuedText(store, native, {
      bindingId: binding.bindingId, itemId: 'q2', expectedVersion: queued.version, text: 'stale',
    })).rejects.toThrow(/version/)
    native.claim(sessionId, 'q1')
    await expect(editQueuedText(store, native, {
      bindingId: binding.bindingId, itemId: 'q1', expectedVersion: 1, text: 'nope',
    })).rejects.toThrow(/already started processing/)
    expect(() => refuseQueuedSteerConversion()).toThrow(/explicit_steer|not atomically recoverable/)
    const stopped = await stopCurrentTurn(store, native, { bindingId: binding.bindingId, turn: 1 })
    expect(stopped.result).toBe('cancellation_requested')
    expect(stopped.stoppedTurn).toBeNull()
    expect(native.agentStatus(sessionId)).toBe('idle')
    expect(native.listQueue(sessionId).some(item => item.itemId === 'q2')).toBe(true)
    store.close()
  })

  it('emergency-stop cancels running native turns and acceptance captures cwd/resources without dispatch mutation', async () => {
    const { dir, store, native, bot } = setup()
    const sessionId = await native.createSession(dir)
    store.transact(() => insertBinding(store, {
      kind: 'bot_main', botId: bot.botId, dshSessionId: sessionId, cwd: dir,
    }))
    native.sessions.get(sessionId)!.status = 'running'
    native.sessions.get(sessionId)!.turn = 4
    await setEmergencyStop(store, native, true)
    expect(native.cancelled).toEqual([{ sessionId, turn: 4 }])
    await expect(acceptSend(store, native, dir, {
      requestId: 'stopped', botId: bot.botId, text: 'no',
    })).rejects.toThrow(/emergency stop/)
    await setEmergencyStop(store, native, false)
    const file = join(dir, 'note.txt')
    writeFileSync(file, 'hi')
    const sent = await acceptSend(store, native, dir, {
      requestId: 'file-1', botId: bot.botId, text: 'with file', cwd: dir, fileRefs: [{ path: file }],
    })
    expect(sent.snapshot.fileRefs).toHaveLength(1)
    expect(sent.snapshot.cwd).toBe(dir)
    expect(sent.snapshot.fileRefs[0]?.version).toMatch(/^[a-f0-9]{64}$/)
    store.close()
  })

  it('steers with the active Turn snapshot rather than later Bot defaults', async () => {
    const { store, native, bot } = setup()
    const sessionId = await native.createSession(null)
    store.transact(() => insertBinding(store, {
      kind: 'bot_main', botId: bot.botId, dshSessionId: sessionId, cwd: null,
    }))
    const first = await acceptSend(store, native, undefined, { requestId: 't1', botId: bot.botId, text: 'start' })
    store.db.prepare(
      'INSERT INTO turn_bindings (dsh_session_id, turn, request_id, snapshot_json) VALUES (?, ?, ?, ?)',
    ).run(sessionId, 1, 't1', JSON.stringify(first.snapshot))
    native.sessions.get(sessionId)!.status = 'running'
    native.sessions.get(sessionId)!.turn = 1
    updateBotDefaults(store, bot.botId, {
      expectedVersion: bot.version,
      defaultEffort: 'high',
      catalog,
    })
    const steered = await acceptSend(store, native, undefined, {
      requestId: 'steer-1', botId: bot.botId, text: 'adjust', mode: 'steer', targetTurn: 1,
    })
    expect(steered.snapshot.effort).toBe('low')
    expect(steered.snapshot.modelId).toBe(first.snapshot.modelId)
    store.close()
  })
})
