import { expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { lookupRpc, nativeEvents } from '../src/native-events.ts'
import { deferred, nativeFixture } from './native-fixture.ts'

const fixture = nativeFixture()

it('a delayed flush certifies only its captured prefix and distinguishes a matching tail from unrelated activity', async () => {
  const { ctx } = await fixture()
  const { sessionId } = await ctx.sessionController.create({})
  const agent = ctx.agents.get(sessionId)!
  const flush = ctx.sessionPersistence.flush.bind(ctx.sessionPersistence)
  const entered = deferred<void>()
  const release = deferred<void>()
  ctx.sessionPersistence.flush = async () => { await flush(); entered.resolve(); await release.promise }
  const lookup = lookupRpc(ctx, sessionId, 'concurrent-tail')
  const absent = lookupRpc(ctx, sessionId, 'not-submitted')
  const view = nativeEvents(ctx, sessionId)
  await entered.promise
  agent.inject(createUserMessage({ content: [{ type: 'text', text: 'unclaimed tail' }], source: { kind: 'user', rpcId: 'concurrent-tail' as never } }))
  release.resolve()
  expect(await lookup).toEqual({ kind: 'unknown' })
  expect(await absent).toMatchObject({ kind: 'absent' })
  expect((await view).some(event => event.type === 'agent/inbox/spliced' && event.data.inserted.length > 0)).toBe(false)
  ctx.sessionPersistence.flush = flush
  expect(await lookupRpc(ctx, sessionId, 'concurrent-tail')).toMatchObject({ kind: 'accepted' })
})
