import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import {
  botId as asBotId, bindingId as asBindingId, contextSnapshotId, nativeRequestId,
  requestId as asRequestId, roomId as asRoomId, roomMessageId as asRoomMsgId,
  type ContextAuthorizationPort,
} from '@exodus/protocol'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { insertBinding } from '../src/bindings.ts'
import { createBot } from '../src/identity.ts'
import { applyRoomBotLifecycle } from '../src/room-lifecycle.ts'
import {
  collectRoomHistoryDependencies, createRoomConsumptionProjection, createRoomContextCandidatePort,
  createRoomSummary, listRoomContextCandidates, prepareAuthorizedRoomContext,
} from '../src/room-context-sync.ts'
import { roomContextUsage } from '../src/room-context-usage.ts'
import { acquireWriteLease, listWriteLeases, roomTurnLeaseOwner } from '../src/workspace-write-gate.ts'
import { listRoomMessages, sendRoomMessage } from '../src/room-send.ts'
import {
  markRoomRead, projectRoomSessionEvent, projectRoomStreamFrame,
  recoverRoomProjections, rejectRoomMessageEdit,
} from '../src/room-stream-projection.ts'
import { archiveRoom, createRoom, removeRoomMember, restoreRoom } from '../src/rooms.ts'
import { HostStore } from '../src/store.ts'
import { FakeNative } from './fake-native.ts'

const stores: HostStore[] = []
const catalog = [{ providerId: 'exodus-fake', modelId: 'fake-model', efforts: ['low'], defaultEffort: 'low' }]

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})

function setup() {
  const store = new HostStore(':memory:')
  stores.push(store)
  const native = new FakeNative()
  const alpha = createBot(store, { name: 'Alpha', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model', defaultEffort: 'low' })
  const beta = createBot(store, { name: 'Beta', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model', defaultEffort: 'low' })
  const { room } = createRoom(store, { requestId: 'r-1', name: 'Sync', initialBotIds: [beta.botId], coordinatorBotId: alpha.botId })
  const alphaRoomSession = `room-${alpha.botId}`
  const betaRoomSession = `room-${beta.botId}`
  native.ensureSession(alphaRoomSession)
  native.ensureSession(betaRoomSession)
  const alphaBinding = store.transact(() => insertBinding(store, {
    kind: 'room_member', botId: alpha.botId, roomId: room.roomId, dshSessionId: alphaRoomSession, cwd: null,
  }))
  const betaBinding = store.transact(() => insertBinding(store, {
    kind: 'room_member', botId: beta.botId, roomId: room.roomId, dshSessionId: betaRoomSession, cwd: null,
  }))
  return { store, native, alpha, beta, room, alphaBinding, betaBinding, alphaRoomSession, betaRoomSession }
}

describe('room streaming projection, read state, usage, and context sync', () => {
  it('projects live stream frames monotonically and deduplicates replay cursors', async () => {
    const { store, native, room, alphaBinding, alphaRoomSession } = setup()
    projectRoomStreamFrame(store, alphaRoomSession, { type: 'start', attemptId: 'att-1', revision: 1, turn: 1, step: 1 })
    projectRoomStreamFrame(store, alphaRoomSession, { type: 'chunk', attemptId: 'att-1', revision: 1, index: 0, time: 10, chunk: { type: 'text-delta', index: 0, text: 'Hello ' } })
    projectRoomStreamFrame(store, alphaRoomSession, { type: 'start', attemptId: 'att-1', revision: 1, turn: 1, step: 1 })
    projectRoomStreamFrame(store, alphaRoomSession, { type: 'start', attemptId: 'obsolete', revision: 0, turn: 1, step: 1 })
    projectRoomStreamFrame(store, alphaRoomSession, { type: 'chunk', attemptId: 'att-1', revision: 1, index: 1, time: 11, chunk: { type: 'text-delta', index: 0, text: 'Room' } })
    // Duplicate / stale cursor must not duplicate text or bump contentVersion.
    projectRoomStreamFrame(store, alphaRoomSession, { type: 'chunk', attemptId: 'att-1', revision: 1, index: 1, time: 11, chunk: { type: 'text-delta', index: 0, text: 'Room' } })
    projectRoomStreamFrame(store, alphaRoomSession, { type: 'chunk', attemptId: 'att-1', revision: 1, index: 2, time: 12, chunk: { type: 'reasoning-delta', index: 1, text: 'secret thought' } })

    const streaming = store.db.prepare('SELECT * FROM room_messages WHERE room_id = ?').get(room.roomId) as {
      room_message_id: string, seq: number, body: string, content_version: number, finality_state: string
    }
    expect(streaming).toMatchObject({ seq: 0, body: 'Hello Room', content_version: 2, finality_state: 'streaming' })

    const msgEvent = {
      seq: 5,
      type: 'assistant/message',
      data: { turn: 1, step: 1, message: { id: 'm-1', content: [{ type: 'text', text: 'Hello Room' }] }, stream: [] },
    }
    projectRoomSessionEvent(store, alphaRoomSession, msgEvent)
    // Replay same native event and attempt to regress to interrupted/streaming: must remain committed_complete with no version bump.
    projectRoomSessionEvent(store, alphaRoomSession, msgEvent)
    projectRoomSessionEvent(store, alphaRoomSession, {
      seq: 6,
      type: 'assistant/message',
      data: { turn: 1, step: 1, interrupted: true, message: { id: 'm-1', content: [{ type: 'text', text: 'Regress' }] }, stream: [] },
    })
    projectRoomStreamFrame(store, alphaRoomSession, { type: 'start', attemptId: 'att-1', revision: 2, turn: 1, step: 1 })
    const committed = store.db.prepare('SELECT body, content_version, finality_state FROM room_messages WHERE room_message_id = ?').get(streaming.room_message_id)
    expect(committed).toEqual({ body: 'Hello Room', content_version: 2, finality_state: 'committed_complete' })
    expect(() => rejectRoomMessageEdit(store, room.roomId, streaming.room_message_id)).toThrow(/append-only/)

    // Interrupted message preserves committed_interrupted.
    projectRoomStreamFrame(store, alphaRoomSession, { type: 'start', attemptId: 'att-2', revision: 3, turn: 2, step: 1 })
    projectRoomStreamFrame(store, alphaRoomSession, { type: 'chunk', attemptId: 'att-2', revision: 3, index: 0, time: 20, chunk: { type: 'text-delta', index: 0, text: 'Partial' } })
    projectRoomSessionEvent(store, alphaRoomSession, {
      seq: 7, type: 'assistant/message',
      data: { turn: 2, step: 1, interrupted: true, message: { id: 'm-2', content: [{ type: 'text', text: 'Partial' }] }, stream: [] },
    })
    expect(store.db.prepare('SELECT finality_state, seq FROM room_messages WHERE native_turn = 2').get()).toEqual({
      finality_state: 'committed_interrupted', seq: 1,
    })
    await recoverRoomProjections(store, native)
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM room_messages WHERE binding_id = ?').get(alphaBinding.bindingId)).toEqual({ n: 2 })
  })

  it('transitions empty streaming shell to failed without deleting row or leaving seq gaps', async () => {
    const { store, native, room, beta, betaBinding, alphaRoomSession } = setup()
    projectRoomStreamFrame(store, alphaRoomSession, { type: 'start', attemptId: 'att-empty', revision: 1, turn: 1, step: 1 })
    native.pushSessionEvent(alphaRoomSession, 'turn/start', { turn: 1 })
    native.pushSessionEvent(alphaRoomSession, 'turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'SERVER', message: 'fail' } } })
    await recoverRoomProjections(store, native)

    const shell = store.db.prepare('SELECT room_message_id, seq, body, finality_state FROM room_messages WHERE room_id = ?').get(room.roomId) as {
      room_message_id: string, seq: number, body: string, finality_state: string
    }
    expect(shell).toMatchObject({ seq: 0, body: '', finality_state: 'failed' })

    const next = await sendRoomMessage(store, native, undefined, { requestId: 'after-shell', roomId: room.roomId, text: '@Beta hi' })
    if (next.kind !== 'accepted') throw new Error('expected accepted')
    expect(next.message.seq).toBe(1)

    const candidates = await listRoomContextCandidates(store, {
      roomId: asRoomId(room.roomId), botId: asBotId(beta.botId), bindingId: asBindingId(betaBinding.bindingId),
      requestId: asRequestId('cand-1'), afterSeq: null, maxCandidates: 10, maxBytes: 4096,
    })
    expect(candidates.map(c => c.roomMessageId)).toEqual([next.message.roomMessageId])
  })

  it('tracks per-message read state monotonically without maxReadSeq', () => {
    const { store, room, alphaRoomSession, betaRoomSession } = setup()
    projectRoomStreamFrame(store, alphaRoomSession, { type: 'start', attemptId: 'a1', revision: 1, turn: 1, step: 1 })
    projectRoomStreamFrame(store, alphaRoomSession, { type: 'chunk', attemptId: 'a1', revision: 1, index: 0, time: 1, chunk: { type: 'text-delta', index: 0, text: 'slow' } })
    projectRoomStreamFrame(store, betaRoomSession, { type: 'start', attemptId: 'b1', revision: 1, turn: 1, step: 1 })
    projectRoomSessionEvent(store, betaRoomSession, {
      seq: 1, type: 'assistant/message', data: { turn: 1, step: 1, message: { id: 'bm-1', content: [{ type: 'text', text: 'fast' }] }, stream: [] },
    })

    const rows = store.db.prepare('SELECT room_message_id, seq, content_version FROM room_messages ORDER BY seq').all() as {
      room_message_id: string, seq: number, content_version: number
    }[]
    const [m0, m1] = [rows[0]!, rows[1]!]
    expect(() => markRoomRead(store, { roomId: room.roomId, roomMessageId: m0.room_message_id, seenContentVersion: 1, seenIsFinal: true }))
      .toThrow(/streaming/)
    const readFast = markRoomRead(store, { roomId: room.roomId, roomMessageId: m1.room_message_id, seenContentVersion: m1.content_version, seenIsFinal: true })
    expect(readFast).toMatchObject({ seenContentVersion: 1, seenIsFinal: true })
    expect(() => markRoomRead(store, { roomId: room.roomId, roomMessageId: m1.room_message_id, seenContentVersion: 0, seenIsFinal: true }))
      .toThrow(/current terminal version/)
    store.db.prepare('UPDATE room_messages SET content_version = 2 WHERE room_message_id = ?').run(m1.room_message_id)
    expect(markRoomRead(store, { roomId: room.roomId, roomMessageId: m1.room_message_id, seenContentVersion: 2, seenIsFinal: false }))
      .toMatchObject({ seenContentVersion: 2, seenIsFinal: false })
    // seq=0 must remain unread!
    expect(store.db.prepare('SELECT 1 FROM room_message_read_state WHERE room_message_id = ?').get(m0.room_message_id)).toBeUndefined()
    // Must never regress.
    const regressed = markRoomRead(store, { roomId: room.roomId, roomMessageId: m1.room_message_id, seenContentVersion: 0, seenIsFinal: false })
    expect(regressed).toMatchObject({ seenContentVersion: 2, seenIsFinal: false })
  })

  it('folds per-recipient usage strictly from room_member sessions without summing or substituting main', async () => {
    const { store, native, alpha, beta, room, alphaRoomSession, betaRoomSession } = setup()
    const gamma = createBot(store, { name: 'Gamma', catalog, defaultProviderId: 'exodus-fake', defaultModelId: 'fake-model', defaultEffort: 'low' })
    store.transact(() => insertBinding(store, { kind: 'bot_main', botId: gamma.botId, dshSessionId: 'gamma-main', cwd: null }))
    native.ensureSession('gamma-main')
    native.pushSessionEvent('gamma-main', 'assistant/message', {
      turn: 1, step: 1, message: { id: 'gm', content: [] }, stream: [], usage: { inputTokens: 999, outputTokens: 999 },
    })

    native.pushSessionEvent(alphaRoomSession, 'request/context', { provider: 'exodus-fake', model: 'fake-model', contextWindow: 4096 })
    native.pushSessionEvent(alphaRoomSession, 'assistant/message', {
      turn: 1, step: 1, message: { id: 'am', content: [] }, stream: [],
      usage: { inputTokens: 100, outputTokens: 25, cacheReadTokens: 40, cacheWriteTokens: 10 },
    })
    // betaRoomSession has no requests yet; gamma has no room_member binding.
    expect(betaRoomSession).toBeTruthy()
    const usage = await roomContextUsage(store, native, { roomId: room.roomId, mentionedBotIds: [alpha.botId, beta.botId, gamma.botId] })
    expect(usage.recipients).toEqual([
      {
        botId: alpha.botId,
        bindingId: expect.any(String),
        dshSessionId: alphaRoomSession,
        usage: { kind: 'known', pressureTokens: 150, inputTokens: 100, outputTokens: 25, totalTokens: null, cacheReadTokens: 40, cacheWriteTokens: 10 },
        contextWindow: 4096,
      },
      {
        botId: beta.botId,
        bindingId: expect.any(String),
        dshSessionId: betaRoomSession,
        usage: { kind: 'unknown', reason: 'no_requests_yet' },
        contextWindow: 1024,
      },
      {
        botId: gamma.botId,
        bindingId: null,
        dshSessionId: null,
        usage: { kind: 'unknown', reason: 'session_not_initialized' },
        contextWindow: 1024,
      },
    ])
  })

  it('does not pair a newer usage-less request with prior counters', async () => {
    const { store, native, room, alphaRoomSession } = setup()
    native.pushSessionEvent(alphaRoomSession, 'request/context', { contextWindow: 4096 })
    native.pushSessionEvent(alphaRoomSession, 'assistant/message', { usage: { inputTokens: 5, outputTokens: 10, totalTokens: 18 } })
    const before = await roomContextUsage(store, native, { roomId: room.roomId })
    expect(before.recipients[0]).toMatchObject({ contextWindow: 4096, usage: { kind: 'known', totalTokens: 18 } })
    native.pushSessionEvent(alphaRoomSession, 'request/context', { contextWindow: 8192 })
    native.pushSessionEvent(alphaRoomSession, 'assistant/attempt', { stream: [] })
    expect((await roomContextUsage(store, native, { roomId: room.roomId })).recipients[0])
      .toMatchObject({ contextWindow: 8192, usage: { kind: 'unknown', reason: 'usage_unavailable' } })
  })

  it('continues scanning after an oversized candidate', async () => {
    const { store, native, room, beta, betaBinding } = setup()
    await sendRoomMessage(store, native, undefined, { requestId: 'big', roomId: room.roomId, text: 'large '.repeat(40) })
    await sendRoomMessage(store, native, undefined, { requestId: 'fits', roomId: room.roomId, text: 'fits' })
    const candidates = await listRoomContextCandidates(store, {
      roomId: asRoomId(room.roomId), botId: asBotId(beta.botId), bindingId: asBindingId(betaBinding.bindingId),
      requestId: asRequestId('small-budget'), afterSeq: null, maxCandidates: 3, maxBytes: 8,
    })
    expect(candidates.map(c => c.text)).toEqual(['fits'])
  })

  it.each(['remove', 'archive', 'delete'] as const)('settles revoked streams using only visible text on %s', (revocation) => {
    const { store, room, beta, betaBinding, betaRoomSession } = setup()
    projectRoomStreamFrame(store, betaRoomSession, { type: 'start', attemptId: 'body', revision: 1, turn: 1, step: 1 })
    projectRoomStreamFrame(store, betaRoomSession, { type: 'chunk', attemptId: 'body', revision: 2, index: 0, time: 2,
      chunk: { type: 'text-delta', index: 0, text: 'visible' } })
    projectRoomStreamFrame(store, betaRoomSession, { type: 'start', attemptId: 'empty', revision: 3, turn: 1, step: 2 })
    if (revocation === 'remove') removeRoomMember(store, { roomId: room.roomId, botId: beta.botId, expectedVersion: room.version })
    if (revocation === 'delete') store.transact(() => applyRoomBotLifecycle(store, beta.botId, 'permanent_delete'))
    if (revocation === 'archive') {
      store.db.prepare('INSERT INTO turn_bindings VALUES (?, 1, ?, ?)').run(betaBinding.dshSessionId, 'old', '{}')
      const archived = archiveRoom(store, room.roomId, room.version)
      restoreRoom(store, room.roomId, archived.version)
    }
    projectRoomStreamFrame(store, betaRoomSession, { type: 'chunk', attemptId: 'body', revision: 4, index: 1, time: 3,
      chunk: { type: 'text-delta', index: 0, text: ' revoked' } })
    for (const step of [1, 2, 3]) projectRoomSessionEvent(store, betaRoomSession, { seq: 10 + step, type: 'assistant/message',
      data: { turn: 1, step, message: { id: `late-${step}`, content: [{ type: 'text', text: 'revoked' }] } } })
    const { messages } = listRoomMessages(store, { roomId: room.roomId })
    expect(messages).toHaveLength(2)
    expect(messages[0]).toMatchObject({ body: 'visible', finalityState: 'committed_interrupted' })
    expect(messages[1]).toMatchObject({ body: '', finalityState: 'failed' })
    if (revocation === 'delete') expect(messages.map(message => message.authorKind)).toEqual(['deleted_bot_tombstone', 'deleted_bot_tombstone'])
  })

  it('preserves a streaming row and write lease while the native log is unreadable', async () => {
    const { store, native, room, alphaRoomSession } = setup()
    projectRoomStreamFrame(store, alphaRoomSession, { type: 'start', attemptId: 'pending log', revision: 1, turn: 1, step: 1 })
    acquireWriteLease(store, { scopePath: '/project', ownerKind: 'room_member', ownerId: roomTurnLeaseOwner(alphaRoomSession, 1), leaseEpoch: 1 })
    const read = native.readSessionEvents.bind(native)
    native.readSessionEvents = async id => {
      if (id === alphaRoomSession) throw new Error('unreadable JSONL')
      return read(id)
    }
    await recoverRoomProjections(store, native)
    expect(listRoomMessages(store, { roomId: room.roomId }).messages[0]?.finalityState).toBe('streaming')
    expect(listWriteLeases(store)).toHaveLength(1)

    native.readSessionEvents = read
    native.pushSessionEvent(alphaRoomSession, 'turn/end', { turn: 1, reason: { kind: 'aborted' } })
    await recoverRoomProjections(store, native)
    expect(listRoomMessages(store, { roomId: room.roomId }).messages[0]?.finalityState).toBe('failed')
    expect(listWriteLeases(store)).toHaveLength(0)
  })

  it('finds legacy Room replay dependencies in native history without fabricating consumption', () => {
    const { store, room, alphaBinding } = setup()
    const sourceRef = `room:${room.roomId}:msg:old-message`
    const events = [{
      type: 'user/message',
      data: { source: { kind: 'runtime-context', form: 'snapshot', sections: [
        { name: 'exodus:frozen-resources', text: `[Room seq=1 user:user ref=${sourceRef} v2]\nPrior context` },
      ] } },
    }] as unknown as SessionEvent[]
    expect(collectRoomHistoryDependencies(store, alphaBinding.bindingId, events))
      .toEqual([{ sourceRef, contentVersion: 2, fragmentRef: null }])
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM room_consumption_ledger').get()).toEqual({ n: 0 })
  })

  it('tracks bounded summary invalidation, partial consumption idempotency, and fail-closed authorization', async () => {
    const { store, native, alpha, beta, room, alphaBinding, betaBinding } = setup()
    const first = await sendRoomMessage(store, native, undefined, { requestId: 'msg-1', roomId: room.roomId, text: 'ABCDEFGHIJ' })
    if (first.kind !== 'accepted') throw new Error('expected accepted')
    const candidatePort = createRoomContextCandidatePort(store)
    const projection = createRoomConsumptionProjection(store)

    const summary = createRoomSummary(store, {
      requestId: 'sum-1', roomId: room.roomId, generatorBotId: alpha.botId,
      fromSeq: 0, toSeq: 0, sourceMessageIds: [first.message.roomMessageId],
      sourceVersions: { [first.message.roomMessageId]: 1 }, authorityVersion: 1,
      modelContract: { providerId: 'exodus-fake', modelId: 'fake-model', effort: 'low' }, summaryText: 'Summary of msg 1',
    })
    expect(summary.invalidated).toBe(false)

    // Partial delivery [0, 4) plus a dropped fragment: only [0, 4) recorded, [4, 10) stays candidate, replay is idempotent.
    const evidence = {
      contextSnapshotId: contextSnapshotId('snap-1'),
      roomId: asRoomId(room.roomId), botId: asBotId(beta.botId), bindingId: asBindingId(betaBinding.bindingId),
      dshSessionId: betaBinding.dshSessionId, requestId: asRequestId('req-ctx-1'), nativeRequestId: nativeRequestId('nreq-1'),
      nativeTurn: 1, nativeStep: 0, committedAt: Date.now(),
      fragments: [
        {
          sourceRef: `room:${room.roomId}:msg:${first.message.roomMessageId}`, roomMessageId: asRoomMsgId(first.message.roomMessageId),
          summaryId: null, contentVersion: 1, seq: 0, orderIndex: 0, grantVersion: 1, grantRef: 'g-1',
          fragmentRef: 'f-1', deliveredRange: { unit: 'char' as const, start: 0, end: 4, totalLength: 10 },
          trimOutcome: 'partial' as const, deliveredText: 'ABCD', contentRef: null, alayaDeliveryRef: null,
        },
        {
          sourceRef: `room:${room.roomId}:summary:${summary.summaryId}`, roomMessageId: null,
          summaryId: summary.summaryId, contentVersion: 1, seq: 0, orderIndex: 1, grantVersion: 1, grantRef: 'g-2',
          fragmentRef: 'f-2', deliveredRange: null, trimOutcome: 'dropped' as const,
          deliveredText: null, contentRef: null, alayaDeliveryRef: null,
        },
      ],
    }
    for (const wrong of [{ roomId: asRoomId('other-room') }, { botId: asBotId(alpha.botId) }, { dshSessionId: 'another-session' }]) {
      await expect(projection.apply({ ...evidence, ...wrong })).rejects.toThrow(/binding mismatch/)
    }
    const r1 = await projection.apply(evidence)
    const r2 = await projection.apply(evidence)
    expect(r1).toHaveLength(1)
    expect(r2).toHaveLength(1)
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM room_consumption_ledger').get()).toEqual({ n: 1 })

    const nextCandidates = await candidatePort.list({
      roomId: asRoomId(room.roomId), botId: asBotId(beta.botId), bindingId: asBindingId(betaBinding.bindingId),
      requestId: asRequestId('req-ctx-2'), afterSeq: null, maxCandidates: 10, maxBytes: 4096,
    })
    const partialMsg = nextCandidates.find(c => c.candidateKind === 'room_message')
    expect(partialMsg?.text).toBe('EFGHIJ')
    expect(partialMsg?.sourceRange).toEqual({ unit: 'char', start: 4, end: 10, totalLength: 10 })
    expect(nextCandidates.some(c => c.summaryId === summary.summaryId)).toBe(true)

    const secondRange = { unit: 'char' as const, start: 4, end: 6, totalLength: 10 }
    const [second] = await projection.apply({ ...evidence, fragments: [{
      ...evidence.fragments[0]!, deliveredRange: secondRange, deliveredText: 'EF',
    }] })
    expect(second?.coveredRange).toEqual(secondRange)
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM room_consumption_ledger').get()).toEqual({ n: 2 })

    // Correction invalidates the summary.
    await sendRoomMessage(store, native, undefined, {
      requestId: 'msg-fix', roomId: room.roomId, text: 'correction', replyToMessageId: first.message.roomMessageId,
    })
    const afterFix = await candidatePort.list({
      roomId: asRoomId(room.roomId), botId: asBotId(beta.botId), bindingId: asBindingId(betaBinding.bindingId),
      requestId: asRequestId('req-ctx-3'), afterSeq: null, maxCandidates: 10, maxBytes: 4096,
    })
    expect(afterFix.some(c => c.summaryId === summary.summaryId)).toBe(false)
    expect(() => createRoomSummary(store, {
      ...summary, requestId: 'new-stale-summary', sourceVersions: { [first.message.roomMessageId]: 1 },
    })).toThrow(/already has a correction/)

    // §6.1 fail-closed when ContextAuthorizationPort is absent.
    await expect(prepareAuthorizedRoomContext(store, {
      binding: alphaBinding, dshSessionId: alphaBinding.dshSessionId, reqId: 'auth-missing',
      turn: 1, step: 1, contextAuthorization: undefined,
    })).rejects.toThrow(/ContextAuthorizationPort is not installed/)

    // Installed port denial / clean-session enforcement.
    const denyPort: ContextAuthorizationPort = {
      async authorize() {
        return { kind: 'denied', authorityVersion: 2, reason: 'policy denied', deniedSourceRefs: [`room:${room.roomId}:msg:${first.message.roomMessageId}`] }
      },
    }
    await expect(prepareAuthorizedRoomContext(store, {
      binding: alphaBinding, dshSessionId: alphaBinding.dshSessionId, reqId: 'auth-deny',
      turn: 1, step: 1, contextAuthorization: denyPort,
    })).rejects.toThrow(/policy denied/)

    // Removal + permanent delete cleans ledger and tombstones messages.
    removeRoomMember(store, { roomId: room.roomId, botId: beta.botId, expectedVersion: room.version })
    store.transact(() => applyRoomBotLifecycle(store, alpha.botId, 'permanent_delete'))
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM room_consumption_ledger WHERE bot_id = ?').get(alpha.botId)).toEqual({ n: 0 })
    expect(randomUUID()).toBeTruthy()
  })
})
