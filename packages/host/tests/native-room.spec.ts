import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { FAKE_MODEL, FAKE_PROVIDER } from '@exodus/native-chain'
import { botId, type ContextAuthorizationPort } from '@exodus/protocol'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { mainBindingForBot } from '../src/bindings.ts'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'
import { acquireWriteLease, listWriteLeases, releaseWriteLease } from '../src/workspace-write-gate.ts'
import { rejectRoomMessageEdit } from '../src/room-stream-projection.ts'
import { deferred } from './native-fixture.ts'

const live: { chain: ExodusHostChain, home: string }[] = []
afterEach(async () => {
  for (const item of live.splice(0)) {
    await item.chain.dispose()
    rmSync(item.home, { recursive: true, force: true })
  }
})

async function setupRoom(options?: Parameters<typeof bootExodusHost>[1]) {
  const home = mkdtempSync(join(tmpdir(), 'native-room-'))
  const chain = await bootExodusHost(home, { testFakeProvider: true, ...options })
  live.push({ chain, home })
  const { host } = chain
  const a = await host.createBot({ requestId: 'bot-a', name: 'Alpha', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL, defaultEffort: 'low' })
  const b = await host.createBot({ requestId: 'bot-b', name: 'Beta', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL, defaultEffort: 'low' })
  const c = await host.createBot({ requestId: 'bot-c', name: 'Gamma', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL, defaultEffort: 'low' })
  const created = host.createRoom({ requestId: 'room-1', name: 'WarRoom', initialBotIds: [b.botId], coordinatorBotId: a.botId })
  return { home, host, ctx: chain.chain.ctx, adapter: chain.chain.adapter, a, b, c, room: created.room }
}

function roomBindingSession(host: ExodusHostChain['host'], roomId: string, botId: string): string | undefined {
  const row = host.store.db.prepare(
    `SELECT dsh_session_id FROM session_bindings WHERE kind = 'room_member' AND room_id = ? AND bot_id = ? AND status = 'active'`,
  ).get(roomId, botId) as { dsh_session_id: string } | undefined
  return row?.dsh_session_id
}

it('routes untargeted to Coordinator only, handles parallel @B @C with busy C queuing, and never auto-summarizes', async () => {
  const { home, host, ctx, adapter, a, b, c, room } = await setupRoom()
  writeFileSync(join(home, 'README.md'), 'room file')
  const added = host.addRoomMember({ roomId: room.roomId, botId: c.botId, expectedVersion: room.version })
  expect(added.member.status).toBe('active')
  host.getRoom(room.roomId)
  host.roomMessages({ roomId: room.roomId })
  const initialUsage = await host.roomContextUsage({ roomId: room.roomId })
  expect(initialUsage.recipients).toHaveLength(1)
  expect(initialUsage.recipients[0]?.usage).toEqual({ kind: 'unknown', reason: 'session_not_initialized' })
  expect(adapter.requests).toHaveLength(0)

  // Untargeted -> only A.
  const u1 = await host.sendRoomMessage({ requestId: 'u-1', roomId: room.roomId, text: 'triage this' })
  if (u1.kind !== 'accepted') throw new Error('expected accepted')
  expect(u1.deliveries.map(d => d.recipientBotId)).toEqual([a.botId])
  const aSess = roomBindingSession(host, room.roomId, a.botId)!
  await ctx.agents.get(aSess as never)!.whenIdle()
  expect(adapter.requests).toHaveLength(1)

  const cEntered = deferred(), cRelease = deferred()
  let cHeld = false
  adapter.responder = async function* (options) {
    const cSess = roomBindingSession(host, room.roomId, c.botId)
    if (String(options.sessionId ?? '') === cSess && !cHeld) {
      cHeld = true
      cEntered.resolve()
      await cRelease.promise
    }
    const text = `reply-${String(options.sessionId ?? '')}`
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 12, outputTokens: text.length } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const m2 = await host.sendRoomMessage({
    requestId: 'm-2', roomId: room.roomId, text: '@Beta @Gamma ```\n@Alpha\n``` @README.md',
  })
  if (m2.kind !== 'accepted') throw new Error('expected accepted')
  expect(m2.deliveries.map(d => d.recipientBotId).sort()).toEqual([b.botId, c.botId].sort())
  const bSess = roomBindingSession(host, room.roomId, b.botId)!
  const cSess = roomBindingSession(host, room.roomId, c.botId)!
  await ctx.agents.get(bSess as never)!.whenIdle()
  await cEntered.promise
  const m3 = await host.sendRoomMessage({ requestId: 'm-3', roomId: room.roomId, text: '@Gamma second turn' })
  if (m3.kind !== 'accepted') throw new Error('expected accepted')
  expect(ctx.agents.get(cSess as never)!.inbox.nextTurn).toHaveLength(1)

  const callsBeforeRelease = adapter.requests.length
  cRelease.resolve()
  await ctx.agents.get(cSess as never)!.whenIdle()
  // C runs first turn + queued second turn; A must NOT auto-summarize afterward.
  expect(adapter.requests.length).toBe(callsBeforeRelease + 1)
  const msgs = host.roomMessages({ roomId: room.roomId }).messages
  expect(msgs.filter(m => m.authorId === a.botId)).toHaveLength(1)

  // Per-recipient usage returns independent entries (never summed, never Main).
  const usage = await host.roomContextUsage({ roomId: room.roomId, mentionedBotIds: [a.botId, b.botId, c.botId] })
  expect(usage.recipients).toHaveLength(3)
  expect(usage.recipients.every(r => r.usage.kind === 'known' && r.contextWindow === 1024)).toBe(true)
  expect(usage.recipients.map(r => r.dshSessionId)).not.toContain(mainBindingForBot(host.store, a.botId)?.dshSessionId)
}, 30_000)

it('preserves accepted deliveries across Coordinator handoff and isolates per-message reads and summaries', async () => {
  const { host, ctx, adapter, a, b, c, room } = await setupRoom()
  const r2 = host.addRoomMember({ roomId: room.roomId, botId: c.botId, expectedVersion: room.version }).room

  // Hold A mid-stream so seq for A stays streaming while B finishes and is marked read.
  const aChunked = deferred(), aRelease = deferred()
  adapter.responder = async function* (options) {
    const aSess = roomBindingSession(host, room.roomId, a.botId)
    if (String(options.sessionId ?? '') === aSess) {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'streaming-' }
      aChunked.resolve()
      await aRelease.promise
      yield { type: 'text-delta', index: 0, text: 'done' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'streaming-done' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'beta-fast' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  const sendA = await host.sendRoomMessage({ requestId: 'stream-a', roomId: room.roomId, text: 'slow coordinator' })
  if (sendA.kind !== 'accepted') throw new Error('expected accepted')
  await aChunked.promise

  // Hand off coordinator while A's accepted delivery is running -> A's delivery stays attributed to A.
  const handed = host.handoffCoordinator({ roomId: room.roomId, nextCoordinatorBotId: b.botId, expectedVersion: r2.version })
  expect(handed.coordinatorBotId).toBe(b.botId)
  expect(host.roomMessages({ roomId: room.roomId }).deliveries[0]?.recipientBotId).toBe(a.botId)

  const sendB = await host.sendRoomMessage({ requestId: 'fast-b', roomId: room.roomId, text: '@Beta quick' })
  if (sendB.kind !== 'accepted') throw new Error('expected accepted')
  await ctx.agents.get(roomBindingSession(host, room.roomId, b.botId)! as never)!.whenIdle()

  const timelineMid = host.roomMessages({ roomId: room.roomId }).messages
  const aStreaming = timelineMid.find(m => m.authorId === a.botId && m.finalityState === 'streaming')!
  await expect.poll(() => host.roomMessages({ roomId: room.roomId }).messages
    .find(m => m.authorId === b.botId)?.finalityState).toBe('committed_complete')
  const bFinal = host.roomMessages({ roomId: room.roomId }).messages.find(m => m.authorId === b.botId)!
  expect(aStreaming.seq).toBeLessThan(bFinal.seq)
  host.markRoomRead({ roomId: room.roomId, roomMessageId: bFinal.roomMessageId, seenContentVersion: bFinal.contentVersion, seenIsFinal: true })
  expect(host.roomMessages({ roomId: room.roomId }).readStates.map(s => s.roomMessageId)).toEqual([bFinal.roomMessageId])

  aRelease.resolve()
  await ctx.agents.get(roomBindingSession(host, room.roomId, a.botId)! as never)!.whenIdle()
  await expect.poll(() => host.roomMessages({ roomId: room.roomId }).messages.find(m => m.roomMessageId === aStreaming.roomMessageId)?.finalityState)
    .toBe('committed_complete')
  const aFinal = host.roomMessages({ roomId: room.roomId }).messages.find(m => m.roomMessageId === aStreaming.roomMessageId)!
  expect(aFinal.body).toBe('streaming-done')
  expect(() => rejectRoomMessageEdit(host.store, room.roomId, aFinal.roomMessageId)).toThrow(/append-only/)

  const sum = host.createRoomSummary({
    requestId: 'sum-1', roomId: room.roomId, generatorBotId: b.botId, fromSeq: 0, toSeq: bFinal.seq,
    sourceMessageIds: [bFinal.roomMessageId], sourceVersions: { [bFinal.roomMessageId]: bFinal.contentVersion },
    authorityVersion: 1, modelContract: { providerId: FAKE_PROVIDER, modelId: FAKE_MODEL, effort: 'low' }, summaryText: 'Fast summary',
  })
  expect(sum.invalidated).toBe(false)
  await host.sendRoomMessage({ requestId: 'corr-1', roomId: room.roomId, text: '@Beta actually fix this', replyToMessageId: bFinal.roomMessageId })
  await ctx.agents.get(roomBindingSession(host, room.roomId, b.botId)! as never)!.whenIdle()
  expect(host.store.db.prepare('SELECT invalidated, invalidation_reason FROM room_bounded_summaries WHERE summary_id = ?').get(sum.summaryId))
    .toEqual({ invalidated: 1, invalidation_reason: 'correction_appended' })

}, 30_000)

it('cancels a queued native sibling while the same Room message is running elsewhere and archives the remaining Inbox', async () => {
  const { host, ctx, adapter, b, c, room } = await setupRoom()
  const active = host.addRoomMember({ roomId: room.roomId, botId: c.botId, expectedVersion: room.version }).room
  const cStarted = deferred(), bStarted = deferred(), release = deferred()
  adapter.responder = async function* (options) {
    const isC = String(options.sessionId) === roomBindingSession(host, room.roomId, c.botId)
    if (isC) cStarted.resolve()
    else bStarted.resolve()
    await release.promise
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  try {
    await host.sendRoomMessage({ requestId: 'gamma-busy', roomId: room.roomId, text: '@Gamma hold' })
    await cStarted.promise
    const result = await host.sendRoomMessage({ requestId: 'siblings', roomId: room.roomId, text: '@Beta @Gamma share this' })
    if (result.kind !== 'accepted') throw new Error('expected accepted')
    await bStarted.promise
    const beta = result.deliveries.find(d => d.recipientBotId === b.botId)!
    const gamma = result.deliveries.find(d => d.recipientBotId === c.botId)!
    const bAgent = ctx.agents.get(beta.dshSessionId as never)!
    const cAgent = ctx.agents.get(gamma.dshSessionId as never)!
    expect(cAgent.inbox.nextTurn).toHaveLength(1)
    const state = await host.cancelRoomDelivery({ roomId: room.roomId, roomMessageId: result.message.roomMessageId })
    expect(state).toMatchObject({ cancelledDeliveryIds: [gamma.deliveryId], alreadyClaimedDeliveryIds: [beta.deliveryId] })
    expect(cAgent.inbox.nextTurn).toHaveLength(0)
    expect(bAgent.status).toBe('running')
    const queued = await host.sendRoomMessage({ requestId: 'archive-queued', roomId: room.roomId, text: '@Gamma cut off' })
    expect(queued).toMatchObject({ kind: 'accepted', deliveries: [{ deliveryState: 'native_accepted' }] })
    expect(cAgent.inbox.nextTurn).toHaveLength(1)
    const archived = await host.archiveRoom({ roomId: room.roomId, expectedVersion: active.version })
    expect(cAgent.inbox.nextTurn).toHaveLength(0)
    const restored = await host.restoreRoom({ roomId: room.roomId, expectedVersion: archived.version })
    await expect(host.delegateRoomMessage(bAgent.session, { requestId: 'not-coordinator', roomId: room.roomId, text: '@Gamma deny' }))
      .rejects.toThrow(/active Coordinator/)
    await host.sendRoomMessage({ requestId: 'remove-queued', roomId: room.roomId, text: '@Gamma remove' })
    expect(cAgent.inbox.nextTurn).toHaveLength(1)
    await host.removeRoomMember({ roomId: room.roomId, botId: c.botId, expectedVersion: restored.version })
    expect(cAgent.inbox.nextTurn).toHaveLength(0)
    release.resolve()
    await Promise.all([bAgent.whenIdle(), cAgent.whenIdle()])
    expect(adapter.requests).toHaveLength(2)
    expect(host.roomMessages({ roomId: room.roomId }).deliveries.find(d => d.requestId === 'archive-queued')?.deliveryState).toBe('cancelled')
  } finally {
    release.resolve()
  }
}, 30_000)

it('rejects invalid chips, pauses Room routines on archive, and fails closed when replay authorization is absent', async () => {
  const { host, ctx, adapter, a, b, c, room } = await setupRoom({ contextAuthorization: undefined })
  // Archived Bot chip fails closed with zero fallback to Coordinator.
  await host.archive(c.botId)
  const beforeInvalid = adapter.requests.length
  const badChip = await host.sendRoomMessage({
    requestId: 'bad-chip', roomId: room.roomId, text: 'check this',
    mentions: [{ kind: 'bot', botId: botId(c.botId), label: 'Gamma' }],
  })
  expect(badChip).toMatchObject({ kind: 'rejected_targets', error: { allInvalid: true, invalidTargets: [{ botId: c.botId, reason: 'bot_archived' }] } })
  expect(adapter.requests).toHaveLength(beforeInvalid)

  // Room archive/restore stops unclaimed work and pauses room-scoped routines without resurrecting them.
  const bSessId = await host.native.createSession(null)
  host.store.db.prepare(`INSERT INTO session_bindings VALUES ('rb-1', 'room_member', ?, NULL, ?, NULL, ?, NULL, NULL, NULL, NULL, 'active', 0, 0)`).run(b.botId, room.roomId, bSessId)
  const routine = host.createRoutine({
    requestId: 'rtn-room', ownerBotId: b.botId, originBindingId: 'rb-1', title: 'Watch',
    sourceKind: 'schedule', triggerSpec: { cron: '* * * * *' }, policyScope: { kind: 'room' }, cooldownMs: 1,
  })
  const curRoom = host.getRoom(room.roomId).room
  const archivedRoom = await host.archiveRoom({ roomId: room.roomId, expectedVersion: curRoom.version })
  expect(archivedRoom.lifecycleState).toBe('archived')
  expect(host.listRoutines({ ownerBotId: b.botId })[0]?.enabled).toBe(false)
  const restoredRoom = await host.restoreRoom({ roomId: room.roomId, expectedVersion: archivedRoom.version })
  expect(restoredRoom.lifecycleState).toBe('active')
  expect(host.listRoutines({ ownerBotId: b.botId })[0]?.enabled).toBe(false)

  // §6.1 fail-closed when ContextAuthorizationPort is unmounted.
  host.setRoomContextInjection(true)
  const preFailCalls = adapter.requests.length
  await host.sendRoomMessage({ requestId: 'fail-closed-61', roomId: room.roomId, text: 'hello room' })
  await ctx.agents.get(roomBindingSession(host, room.roomId, a.botId)! as never)!.whenIdle()
  expect(adapter.requests).toHaveLength(preFailCalls)
  expect(host.store.db.prepare('SELECT COUNT(*) AS n FROM room_consumption_ledger').get()).toEqual({ n: 0 })

  // The port authorizes history. Only final-boundary evidence can advance consumption.
  const authPort: ContextAuthorizationPort = {
    async authorize(input) {
      return {
        kind: 'authorized',
        authorityVersion: 1,
        orderedFragments: input.candidates.map(cand => ({
          sourceRef: cand.sourceRef, contentVersion: cand.contentVersion, fragmentRef: cand.fragmentRef,
          sourceRange: cand.sourceRange, grantVersion: 1, grantRef: 'grant-ok',
        })),
      }
    },
  }
  host.setContextAuthorization(authPort)
  await host.sendRoomMessage({ requestId: 'auth-ok-61', roomId: room.roomId, text: 'authorized turn' })
  await ctx.agents.get(roomBindingSession(host, room.roomId, a.botId)! as never)!.whenIdle()
  expect(adapter.requests.length).toBe(preFailCalls + 1)
  expect(JSON.stringify(adapter.requests.at(-1)!.messages)).toContain('Room seq=')
  expect(host.store.db.prepare('SELECT COUNT(*) AS n FROM room_consumption_ledger').get()).toEqual({ n: 0 })
  host.setRoomContextInjection(false)
  host.setContextAuthorization(undefined)
  await host.sendRoomMessage({ requestId: 'replay-without-port', roomId: room.roomId, text: 'next turn' })
  await ctx.agents.get(roomBindingSession(host, room.roomId, a.botId)! as never)!.whenIdle()
  expect(adapter.requests).toHaveLength(preFailCalls + 1)

  // Permanent Bot deletion tombstones shared messages, clears coordinator/membership, completes room lifecycle items, and resyncs cleanly.
  const delOp = await host.permanentlyDelete(a.botId)
  for (const kind of ['room_coordinator', 'room_pending_delivery', 'room_shared_tombstone']) {
    expect(delOp.items.find(i => i.kind === kind)?.state).toBe('completed')
  }
  const afterDelRoom = host.getRoom(room.roomId)
  expect(afterDelRoom.room.coordinatorBotId).toBeNull()
  expect(afterDelRoom.members.find(m => m.botId === a.botId)?.status).toBe('removed')
  expect(host.roomMessages({ roomId: room.roomId }).messages.some(m => m.authorKind === 'deleted_bot_tombstone' && m.authorId === 'deleted')).toBe(true)

  const resync = host.events({ kind: 'resync' })
  expect(resync.kind).toBe('resync')
  if (resync.kind === 'resync') {
    expect(resync.snapshot.rooms?.some(r => r.roomId === room.roomId)).toBe(true)
    expect(resync.snapshot.roomMembers?.some(m => m.botId === a.botId && m.status === 'removed')).toBe(true)
    expect(resync.snapshot.roomMessages?.some(m => m.authorKind === 'deleted_bot_tombstone')).toBe(true)
  }

  await host.archive(b.botId)
  await host.restore(b.botId)
  expect(host.getRoom(room.roomId).members.find(m => m.botId === b.botId)?.status).toBe('removed')
  expect(host.getRoom(room.roomId).room.coordinatorBotId).toBeNull()

  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  try {
    const rpcList = await ctx.typertGateway.invoke({ peer, namespace: 'exodus', method: 'listRooms', args: { request: {} } })
    expect(Array.isArray(rpcList)).toBe(true)
    const rpcRoom = await ctx.typertGateway.invoke({
      peer, namespace: 'exodus', method: 'createRoom',
      args: { request: { requestId: 'rpc-room', name: 'RpcRoom', coordinatorBotId: b.botId } },
    }) as { room: { roomId: string } }
    await expect(ctx.typertGateway.invoke({
      peer, namespace: 'exodus', method: 'roomContextUsage',
      args: { request: { roomId: rpcRoom.room.roomId } },
    })).resolves.toMatchObject({ roomId: rpcRoom.room.roomId })
  } finally {
    await peer.dispose()
  }
}, 30_000)

it.each(['depth', 'shared budget'] as const)('admits Coordinator delegation against the native Turn and enforces %s', async limit => {
  const { host, ctx, adapter, a, b, c, room } = await setupRoom()
  host.addRoomMember({ roomId: room.roomId, botId: c.botId, expectedVersion: room.version })
  const entered = Array.from({ length: 3 }, () => deferred())
  const release = Array.from({ length: 3 }, () => deferred())
  adapter.responder = async function* (options) {
    if (String(options.sessionId) === roomBindingSession(host, room.roomId, a.botId)) {
      const index = host.native.currentTurn(String(options.sessionId))! - 1
      entered[index]!.resolve()
      await release[index]!.promise
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  try {
    const root = await host.sendRoomMessage({ requestId: 'root', roomId: room.roomId, text: 'delegate this' })
    if (root.kind !== 'accepted') throw new Error('expected accepted')
    const caller = ctx.agents.get(root.deliveries[0]!.dshSessionId as never)!.session
    await entered[0]!.promise
    const delegate = (index: number) => host.delegateRoomMessage(caller, {
      requestId: `child-${index}`, roomId: room.roomId, text: limit === 'depth' ? '@Alpha next' : '@Beta @Gamma next',
    })
    const first = delegate(1)
    const sibling = limit === 'shared budget' ? delegate(2) : undefined
    expect(await first).toMatchObject({ kind: 'accepted', message: { authorId: a.botId, delegationChainId: expect.any(String) } })
    if (limit === 'depth') {
      release[0]!.resolve()
      await entered[1]!.promise
    }
    expect(await (sibling ?? delegate(2))).toMatchObject({ kind: 'accepted' })
    if (limit === 'depth') {
      release[1]!.resolve()
      await entered[2]!.promise
    }
    await expect(delegate(3)).rejects.toMatchObject({ details: { kind: 'stopped_limit_reached' } })
    await expect(delegate(3)).rejects.toMatchObject({ details: { kind: 'stopped_limit_reached' } })
    await expect(delegate(4)).rejects.toMatchObject({ details: { kind: 'stopped_limit_reached' } })
    const rows = host.store.db.prepare('SELECT depth, total_dispatches, status FROM room_delegation_chains ORDER BY rowid').all()
    expect(rows).toEqual(limit === 'depth' ? [
      { depth: 0, total_dispatches: 2, status: 'stopped_limit_reached' },
      { depth: 1, total_dispatches: 1, status: 'active' },
      { depth: 2, total_dispatches: 2, status: 'active' },
      { depth: 3, total_dispatches: 2, status: 'stopped_limit_reached' },
    ] : [
      { depth: 0, total_dispatches: 4, status: 'stopped_limit_reached' },
      { depth: 1, total_dispatches: 2, status: 'active' },
      { depth: 1, total_dispatches: 4, status: 'active' },
      { depth: 1, total_dispatches: 4, status: 'stopped_limit_reached' },
    ])
    expect(host.roomMessages({ roomId: room.roomId }).messages.filter(m => m.authorKind === 'delegation_notice')).toHaveLength(1)
    expect(host.roomMessages({ roomId: room.roomId }).deliveries.some(d => d.requestId === 'child-3')).toBe(false)
  } finally {
    for (const gate of release) gate.resolve()
  }
}, 30_000)

it('reauthorizes replay on a same-Step native retry and never infers delivery from prompt text', async () => {
  const { host, ctx, adapter, a, room } = await setupRoom()
  const requests: { turn: number, step: number, dependencies: number }[] = []
  host.setContextAuthorization({
    async authorize(input) {
      requests.push({ turn: input.turn, step: input.step, dependencies: input.historyDependencies.length })
      if (requests.length === 2) return { kind: 'requires_clean_session', authorityVersion: 2,
        reason: 'access revoked between attempts', invalidatedSourceRefs: input.historyDependencies.map(dep => dep.sourceRef) }
      return {
        kind: 'authorized', authorityVersion: 1,
        orderedFragments: input.candidates.map(({ sourceRef, contentVersion, fragmentRef, sourceRange }) =>
          ({ sourceRef, contentVersion, fragmentRef, sourceRange, grantVersion: 1, grantRef: 'trusted-grant' })),
      }
    },
  })
  adapter.responder = async function* () {
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'retry once' } } }
  }
  await host.sendRoomMessage({ requestId: 'retry-auth', roomId: room.roomId, text: 'candidate and current text overlap' })
  const agent = ctx.agents.get(roomBindingSession(host, room.roomId, a.botId)! as never)!
  await agent.whenIdle()
  expect(requests).toEqual([{ turn: 1, step: 1, dependencies: 0 }, { turn: 1, step: 1, dependencies: 1 }])
  expect(adapter.requests).toHaveLength(1)
  expect(agent.session.snapshotEvents().some(event => String(event.type) === 'llm/retry-started')).toBe(true)
  expect(host.store.db.prepare('SELECT COUNT(*) AS n FROM room_consumption_ledger').get()).toEqual({ n: 0 })
}, 30_000)

it('shares the Room Turn write lease with its native tool and releases leases after terminal and rejected Turns', async () => {
  const { home, host, ctx, adapter, a, b, room } = await setupRoom()
  const entered = deferred(), release = deferred()
  ctx.tools.register(defineTool({
    name: 'room_write', description: 'Room write test tool.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() {
      entered.resolve()
      await release.promise
      writeFileSync(join(home, 'room-output.txt'), 'wrote in the leased workspace')
      return 'wrote'
    },
  }))
  adapter.responder = async function* (_options, index) {
    if (index === 0) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandString<ToolCallId>('room-write'), name: 'room_write', arguments: '{}' } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const worker = { scopePath: home, ownerKind: 'work_attempt', ownerId: 'worker', leaseEpoch: 1 }
  try {
    const first = await host.sendRoomMessage({ requestId: 'write-room', roomId: room.roomId, text: 'write', cwd: home })
    if (first.kind !== 'accepted') throw new Error('expected accepted')
    await entered.promise
    const aAgent = ctx.agents.get(roomBindingSession(host, room.roomId, a.botId)! as never)!
    expect(acquireWriteLease(host.store, worker)).toMatchObject({ acquired: false, conflictOwnerId: `${aAgent.id}/1` })
    await host.sendRoomMessage({ requestId: 'writer-blocked', roomId: room.roomId, text: '@Beta competing', cwd: home })
    const bAgent = ctx.agents.get(roomBindingSession(host, room.roomId, b.botId)! as never)!
    await bAgent.whenIdle()
    expect(adapter.requests).toHaveLength(1)
    release.resolve()
    await aAgent.whenIdle()
    await expect.poll(() => listWriteLeases(host.store)).toEqual([])
    expect(acquireWriteLease(host.store, worker).acquired).toBe(true)
    releaseWriteLease(host.store, worker.ownerId, worker.leaseEpoch)

    const off = ctx.on('agent/pre-step', async ({ agent }, next) => agent === bAgent ? { kind: 'reject' } : next(), { prepend: true })
    try {
      await host.sendRoomMessage({ requestId: 'pre-step-rejected', roomId: room.roomId, text: '@Beta rejected', cwd: home })
      await bAgent.whenIdle()
      await expect.poll(() => listWriteLeases(host.store)).toEqual([])
      expect(adapter.requests).toHaveLength(2)
    } finally {
      off()
    }
  } finally {
    release.resolve()
  }
}, 30_000)

it('waits for durable native persistence before a Room terminal projection becomes visible', async () => {
  const { host, ctx, adapter, a, room } = await setupRoom()
  const finish = deferred(), release = deferred(), blocked = deferred()
  let terminal = false
  const flush = ctx.sessionPersistence.flush.bind(ctx.sessionPersistence)
  const off = ctx.on('session/event', (_session, event) => { if (event.type === 'assistant/message') terminal = true })
  ctx.sessionPersistence.flush = async () => {
    if (terminal) {
      blocked.resolve()
      await release.promise
    }
    await flush()
  }
  adapter.responder = async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'visible' }
    await finish.promise
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'visible' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const read = () => host.roomMessages({ roomId: room.roomId }).messages.find(m => m.authorId === a.botId)
  try {
    await host.sendRoomMessage({ requestId: 'durable-terminal', roomId: room.roomId, text: 'finish only after flush' })
    finish.resolve()
    await blocked.promise
    expect(read()).toMatchObject({ finalityState: 'streaming', body: 'visible' })
    release.resolve()
    await expect.poll(read).toMatchObject({ finalityState: 'committed_complete', body: 'visible' })
  } finally {
    finish.resolve()
    release.resolve()
    off()
    ctx.sessionPersistence.flush = flush
  }
}, 30_000)
