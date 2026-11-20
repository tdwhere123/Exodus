import { describe, expect, it } from 'vitest'
import {
  bindingId,
  botId,
  deliveryId,
  nativeRequestId,
  requestId,
  roomId,
  roomMessageId,
  type BotRecord,
  type QueueSnapshot,
  type RoomDelivery,
  type RoomMessage,
} from '@exodus/protocol'
import {
  deriveRoomDeliveryChip,
  mergeRoomDeliveriesById,
  projectRoomDeliveriesByMessage,
  resolveRoomMemberStopTurn,
} from '../src/client/shell/room-delivery-model.ts'

const BOT_A: BotRecord = {
  botId: botId('bot-a'),
  name: 'Alpha',
  avatarSpec: { kind: 'hue', hueIndex: 0 },
  defaultProviderId: 'deepseek',
  defaultModelId: 'deepseek-chat',
  defaultEffort: 'medium',
  skillFilterPolicy: null,
  readinessState: 'ready',
  lifecycleState: 'active',
  version: 1,
  createdAt: 1,
  updatedAt: 1,
}

const BOT_B: BotRecord = {
  ...BOT_A,
  botId: botId('bot-b'),
  name: 'Beta',
}

const BOT_MAP = new Map<string, BotRecord>([
  [BOT_A.botId, BOT_A],
  [BOT_B.botId, BOT_B],
])

function makeRoomMessage(overrides: Partial<RoomMessage>): RoomMessage {
  return {
    roomMessageId: roomMessageId('rm-1'),
    roomId: roomId('room-1'),
    seq: 1,
    authorKind: 'user',
    authorId: 'owner',
    replyToMessageId: null,
    body: 'hello',
    richAnchors: [],
    contentVersion: 1,
    finalityState: 'committed_complete',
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
    ...overrides,
  }
}

function makeDelivery(overrides: Partial<RoomDelivery>): RoomDelivery {
  return {
    deliveryId: deliveryId('del-a'),
    requestId: requestId('req-1'),
    roomId: roomId('room-1'),
    roomMessageId: roomMessageId('rm-1'),
    recipientBotId: botId('bot-a'),
    bindingId: bindingId('bind-room-a'),
    dshSessionId: 'dsh-room-a',
    nativeRequestId: nativeRequestId('nr-1'),
    coordinatorRoleVersion: 1,
    deliveryState: 'native_accepted',
    receiptRef: 'rcpt-1',
    retryCount: 0,
    leaseVersion: 1,
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  }
}

describe('room delivery projection and per-member stop resolution', () => {
  it('maps every delivery state and streaming/terminal reply finality to exact honest labels', () => {
    const userMsg = makeRoomMessage({ roomMessageId: roomMessageId('rm-1'), seq: 1 })

    expect(deriveRoomDeliveryChip({
      delivery: makeDelivery({ deliveryState: 'pending_dispatch', receiptRef: null }),
      userMessage: userMsg,
      messages: [userMsg],
      botMap: BOT_MAP,
    }).label).toBe('发送中')

    expect(deriveRoomDeliveryChip({
      delivery: makeDelivery({ deliveryState: 'unknown_pending_reconcile', receiptRef: null }),
      userMessage: userMsg,
      messages: [userMsg],
      botMap: BOT_MAP,
    }).label).toBe('待核实')

    expect(deriveRoomDeliveryChip({
      delivery: makeDelivery({ deliveryState: 'rejected', receiptRef: null }),
      userMessage: userMsg,
      messages: [userMsg],
      botMap: BOT_MAP,
    }).label).toBe('未送达')

    expect(deriveRoomDeliveryChip({
      delivery: makeDelivery({ deliveryState: 'cancelled', receiptRef: null }),
      userMessage: userMsg,
      messages: [userMsg],
      botMap: BOT_MAP,
    }).label).toBe('已取消')

    // Accepted with no reply yet => honest "已接收·等待处理" (never guesses queued vs running).
    const waiting = deriveRoomDeliveryChip({
      delivery: makeDelivery({ deliveryState: 'native_accepted' }),
      userMessage: userMsg,
      messages: [userMsg],
      botMap: BOT_MAP,
    })
    expect(waiting.label).toBe('已接收·等待处理')
    expect(waiting.canCancel).toBe(true)

    const streamingReply = makeRoomMessage({
      roomMessageId: roomMessageId('rm-2'),
      seq: 2,
      authorKind: 'bot',
      authorId: 'bot-a',
      replyToMessageId: roomMessageId('rm-1'),
      bindingId: bindingId('bind-room-a'),
      finalityState: 'streaming',
      nativeTurn: 3,
    })
    const replying = deriveRoomDeliveryChip({
      delivery: makeDelivery({ deliveryState: 'native_accepted' }),
      userMessage: userMsg,
      messages: [userMsg, streamingReply],
      botMap: BOT_MAP,
    })
    expect(replying.label).toBe('回复中')
    expect(replying.activeTurn).toBe(3)
    expect(replying.canStop).toBe(true)
    expect(replying.canCancel).toBe(false)

    expect(deriveRoomDeliveryChip({
      delivery: makeDelivery({ deliveryState: 'native_accepted' }),
      userMessage: userMsg,
      messages: [userMsg, { ...streamingReply, finalityState: 'committed_complete' }],
      botMap: BOT_MAP,
    }).label).toBe('已完成')

    expect(deriveRoomDeliveryChip({
      delivery: makeDelivery({ deliveryState: 'native_accepted' }),
      userMessage: userMsg,
      messages: [userMsg, { ...streamingReply, finalityState: 'committed_interrupted' }],
      botMap: BOT_MAP,
    }).label).toBe('已中断')

    expect(deriveRoomDeliveryChip({
      delivery: makeDelivery({ deliveryState: 'native_accepted' }),
      userMessage: userMsg,
      messages: [userMsg, { ...streamingReply, finalityState: 'failed' }],
      botMap: BOT_MAP,
    }).label).toBe('回复失败')
  })

  it('groups multi-recipient deliveries by roomMessageId and merges updates by deliveryId', () => {
    const userMsg = makeRoomMessage({ roomMessageId: roomMessageId('rm-1'), seq: 1 })
    const dA = makeDelivery({ deliveryId: deliveryId('del-a'), recipientBotId: botId('bot-a'), updatedAt: 100 })
    const dB = makeDelivery({
      deliveryId: deliveryId('del-b'),
      recipientBotId: botId('bot-b'),
      bindingId: bindingId('bind-room-b'),
      updatedAt: 100,
    })
    const merged = mergeRoomDeliveriesById([dA, dB], [{ ...dB, deliveryState: 'cancelled', receiptRef: null, updatedAt: 200 }])
    const projected = projectRoomDeliveriesByMessage({
      messages: [userMsg],
      deliveries: merged,
      botMap: BOT_MAP,
    })

    expect(projected['rm-1']?.length).toBe(2)
    expect(projected['rm-1']?.[0]?.recipientName).toBe('Alpha')
    expect(projected['rm-1']?.[1]?.deliveryState).toBe('cancelled')
    expect(projected['rm-1']?.[1]?.label).toBe('已取消')
  })

  it('resolves member stop turn strictly for that binding from streaming nativeTurn or queue activeTurn', () => {
    const otherMemberStreaming = makeRoomMessage({
      roomMessageId: roomMessageId('rm-other'),
      seq: 2,
      authorKind: 'bot',
      authorId: 'bot-b',
      bindingId: bindingId('bind-room-b'),
      finalityState: 'streaming',
      nativeTurn: 9,
    })

    // Must NOT borrow bot-b's streaming turn when stopping bot-a.
    expect(resolveRoomMemberStopTurn({
      chip: { bindingId: 'bind-room-a', activeTurn: null },
      messages: [otherMemberStreaming],
      queueSnapshot: null,
    })).toBeNull()

    const queueForA: QueueSnapshot = {
      sessionId: 'dsh-room-a',
      bindingId: 'bind-room-a',
      agentStatus: 'running',
      activeTurn: 5,
      remaining: [],
    }
    expect(resolveRoomMemberStopTurn({
      chip: { bindingId: 'bind-room-a', activeTurn: null },
      messages: [otherMemberStreaming],
      queueSnapshot: queueForA,
    })).toBe(5)
  })
})
