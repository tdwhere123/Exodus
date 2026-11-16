import { expect, it } from 'vitest'
import { nativeFixture } from './native-fixture.ts'
const fixture = nativeFixture()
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
