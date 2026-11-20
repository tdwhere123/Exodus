import { expect, it } from 'vitest'
import { hostPort } from '@exodus/protocol'
import { deferred, nativeFixture } from './native-fixture.ts'

const fixture = nativeFixture()

it('reads the latest provider usage over the owner Gateway and keeps missing usage distinct from no request', async () => {
  const { ctx, bot, binding, agent, chain } = await fixture()
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const port = hostPort('live', (method, request) => ctx.typertGateway.invoke({
    peer, namespace: 'exodus', method, args: { request },
  }))
  const target = { bindingId: binding.bindingId }
  try {
    await expect(port.request('bindingContextUsage', target)).resolves.toEqual({
      bindingId: binding.bindingId, botId: bot.botId, sessionKind: 'main', contextWindow: null,
      lastActual: { kind: 'unknown', reason: 'no_requests_yet' },
      nextEstimate: { kind: 'unknown', reason: 'estimate_not_exposed' },
    })
    expect(chain.adapter.requests).toHaveLength(0)

    await port.request('send', { ...target, botId: bot.botId, requestId: 'send-with-usage', text: 'measure my request' })
    await agent.whenIdle()
    await expect(port.request('bindingContextUsage', target)).resolves.toMatchObject({
      contextWindow: 1024,
      lastActual: { kind: 'known', inputTokens: 1, pressureTokens: 1, cacheReadTokens: null, cacheWriteTokens: null },
      nextEstimate: { kind: 'unknown', reason: 'estimate_not_exposed' },
    })

    chain.adapter.responder = async function* () {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'reply without usage' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
    await port.request('send', { ...target, botId: bot.botId, requestId: 'send-without-usage', text: 'measure this one' })
    await agent.whenIdle()
    await expect(port.request('bindingContextUsage', target)).resolves.toMatchObject({
      contextWindow: 1024, lastActual: { kind: 'unknown', reason: 'usage_unavailable' },
    })
    expect(chain.adapter.requests).toHaveLength(2)
    await expect(port.request('bindingContextUsage', { bindingId: 'missing' })).rejects.toThrow(/not found/)
  } finally {
    await peer.dispose()
  }
})

it('refuses Room member bindings at the binding context usage entry', async () => {
  const { host, bot, ctx } = await fixture()
  const { room } = host.createRoom({ requestId: 'create-room', name: 'Study', initialBotIds: [], coordinatorBotId: bot.botId })
  const result = await host.sendRoomMessage({ requestId: 'room-turn', roomId: room.roomId, text: 'create a Room session' })
  if (result.kind !== 'accepted') throw new Error('expected Room send to be accepted')
  const delivery = result.deliveries[0]!
  await ctx.agents.get(delivery.dshSessionId as never)!.whenIdle()
  await expect(host.bindingContextUsage(delivery.bindingId)).rejects.toThrow('requires a Main or Fork binding')
  await expect(host.roomContextUsage({ roomId: room.roomId })).resolves.toMatchObject({
    recipients: [{ bindingId: delivery.bindingId, usage: { kind: 'known' } }],
  })
})

it('reads the Fork request usage with the inherited native context window', async () => {
  const { host, bot, ctx, chain, binding, agent } = await fixture()
  await host.send({ botId: bot.botId, requestId: 'main-before-fork', text: 'record the Main request' })
  await agent.whenIdle()
  const cut = agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')!
  const work = host.createWorkItem({ requestId: 'fork-work', ownerBotId: bot.botId, originBindingId: binding.bindingId,
    title: 'Measure the Fork', goal: 'Reply in the Fork', acceptanceCriteria: 'Usage is recorded' })
  const entering = deferred(), release = deferred()
  chain.adapter.responder = async function* () {
    entering.resolve()
    await release.promise
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'fork reply' } }
    yield { type: 'usage', usage: { inputTokens: 31, outputTokens: 9 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  try {
    const fork = await host.forkSession({ requestId: 'open-measured-fork', workItemId: work.workItemId,
      sourceBindingId: binding.bindingId, cutSeq: Number(cut.seq), taskBrief: 'Record a separate request' })
    await entering.promise
    await expect(host.bindingContextUsage(fork.binding.bindingId)).resolves.toMatchObject({
      sessionKind: 'fork', lastActual: { kind: 'unknown', reason: 'usage_unavailable' },
    })
    release.resolve()
    await ctx.agents.get(fork.binding.dshSessionId as never)!.whenIdle()
    await expect(host.bindingContextUsage(fork.binding.bindingId)).resolves.toMatchObject({
      sessionKind: 'fork', contextWindow: 1024, lastActual: { kind: 'known', inputTokens: 31, outputTokens: 9 },
    })
    await expect(host.bindingContextUsage(binding.bindingId)).resolves.toMatchObject({
      sessionKind: 'main', lastActual: { kind: 'known', inputTokens: 1 },
    })
  } finally {
    release.resolve()
  }
})
