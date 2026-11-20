import { expect, it } from 'vitest'
import { hostPort } from '@exodus/protocol'
import { nativeFixture } from './native-fixture.ts'
const fixture = nativeFixture()

it('reports the current Turn through the queue RPC for Steer and Stop after the first Turn', async () => {
  const { ctx, chain, bot, binding, agent } = await fixture()
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const port = hostPort('live', (method, request) => ctx.typertGateway.invoke({
    peer, namespace: 'exodus', method, args: { request },
  }))
  const target = { bindingId: binding.bindingId }
  const entered = latch(), release = latch()
  try {
    await expect(port.request('queue', target)).resolves.toMatchObject({ agentStatus: 'idle', activeTurn: null })
    await port.request('send', { requestId: 'first-turn', botId: bot.botId, text: 'complete first Turn' })
    await agent.whenIdle()
    chain.adapter.responder = async function* (options) {
      entered.resolve()
      await Promise.race([release.promise, new Promise<void>(resolve => options.signal!.addEventListener('abort', () => resolve(), { once: true }))])
      options.signal!.throwIfAborted()
      yield { type: 'finish', reason: { kind: 'stop' } }
    }

    await port.request('send', { requestId: 'second-turn', botId: bot.botId, text: 'hold second Turn' })
    await entered.promise
    const snapshot = await port.request('queue', target)
    expect(snapshot).toMatchObject({ agentStatus: 'running', activeTurn: 2 })
    await expect(port.request('stop', { ...target, turn: 1 })).rejects.toThrow(/no longer current/)
    const steer = await port.request('send', {
      ...target, requestId: 'steer-second', botId: bot.botId, text: 'steer second Turn',
      mode: 'steer', targetTurn: snapshot.activeTurn!,
    })
    expect(steer).toMatchObject({ deliveryState: 'native_accepted', snapshot: { steerTargetTurn: 2 } })
    await expect(port.request('stop', { ...target, turn: snapshot.activeTurn! })).resolves.toMatchObject({
      result: 'cancellation_requested', stoppedTurn: null,
    })
    await agent.whenIdle()
    await expect(port.request('queue', target)).resolves.toMatchObject({ agentStatus: 'idle', activeTurn: null })
  } finally {
    release.resolve()
    await peer.dispose()
  }
}, 30_000)

it('does not acknowledge a queue splice whose persistence barrier fails, and preserves native mutation evidence', async () => {
  const { host, ctx, chain, bot, binding, agent } = await fixture()
  const entered = latch(), release = latch()
  chain.adapter.responder = async function* () {
    entered.resolve(); await release.promise
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'finished' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  await host.send({ requestId: 'uncertain-queue', botId: bot.botId, text: 'hold active Turn' }); await entered.promise
  await host.send({ requestId: 'pending-uncertain-queue', botId: bot.botId, text: 'original pending text' })
  await ctx.sessionPersistence.flush()
  const item = host.queue(binding.bindingId).remaining[0]!
  const flush = ctx.sessionPersistence.flush.bind(ctx.sessionPersistence)
  ctx.sessionPersistence.flush = async () => { throw new Error('synthetic flush unavailable') }
  try {
    await expect(host.editQueued({ bindingId: binding.bindingId, itemId: item.itemId, expectedVersion: item.version, text: 'uncertain native edit' })).rejects.toThrow(/durability is unknown/)
    const edited = host.queue(binding.bindingId).remaining[0]!
    expect(edited.text).toBe('uncertain native edit')
    expect(edited.version).toBeGreaterThan(item.version)
    await expect(host.editQueued({ bindingId: binding.bindingId, itemId: item.itemId, expectedVersion: item.version, text: 'stale retry' })).rejects.toThrow(/version/)
    await expect(host.removeQueued({ bindingId: binding.bindingId, itemId: item.itemId, expectedVersion: edited.version })).rejects.toThrow(/durability is unknown/)
    expect(host.queue(binding.bindingId).remaining).toHaveLength(0)
  } finally {
    ctx.sessionPersistence.flush = flush
    release.resolve(); await agent.whenIdle()
  }
}, 30_000)

function latch() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
it('refuses an edit that crosses an actual native claim after the Host precheck without changing the claimed message', async () => {
  const { host, ctx, chain, bot, binding, agent } = await fixture()
  const first = latch(), finishFirst = latch(), second = latch(), finishSecond = latch()
  chain.adapter.responder = async function* (options, index) {
    const entered = index === 0 ? first : second
    const finish = index === 0 ? finishFirst : finishSecond
    entered.resolve()
    await Promise.race([finish.promise, new Promise<void>(resolve => options.signal!.addEventListener('abort', () => resolve(), { once: true }))])
    options.signal!.throwIfAborted()
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  await host.send({ requestId: 'running', botId: bot.botId, text: 'running' }); await first.promise
  await host.send({ requestId: 'claim-race', botId: bot.botId, text: 'original immutable claimed text' })
  const item = host.queue(binding.bindingId).remaining[0]!
  const mutationEntered = latch(), allowMutation = latch()
  const nativeMutation = ctx.sessionController.updateQueue.bind(ctx.sessionController)
  ctx.sessionController.updateQueue = async request => {
    mutationEntered.resolve(); await allowMutation.promise
    return nativeMutation(request)
  }
  try {
    const edit = host.editQueued({ bindingId: binding.bindingId, itemId: item.itemId, expectedVersion: item.version, text: 'must never replace claimed input' })
    const refused = expect(edit).rejects.toThrow(/no longer pending|already started/)
    await mutationEntered.promise
    finishFirst.resolve(); await second.promise
    allowMutation.resolve(); await refused
    finishSecond.resolve(); await agent.whenIdle()
    const user = agent.session.snapshotEvents().find(event => event.type === 'user/message' && 'rpcId' in event.data.source && event.data.source.rpcId === 'claim-race')
    expect(user).toMatchObject({ data: { content: [{ type: 'text', text: 'original immutable claimed text' }] } })
    expect(chain.adapter.requests).toHaveLength(2)
  } finally {
    allowMutation.resolve(); finishFirst.resolve(); finishSecond.resolve()
    ctx.sessionController.updateQueue = nativeMutation
  }
}, 30_000)
