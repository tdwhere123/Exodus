import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { insertBinding, mainBindingForBot } from '../src/bindings.ts'
import { createBot, getBot, readSettings, setPrimaryBot } from '../src/identity.ts'
import { archiveBot, permanentlyDeleteBot, readOp, recoverLifecycle, restoreBot } from '../src/lifecycle.ts'
import { eventsSince, markRead, readAlerts, searchMain, searchRoom } from '../src/projection.ts'
import { acceptSend } from '../src/send.ts'
import { HostStore } from '../src/store.ts'
import { FakeNative } from './fake-native.ts'

const dirs: string[] = []
const catalog = [{ providerId: 'exodus-fake', modelId: 'fake-model', efforts: ['low'], defaultEffort: 'low' }]

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'exodus-life-'))
  dirs.push(dir)
  const store = new HostStore(join(dir, 'exodus.sqlite'))
  const native = new FakeNative()
  return { dir, store, native }
}

describe('lifecycle, events, and search', () => {
  it.each(['completed target', 'completed summary', 'zero targets'])('recovers archive finalization with %s', async scenario => {
    const { store, native } = setup()
    const bot = createBot(store, { name: 'Archive recovery', catalog })
    const opId = 'interrupted-cleanup'
    store.db.prepare("UPDATE bots SET lifecycle_state = 'archiving_pending' WHERE bot_id = ?").run(bot.botId)
    store.db.prepare("INSERT INTO lifecycle_ops VALUES (?, 'archive', ?, 0, ?)").run(opId, bot.botId, Date.now())
    store.db.prepare("INSERT INTO lifecycle_items VALUES (?, 'dsh_private_session', ?, NULL)")
      .run(opId, scenario === 'completed summary' ? 'completed' : 'pending')
    if (scenario !== 'zero targets') {
      store.db.prepare("INSERT INTO lifecycle_targets VALUES (?, 'already-stopped', 'session', 'completed', 'native-stop-receipt')").run(opId)
    }
    const stop = vi.spyOn(native, 'stopSession')
    await recoverLifecycle(store, native)
    await recoverLifecycle(store, native)
    expect(stop).not.toHaveBeenCalled()
    const archived = getBot(store, bot.botId)
    expect(archived.lifecycleState).toBe('archived')
    expect(readOp(store, opId).items).toContainEqual(expect.objectContaining({ kind: 'dsh_private_session', state: 'completed' }))
    const page = eventsSince(store, { kind: 'seq', seq: 0 })
    if (page.kind !== 'seq') throw new Error('expected seq page')
    expect(page.events.filter(event => event.type === 'bot/lifecycle_finalized').map(event => event.payload))
      .toEqual([{ botId: bot.botId, opId, lifecycleState: 'archived', version: archived.version }])
    store.close()
  })

  it('archives without deleting history, restores without taking primary, and purges private snapshots on delete', async () => {
    const { store, native } = setup()
    const alpha = createBot(store, {
      name: 'Alpha', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model',
    })
    const beta = createBot(store, {
      name: 'Beta', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model',
    })
    const sessionId = await native.createSession(null)
    store.transact(() => insertBinding(store, {
      kind: 'bot_main', botId: alpha.botId, dshSessionId: sessionId, cwd: null,
    }))
    await acceptSend(store, native, undefined, { requestId: 'chat-1', botId: alpha.botId, text: 'secret path /home/me' })
    setPrimaryBot(store, beta.botId, null)
    const archived = await archiveBot(store, native, alpha.botId, null)
    expect(getBot(store, alpha.botId).lifecycleState).toBe('archived')
    expect(getBot(store, alpha.botId).name).toBe('Alpha')
    expect(archived.items.some(item => item.kind === 'alaya_grants' && item.state === 'completed')).toBe(true)
    expect(archived.items.find(item => item.kind === 'running_work')?.state).toBe('completed')
    expect(archived.items.find(item => item.kind === 'dsh_private_attachment')?.detail).toBe('retained for archive')
    await expect(acceptSend(store, native, undefined, {
      requestId: 'after-archive', botId: alpha.botId, text: 'nope',
    })).rejects.toThrow(/not active/)
    await restoreBot(store, native, alpha.botId)
    expect(getBot(store, alpha.botId).lifecycleState).toBe('active')
    expect(readSettings(store).primaryBotId).toBe(beta.botId)
    expect(mainBindingForBot(store, alpha.botId)?.status).toBe('active')
    const restoredSend = await acceptSend(store, native, undefined, {
      requestId: 'after-restore', botId: alpha.botId, text: 'restored',
    })
    expect(restoredSend.deliveryState).toBe('native_accepted')
    const deleted = await permanentlyDeleteBot(store, native, alpha.botId, null)
    expect(getBot(store, alpha.botId).name).toBe('Deleted')
    expect(getBot(store, alpha.botId).lifecycleState).toBe('deleted_tombstone')
    expect(deleted.items.find(item => item.kind === 'exodus_private_snapshot')?.state).toBe('completed')
    expect(deleted.items.find(item => item.kind === 'dsh_private_attachment')?.state).toBe('completed')
    expect(mainBindingForBot(store, alpha.botId)).toBeUndefined()
    const events = eventsSince(store, { kind: 'seq', seq: 0 })
    if (events.kind !== 'seq') throw new Error('expected seq page')
    expect(JSON.stringify(events.events)).not.toContain('Alpha')
    expect(JSON.stringify(events.events)).not.toContain('secret path')
    store.close()
  })

  it('keeps alert counts separate, records message versions, and searches only authorized Main', async () => {
    const { store, native } = setup()
    const alpha = createBot(store, {
      name: 'Alpha', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model',
    })
    const beta = createBot(store, {
      name: 'Beta', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model',
    })
    const alphaSession = await native.createSession(null)
    const betaSession = await native.createSession(null)
    const alphaBinding = store.transact(() => insertBinding(store, {
      kind: 'bot_main', botId: alpha.botId, dshSessionId: alphaSession, cwd: null,
    }))
    store.transact(() => insertBinding(store, {
      kind: 'bot_main', botId: beta.botId, dshSessionId: betaSession, cwd: null,
    }))
    await acceptSend(store, native, undefined, { requestId: 'a1', botId: alpha.botId, text: 'alpha unique hello' })
    await acceptSend(store, native, undefined, { requestId: 'b1', botId: beta.botId, text: 'beta unique hello' })
    store.db.prepare('INSERT INTO message_versions VALUES (?, ?, ?)').run(alphaBinding.bindingId, 'a1', 1)
    store.db.prepare('INSERT INTO message_versions VALUES (?, ?, ?)').run(alphaBinding.bindingId, 'a2', 1)
    store.db.prepare('INSERT INTO native_actions VALUES (?, ?, ?)').run(alphaBinding.bindingId, 'approval', 1)
    store.db.prepare('INSERT INTO alert_state VALUES (?, ?, ?, ?, ?)').run('binding', alphaBinding.bindingId, 2, 3, 1)
    markRead(store, alphaBinding.bindingId, { messageId: 'a1', contentVersion: 1 })
    markRead(store, alphaBinding.bindingId, { messageId: 'a1', contentVersion: 0 })
    expect(() => markRead(store, alphaBinding.bindingId, { messageId: 'a1', contentVersion: 2 })).toThrow(/no native message/)
    expect(readAlerts(store, 'binding', alphaBinding.bindingId)).toEqual({
      unreadMessageState: 1,
      workPendingReview: 3,
      actionRequiredCount: 1,
    })
    const hits = await searchMain(store, native, 'unique hello', [alpha.botId])
    expect(hits.map(hit => hit.botId)).toEqual([alpha.botId])
    expect(searchRoom(store, { query: 'unique hello' })).toEqual([])
    expect(() => searchRoom(store, { query: '   ' })).toThrow(/empty/)
    const resync = eventsSince(store, { kind: 'resync' })
    expect(resync.kind).toBe('resync')
    store.close()
  })
})
