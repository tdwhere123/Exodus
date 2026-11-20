import { join } from 'node:path'
import { expect, it } from 'vitest'
import { bindingId, hostPort } from '@exodus/protocol'
import { mountExodusHost } from '../src/plugin.ts'
import { nativeFixture } from './native-fixture.ts'

const fixture = nativeFixture()

it('projects canonical message/terminal versions, monotonic per-message reads and instance-aware resync, then searches authorized cold Mains without resuming them', async () => {
  const { host, ctx, agent, bot, binding, home, unloadHost } = await fixture()
  const early = ctx.on('session/event', (session, event) => {
    if (session === agent.session && event.type === 'assistant/message') host.markRead(binding.bindingId, { messageId: event.data.message.id, contentVersion: event.seq })
  })
  await host.send({ requestId: 'one', botId: bot.botId, text: 'first unique needle' }); await agent.whenIdle()
  early()
  expect(host.alerts('binding', binding.bindingId)).toEqual({ unreadMessageState: 1, workPendingReview: 0, actionRequiredCount: 0 })
  await host.send({ requestId: 'two', botId: bot.botId, text: 'second unique needle' }); await agent.whenIdle()
  const messages = host.store.db.prepare('SELECT message_id,content_version FROM message_versions WHERE binding_id=? ORDER BY content_version').all(binding.bindingId) as { message_id: string, content_version: number }[]
  expect(messages).toHaveLength(2)
  host.markRead(binding.bindingId, { messageId: messages[1]!.message_id, contentVersion: messages[1]!.content_version })
  expect(host.alerts('binding', binding.bindingId).unreadMessageState).toBe(1)
  host.markRead(binding.bindingId, { messageId: messages[1]!.message_id, contentVersion: 0 })
  expect(host.alerts('binding', binding.bindingId).unreadMessageState).toBe(1)
  expect(() => host.markRead(binding.bindingId, { messageId: messages[0]!.message_id, contentVersion: Number.MAX_SAFE_INTEGER })).toThrow(/native message evidence/)
  const page = host.events({ kind: 'seq', seq: 0 })
  if (page.kind !== 'seq') throw new Error('missing initial event page')
  expect(page.events.filter(event => event.type === 'native/message')).toHaveLength(4)
  expect(host.events({ kind: 'seq', seq: page.nextSeq + 1, instanceId: page.instanceId }).kind).toBe('resync')
  const privatePeer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const live = hostPort('live', (method, request) => ctx.typertGateway.invoke({ peer: privatePeer, namespace: 'exodus', method, args: { request } }))
  const mock = hostPort('mock_unwired', async method => method === 'alerts' ? { unreadMessageState: 1, workPendingReview: 0, actionRequiredCount: 0 } : null)
  expect(await live.request('alerts', { bindingId: bindingId(binding.bindingId) })).toEqual(await mock.request('alerts', { bindingId: bindingId(binding.bindingId) }))
  expect(mock.dataSource).toBe('mock_unwired')
  await privatePeer.dispose()
  await ctx.sessionController.disposeSession(agent.id)
  expect(ctx.agents.get(agent.id)).toBeUndefined()
  const hits = await host.searchMain('unique needle', [bot.botId])
  expect(hits).toHaveLength(2)
  expect(hits.every(hit => hit.dshSessionId === binding.dshSessionId && !!hit.messageId)).toBe(true)
  expect(await host.searchMain('unique needle', [])).toEqual([])
  expect(ctx.agents.get(agent.id)).toBeUndefined()
  await unloadHost()
  const { host: replacement } = await mountExodusHost(ctx, { databasePath: join(home, 'exodus.sqlite'), workspaceRoot: home })
  expect(replacement.events({ kind: 'seq', seq: page.nextSeq, instanceId: page.instanceId }).kind).toBe('resync')
  expect(replacement.alerts('binding', binding.bindingId).unreadMessageState).toBe(1)
  expect(await replacement.searchMain('unique needle', [bot.botId])).toHaveLength(2)
  expect(ctx.agents.get(agent.id)).toBeUndefined()
}, 30_000)

it('uses native bounded persisted retries without multiplying Host dispatch and keeps failed execution/action state separate from model readiness', async () => {
  const { host, chain, agent, bot, binding } = await fixture()
  chain.adapter.responder = async function* () {
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'temporary failure' } } }
  }
  await host.send({ requestId: 'bounded', botId: bot.botId, text: 'bounded retries' })
  await agent.whenIdle()
  expect(chain.adapter.requests).toHaveLength(4)
  const events = agent.session.snapshotEvents()
  expect(events.filter(event => String(event.type) === 'llm/retry')).toHaveLength(3)
  expect(events.filter(event => event.type === 'turn/start')).toHaveLength(1)
  expect(host.store.db.prepare('SELECT retry_count FROM outbox WHERE request_id=?').get('bounded')).toMatchObject({ retry_count: 1 })
  expect(host.alerts('binding', binding.bindingId)).toEqual({ unreadMessageState: 0, workPendingReview: 0, actionRequiredCount: 1 })
  expect(host.listBots().find(item => item.botId === bot.botId)?.readinessState).toBe('ready')
}, 30_000)
