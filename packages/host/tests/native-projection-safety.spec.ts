import { join } from 'node:path'
import { expect, it } from 'vitest'
import { hostPort, parseHostResult } from '@exodus/protocol'
import { mountExodusHost } from '../src/plugin.ts'
import { deferred, nativeFixture } from './native-fixture.ts'

const fixture = nativeFixture()

it.each(['archived', 'deleted'] as const)('rechecks search publication when its Bot becomes %s during a native read', async lifecycle => {
  const { host, agent, bot } = await fixture()
  await host.send({ requestId: 'private-search-message', botId: bot.botId, text: 'private search needle' })
  await agent.whenIdle()
  const read = deferred()
  const publish = deferred()
  const originalSearch = host.native.search.bind(host.native)
  host.native.search = async (...args) => {
    const hits = await originalSearch(...args)
    read.resolve()
    await publish.promise
    return hits
  }
  const search = host.searchMain('private search needle', [bot.botId])
  await read.promise
  try {
    if (lifecycle === 'deleted') await host.permanentlyDelete(bot.botId)
    else await host.archive(bot.botId)
  } finally {
    publish.resolve()
  }
  const hits = await search
  if (lifecycle === 'deleted') {
    expect(hits).toEqual([])
    const page = host.events({ kind: 'resync' })
    if (page.kind !== 'resync') throw new Error('expected resync')
    expect(page.snapshot.messages).toEqual([])
  } else {
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ botId: bot.botId, excerpt: 'private search needle' })
  }
}, 30_000)

it('never emits a regressed read version after an older client acknowledgement', async () => {
  const { host, agent, bot, binding } = await fixture()
  await host.send({ requestId: 'read-monotonic', botId: bot.botId, text: 'read once' })
  await agent.whenIdle()
  const row = host.store.db.prepare('SELECT message_id, content_version FROM message_versions WHERE binding_id=?')
    .get(binding.bindingId) as { message_id: string, content_version: number }
  host.markRead(binding.bindingId, { messageId: row.message_id, contentVersion: row.content_version })
  host.markRead(binding.bindingId, { messageId: row.message_id, contentVersion: 0 })
  const page = host.events({ kind: 'seq', seq: 0 })
  if (page.kind !== 'seq') throw new Error('expected event page')
  expect(page.events.filter(event => event.type === 'message/read').map(event => event.payload.contentVersion)).toEqual([row.content_version])
  expect(host.alerts('binding', binding.bindingId).unreadMessageState).toBe(0)
}, 30_000)

it('resync preserves which native message version was read, not merely the unread count', async () => {
  const { host, ctx, agent, bot, binding, home, unloadHost } = await fixture()
  await host.send({ requestId: 'read-first', botId: bot.botId, text: 'first message' })
  await agent.whenIdle()
  await host.send({ requestId: 'read-second', botId: bot.botId, text: 'second message' })
  await agent.whenIdle()
  const rows = host.store.db.prepare('SELECT message_id, content_version FROM message_versions WHERE binding_id=? ORDER BY content_version')
    .all(binding.bindingId) as { message_id: string, content_version: number }[]
  expect(rows).toHaveLength(2)
  host.markRead(binding.bindingId, { messageId: rows[0]!.message_id, contentVersion: rows[0]!.content_version })
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const port = hostPort('live', (method, request) => ctx.typertGateway.invoke({ peer, namespace: 'exodus', method, args: { request } }))
  try {
    const page = await port.request('events', { cursor: { kind: 'resync' } })
    expect(page.kind).toBe('resync')
    if (page.kind !== 'resync') throw new Error('expected resync')
    expect(page.snapshot).toMatchObject({
      messages: [
        { bindingId: binding.bindingId, messageId: rows[0]!.message_id, contentVersion: rows[0]!.content_version, readContentVersion: rows[0]!.content_version },
        { bindingId: binding.bindingId, messageId: rows[1]!.message_id, contentVersion: rows[1]!.content_version, readContentVersion: null },
      ],
    })
    const invalid = { ...page, snapshot: { ...page.snapshot, messages: [{ bindingId: binding.bindingId, messageId: rows[0]!.message_id, contentVersion: 1, readContentVersion: 2 }] } }
    expect(() => parseHostResult('events', invalid)).toThrow(/read version/)
    await unloadHost()
    await mountExodusHost(ctx, { databasePath: join(home, 'exodus.sqlite'), workspaceRoot: home })
    const recovered = await port.request('events', { cursor: { kind: 'seq', instanceId: page.snapshot.instanceId, seq: page.snapshot.nextSeq } })
    expect(recovered.kind).toBe('resync')
    if (recovered.kind !== 'resync') throw new Error('expected resync after owner replacement')
    expect(recovered.snapshot.messages).toEqual(page.snapshot.messages)
    expect(recovered.snapshot.instanceId).not.toBe(page.snapshot.instanceId)
  } finally {
    await peer.dispose()
  }
}, 30_000)
