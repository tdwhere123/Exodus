import { describe, expect, it } from 'vitest'
import {
  HOST_COMMAND_METHODS,
  ROOM_CONTEXT_RANGE_UNITS,
  ROOM_EVENT_TYPES,
  ROOM_LIFECYCLE_STATES,
  ROOM_MEMBER_STATUSES,
  ROOM_MESSAGE_AUTHOR_KINDS,
  ROOM_MESSAGE_FINALITIES,
  botId,
  canTransitionRoomMessageFinality,
  contextSnapshotId,
  delegationChainId,
  deliveryId,
  isRoomEventType,
  isTerminalRoomMessageFinality,
  nativeRequestId,
  parseContextAuthorizationDecision,
  parseContextAuthorizationInput,
  parseContextDeliveryEvidence,
  parseHostRequest,
  parseHostResult,
  parseRoomBoundedSummary,
  parseRoomConsumptionRecord,
  parseRoomContextCandidate,
  parseRoomContextCandidateQuery,
  parseRoomContextSourceRange,
  parseRoomDelegationChain,
  parseRoomDelivery,
  parseRoomEventPayload,
  parseRoomMember,
  parseRoomMentionTarget,
  parseRoomMessage,
  parseRoomReadState,
  parseRoomRecipientContextUsage,
  parseRoomRecipientUsageValue,
  parseRoomRecord,
  parseRoomTargetError,
  requestId,
  roomId,
  roomMessageId,
  roomSummaryId,
  bindingId,
} from '../src/index.ts'

const rId = roomId('room-1')
const b1 = botId('bot-1')
const b2 = botId('bot-2')
const m1 = roomMessageId('rmsg-1')
const m2 = roomMessageId('rmsg-2')
const bind1 = bindingId('bind-1')
const req1 = requestId('req-1')
const del1 = deliveryId('del-1')
const nreq1 = nativeRequestId('nreq-1')
const sum1 = roomSummaryId('rsum-1')
const snap1 = contextSnapshotId('csnap-1')
const chain1 = delegationChainId('dchain-1')

const baseRoom = {
  roomId: rId,
  name: 'Architecture Sync',
  coordinatorBotId: b1,
  coordinatorRoleVersion: 1,
  lifecycleState: 'active' as const,
  version: 0,
  createdAt: 100,
  updatedAt: 100,
}

const baseMember = {
  roomId: rId,
  botId: b1,
  status: 'active' as const,
  roleVersion: 1,
  joinedAt: 100,
  removedAt: null,
}

const baseMessage = {
  roomMessageId: m1,
  roomId: rId,
  seq: 1,
  authorKind: 'user' as const,
  authorId: 'owner',
  replyToMessageId: null,
  body: 'Review the API changes.',
  richAnchors: [],
  contentVersion: 1,
  finalityState: 'committed_complete' as const,
  bindingId: null,
  dshSessionId: null,
  nativeTurn: null,
  nativeStep: null,
  nativeAttemptId: null,
  nativeMessageId: null,
  dshSourceRef: null,
  delegationChainId: null,
  createdAt: 100,
  updatedAt: 100,
}

const baseDelivery = {
  deliveryId: del1,
  requestId: req1,
  roomId: rId,
  roomMessageId: m1,
  recipientBotId: b1,
  bindingId: bind1,
  dshSessionId: 'dsh-room-1',
  nativeRequestId: nreq1,
  coordinatorRoleVersion: 1,
  deliveryState: 'native_accepted' as const,
  receiptRef: 'rec-1',
  retryCount: 0,
  leaseVersion: 1,
  createdAt: 100,
  updatedAt: 110,
}

describe('room collaboration and context authorization protocol', () => {
  it('validates branded Room IDs and domain enums', () => {
    expect(m1).toBe('rmsg-1')
    expect(sum1).toBe('rsum-1')
    expect(snap1).toBe('csnap-1')
    expect(chain1).toBe('dchain-1')
    expect(() => roomMessageId('')).toThrow()
    expect(() => roomSummaryId('')).toThrow()
    expect(() => contextSnapshotId('')).toThrow()
    expect(() => delegationChainId('')).toThrow()

    expect(ROOM_LIFECYCLE_STATES).toEqual(['active', 'archived'])
    expect(ROOM_MEMBER_STATUSES).toEqual(['active', 'removed'])
    expect(ROOM_MESSAGE_AUTHOR_KINDS).toEqual(['user', 'bot', 'deleted_bot_tombstone', 'delegation_notice'])
    expect(ROOM_MESSAGE_FINALITIES).toEqual(['streaming', 'committed_complete', 'committed_interrupted', 'failed'])
    expect(ROOM_CONTEXT_RANGE_UNITS).toEqual(['char', 'byte', 'line'])
  })

  it('parses RoomRecord, RoomMember, RoomMessage, RoomMentionTarget, RoomDelivery, and finality monotonicity', () => {
    expect(parseRoomRecord(baseRoom)).toEqual(baseRoom)
    expect(parseRoomMember(baseMember)).toEqual(baseMember)
    expect(parseRoomMember({ ...baseMember, status: 'removed', removedAt: 200 }).removedAt).toBe(200)
    expect(() => parseRoomMember({ ...baseMember, removedAt: 200 })).toThrow(/removedAt/)
    expect(() => parseRoomMember({ ...baseMember, status: 'removed' })).toThrow(/removedAt/)

    expect(parseRoomMessage(baseMessage)).toEqual(baseMessage)
    expect(() => parseRoomMessage({ ...baseMessage, replyToMessageId: m1 })).toThrow(/reply to itself/)
    expect(() => parseRoomMessage({ ...baseMessage, extra: true })).toThrow(/undeclared/)

    expect(isTerminalRoomMessageFinality('streaming')).toBe(false)
    expect(isTerminalRoomMessageFinality('committed_interrupted')).toBe(true)
    expect(canTransitionRoomMessageFinality('streaming', 'committed_complete')).toBe(true)
    expect(canTransitionRoomMessageFinality('committed_complete', 'streaming')).toBe(false)
    expect(canTransitionRoomMessageFinality('failed', 'committed_complete')).toBe(false)

    expect(parseRoomMentionTarget({ kind: 'bot', botId: b2, label: 'Reviewer' }).kind).toBe('bot')
    expect(parseRoomMentionTarget({ kind: 'file', path: 'packages/protocol/src/room.ts' }).kind).toBe('file')
    expect(() => parseRoomMentionTarget({ kind: 'bot', path: 'foo.ts' })).toThrow()

    expect(parseRoomDelivery(baseDelivery)).toEqual(baseDelivery)
    expect(() => parseRoomDelivery({ ...baseDelivery, receiptRef: null })).toThrow(/receipt evidence/)
    expect(parseRoomDelivery({ ...baseDelivery, retryCount: 4 }).retryCount).toBe(4)
    expect(() => parseRoomDelivery({ ...baseDelivery, retryCount: 5 })).toThrow(/submission limit/)
  })

  it('enforces per-message RoomReadState without maxReadSeq, RoomBoundedSummary, DelegationChain, Usage, and RoomTargetError', () => {
    const readState = { roomId: rId, roomMessageId: m1, seenContentVersion: 2, seenIsFinal: true, updatedAt: 300 }
    expect(parseRoomReadState(readState)).toEqual(readState)
    expect(() => parseRoomReadState({ ...readState, maxReadSeq: 5 })).toThrow(/undeclared field maxReadSeq/)

    const summary = {
      summaryId: sum1,
      roomId: rId,
      fromSeq: 1,
      toSeq: 4,
      sourceMessageIds: [m1, m2],
      sourceVersions: { [m1]: 1, [m2]: 2 },
      correctionMessageIds: [],
      authorityVersion: 3,
      generatorBotId: b1,
      modelContract: { providerId: 'p', modelId: 'm', effort: 'medium' },
      summaryText: 'Discussed API schema.',
      invalidated: false,
      invalidationReason: null,
      createdAt: 400,
    }
    expect(parseRoomBoundedSummary(summary)).toEqual(summary)
    expect(() => parseRoomBoundedSummary({ ...summary, fromSeq: 5, toSeq: 2 })).toThrow(/toSeq/)
    expect(() => parseRoomBoundedSummary({ ...summary, sourceVersions: { [m1]: 1 } })).toThrow(/sourceVersions/)
    expect(() => parseRoomBoundedSummary({ ...summary, invalidated: true })).toThrow(/invalidationReason/)
    expect(() => parseRoomBoundedSummary({ ...summary, sourceVersions: JSON.parse('{"__proto__":1,"rmsg-1":1,"rmsg-2":2}') })).toThrow(/invalid map key/)

    const chain = {
      chainId: chain1,
      roomId: rId,
      rootUserRequestId: req1,
      rootRoomMessageId: m1,
      parentChainId: null,
      depth: 2,
      totalDispatches: 4,
      maxDepth: 2,
      maxTotalDispatches: 6,
      status: 'stopped_limit_reached' as const,
      createdAt: 100,
      updatedAt: 200,
    }
    expect(parseRoomDelegationChain(chain).status).toBe('stopped_limit_reached')
    expect(() => parseRoomDelegationChain({ ...chain, status: 'active', depth: 3 })).toThrow(/limits/)

    expect(parseRoomRecipientUsageValue({
      kind: 'known',
      pressureTokens: 1200,
      inputTokens: 1000,
      outputTokens: 200,
      totalTokens: 1200,
      cacheReadTokens: 400,
      cacheWriteTokens: null,
    }).kind).toBe('known')
    expect(parseRoomRecipientUsageValue({ kind: 'unknown', reason: 'session_not_initialized' }).kind).toBe('unknown')
    expect(() => parseRoomRecipientUsageValue({ kind: 'unknown', reason: 'no_requests_yet', totalTokens: 0 })).toThrow(/undeclared/)
    expect(() => parseRoomRecipientContextUsage({
      botId: b1,
      bindingId: null,
      dshSessionId: null,
      usage: { kind: 'known', pressureTokens: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: null, cacheWriteTokens: null },
      contextWindow: null,
    })).toThrow(/uninitialized/)

    const targetError = {
      kind: 'room_target_invalid' as const,
      roomId: rId,
      allInvalid: false,
      invalidTargets: [{ botId: b2, label: 'RetiredBot', reason: 'bot_archived' as const }],
      message: 'Target bot is archived',
    }
    expect(parseRoomTargetError(targetError)).toEqual(targetError)
    expect(() => parseRoomTargetError({ ...targetError, invalidTargets: [] })).toThrow(/at least one/)
    expect(() => parseRoomTargetError({ ...targetError, invalidTargets: [{ botId: null, label: null, reason: 'bot_deleted' }] })).toThrow(/requires botId/)
  })

  it('validates ContextAuthorization, ContextDeliveryEvidence, and RoomConsumptionRecord invariants', () => {
    const range = { unit: 'char' as const, start: 0, end: 50, totalLength: 100 }
    expect(parseRoomContextSourceRange(range)).toEqual(range)
    expect(() => parseRoomContextSourceRange({ unit: 'char', start: 60, end: 50, totalLength: 100 })).toThrow(/end/)
    expect(() => parseRoomContextSourceRange({ unit: 'char', start: 0, end: 50, totalLength: 40 })).toThrow(/totalLength/)

    const candidate = {
      candidateKind: 'room_message' as const,
      roomId: rId,
      roomMessageId: m1,
      summaryId: null,
      sourceRef: 'room:room-1:msg:rmsg-1',
      contentVersion: 1,
      seq: 1,
      authorKind: 'bot' as const,
      authorId: b2,
      fragmentRef: 'frag-1',
      sourceRange: range,
      text: 'Partial slice from bot-2',
      summaryRef: null,
      coveredSourceMessageIds: [m1],
      createdAt: 100,
    }
    expect(parseRoomContextCandidate(candidate)).toEqual(candidate)
    expect(() => parseRoomContextCandidate({ ...candidate, text: null })).toThrow(/text or summaryRef/)
    expect(parseRoomContextCandidateQuery({ roomId: rId, botId: b1, bindingId: bind1, requestId: req1, afterSeq: 0, maxCandidates: 20, maxBytes: 8192 }).maxCandidates).toBe(20)

    expect(parseContextAuthorizationInput({
      principalBotId: b1,
      roomId: rId,
      bindingId: bind1,
      dshSessionId: 'dsh-1',
      requestId: req1,
      turn: 1,
      step: 0,
      audienceBotIds: [b1, b2],
      candidates: [candidate],
      historyDependencies: [{ sourceRef: candidate.sourceRef, contentVersion: 1, fragmentRef: 'frag-1' }],
    }).turn).toBe(1)

    expect(parseContextAuthorizationDecision({
      kind: 'requires_clean_session',
      authorityVersion: 4,
      reason: 'member removed from room',
      invalidatedSourceRefs: [candidate.sourceRef],
    }).kind).toBe('requires_clean_session')
    expect(() => parseContextAuthorizationDecision({
      kind: 'requires_clean_session',
      authorityVersion: 4,
      reason: 'revoked',
      invalidatedSourceRefs: [],
    })).toThrow(/invalidatedSourceRefs/)

    const evidence = {
      contextSnapshotId: snap1,
      roomId: rId,
      botId: b1,
      bindingId: bind1,
      dshSessionId: 'dsh-1',
      requestId: req1,
      nativeRequestId: nreq1,
      nativeTurn: 1,
      nativeStep: 0,
      fragments: [
        {
          sourceRef: candidate.sourceRef,
          roomMessageId: m1,
          summaryId: null,
          contentVersion: 1,
          seq: 1,
          orderIndex: 0,
          grantVersion: 4,
          grantRef: 'grant-1',
          fragmentRef: 'frag-1',
          deliveredRange: range,
          trimOutcome: 'partial' as const,
          deliveredText: 'Partial slice from bot-2',
          contentRef: null,
          alayaDeliveryRef: null,
        },
        {
          sourceRef: 'room:room-1:msg:rmsg-2',
          roomMessageId: m2,
          summaryId: null,
          contentVersion: 1,
          seq: 2,
          orderIndex: 1,
          grantVersion: 4,
          grantRef: 'grant-2',
          fragmentRef: 'frag-2',
          deliveredRange: null,
          trimOutcome: 'dropped' as const,
          deliveredText: null,
          contentRef: null,
          alayaDeliveryRef: null,
        },
      ],
      committedAt: 500,
    }
    expect(parseContextDeliveryEvidence(evidence).fragments).toHaveLength(2)
    expect(() => parseContextDeliveryEvidence({
      ...evidence,
      fragments: [{ ...evidence.fragments[1], deliveredRange: range }],
    })).toThrow(/deliveredRange/)

    expect(parseRoomConsumptionRecord({
      contextSnapshotId: snap1,
      roomId: rId,
      botId: b1,
      bindingId: bind1,
      requestId: req1,
      nativeTurn: 1,
      nativeStep: 0,
      sourceRef: candidate.sourceRef,
      roomMessageId: m1,
      summaryId: null,
      contentVersion: 1,
      seq: 1,
      fragmentRef: 'frag-1',
      coveredRange: range,
      state: 'verified_consumed',
      recordedAt: 501,
    }).state).toBe('verified_consumed')
    expect(() => parseRoomConsumptionRecord({
      contextSnapshotId: snap1,
      roomId: rId,
      botId: b1,
      bindingId: bind1,
      requestId: req1,
      nativeTurn: 1,
      nativeStep: 0,
      sourceRef: candidate.sourceRef,
      roomMessageId: m1,
      summaryId: null,
      contentVersion: 1,
      seq: 1,
      fragmentRef: 'frag-1',
      coveredRange: null,
      state: 'verified_consumed',
      recordedAt: 501,
    })).toThrow(/coveredRange/)
  })

  it('validates Room RPC codecs, Room events, resync snapshots, and prototype-key rejection', () => {
    for (const method of [
      'createRoom', 'getRoom', 'listRooms', 'addRoomMember', 'removeRoomMember',
      'handoffCoordinator', 'archiveRoom', 'restoreRoom', 'sendRoomMessage',
      'cancelRoomDelivery', 'markRoomRead', 'roomMessages', 'roomContextUsage', 'createRoomSummary',
    ] as const) {
      expect(HOST_COMMAND_METHODS).toContain(method)
    }

    expect(parseHostRequest('createRoom', { requestId: req1, name: 'Design', initialBotIds: [b1, b2], coordinatorBotId: b1 }).name).toBe('Design')
    expect(parseHostResult('createRoom', { room: baseRoom, members: [baseMember] }).room.roomId).toBe(rId)
    expect(() => parseHostResult('getRoom', { room: baseRoom, members: [{ ...baseMember, roomId: 'room-other' }] })).toThrow(/mismatch/)

    expect(parseHostRequest('removeRoomMember', { roomId: rId, botId: b1, expectedVersion: 0, nextCoordinatorBotId: b2 }).nextCoordinatorBotId).toBe(b2)
    expect(parseHostRequest('removeRoomMember', { roomId: rId, botId: b1, expectedVersion: 0, nextCoordinatorBotId: null }).nextCoordinatorBotId).toBeNull()
    expect(parseHostRequest('handoffCoordinator', { roomId: rId, nextCoordinatorBotId: b2, expectedVersion: 0 }).nextCoordinatorBotId).toBe(b2)
    expect(() => parseHostRequest('archiveRoom', { roomId: rId })).toThrow()
    expect(parseHostResult('restoreRoom', baseRoom).lifecycleState).toBe('active')

    expect(parseHostRequest('sendRoomMessage', {
      requestId: req1,
      roomId: rId,
      text: '@bot-2 check @README.md',
      mentions: [{ kind: 'bot', botId: b2, label: 'Bot Two' }, { kind: 'file', path: 'README.md' }],
      replyToMessageId: null,
    }).mentions).toHaveLength(2)
    expect(parseHostResult('sendRoomMessage', { kind: 'accepted', message: baseMessage, deliveries: [baseDelivery] }).kind).toBe('accepted')
    expect(parseHostResult('sendRoomMessage', {
      kind: 'rejected_targets',
      error: { kind: 'room_target_invalid', roomId: rId, allInvalid: true, invalidTargets: [{ botId: b2, label: null, reason: 'bot_deleted' }], message: 'deleted' },
    }).kind).toBe('rejected_targets')
    expect(() => parseHostResult('sendRoomMessage', { kind: 'accepted', message: baseMessage, deliveries: [] })).toThrow(/at least one delivery/)

    expect(parseHostRequest('cancelRoomDelivery', { roomId: rId, roomMessageId: m1, deliveryId: null }).roomMessageId).toBe(m1)
    expect(parseHostResult('cancelRoomDelivery', { cancelledDeliveryIds: [], alreadyClaimedDeliveryIds: [del1], deliveries: [baseDelivery] }).alreadyClaimedDeliveryIds).toEqual([del1])

    expect(parseHostRequest('markRoomRead', { roomId: rId, roomMessageId: m1, seenContentVersion: 1, seenIsFinal: true }).seenIsFinal).toBe(true)
    expect(() => parseHostRequest('markRoomRead', { roomId: rId, roomMessageId: m1, seenContentVersion: 1, seenIsFinal: true, maxReadSeq: 1 })).toThrow(/undeclared/)
    expect(parseHostResult('markRoomRead', { roomId: rId, roomMessageId: m1, seenContentVersion: 1, seenIsFinal: true, updatedAt: 200 }).seenContentVersion).toBe(1)

    expect(parseHostRequest('roomMessages', { roomId: rId, afterSeq: 0, limit: 50 }).limit).toBe(50)
    expect(parseHostResult('roomMessages', { messages: [baseMessage], deliveries: [baseDelivery], readStates: [], hasMore: false }).hasMore).toBe(false)

    expect(parseHostRequest('roomContextUsage', { roomId: rId, mentionedBotIds: [b1, b2] }).mentionedBotIds).toHaveLength(2)
    expect(parseHostResult('roomContextUsage', {
      roomId: rId,
      recipients: [{ botId: b1, bindingId: null, dshSessionId: null, usage: { kind: 'unknown', reason: 'session_not_initialized' }, contextWindow: null }],
    }).recipients).toHaveLength(1)

    expect(() => parseHostRequest('createRoom', JSON.parse('{"requestId":"r1","name":"R","__proto__":{}}'))).toThrow(/undeclared/)

    for (const eventType of ROOM_EVENT_TYPES) expect(isRoomEventType(eventType)).toBe(true)
    expect(parseRoomEventPayload('room/created', { roomId: rId, coordinatorBotId: b1, version: 0 }).roomId).toBe(rId)
    expect(() => parseRoomEventPayload('room/delivery_updated', {
      roomId: rId, roomMessageId: m1, deliveryId: del1, recipientBotId: b1, deliveryState: 'native_accepted', receiptRef: null,
    })).toThrow(/receipt evidence/)

    const resync = {
      kind: 'resync',
      snapshot: {
        instanceId: 'inst-1',
        nextSeq: 1,
        bots: [],
        settings: { primaryBotId: null, permissionPresetRef: 'default', globalEmergencyStop: false, version: 0 },
        bindings: [],
        alerts: {},
        messages: [],
        deliveries: [],
        rooms: [baseRoom],
        roomMembers: [baseMember],
        roomMessages: [baseMessage],
        roomDeliveries: [baseDelivery],
        roomReadStates: [{ roomId: rId, roomMessageId: m1, seenContentVersion: 1, seenIsFinal: true, updatedAt: 100 }],
      },
    }
    expect(parseHostResult('events', resync).kind).toBe('resync')
    expect(() => parseHostResult('events', { ...resync, extra: true })).toThrow(/undeclared/)
    expect(() => parseHostResult('events', { ...resync, snapshot: { ...resync.snapshot, constructor: {} } })).toThrow(/undeclared/)
    expect(() => parseHostResult('events', { ...resync, snapshot: { ...resync.snapshot, alerts: JSON.parse('{"__proto__":{}}') } })).toThrow(/map key/)
    const page = { kind: 'seq', instanceId: 'inst-1', nextSeq: 1, events: [{ seq: 1, createdAt: 0, type: 'other', payload: {} }] }
    expect(parseHostResult('events', page).kind).toBe('seq')
    expect(() => parseHostResult('events', { ...page, events: [{ ...page.events[0], prototype: {} }] })).toThrow(/undeclared/)
    expect(() => parseHostResult('events', Object.assign(Object.create({ kind: 'seq' }), { ...page }))).toThrow(/plain object/)
  })
})
