import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import { botId, sourceRef } from '@exodus/protocol'
import { expect, it } from 'vitest'
import { createAlayaAclKernel } from '../src/alaya-acl-kernel.ts'
import { bootExodusHost } from '../src/boot.ts'
import { deferred } from './native-fixture.ts'

it('records the native request evidence, refuses old Room replay, and accepts the next clean Session', async () => {
  const home = mkdtempSync(join(tmpdir(), 'native-room-context-'))
  const chain = await bootExodusHost(home, { testFakeProvider: true })
  try {
    const { host } = chain
    const { ctx, adapter } = chain.chain
    const a = await host.createBot({
      requestId: 'bot', name: 'Alpha', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL, defaultEffort: 'low',
    })
    const { room } = host.createRoom({ requestId: 'room', name: 'Workspace', initialBotIds: [], coordinatorBotId: a.botId })
    const kernel = createAlayaAclKernel(host.store)
    host.setContextAuthorization(kernel.contextAuthorizationPort)
    const send = async (requestId: string, text: string) => {
      const result = await host.sendRoomMessage({ requestId, roomId: room.roomId, text })
      if (result.kind !== 'accepted') throw new Error('expected Room send acceptance')
      const delivery = result.deliveries[0]!
      const agent = ctx.agents.get(delivery.dshSessionId as never)!
      await agent.whenIdle()
      return { message: result.message, sessionId: delivery.dshSessionId, nativeRequestId: delivery.nativeRequestId }
    }
    const recalled = 'Room source subject to revocation'
    const first = await send('first', recalled)
    const ref = sourceRef(`room:${room.roomId}:msg:${first.message.roomMessageId}`)
    expect(adapter.requests).toHaveLength(1)
    expect(JSON.stringify(adapter.requests[0]?.messages)).toContain(recalled)
    expect(kernel.readContextDelivery({ kind: 'room_member', roomId: room.roomId, botId: botId(a.botId) })).toMatchObject({
      status: 'delivered', requestId: 'first', nativeRequestId: first.nativeRequestId, turn: 1,
    })
    expect(host.store.db.prepare('SELECT source_ref, evidence_status FROM room_consumption_ledger').all())
      .toContainEqual({ source_ref: ref, evidence_status: 'verified_consumed' })

    kernel.revokeSourceGrant({ sourceRef: ref, granteeKind: 'room', granteeId: room.roomId, reason: 'withdraw request authority' })
    const refused = await send('stale', 'Keep going')
    expect(refused.sessionId).toBe(first.sessionId)
    expect(adapter.requests).toHaveLength(1)

    const next = await send('new', 'Continue with current data')
    expect(next.sessionId).not.toBe(first.sessionId)
    expect(adapter.requests).toHaveLength(2)
    expect(JSON.stringify(adapter.requests[1]?.messages)).not.toContain(recalled)

    const entered = deferred(), release = deferred()
    const lateReply = 'This response must stay out of the shared timeline'
    adapter.responder = async function* () {
      entered.resolve()
      await release.promise
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: lateReply } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
    const inFlight = host.sendRoomMessage({ requestId: 'in-flight', roomId: room.roomId, text: 'Revoke while the adapter is running' })
    try {
      await entered.promise
      const request = await inFlight
      if (request.kind !== 'accepted') throw new Error('expected Room send acceptance')
      kernel.revokeSourceGrant({
        sourceRef: sourceRef(`room:${room.roomId}:msg:${request.message.roomMessageId}`),
        granteeKind: 'bot', granteeId: a.botId, reason: 'revoke response lineage',
      })
    } finally {
      release.resolve()
    }
    await ctx.agents.get(next.sessionId as never)!.whenIdle()
    expect(adapter.requests).toHaveLength(3)
    expect(host.roomMessages({ roomId: room.roomId }).messages.some(message => message.body.includes(lateReply))).toBe(false)
  } finally {
    await chain.dispose()
    rmSync(home, { recursive: true, force: true })
  }
}, 30_000)
