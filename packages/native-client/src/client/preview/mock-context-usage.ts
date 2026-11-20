import {
  bindingId, botId, type BindingContextUsage, type HostCommandRequests, type RoomContextUsageResult,
  type RoomRecipientUsageValue,
} from '@exodus/protocol'
import type { MockHostState } from './mock-host-state.ts'

function sampleUsage(inputTokens: number, outputTokens: number, cacheReadTokens: number | null): RoomRecipientUsageValue {
  return {
    kind: 'known', pressureTokens: inputTokens + (cacheReadTokens ?? 0),
    inputTokens, outputTokens, totalTokens: inputTokens + outputTokens,
    cacheReadTokens, cacheWriteTokens: null,
  }
}

const MAIN_FIXTURES: Readonly<Record<string, RoomRecipientUsageValue>> = {
  'bind-moss': sampleUsage(15_300, 620, 3_120),
  'bind-linus': sampleUsage(48_800, 1_200, 4_100),
}

const ROOM_FIXTURES: Readonly<Record<string, RoomRecipientUsageValue>> = {
  'bot-moss': sampleUsage(11_400, 480, 2_900),
  'bot-linus': sampleUsage(27_500, 820, null),
}

export function mockBindingContextUsage(state: MockHostState, targetBindingId: string): BindingContextUsage {
  const binding = state.bindings.find(candidate => candidate.bindingId === targetBindingId)
  if (!binding?.botId || (binding.kind !== 'bot_main' && binding.kind !== 'bot_fork')) {
    throw new Error('binding context usage requires a Main or Fork binding')
  }
  const lastReceipt = state.deliveries.findLast(delivery => delivery.bindingId === binding.bindingId)
  const lastActual = lastReceipt ? { kind: 'unknown', reason: 'usage_unavailable' } as const
    : MAIN_FIXTURES[binding.bindingId] ?? { kind: 'unknown', reason: 'no_requests_yet' }
  return {
    bindingId: binding.bindingId,
    botId: botId(binding.botId),
    sessionKind: binding.kind === 'bot_main' ? 'main' : 'fork',
    lastActual,
    nextEstimate: { kind: 'unknown', reason: 'estimate_not_exposed' },
    contextWindow: lastActual.kind === 'known' ? 64_000 : null,
  }
}

export function mockRoomContextUsage(state: MockHostState, request: HostCommandRequests['roomContextUsage']): RoomContextUsageResult {
  const room = state.rooms.find(candidate => candidate.roomId === request.roomId)
  if (!room) throw new Error('room not found')
  const targets = request.mentionedBotIds?.length ? [...new Set(request.mentionedBotIds)]
    : room.coordinatorBotId ? [room.coordinatorBotId] : []
  return {
    roomId: room.roomId,
    recipients: targets.map(targetBotId => {
      const member = state.roomMembers.some(item => item.roomId === room.roomId && item.botId === targetBotId && item.status === 'active')
      const binding = member ? state.bindings.find(item => item.roomId === room.roomId && item.botId === targetBotId
        && item.kind === 'room_member' && item.status === 'active') : undefined
      const delivery = member ? state.roomDeliveries.findLast(item => item.roomId === room.roomId
        && item.recipientBotId === targetBotId && item.deliveryState === 'native_accepted') : undefined
      const fixture = member && room.roomId === 'room-garden' ? ROOM_FIXTURES[targetBotId] : undefined
      const targetBinding = binding?.bindingId ?? delivery?.bindingId
        ?? (fixture ? `bind-room-${room.roomId}-${targetBotId}` : null)
      const usage: RoomRecipientUsageValue = delivery ? { kind: 'unknown', reason: 'usage_unavailable' }
        : fixture ?? { kind: 'unknown', reason: targetBinding === null ? 'session_not_initialized' : 'no_requests_yet' }
      return {
        botId: botId(targetBotId),
        bindingId: targetBinding === null ? null : bindingId(targetBinding),
        dshSessionId: binding?.dshSessionId ?? delivery?.dshSessionId ?? (targetBinding ? `dsh-${targetBinding}` : null),
        usage,
        contextWindow: usage.kind === 'known' ? 64_000 : null,
      }
    }),
  }
}
