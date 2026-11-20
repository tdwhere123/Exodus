import {
  bindingId as toBindingId,
  botId as toBotId,
  deliveryId as toDeliveryId,
  nativeRequestId as toNativeRequestId,
  requestId as toRequestId,
  roomId as toRoomId,
  roomMessageId as toRoomMessageId,
  type CancelRoomDeliveryResult,
  type DeliveryId,
  type QueueSnapshot,
  type RoomDelivery,
  type RoomMentionTarget,
  type RoomMessage,
  type RoomMessagesPage,
  type SendCommand,
  type SendReceipt,
  type SendRoomMessageResult,
  type StopReceipt,
} from '@exodus/protocol'
import type { MockHostState, MockSessionQueueState } from './mock-host-state.ts'

export type MockSessionCommandMethod =
  | 'send'
  | 'reconcile'
  | 'queue'
  | 'editQueued'
  | 'removeQueued'
  | 'stop'
  | 'sendRoomMessage'
  | 'cancelRoomDelivery'
  | 'roomMessages'

const SESSION_METHODS = new Set<string>([
  'send',
  'reconcile',
  'queue',
  'editQueued',
  'removeQueued',
  'stop',
  'sendRoomMessage',
  'cancelRoomDelivery',
  'roomMessages',
])

export function isMockSessionCommand(method: string): method is MockSessionCommandMethod {
  return SESSION_METHODS.has(method)
}

function getOrCreateQueue(state: MockHostState, bindingId: string): MockSessionQueueState {
  let queue = state.queuesByBinding.get(bindingId)
  if (!queue) {
    queue = { agentStatus: 'idle', activeTurn: null, items: [] }
    state.queuesByBinding.set(bindingId, queue)
  }
  return queue
}

function resolveBindingSessionId(state: MockHostState, bindingId: string): string {
  return state.bindings.find(b => b.bindingId === bindingId)?.dshSessionId ?? `dsh-${bindingId}`
}

export function handleMockSessionCommand(
  state: MockHostState,
  method: MockSessionCommandMethod,
  req: Record<string, unknown>,
): unknown {
  switch (method) {
    case 'send': {
      const cmd = req as unknown as SendCommand
      const existing = state.sendReceiptsByRequestId.get(cmd.requestId)
      if (existing) return existing

      const bot = state.bots.find(b => b.botId === cmd.botId)
      if (!bot || bot.readinessState !== 'ready') throw new Error('Bot model is not ready')
      const resolvedBinding = cmd.bindingId
        ? state.bindings.find(b => b.bindingId === cmd.bindingId)
        : state.bindings.find(b => b.botId === bot.botId && b.kind === 'bot_main')
      const targetBindingId = resolvedBinding?.bindingId ?? cmd.bindingId ?? `bind-${bot.botId}`
      const targetSessionId = resolvedBinding?.dshSessionId ?? `dsh-${bot.botId}`
      const queue = getOrCreateQueue(state, targetBindingId)

      if (cmd.executionOverride && resolvedBinding && resolvedBinding.kind !== 'bot_fork') {
        throw new Error('executionOverride is only permitted on bot_fork bindings')
      }

      if (cmd.mode === 'steer') {
        if (queue.agentStatus !== 'running' || queue.activeTurn === null || cmd.targetTurn !== queue.activeTurn) {
          throw new Error('Steer target Turn is no longer current')
        }
        if (cmd.cwd !== undefined || (cmd.fileRefs?.length ?? 0) > 0) {
          throw new Error('Steer cannot change execution resources')
        }
      }

      const now = Date.now()
      const override = cmd.executionOverride
      const fileRefs = (cmd.fileRefs ?? []).map(ref => ({ path: ref.path, version: 'mock-v1' }))

      if (cmd.mode !== 'steer' && queue.agentStatus === 'running') {
        queue.items.push({
          itemId: `q-${now}-${state.nextSeq()}`,
          target: 'next-turn',
          text: cmd.text,
          version: 1,
        })
      }

      const receipt: SendReceipt = {
        requestId: cmd.requestId,
        bindingId: targetBindingId,
        dshSessionId: targetSessionId,
        nativeRequestId: `native-${now}`,
        snapshot: {
          providerId: override?.providerId ?? bot.defaultProviderId ?? 'deepseek',
          modelId: override?.modelId ?? bot.defaultModelId ?? 'deepseek-chat',
          effort: override ? (override.effort ?? null) : (bot.defaultEffort ?? 'medium'),
          cwd: cmd.cwd ?? resolvedBinding?.cwd ?? null,
          fileRefs,
          bindingId: targetBindingId,
          coordinatorRoleVersion: null,
          ...(cmd.mode === 'steer' && cmd.targetTurn !== undefined ? { steerTargetTurn: cmd.targetTurn } : {}),
        },
        deliveryState: 'native_accepted',
        receiptRef: `rcpt-${now}`,
      }
      state.sendReceiptsByRequestId.set(cmd.requestId, receipt)
      state.deliveries.push({
        requestId: receipt.requestId,
        bindingId: receipt.bindingId,
        deliveryState: receipt.deliveryState,
        receiptRef: receipt.receiptRef,
      })
      state.appendEvent('send/accepted', { requestId: receipt.requestId, bindingId: receipt.bindingId })
      return receipt
    }

    case 'reconcile': {
      const requestId = String(req.requestId)
      const receipt = state.sendReceiptsByRequestId.get(requestId)
      if (!receipt) throw new Error(`request "${requestId}" is not accepted`)
      return receipt
    }

    case 'queue': {
      const targetBindingId = String(req.bindingId ?? 'bind-moss')
      const queue = getOrCreateQueue(state, targetBindingId)
      const result: QueueSnapshot = {
        sessionId: resolveBindingSessionId(state, targetBindingId),
        bindingId: targetBindingId,
        agentStatus: queue.agentStatus,
        activeTurn: queue.agentStatus === 'running' ? (queue.activeTurn ?? 1) : null,
        remaining: queue.items.map(item => ({ ...item })),
      }
      return result
    }

    case 'editQueued': {
      const targetBindingId = String(req.bindingId)
      const itemId = String(req.itemId)
      const expectedVersion = Number(req.expectedVersion)
      const text = String(req.text)
      if (!text.trim()) throw new Error('queued text must not be empty')
      const queue = getOrCreateQueue(state, targetBindingId)
      const idx = queue.items.findIndex(item => item.itemId === itemId)
      if (idx < 0) throw new Error('queued item has already started processing')
      const current = queue.items[idx]!
      if (current.target !== 'next-turn') throw new Error('only unclaimed next-turn text can be edited')
      if (current.version !== expectedVersion) throw new Error('queued item version conflict')
      const nextVersion = current.version + 1
      queue.items[idx] = { ...current, text, version: nextVersion }
      return nextVersion
    }

    case 'removeQueued': {
      const targetBindingId = String(req.bindingId)
      const itemId = String(req.itemId)
      const expectedVersion = Number(req.expectedVersion)
      const queue = getOrCreateQueue(state, targetBindingId)
      const idx = queue.items.findIndex(item => item.itemId === itemId)
      if (idx < 0) throw new Error('queued item has already started processing')
      if (queue.items[idx]!.version !== expectedVersion) throw new Error('queued item version conflict')
      queue.items.splice(idx, 1)
      return null
    }

    case 'stop': {
      const targetBindingId = String(req.bindingId)
      const requestedTurn = Number(req.turn)
      const queue = getOrCreateQueue(state, targetBindingId)
      const wasRunning = queue.agentStatus === 'running'
      if (wasRunning && queue.activeTurn !== null && requestedTurn !== queue.activeTurn) {
        throw new Error('stop target Turn is no longer current')
      }
      queue.agentStatus = 'idle'
      queue.activeTurn = null
      const result: StopReceipt = {
        remaining: queue.items.length,
        stoppedTurn: null,
        result: wasRunning ? 'cancellation_requested' : 'idle',
      }
      state.appendEvent('turn/stop', {
        bindingId: targetBindingId,
        remaining: result.remaining,
        result: result.result,
        turn: requestedTurn,
      })
      return result
    }

    case 'roomMessages': {
      const targetRoomId = String(req.roomId)
      const page: RoomMessagesPage = {
        messages: state.roomMessages.filter(m => m.roomId === targetRoomId),
        deliveries: state.roomDeliveries.filter(d => d.roomId === targetRoomId),
        readStates: state.roomReadStates.filter(r => r.roomId === targetRoomId),
        hasMore: false,
      }
      return page
    }

    case 'sendRoomMessage': {
      const now = Date.now()
      const requestIdStr = String(req.requestId)
      const targetRoomId = toRoomId(String(req.roomId))

      const existingDeliveries = state.roomDeliveries.filter(d => d.requestId === requestIdStr)
      if (existingDeliveries.length > 0) {
        const existingMsg = state.roomMessages.find(m => m.roomMessageId === existingDeliveries[0]!.roomMessageId)
        if (existingMsg) {
          return { kind: 'accepted', message: existingMsg, deliveries: existingDeliveries } satisfies SendRoomMessageResult
        }
      }

      const room = state.rooms.find(r => r.roomId === targetRoomId)
      const activeMembers = state.roomMembers
        .filter(m => m.roomId === targetRoomId && m.status === 'active')
        .map(m => m.botId)
      const mentions = (req.mentions as readonly RoomMentionTarget[] | undefined) ?? []
      const mentionedBotIds = mentions
        .filter((m): m is Extract<RoomMentionTarget, { kind: 'bot' }> => m.kind === 'bot')
        .map(m => m.botId)
      const recipientIds = mentionedBotIds.length > 0
        ? [...new Set(mentionedBotIds)]
        : room?.coordinatorBotId
          ? [room.coordinatorBotId]
          : activeMembers.slice(0, 1)

      if (recipientIds.length === 0) {
        const rejected: SendRoomMessageResult = {
          kind: 'rejected_targets',
          error: {
            kind: 'room_target_invalid',
            roomId: targetRoomId,
            allInvalid: true,
            invalidTargets: [{ botId: null, label: null, reason: 'no_coordinator' }],
            message: 'Room has no active coordinator or target members',
          },
        }
        return rejected
      }

      const nextRoomSeq = state.roomMessages
        .filter(m => m.roomId === targetRoomId)
        .reduce((max, m) => Math.max(max, m.seq), 0) + 1
      const msgId = toRoomMessageId(`rm-${now}-${nextRoomSeq}`)
      const msg: RoomMessage = {
        roomMessageId: msgId,
        roomId: targetRoomId,
        seq: nextRoomSeq,
        authorKind: 'user',
        authorId: 'owner',
        replyToMessageId: typeof req.replyToMessageId === 'string' ? toRoomMessageId(req.replyToMessageId) : null,
        body: String(req.text),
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
        createdAt: now,
        updatedAt: now,
      }
      state.roomMessages.push(msg)

      const deliveries: RoomDelivery[] = recipientIds.map((rid, idx) => {
        const memberBinding = state.bindings.find(
          b => b.roomId === targetRoomId && b.botId === rid && b.kind === 'room_member',
        )
        const bId = toBindingId(memberBinding?.bindingId ?? `bind-room-${targetRoomId}-${rid}`)
        return {
          deliveryId: toDeliveryId(`del-${now}-${idx}`),
          requestId: toRequestId(requestIdStr),
          roomId: targetRoomId,
          roomMessageId: msgId,
          recipientBotId: toBotId(rid),
          bindingId: bId,
          dshSessionId: memberBinding?.dshSessionId ?? `dsh-${bId}`,
          nativeRequestId: toNativeRequestId(`native-${now}-${idx}`),
          coordinatorRoleVersion: room?.coordinatorRoleVersion ?? null,
          deliveryState: 'native_accepted',
          receiptRef: `rcpt-${now}-${idx}`,
          retryCount: 0,
          leaseVersion: 1,
          createdAt: now,
          updatedAt: now,
        }
      })
      state.roomDeliveries.push(...deliveries)
      state.appendEvent('room/message_created', { roomId: targetRoomId, roomMessageId: msgId })
      const accepted: SendRoomMessageResult = { kind: 'accepted', message: msg, deliveries }
      return accepted
    }

    case 'cancelRoomDelivery': {
      const targetRoomId = String(req.roomId)
      const targetMsgId = String(req.roomMessageId)
      const singleDeliveryId = typeof req.deliveryId === 'string' ? req.deliveryId : null
      const now = Date.now()
      const cancelledDeliveryIds: DeliveryId[] = []
      const alreadyClaimedDeliveryIds: DeliveryId[] = []
      const updatedDeliveries: RoomDelivery[] = []

      state.roomDeliveries = state.roomDeliveries.map(delivery => {
        if (delivery.roomId !== targetRoomId || delivery.roomMessageId !== targetMsgId) return delivery
        if (singleDeliveryId && delivery.deliveryId !== singleDeliveryId) return delivery
        if (delivery.deliveryState === 'cancelled' || delivery.deliveryState === 'rejected') {
          updatedDeliveries.push(delivery)
          return delivery
        }
        const alreadyReplyingOrDone = state.roomMessages.some(
          m => m.roomId === targetRoomId
            && m.replyToMessageId === targetMsgId
            && m.bindingId === delivery.bindingId,
        )
        if (alreadyReplyingOrDone) {
          alreadyClaimedDeliveryIds.push(delivery.deliveryId)
          updatedDeliveries.push(delivery)
          return delivery
        }
        const next: RoomDelivery = { ...delivery, deliveryState: 'cancelled', updatedAt: now }
        cancelledDeliveryIds.push(next.deliveryId)
        updatedDeliveries.push(next)
        return next
      })

      if (cancelledDeliveryIds.length > 0) {
        state.appendEvent('room/delivery_updated', {
          roomId: targetRoomId,
          roomMessageId: targetMsgId,
          cancelledDeliveryIds,
        })
      }

      const result: CancelRoomDeliveryResult = {
        cancelledDeliveryIds,
        alreadyClaimedDeliveryIds,
        deliveries: updatedDeliveries,
      }
      return result
    }
  }
}
