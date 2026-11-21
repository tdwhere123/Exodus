import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { bootExodusHost } from '../src/boot.ts'
import { mainBindingForBot } from '../src/bindings.ts'
import { mountExodusHost } from '../src/plugin.ts'
import { deferred, nativeFixture } from './native-fixture.ts'

const fixture = nativeFixture()

for (const boundary of ['before_native_entry', 'before_writer_acquisition']) {
  it(`deletion owns an admitted Main creation at ${boundary} through cleanup and restart`, async () => {
    const f = await fixture()
    const { host, ctx, home } = f
    const entered = deferred<string>()
    const release = deferred<void>()
    if (boundary === 'before_native_entry') {
      const create = host.native.createSession.bind(host.native)
      host.native.createSession = async (cwd, id) => { entered.resolve(id!); await release.promise; return create(cwd, id) }
    } else {
      const create = ctx.sessionPersistence.create.bind(ctx.sessionPersistence)
      ctx.sessionPersistence.create = async (...args) => { entered.resolve(String(args[0].id)); await release.promise; return create(...args) }
    }
    const creating = host.batchCreate('delete-creation', [{ itemId: 'a', name: 'Retiring while creating' }])
    const id = await entered.promise
    const bot = host.listBots().find(value => value.name === 'Retiring while creating')!
    let completed = false
    const deleting = host.permanentlyDelete(bot.botId).then(result => { completed = true; return result })
    await Promise.resolve()
    expect(completed).toBe(false)
    expect(host.listBots().find(value => value.botId === bot.botId)?.lifecycleState).toBe('deleted_tombstone')
    expect(ctx.agents.get(id as never)).toBeUndefined()
    release.resolve()
    await creating
    const result = await deleting
    expect(result.items.find(item => item.kind === 'dsh_private_session')?.state).toBe('completed')
    expect(ctx.agents.get(id as never)).toBeUndefined()
    expect(ctx.sessions.get(id as never)).toBeUndefined()
    expect(await ctx.sessionPersistence.stat(id as never)).toBeUndefined()
    await f.dispose()
    const restarted = await bootExodusHost(home, { testFakeProvider: true })
    try {
      expect(await restarted.chain.ctx.sessionPersistence.stat(id as never)).toBeUndefined()
      await expect(restarted.chain.ctx.sessionController.prompt({ sessionId: id as never, requestId: 'late' as never, mode: 'queue', content: [{ type: 'text', text: 'must not execute' }] }, AbortSignal.timeout(10_000))).rejects.toMatchObject({ code: 'session/agent-busy' })
      expect(restarted.chain.adapter.requests).toHaveLength(0)
      expect(restarted.chain.ctx.agents.get(id as never)).toBeUndefined()
    } finally { await restarted.dispose() }
  }, 30_000)
}

it('native teardown waits for its already-admitted creation claim before releasing the writer', async () => {
  const { ctx } = await fixture()
  const entered = deferred<void>()
  const release = deferred<void>()
  const create = ctx.sessionPersistence.create.bind(ctx.sessionPersistence)
  ctx.sessionPersistence.create = async (...args) => { entered.resolve(); await release.promise; return create(...args) }
  const id = 'session-native-claim' as never
  const creating = ctx.sessionController.create({ sessionId: id })
  await entered.promise
  let disposed = false
  const disposing = ctx.sessionController.disposeSession(id).then(() => { disposed = true })
  await Promise.resolve()
  expect(disposed).toBe(false)
  release.resolve()
  await creating
  await disposing
  expect(ctx.agents.get(id)).toBeUndefined()
  expect(ctx.sessions.get(id)).toBeUndefined()
  await ctx.sessionPersistence.delete(id)
  expect(await ctx.sessionPersistence.stat(id)).toBeUndefined()
}, 30_000)

it('batch publication and repeated receipts rehydrate a deleted earlier Bot after a later Main creation awaits', async () => {
  const { host } = await fixture()
  const entered = deferred<void>()
  const release = deferred<void>()
  const create = host.native.createSession.bind(host.native)
  let count = 0
  host.native.createSession = async (cwd, id) => {
    if (++count === 2) { entered.resolve(); await release.promise }
    return create(cwd, id)
  }
  const items = [{ itemId: 'a', name: 'Private medical profile', defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model' }, { itemId: 'b', name: 'Second' }]
  const pending = host.batchCreate('late-batch', items)
  await entered.promise
  const first = host.listBots().find(value => value.name === items[0]!.name)!
  await host.permanentlyDelete(first.botId)
  release.resolve()
  for (const result of [await pending, await host.batchCreate('late-batch', items), await host.batchCreate('late-batch', items, { retry: true })]) {
    expect(result.bots.find(value => value.botId === first.botId)).toMatchObject({ name: 'Deleted', lifecycleState: 'deleted_tombstone', defaultProviderId: null, defaultModelId: null, avatarSpec: { kind: 'hue', hueIndex: 0 } })
    const row = host.store.db.prepare('SELECT result_json FROM batch_creates WHERE request_id=?').get('late-batch') as { result_json: string }
    expect(JSON.parse(row.result_json)).toEqual(result)
    expect(row.result_json).not.toContain('Private medical profile')
  }
}, 30_000)

it.each([false, true])('Host unload owns direct restore through native acquisition settlement (acquisition fails: %s)', async fails => {
  const { host, ctx, home, bot: lateBot, unloadHost, chain } = await fixture()
  await host.archive(lateBot.botId)
  const create = host.native.createSession.bind(host.native)
  const planned = deferred<string>(), releaseOriginal = deferred()
  host.native.createSession = async (cwd, id) => {
    planned.resolve(id!); await releaseOriginal.promise
    return create(cwd, id)
  }
  const batch = host.batchCreate('restore-unload', [{ itemId: 'a', name: 'Restore before shutdown', defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model' }])
  const id = await planned.promise
  const bot = host.listBots().find(value => value.name === 'Restore before shutdown')!
  const archiving = host.archive(bot.botId)
  releaseOriginal.resolve(); await batch; await archiving
  expect(mainBindingForBot(host.store, bot.botId)).toBeUndefined()
  await expect(host.restore(bot.botId, -1)).rejects.toThrow(/version/)

  const acquired = deferred(), releaseRestore = deferred()
  host.native.createSession = async (cwd, requested) => {
    const actual = await create(cwd, requested)
    acquired.resolve(); await releaseRestore.promise // Pause RETURN, after actual native creation.
    if (fails) throw new Error('synthetic restore acquisition failure')
    return actual
  }
  let bindingAtClose: ReturnType<typeof mainBindingForBot>
  let closed = false
  const close = host.store.close.bind(host.store)
  host.store.close = () => {
    bindingAtClose = mainBindingForBot(host.store, bot.botId)
    closed = true; close()
  }
  const restored = host.restore(bot.botId).then(value => ({ value }), error => ({ error }))
  await acquired.promise
  expect(ctx.agents.get(id as never)).toBeDefined()
  expect(await ctx.sessionPersistence.stat(id as never)).toBeDefined()
  const unloading = unloadHost()
  const disposing = host.dispose() // Same owner drain; starts the direct-entry shutdown fence now.
  const late = host.restore(lateBot.botId).then(() => null, error => error)
  let closedBeforeRelease: boolean
  try {
    await setImmediate()
    closedBeforeRelease = closed
  } finally { releaseRestore.resolve() }
  const result = await restored
  await Promise.all([unloading, disposing])
  expect(closedBeforeRelease, 'the owner must retain its DB until admitted restore settles').toBe(false)
  expect(await late).toMatchObject({ message: 'Exodus Host owner is closed' })
  if (fails) {
    expect(result).toMatchObject({ error: { message: 'synthetic restore acquisition failure' } })
    expect(bindingAtClose).toBeUndefined()
  } else {
    expect(result).toMatchObject({ value: { kind: 'restore', botId: bot.botId } })
    expect(bindingAtClose?.dshSessionId).toBe(id)
  }
  const { host: replacement } = await mountExodusHost(ctx, { databasePath: join(home, 'exodus.sqlite'), workspaceRoot: home })
  expect(mainBindingForBot(replacement.store, bot.botId)?.dshSessionId).toBe(id)
  expect(replacement.listBots().find(value => value.botId === lateBot.botId)?.lifecycleState).toBe('archived')
  expect(replacement.queue(mainBindingForBot(replacement.store, bot.botId)!.bindingId).remaining).toEqual([])
  expect(chain.adapter.requests).toHaveLength(0)
  await replacement.send({ requestId: 'after-restore-unload', botId: bot.botId, text: 'ordinary restored Main' })
  await ctx.agents.get(id as never)!.whenIdle()
  expect(chain.adapter.requests).toHaveLength(1)
}, 30_000)

it('Host unload drains creation admitted before shutdown and retains its managed identity on reload', async () => {
  const { host, ctx, home, unloadHost } = await fixture()
  const entered = deferred<void>()
  const release = deferred<void>()
  const create = host.native.createSession.bind(host.native)
  host.native.createSession = async (cwd, id) => { entered.resolve(); await release.promise; return create(cwd, id) }
  const pending = host.createBot({ requestId: 'shutdown-creation', name: 'Admitted before unload' })
  await entered.promise
  let unloaded = false
  const unloading = unloadHost().then(() => { unloaded = true })
  await Promise.resolve()
  expect(unloaded).toBe(false)
  release.resolve()
  const bot = await pending
  await unloading
  await expect(host.createBot({ name: 'Too late' })).rejects.toThrow(/closed/)
  const { host: replacement } = await mountExodusHost(ctx, { databasePath: join(home, 'exodus.sqlite'), workspaceRoot: home })
  await replacement.ready
  const binding = mainBindingForBot(replacement.store, bot.botId)!
  expect(binding).toBeDefined()
  await expect(ctx.sessionController.prompt({ sessionId: binding.dshSessionId as never, requestId: 'bypass' as never, mode: 'queue', content: [{ type: 'text', text: 'untrusted' }] }, AbortSignal.timeout(10_000))).rejects.toMatchObject({ code: 'session/agent-busy' })
}, 30_000)
