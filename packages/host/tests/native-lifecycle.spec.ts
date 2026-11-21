import { existsSync, linkSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import { insertBinding, mainBindingForBot } from '../src/bindings.ts'
import { bootExodusHost } from '../src/boot.ts'
import { getBot } from '../src/identity.ts'
import { mountExodusHost } from '../src/plugin.ts'
import { getAcceptedRequest } from '../src/send.ts'
import { deferred, nativeFixture } from './native-fixture.ts'

const fixture = nativeFixture()

it('clears durable cold FIFO on archive before restore can wake it', async () => {
  const { host, home, bot, agent, ctx, chain, dispose } = await fixture()
  const entered = deferred(), release = deferred()
  chain.adapter.responder = async function* () {
    entered.resolve()
    await release.promise
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  let receiptRef: string | null
  try {
    await host.send({ requestId: 'active-before-archive', botId: bot.botId, text: 'hold the first Turn' })
    await entered.promise
    const queued = await host.send({ requestId: 'retired-fifo', botId: bot.botId, text: 'retired FIFO payload' })
    expect(queued.deliveryState).toBe('native_accepted')
    receiptRef = queued.receiptRef
    await host.setEmergencyStop(true)
  } finally { release.resolve() }
  await agent.whenIdle()
  expect(agent.inbox.nextTurn).toHaveLength(1)
  await ctx.sessionPersistence.flush()
  await dispose()

  const restarted = await bootExodusHost(home, { testFakeProvider: true })
  try {
    const owner = restarted.host, native = restarted.chain.ctx
    expect(native.agents.get(agent.id)).toBeUndefined()
    await owner.archive(bot.botId)
    expect(getBot(owner.store, bot.botId).lifecycleState).toBe('archived')
    expect(getAcceptedRequest(owner.store, 'retired-fifo')).toMatchObject({ deliveryState: 'cancelled', receiptRef })
    expect(restarted.chain.adapter.requests).toHaveLength(0)
    await native.sessionController.disposeSession(agent.id)
    await owner.restore(bot.botId)
    await owner.setEmergencyStop(false)
    await owner.send({ requestId: 'fresh-fifo', botId: bot.botId, text: 'fresh FIFO payload' })
    const resumed = native.agents.get(agent.id)!
    await resumed.whenIdle()
    expect(restarted.chain.adapter.requests).toHaveLength(1)
    const calls = JSON.stringify(restarted.chain.adapter.requests)
    expect(calls).toContain('fresh FIFO payload')
    expect(calls).not.toContain('retired FIFO payload')
    expect(resumed.session.snapshotEvents()).toContainEqual(expect.objectContaining({
      type: 'agent/inbox/spliced', data: expect.objectContaining({ target: 'next-turn', outcome: 'canceled', removedCount: 1 }),
    }))
  } finally { await restarted.dispose() }
}, 30_000)

it('purges Bot-exclusive file aliases while retaining shared bytes, other names and unknown legacy aliases', async () => {
  const { host, ctx, agent } = await fixture()
  const other = await host.createBot({ requestId: 'alias-other', name: 'Other owner' })
  const otherAgent = ctx.agents.get(mainBindingForBot(host.store, other.botId)!.dshSessionId as never)!
  const uploads = ctx.get('fileUploads')
  const bytes = Buffer.from('identical shared content')
  const upload = (who: typeof agent, name: string) => uploads.upload(who, { data: bytes.toString('base64'), name }, AbortSignal.timeout(10_000))
  const privateRef = await upload(agent, 'private-medical-name.txt')
  const sharedRef = await upload(otherAgent, 'shared.txt')
  const userRef = await ctx.attachments.saveFile({ data: bytes, name: 'user-owned.txt' })
  const privatePath = ctx.attachments.fileHostPath(privateRef.file)!
  const sharedPath = ctx.attachments.fileHostPath(sharedRef.file)!
  const userPath = ctx.attachments.fileHostPath(userRef)!
  const legacyPath = join(dirname(sharedPath), 'unknown-legacy.txt')
  linkSync(sharedPath, legacyPath)
  const owner = host.listBots().find(bot => mainBindingForBot(host.store, bot.botId)?.dshSessionId === agent.id)!
  await host.permanentlyDelete(owner.botId, other.botId)
  expect(existsSync(privatePath)).toBe(false)
  for (const path of [sharedPath, userPath, legacyPath]) expect(readFileSync(path)).toEqual(bytes)
  await expect(upload(agent, 'late-private.txt')).rejects.toThrow()
  await host.permanentlyDelete(other.botId)
  expect(existsSync(sharedPath)).toBe(false)
  for (const path of [userPath, legacyPath]) expect(readFileSync(path)).toEqual(bytes)
}, 30_000)

it('archives quiescently, restores continuous Main, and permanently deletes private native objects without touching shared/user-owned data', async () => {
  const { host, home, bot, binding, ctx, agent } = await fixture()
  const other = await host.createBot({ requestId: 'other', name: 'Unrelated' })
  const otherBinding = mainBindingForBot(host.store, other.botId)!
  const otherAgent = ctx.agents.get(otherBinding.dshSessionId as never)!
  const uploads = ctx.get('fileUploads')
  const upload = (who: typeof agent, name: string, text: string) => uploads.upload(who, { data: Buffer.from(text).toString('base64'), name }, AbortSignal.timeout(10_000))
  const privateFile = await upload(agent, 'private.txt', 'only the deleted Bot owns these bytes')
  const shared = await upload(agent, 'shared.txt', 'shared bytes')
  await upload(otherAgent, 'shared.txt', 'shared bytes')
  const userFile = await ctx.attachments.saveFile({ data: Buffer.from('user source'), name: 'import.txt' })
  await upload(agent, 'import.txt', 'user source')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC', 'base64')
  const image = await uploads.uploadImageStream({ sessionId: agent.id, mediaType: 'image/png', data: (async function* () { yield png })() })
  const imagePath = ctx.attachments.imageHostPath(image.image)!
  const variant = await ctx.attachments.readImageRequest(image.image, { width: 1, height: 1, maxBytes: 1 })
  const hash = String(variant.variantId).slice(7)
  const variantPath = join(home, 'cache', 'attachments', 'request-images', hash.slice(0, 2), hash)
  expect(existsSync(variantPath)).toBe(true)
  const privatePath = ctx.attachments.fileHostPath(privateFile.file)!
  const sharedPath = ctx.attachments.fileHostPath(shared.file)!
  const userPath = ctx.attachments.fileHostPath(userFile)!
  await host.send({ requestId: 'private-chat', botId: bot.botId, text: 'private canonical transcript' })
  await agent.whenIdle()
  await expect(ctx.sessionPersistence.delete(agent.id)).rejects.toMatchObject({ name: 'SessionAlreadyOwnedError' })
  await host.archive(bot.botId, other.botId)
  expect(getBot(host.store, bot.botId).lifecycleState).toBe('archived')
  expect(existsSync(privatePath)).toBe(true)
  expect(() => agent.followup(createUserMessage({ content: [{ type: 'text', text: 'alternate writer' }], source: { kind: 'user' } }))).toThrow(/binding is closed|not active/)
  await expect(upload(agent, 'late.txt', 'must not store')).rejects.toThrow()
  await host.restore(bot.botId)
  await host.send({ requestId: 'restored', botId: bot.botId, text: 'continuous Main' }); await agent.whenIdle()
  expect(mainBindingForBot(host.store, bot.botId)?.dshSessionId).toBe(binding.dshSessionId)
  await host.archive(bot.botId, null)
  const result = await host.permanentlyDelete(bot.botId)
  expect(result.items.filter(item => !item.kind.startsWith('alaya') && !item.kind.startsWith('room')).every(item => item.state === 'completed')).toBe(true)
  expect(result.items.find(item => item.kind === 'running_work')?.state).toBe('completed')
  expect(ctx.agents.get(agent.id)).toBeUndefined()
  expect(ctx.sessions.get(agent.id)).toBeUndefined()
  expect(await ctx.sessionPersistence.stat(agent.id)).toBeUndefined()
  expect(existsSync(privatePath)).toBe(false)
  expect(existsSync(imagePath)).toBe(false)
  expect(existsSync(variantPath)).toBe(false)
  expect(existsSync(sharedPath)).toBe(true)
  expect(existsSync(userPath)).toBe(true)
  expect(ctx.agents.get(otherAgent.id)).toBe(otherAgent)
  expect(getBot(host.store, bot.botId)).toMatchObject({ name: 'Deleted', defaultProviderId: null, defaultModelId: null, defaultEffort: null, skillFilterPolicy: null })
  expect(host.store.db.prepare('SELECT cwd, cut_point_ref FROM session_bindings WHERE binding_id=?').get(binding.bindingId)).toMatchObject({ cwd: null, cut_point_ref: null })
  await expect(host.restore(bot.botId)).rejects.toThrow(/irreversible/)
}, 30_000)

it('commits irreversible delete intent before effects and resumes only incomplete native cleanup receipts after reload', async () => {
  const { host, bot, binding, ctx, home, unloadHost } = await fixture()
  const secondId = await host.native.createSession(null)
  host.store.transact(() => insertBinding(host.store, { kind: 'bot_fork', botId: bot.botId, dshSessionId: secondId, cwd: null, parentBindingId: binding.bindingId, cutPointRef: 'closed-fixture' }))
  await host.send({ requestId: 'before-delete', botId: bot.botId, text: 'durable' })
  const original = host.native.deletePrivateSession.bind(host.native)
  let lost = true
  host.native.deletePrivateSession = async id => {
    const result = await original(id)
    if (lost) { lost = false; throw new Error('lost cleanup receipt after actual unlink') }
    return result
  }
  const operation = await host.permanentlyDelete(bot.botId)
  expect(operation.items.find(item => item.kind === 'dsh_private_session')?.state).toBe('unknown_pending_reconcile')
  expect(getBot(host.store, bot.botId).lifecycleState).toBe('deleted_tombstone')
  await expect(host.restore(bot.botId)).rejects.toThrow(/irreversible/)
  const receipts = host.store.db.prepare('SELECT session_id,state FROM lifecycle_targets WHERE op_id=? AND kind=?').all(operation.opId, 'session') as { session_id: string, state: string }[]
  expect(receipts.filter(row => row.state === 'completed')).toHaveLength(1)
  await unloadHost()
  const { host: replacement } = await mountExodusHost(ctx, { databasePath: join(home, 'exodus.sqlite'), workspaceRoot: home })
  await replacement.ready
  const after = replacement.store.db.prepare('SELECT state FROM lifecycle_targets WHERE op_id=?').all(operation.opId) as { state: string }[]
  expect(after.every(row => row.state === 'completed')).toBe(true)
  expect(await ctx.sessionPersistence.stat(brandString<SessionId>(binding.dshSessionId))).toBeUndefined()
  expect(await ctx.sessionPersistence.stat(brandString<SessionId>(secondId))).toBeUndefined()
}, 30_000)

it('keeps managed mutation and history-copy fences across business owner unload/reload while unmanaged native Sessions remain functional', async () => {
  const { host, ctx, home, bot, binding, agent, unloadHost } = await fixture()
  await host.send({ requestId: 'owned', botId: bot.botId, text: 'owned history' }); await agent.whenIdle()
  await unloadHost()
  await expect(ctx.sessionController.prompt({ requestId: brandString<SessionRequestId>('unloaded'), sessionId: agent.id, mode: 'queue', content: [{ type: 'text', text: 'bypass' }] }, AbortSignal.timeout(10_000))).rejects.toMatchObject({ code: 'session/agent-busy' })
  await expect(ctx.sessionController.fork({ sessionId: agent.id })).rejects.toMatchObject({ code: 'session/agent-busy' })
  await expect(ctx.agents.create({ sessionId: brandString<SessionId>('copied'), seed: agent.session.snapshotEvents(), inheritedEventCount: agent.session.seq, meta: { cwd: home, isSeeded: true } })).rejects.toThrow(/owned binding/)
  const ordinary = await ctx.sessionController.create({ cwd: home })
  await ctx.sessionController.prompt({ requestId: brandString<SessionRequestId>('ordinary'), sessionId: ordinary.sessionId, mode: 'queue', content: [{ type: 'text', text: 'ordinary native remains available' }] }, AbortSignal.timeout(10_000))
  await ctx.agents.get(ordinary.sessionId)!.whenIdle()
  const { host: replacement } = await mountExodusHost(ctx, { databasePath: join(home, 'exodus.sqlite'), workspaceRoot: home })
  await replacement.ready
  await replacement.send({ requestId: 'reloaded', botId: bot.botId, text: 'resume owned' }); await agent.whenIdle()
  expect(mainBindingForBot(replacement.store, bot.botId)?.bindingId).toBe(binding.bindingId)
  expect(replacement.alerts('binding', binding.bindingId).unreadMessageState).toBe(2)
}, 30_000)
