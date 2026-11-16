import { afterEach, describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { bootNativeChain, guestPrincipal, invokeSession, type NativeChain } from '../src/boot.ts'
import { FAKE_MODEL, FAKE_PROVIDER, FAKE_REPLY } from '../src/fake-llm.ts'

const chains: NativeChain[] = []

afterEach(async () => {
  await Promise.all(chains.splice(0).map(chain => chain.dispose()))
})

async function waitFor(label: string, probe: () => boolean, timeoutMs = 15_000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (probe()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function completePrompt(chain: NativeChain, sessionId: SessionId, requestId: string) {
  const session = chain.host.ctx.sessions.get(sessionId)
  if (session === undefined) throw new Error('Session Controller did not create a native Session')
  const completed = session.snapshotEvents().filter(event => event.type === 'turn/end').length
  const receipt = await invokeSession(chain, 'prompt', {
    request: { requestId, sessionId, mode: 'queue', content: [{ type: 'text', text: 'hello native chain' }] },
  })
  expect(receipt).toMatchObject({ accepted: true })
  await waitFor('terminal native Turn event', () => (
    session.snapshotEvents().filter(event => event.type === 'turn/end').length === completed + 1
  ))
  return session.snapshotEvents()
}

describe('native host Session Controller and Gateway', () => {
  it('persists the completed fake-provider response with native request and model provenance', async () => {
    const chain = await bootNativeChain()
    chains.push(chain)
    const created = await invokeSession(chain, 'create', {
      request: { cwd: process.env.TMPDIR ?? '/tmp' },
    }) as { sessionId: SessionId }
    const events = await completePrompt(chain, created.sessionId, 'req-1')
    expect(chain.adapter.requests).toHaveLength(1)
    expect(events.find(event => event.type === 'assistant/message')).toMatchObject({
      data: { message: {
        content: [{ type: 'text', text: FAKE_REPLY }],
        source: { provider: FAKE_PROVIDER, model: FAKE_MODEL },
      } },
    })
    expect(events.find(event => event.type === 'user/message')).toMatchObject({
      data: { source: { kind: 'user', rpcId: 'req-1' } },
    })
    expect(events.find(event => event.type === 'turn/end')).toMatchObject({
      data: { reason: { kind: 'completed' } },
    })
    expect(chain.host.host.events).toEqual(events)
    await chain.host.ctx.sessionPersistence.flush()
    await using stored = await chain.host.ctx.sessionPersistence.open(created.sessionId, 'read')
    expect((await stored.read()).events).toEqual(events)
  }, 30_000)

  it('denies a non-owner Session create without creating a Session or calling the provider', async () => {
    const chain = await bootNativeChain()
    chains.push(chain)
    const before = await chain.host.ctx.sessionPersistence.list()
    await expect(invokeSession(chain, 'create', {
      request: { cwd: process.env.TMPDIR ?? '/tmp' },
    }, guestPrincipal())).rejects.toMatchObject({ code: 'remote-access/denied' })
    expect(chain.adapter.requests).toHaveLength(0)
    expect(await chain.host.ctx.sessionPersistence.list()).toEqual(before)
  })

  it('stops the disposed plugin listener and delivers each new native event once after remount', async () => {
    const chain = await bootNativeChain()
    chains.push(chain)
    const created = await invokeSession(chain, 'create', {
      request: { cwd: process.env.TMPDIR ?? '/tmp' },
    }) as { sessionId: SessionId }
    const initial = await completePrompt(chain, created.sessionId, 'before-unload')
    const old = chain.host.host
    expect(old.events).toEqual(initial)
    expect(old.events.length).toBeGreaterThan(0)
    await old.fiber.dispose()
    const whileUnloaded = await completePrompt(chain, created.sessionId, 'while-unloaded')
    expect(whileUnloaded.length).toBeGreaterThan(initial.length)
    expect(old.events).toEqual(initial)
    const remounted = await chain.remountHostPlugin()
    const afterReload = await completePrompt(chain, created.sessionId, 'after-reload')
    expect(old.events).toEqual(initial)
    expect(remounted.events).toEqual(afterReload.slice(whileUnloaded.length))
    expect(remounted.events.filter(event => event.type === 'assistant/message')).toHaveLength(1)
  }, 30_000)
})
