import type {
  BotRecord,
  DeliveryState,
  QueueSnapshot,
  RoomDelivery,
  RoomMessage,
} from '@exodus/protocol'

export type RoomDeliveryVisualKind =
  | 'sending'
  | 'reconcile'
  | 'rejected'
  | 'cancelled'
  | 'replying'
  | 'completed'
  | 'interrupted'
  | 'failed'
  | 'waiting'

export interface RoomDeliveryChipView {
  readonly deliveryId: string
  readonly roomId: string
  readonly roomMessageId: string
  readonly recipientBotId: string
  readonly recipientName: string
  readonly bindingId: string
  readonly deliveryState: DeliveryState
  readonly visualKind: RoomDeliveryVisualKind
  readonly label: string
  readonly canCancel: boolean
  readonly canStop: boolean
  readonly activeTurn: number | null
}

function findMatchingReplyMessage(
  delivery: RoomDelivery,
  userMessage: RoomMessage | undefined,
  messages: readonly RoomMessage[],
): RoomMessage | null {
  const direct = messages.filter(
    msg =>
      msg.authorKind === 'bot'
      && msg.bindingId === delivery.bindingId
      && msg.replyToMessageId === delivery.roomMessageId,
  )
  if (direct.length > 0) return direct[direct.length - 1] ?? null

  if (!userMessage) return null
  // Fallback when replyToMessageId is null: match streaming reply from the same binding after userMessage.seq.
  const streamingAfter = messages.filter(
    msg =>
      msg.authorKind === 'bot'
      && msg.bindingId === delivery.bindingId
      && msg.seq > userMessage.seq
      && msg.finalityState === 'streaming',
  )
  return streamingAfter[streamingAfter.length - 1] ?? null
}

export function deriveRoomDeliveryChip(params: {
  readonly delivery: RoomDelivery
  readonly userMessage: RoomMessage | undefined
  readonly messages: readonly RoomMessage[]
  readonly botMap: ReadonlyMap<string, BotRecord>
}): RoomDeliveryChipView {
  const { delivery, userMessage, messages, botMap } = params
  const recipientName = botMap.get(delivery.recipientBotId)?.name ?? delivery.recipientBotId
  const base = {
    deliveryId: delivery.deliveryId,
    roomId: delivery.roomId,
    roomMessageId: delivery.roomMessageId,
    recipientBotId: delivery.recipientBotId,
    recipientName,
    bindingId: delivery.bindingId,
    deliveryState: delivery.deliveryState,
  }

  switch (delivery.deliveryState) {
    case 'pending_dispatch':
      return {
        ...base,
        visualKind: 'sending',
        label: '发送中',
        canCancel: true,
        canStop: false,
        activeTurn: null,
      }
    case 'unknown_pending_reconcile':
      return {
        ...base,
        visualKind: 'reconcile',
        label: '待核实',
        canCancel: true,
        canStop: false,
        activeTurn: null,
      }
    case 'rejected':
      return {
        ...base,
        visualKind: 'rejected',
        label: '未送达',
        canCancel: false,
        canStop: false,
        activeTurn: null,
      }
    case 'cancelled':
      return {
        ...base,
        visualKind: 'cancelled',
        label: '已取消',
        canCancel: false,
        canStop: false,
        activeTurn: null,
      }
    case 'native_accepted': {
      const reply = findMatchingReplyMessage(delivery, userMessage, messages)
      if (reply) {
        if (reply.finalityState === 'streaming') {
          return {
            ...base,
            visualKind: 'replying',
            label: '回复中',
            canCancel: false,
            canStop: true,
            activeTurn: reply.nativeTurn,
          }
        }
        if (reply.finalityState === 'committed_complete') {
          return {
            ...base,
            visualKind: 'completed',
            label: '已完成',
            canCancel: false,
            canStop: false,
            activeTurn: null,
          }
        }
        if (reply.finalityState === 'committed_interrupted') {
          return {
            ...base,
            visualKind: 'interrupted',
            label: '已中断',
            canCancel: false,
            canStop: false,
            activeTurn: null,
          }
        }
        if (reply.finalityState === 'failed') {
          return {
            ...base,
            visualKind: 'failed',
            label: '回复失败',
            canCancel: false,
            canStop: false,
            activeTurn: null,
          }
        }
      }
      return {
        ...base,
        visualKind: 'waiting',
        label: '已接收·等待处理',
        canCancel: true,
        canStop: true,
        activeTurn: null,
      }
    }
  }
}

export function projectRoomDeliveriesByMessage(params: {
  readonly messages: readonly RoomMessage[]
  readonly deliveries: readonly RoomDelivery[]
  readonly botMap: ReadonlyMap<string, BotRecord>
}): Readonly<Record<string, readonly RoomDeliveryChipView[]>> {
  const { messages, deliveries, botMap } = params
  if (deliveries.length === 0) return {}

  const msgById = new Map<string, RoomMessage>(messages.map(m => [m.roomMessageId, m]))
  const grouped: Record<string, RoomDeliveryChipView[]> = {}

  for (const delivery of deliveries) {
    const chip = deriveRoomDeliveryChip({
      delivery,
      userMessage: msgById.get(delivery.roomMessageId),
      messages,
      botMap,
    })
    const bucket = grouped[delivery.roomMessageId] ?? (grouped[delivery.roomMessageId] = [])
    bucket.push(chip)
  }

  return grouped
}

export function mergeRoomDeliveriesById(
  base: readonly RoomDelivery[],
  updates: readonly RoomDelivery[],
): readonly RoomDelivery[] {
  const byId = new Map<string, RoomDelivery>()
  for (const item of base) byId.set(item.deliveryId, item)
  for (const item of updates) {
    const existing = byId.get(item.deliveryId)
    if (!existing || item.updatedAt >= existing.updatedAt) {
      byId.set(item.deliveryId, item)
    }
  }
  return [...byId.values()]
}

/**
 * Resolves the target turn number for stopping one specific Room member's active Turn.
 * Prefers the streaming RoomMessage.nativeTurn for that binding, then falls back to queue.activeTurn.
 */
export function resolveRoomMemberStopTurn(params: {
  readonly chip: Pick<RoomDeliveryChipView, 'bindingId' | 'activeTurn'>
  readonly messages: readonly RoomMessage[]
  readonly queueSnapshot?: QueueSnapshot | null | undefined
}): number | null {
  if (params.chip.activeTurn !== null) return params.chip.activeTurn
  const streamingMsg = [...params.messages]
    .reverse()
    .find(m => m.bindingId === params.chip.bindingId && m.finalityState === 'streaming' && m.nativeTurn !== null)
  if (streamingMsg?.nativeTurn !== null && streamingMsg?.nativeTurn !== undefined) {
    return streamingMsg.nativeTurn
  }
  return params.queueSnapshot?.agentStatus === 'running'
    ? (params.queueSnapshot.activeTurn ?? null)
    : null
}
