import { join } from 'node:path'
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
    const restarted = await bootExodusHost(home)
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
