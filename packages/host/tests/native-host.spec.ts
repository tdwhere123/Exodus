import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'
import { mainBindingForBot } from '../src/bindings.ts'

const chains: { chain: ExodusHostChain, home: string }[] = []

afterEach(async () => {
  await Promise.all(chains.splice(0).map(async entry => {
    try {
      await entry.chain.dispose()
    } finally {
      rmSync(entry.home, { recursive: true, force: true })
    }
  }))
})

describe('real Cordis host boundary', () => {
  it('creates a ready bot, sends through native Session Controller, and denies Gateway bypass', async () => {
    const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'exodus-host-'))
    const chain = await bootExodusHost(home, { testFakeProvider: true })
    chains.push({ chain, home })
    const bot = await chain.host.createBot({
      name: 'Live',
      defaultProviderId: FAKE_PROVIDER,
      defaultModelId: FAKE_MODEL,
      defaultEffort: 'low',
    })
    expect(bot.readinessState).toBe('ready')
    const binding = mainBindingForBot(chain.host.store, bot.botId)
    if (binding === undefined) throw new Error('missing Main binding')
    const sent = await chain.host.send({ requestId: 'live-1', botId: bot.botId, text: 'hello host' })
    expect(sent.deliveryState).toBe('native_accepted')
    const session = chain.chain.ctx.sessions.get(binding.dshSessionId as never)
    if (session === undefined) throw new Error('native session missing')
    await waitFor(() => session.snapshotEvents().some(event => event.type === 'turn/end'))
    expect(chain.chain.adapter.requests.length).toBeGreaterThan(0)
    const peer = chain.chain.ctx.connection.createPeer({ principal: { kind: 'owner' } })
    try {
      await expect(chain.chain.ctx.typertGateway.invoke({
        peer,
        namespace: 'session',
        method: 'prompt',
        args: {
          request: {
            requestId: 'bypass-1',
            sessionId: binding.dshSessionId,
            mode: 'queue',
            content: [{ type: 'text', text: 'bypass' }],
          },
        },
      })).rejects.toMatchObject({ code: 'session/agent-busy' })
      await expect(chain.chain.ctx.typertGateway.invoke({
        peer,
        namespace: 'exodus',
        method: 'send',
        args: {
          request: { requestId: 'rpc-1', botId: bot.botId, text: 'via exodus remote' },
        },
      })).resolves.toMatchObject({ deliveryState: 'native_accepted' })
    } finally {
      await peer.dispose()
    }
    expect(() => chain.host.searchMemory()).toThrow(/Alaya is not connected/)
  }, 30_000)

  it('batch-creates with partial retry, switches primary without merging, and runs two Mains independently', async () => {
    const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'exodus-host-'))
    const chain = await bootExodusHost(home, { testFakeProvider: true })
    chains.push({ chain, home })
    const items = [
      { itemId: 'a', name: 'A' },
      { itemId: 'b', name: 'B' },
      { itemId: 'c', name: 'C' },
    ]
    let failB = true
    const first = await chain.host.batchCreate('batch-live', items, {
      beforeItem: item => {
        if (failB && item.itemId === 'b') throw new Error('simulated_item_failure')
      },
    })
    expect(first.bots).toHaveLength(2)
    failB = false
    const retry = await chain.host.batchCreate('batch-live', items, { retry: true })
    expect(retry.bots).toHaveLength(3)
    expect(retry.failures).toEqual([])
    expect(chain.host.listBots()).toHaveLength(3)
    const [alpha, beta] = retry.bots
    if (alpha === undefined || beta === undefined) throw new Error('expected bots')
    await chain.host.updateDefaults(alpha.botId, {
      expectedVersion: alpha.version,
      defaultProviderId: FAKE_PROVIDER,
      defaultModelId: FAKE_MODEL,
      defaultEffort: 'low',
    })
    await chain.host.updateDefaults(beta.botId, {
      expectedVersion: beta.version,
      defaultProviderId: FAKE_PROVIDER,
      defaultModelId: FAKE_MODEL,
      defaultEffort: 'low',
    })
    const settingsBefore = chain.host.settings()
    chain.host.setPrimaryBot(beta.botId, null)
    expect(chain.host.settings().primaryBotId).toBe(beta.botId)
    expect(chain.host.settings().primaryBotId).not.toBe(settingsBefore.primaryBotId)
    const alphaBinding = mainBindingForBot(chain.host.store, alpha.botId)
    const betaBinding = mainBindingForBot(chain.host.store, beta.botId)
    if (alphaBinding === undefined || betaBinding === undefined) throw new Error('missing bindings')
    expect(alphaBinding.dshSessionId).not.toBe(betaBinding.dshSessionId)
    const sentA = await chain.host.send({ requestId: 'a-main', botId: alpha.botId, text: 'alpha hello' })
    const sentB = await chain.host.send({ requestId: 'b-main', botId: beta.botId, text: 'beta hello' })
    expect(sentA.dshSessionId).toBe(alphaBinding.dshSessionId)
    expect(sentB.dshSessionId).toBe(betaBinding.dshSessionId)
    const archived = await chain.host.archive(alpha.botId, beta.botId)
    expect(archived.items.every(item => item.state !== 'unwired')).toBe(true)
    expect(archived.items).toContainEqual(expect.objectContaining({ kind: 'alaya_grants', state: 'completed' }))
    await expect(chain.host.send({ requestId: 'after-archive', botId: alpha.botId, text: 'nope' }))
      .rejects.toThrow(/not active/)
    const peer = chain.chain.ctx.connection.createPeer({ principal: { kind: 'owner' } })
    try {
      await expect(chain.chain.ctx.typertGateway.invoke({
        peer,
        namespace: 'session',
        method: 'prompt',
        args: {
          request: {
            requestId: 'archived-bypass',
            sessionId: alphaBinding.dshSessionId,
            mode: 'queue',
            content: [{ type: 'text', text: 'bypass archived' }],
          },
        },
      })).rejects.toMatchObject({ code: 'session/agent-busy' })
    } finally {
      await peer.dispose()
    }
    await chain.host.restore(alpha.botId)
    const restored = await chain.host.send({ requestId: 'after-restore', botId: alpha.botId, text: 'restored' })
    expect(restored.deliveryState).toBe('native_accepted')
    expect(chain.host.searchRoom({ query: 'no-such-room-text' })).toEqual([])
  }, 30_000)
})

async function waitFor(probe: () => boolean, timeoutMs = 15_000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (probe()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('timed out waiting for native turn')
}
