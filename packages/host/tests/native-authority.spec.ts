import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { bootExodusHost } from '../src/boot.ts'
import { mainBindingForBot } from '../src/bindings.ts'
import { runTrustedNative } from '../src/native-runtime.ts'
import { mountExodusHost } from '../src/plugin.ts'
import { deferred, nativeFixture } from './native-fixture.ts'

const fixture = nativeFixture()

it('requires Host trust and a captured Turn to cancel managed Sessions through the native controller', async () => {
  const { host, bot, binding, ctx, agent, chain } = await fixture()
  const entered = deferred(), release = deferred()
  chain.adapter.responder = async function* () {
    entered.resolve()
    await release.promise
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  try {
    await host.send({ requestId: 'managed-cancel', botId: bot.botId, text: 'hold for Stop' })
    await entered.promise
    expect(() => ctx.sessionController.cancel({ sessionId: agent.id })).toThrow(expect.objectContaining({ code: 'session/agent-busy' }))
    expect(() => ctx.sessionController.cancel({ sessionId: agent.id, turn: 1 })).toThrow(expect.objectContaining({ code: 'session/agent-busy' }))
    await expect(runTrustedNative('uncaptured-stop', async () => ctx.sessionController.cancel({ sessionId: agent.id })))
      .rejects.toMatchObject({ code: 'session/agent-busy' })
    const ordinary = await ctx.sessionController.create({})
    expect(ctx.sessionController.cancel({ sessionId: ordinary.sessionId })).toEqual({ accepted: true })
    await expect(host.stop({ bindingId: binding.bindingId, turn: 1 })).resolves.toMatchObject({ result: 'cancellation_requested' })
  } finally { release.resolve(); await agent.whenIdle() }
  expect(agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)?.data.reason.kind).toBe('aborted')
}, 30_000)

it('rechecks live workspace policy after business acceptance but before native dispatch without rewriting the snapshot', async () => {
  const { host, home, bot, chain } = await fixture()
  const file = join(home, 'revoked.txt'), narrower = join(home, 'narrower')
  mkdirSync(narrower); writeFileSync(file, 'must not reach provider')
  const entered = deferred(), release = deferred()
  const lookup = host.native.lookupRequest.bind(host.native)
  host.native.lookupRequest = async (...args) => { entered.resolve(); await release.promise; return lookup(...args) }
  const sending = host.send({ requestId: 'accepted-old-root', botId: bot.botId, text: 'read source', fileRefs: [{ path: file }] })
  await entered.promise
  Object.assign(host.config, { workspaceRoot: narrower })
  release.resolve()
  const result = await sending
  expect(result.snapshot.workspaceRoot).toBe(home)
  expect(result.snapshot.fileRefs[0]?.path).toBe(file)
  expect(result.deliveryState).toBe('rejected')
  expect(chain.adapter.requests).toHaveLength(0)
}, 30_000)

it('refuses resource access when an already-native-accepted FIFO item reaches claim after root revocation', async () => {
  const { host, home, bot, agent, chain } = await fixture()
  const file = join(home, 'queued-resource.txt'), narrower = join(home, 'allowed-now')
  mkdirSync(narrower); writeFileSync(file, 'never read this revoked resource')
  const entered = deferred(), release = deferred()
  chain.adapter.responder = async function* () {
    entered.resolve(); await release.promise
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'first Turn completed' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  try {
    await host.send({ requestId: 'first-policy-turn', botId: bot.botId, text: 'hold first' }); await entered.promise
    const queued = await host.send({ requestId: 'queued-old-root', botId: bot.botId, text: 'use queued source', fileRefs: [{ path: file }] })
    expect(queued.deliveryState).toBe('native_accepted')
    Object.assign(host.config, { workspaceRoot: narrower })
    release.resolve(); await agent.whenIdle()
    expect(chain.adapter.requests).toHaveLength(1)
    expect(agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)?.data.reason.kind).toBe('error')
  } finally { release.resolve() }
}, 30_000)

for (const policy of ['narrower', 'different', 'undefined']) {
  it(`blocks old resource history after owner restart with ${policy} workspace authority, then recovers with explicit restored authority`, async () => {
    const { host, home, bot, agent, chain, ctx, unloadHost } = await fixture()
    const file = join(home, 'old-source.txt')
    writeFileSync(file, 'historical resource must not replay under revoked policy')
    await host.send({ requestId: 'resource-history', botId: bot.botId, text: 'use source', fileRefs: [{ path: file }] }); await agent.whenIdle()
    expect(chain.adapter.requests).toHaveLength(1)
    await unloadHost()
    const root = policy === 'undefined' ? undefined : join(home, policy)
    if (root !== undefined) mkdirSync(root)
    const { host: restricted, dispose } = await mountExodusHost(ctx, { databasePath: join(home, 'exodus.sqlite'), ...(root === undefined ? {} : { workspaceRoot: root }) })
    await restricted.send({ requestId: 'no-replay', botId: bot.botId, text: 'ordinary continuation' }); await agent.whenIdle()
    expect(chain.adapter.requests).toHaveLength(1)
    await dispose()
    const { host: restored } = await mountExodusHost(ctx, { databasePath: join(home, 'exodus.sqlite'), workspaceRoot: home })
    await restored.send({ requestId: 'policy-restored', botId: bot.botId, text: 'continue after authorized restore' }); await agent.whenIdle()
    expect(chain.adapter.requests).toHaveLength(2)
  }, 30_000)
}

it('rejects Steer while captured aborted Turn cleanup is blocked, without poisoning ordinary FIFO', async () => {
  const { host, bot, binding, ctx, agent, chain } = await fixture()
  const entered = deferred(), aborted = deferred(), release = deferred()
  ctx.tools.register(defineTool({
    name: 'cleanup_pause', description: 'Hold cancellation cleanup.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(_args, exec) {
      entered.resolve()
      try {
        await new Promise<void>(resolve => exec.signal.addEventListener('abort', () => resolve(), { once: true }))
        exec.signal.throwIfAborted()
        return 'unreachable'
      } finally { aborted.resolve(); await release.promise }
    },
  }))
  chain.adapter.responder = async function* (_options, index) {
    if (index === 0) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandString<ToolCallId>('cleanup'), name: 'cleanup_pause', arguments: '{}' } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }; return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'FIFO completed' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  try {
    await host.send({ requestId: 'cleanup-active', botId: bot.botId, text: 'run cleanup' }); await entered.promise
    await host.send({ requestId: 'safe-fifo', botId: bot.botId, text: 'preserved FIFO' })
    await host.stop({ bindingId: binding.bindingId, turn: 1 }); await aborted.promise
    const result = await host.send({ requestId: 'aborted-steer', botId: bot.botId, text: 'never a successor input', mode: 'steer', targetTurn: 1 })
    expect(result.deliveryState).toBe('rejected')
    expect(host.queue(binding.bindingId).remaining.map(item => item.text)).toEqual(['preserved FIFO'])
    release.resolve(); await agent.whenIdle()
    expect(chain.adapter.requests).toHaveLength(2)
    expect(agent.inbox.nextTurn).toHaveLength(0)
  } finally { release.resolve() }
}, 30_000)

it('refuses native create of a purged managed ID while live, unloaded and reloaded, including cold restart', async () => {
  const { host, bot, ctx, home, binding, unloadHost, dispose } = await fixture()
  await host.permanentlyDelete(bot.botId)
  const create = async () => {
    const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    try {
      return await ctx.typertGateway.invoke({ peer, namespace: 'session', method: 'create', args: { request: { sessionId: binding.dshSessionId } } })
    } finally { await peer.dispose() }
  }
  await expect(create()).rejects.toMatchObject({ code: 'session/agent-busy' })
  await unloadHost()
  await expect(create()).rejects.toMatchObject({ code: 'session/agent-busy' })
  await mountExodusHost(ctx, { databasePath: join(home, 'exodus.sqlite'), workspaceRoot: home })
  await expect(create()).rejects.toMatchObject({ code: 'session/agent-busy' })
  expect(await ctx.sessionPersistence.stat(binding.dshSessionId as never)).toBeUndefined()
  expect(ctx.agents.get(binding.dshSessionId as never)).toBeUndefined()
  await dispose()
  const cold = await bootExodusHost(home, { testFakeProvider: true })
  try {
    await expect(cold.chain.ctx.sessionController.create({ sessionId: binding.dshSessionId as never })).rejects.toMatchObject({ code: 'session/agent-busy' })
    expect(await cold.chain.ctx.sessionPersistence.stat(binding.dshSessionId as never)).toBeUndefined()
  } finally { await cold.dispose() }
}, 30_000)

it.each([false, true])('restores the planned original Main identity when archive races batch acquisition (interrupted restore: %s)', async interrupted => {
  const { host, ctx, chain, home, unloadHost } = await fixture()
  const entered = deferred<string>(), release = deferred()
  const create = host.native.createSession.bind(host.native)
  host.native.createSession = async (cwd, id) => { entered.resolve(id!); await release.promise; return create(cwd, id) }
  const batch = host.batchCreate('archived-main', [{ itemId: 'a', name: 'Archive acquisition', defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model' }])
  const id = await entered.promise
  const bot = host.listBots().find(item => item.name === 'Archive acquisition')!
  const archiving = host.archive(bot.botId)
  release.resolve(); await batch; await archiving
  let recovered = host
  if (interrupted) {
    host.native.createSession = async () => { throw new Error('restore interrupted before Main reconciliation') }
    await expect(host.restore(bot.botId)).rejects.toThrow(/restore interrupted/)
    await unloadHost()
    recovered = (await mountExodusHost(ctx, { databasePath: join(home, 'exodus.sqlite'), workspaceRoot: home })).host
  } else {
    host.native.createSession = create
    await host.restore(bot.botId)
  }
  expect(mainBindingForBot(recovered.store, bot.botId)?.dshSessionId).toBe(id)
  await recovered.send({ requestId: 'restored-main-send', botId: bot.botId, text: 'ordinary restored Main' })
  await ctx.agents.get(id as never)!.whenIdle()
  expect(chain.adapter.requests).toHaveLength(1)
  await recovered.permanentlyDelete(bot.botId)
  await expect(recovered.restore(bot.botId)).rejects.toThrow(/irreversible/)
}, 30_000)
