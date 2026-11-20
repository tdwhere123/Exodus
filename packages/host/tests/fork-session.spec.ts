import { expect, it } from 'vitest'
import { FAKE_MODEL, FAKE_MODEL_ALT, FAKE_PROVIDER, FAKE_REPLY } from '@exodus/native-chain'
import { hostPort } from '@exodus/protocol'
import { deferred, nativeFixture } from './native-fixture.ts'

const fixture = nativeFixture()

it('inherits Fork creation and queued execution choices while preserving Bot defaults', async () => {
  const { ctx, chain, bot, binding, agent } = await fixture()
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const port = hostPort('live', (method, request) => ctx.typertGateway.invoke({
    peer, namespace: 'exodus', method, args: { request },
  }))
  const entered = deferred(), release = deferred()
  try {
    const defaults = await port.request('listBots', {})
    await port.request('send', { requestId: 'closed-source', botId: bot.botId, text: 'close a source turn' })
    await agent.whenIdle()
    const cut = agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')!
    const work = await port.request('createWorkItem', {
      requestId: 'fork-work', ownerBotId: bot.botId, originBindingId: binding.bindingId,
      title: 'Fork', goal: 'Continue separately', acceptanceCriteria: 'Reply from the Fork',
    })
    const creation = { providerId: FAKE_PROVIDER, modelId: FAKE_MODEL_ALT, effort: 'high' }
    const fork = await port.request('forkSession', {
      requestId: 'create-fork', workItemId: work.workItemId, sourceBindingId: binding.bindingId,
      cutSeq: Number(cut.seq), taskBrief: 'Start branch', ...creation,
    })
    const forkAgent = ctx.agents.get(fork.binding.dshSessionId as never)!
    await forkAgent.whenIdle()
    const target = { botId: bot.botId, bindingId: fork.binding.bindingId }
    const executionOverride = { providerId: FAKE_PROVIDER, modelId: FAKE_MODEL, effort: 'high' }

    await expect(port.request('send', {
      requestId: 'main-override', botId: bot.botId, text: 'try overriding Main', executionOverride,
    })).rejects.toThrow(/only permitted on bot_fork/)
    const overrideSend = { ...target, requestId: 'fork-override', text: 'change model in Fork' }
    for (const [bad, error] of [
      [{ ...executionOverride, providerId: 'absent-provider' }, /not in the native catalog/],
      [{ ...executionOverride, modelId: 'absent-model' }, /not in the native catalog/],
      [{ ...executionOverride, effort: 'unsupported-effort' }, /effort is unsupported/],
    ] as const) {
      await expect(port.request('send', { ...overrideSend, executionOverride: bad })).rejects.toThrow(error)
    }

    chain.adapter.responder = async function* (options, index) {
      if (index === 2) { entered.resolve(); await release.promise }
      options.signal?.throwIfAborted()
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: FAKE_REPLY } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
    await expect(port.request('send', {
      ...target, requestId: 'inherit-creation', text: 'keep creation model',
    })).resolves.toMatchObject({ deliveryState: 'native_accepted', snapshot: creation })
    await entered.promise

    const activeTurn = (await port.request('queue', { bindingId: target.bindingId })).activeTurn!
    await expect(port.request('send', {
      ...overrideSend, requestId: 'steer-override', mode: 'steer', targetTurn: activeTurn, executionOverride,
    })).rejects.toThrow(/cannot change the active Turn execution config/)
    const overridden = await port.request('send', { ...overrideSend, executionOverride })
    expect(overridden).toMatchObject({ deliveryState: 'native_accepted', snapshot: executionOverride })
    await expect(port.request('send', { ...overrideSend, executionOverride })).resolves.toEqual(overridden)
    await expect(port.request('send', {
      ...overrideSend, executionOverride: { ...executionOverride, effort: 'low' },
    })).rejects.toThrow(/different payload/)
    await expect(port.request('send', {
      ...target, requestId: 'inherit-queued-override', text: 'keep the newly chosen model',
    })).resolves.toMatchObject({ deliveryState: 'native_accepted', snapshot: executionOverride })
    expect((await port.request('queue', { bindingId: target.bindingId })).remaining.map(item => item.text)).toEqual([
      overrideSend.text, 'keep the newly chosen model',
    ])
    release.resolve()
    await forkAgent.whenIdle()
    expect(chain.adapter.requests.map(request => [request.provider, request.model, request.reasoningEffort])).toEqual([
      [FAKE_PROVIDER, FAKE_MODEL, 'low'],
      [FAKE_PROVIDER, FAKE_MODEL_ALT, 'high'],
      [FAKE_PROVIDER, FAKE_MODEL_ALT, 'high'],
      [FAKE_PROVIDER, FAKE_MODEL, 'high'],
      [FAKE_PROVIDER, FAKE_MODEL, 'high'],
    ])
    await expect(port.request('listBots', {})).resolves.toEqual(defaults)
  } finally {
    release.resolve()
    await peer.dispose()
  }
}, 30_000)
