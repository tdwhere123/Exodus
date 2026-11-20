import {
  botId,
  bindingId,
  parseRoomRecipientContextUsage,
  type RoomContextUsageResult,
  type RoomRecipientContextUsage,
  type RoomRecipientUsageValue,
} from '@exodus/protocol'
import { getBot } from './identity.ts'
import type { NativeRuntime, NativeSessionEvent } from './native-runtime.ts'
import { getRoom } from './rooms.ts'
import type { HostStore } from './store.ts'

type BindingRow = { binding_id: string, dsh_session_id: string }
type RawUsage = {
  inputTokens?: unknown, outputTokens?: unknown, totalTokens?: unknown
  cacheReadTokens?: unknown, cacheWriteTokens?: unknown
}

export async function roomContextUsage(
  store: HostStore,
  native: NativeRuntime,
  input: { readonly roomId: string, readonly mentionedBotIds?: readonly string[] },
): Promise<RoomContextUsageResult> {
  const { room } = getRoom(store, input.roomId)
  const explicit = input.mentionedBotIds !== undefined && input.mentionedBotIds.length > 0
    ? [...new Set(input.mentionedBotIds)]
    : undefined
  const targetBotIds = explicit ?? (room.coordinatorBotId === null ? [] : [room.coordinatorBotId])
  const recipients: RoomRecipientContextUsage[] = []
  for (const targetBotId of targetBotIds) {
    recipients.push(await readRecipientUsage(store, native, room.roomId, targetBotId))
  }
  return { roomId: room.roomId, recipients }
}

async function readRecipientUsage(
  store: HostStore, native: NativeRuntime, roomId: string, targetBotId: string,
): Promise<RoomRecipientContextUsage> {
  const binding = store.db.prepare(
    `SELECT binding_id, dsh_session_id FROM session_bindings
     WHERE kind = 'room_member' AND room_id = ? AND bot_id = ? AND status = 'active' LIMIT 1`,
  ).get(roomId, targetBotId) as BindingRow | undefined
  if (binding === undefined) {
    return parseRoomRecipientContextUsage({
      botId: botId(targetBotId),
      bindingId: null,
      dshSessionId: null,
      usage: { kind: 'unknown', reason: 'session_not_initialized' },
      contextWindow: await resolveBotModelWindow(store, native, targetBotId),
    })
  }
  let events: readonly NativeSessionEvent[]
  try {
    events = await native.readSessionEvents(binding.dsh_session_id)
  } catch {
    return parseRoomRecipientContextUsage({
      botId: botId(targetBotId),
      bindingId: bindingId(binding.binding_id),
      dshSessionId: binding.dsh_session_id,
      usage: { kind: 'unknown', reason: 'usage_unavailable' },
      contextWindow: null,
    })
  }
  const { usage, window } = foldLatestRequest(events)
  const contextWindow = window ?? (usage.kind === 'unknown' && usage.reason === 'no_requests_yet'
    ? await resolveBotModelWindow(store, native, targetBotId) : null)
  return parseRoomRecipientContextUsage({
    botId: botId(targetBotId),
    bindingId: bindingId(binding.binding_id),
    dshSessionId: binding.dsh_session_id,
    usage,
    contextWindow,
  })
}

async function resolveBotModelWindow(store: HostStore, native: NativeRuntime, targetBotId: string): Promise<number | null> {
  try {
    const bot = getBot(store, targetBotId)
    if (bot.lifecycleState === 'deleted_tombstone' || bot.defaultProviderId === null || bot.defaultModelId === null) {
      return null
    }
    const window = await native.resolveModelContextWindow(bot.defaultProviderId, bot.defaultModelId)
    return typeof window === 'number' && Number.isSafeInteger(window) && window > 0 ? window : null
  } catch {
    return null
  }
}

function foldLatestRequest(events: readonly NativeSessionEvent[]): {
  usage: RoomRecipientUsageValue, window: number | null | undefined
} {
  let window: number | null | undefined
  let usage: RoomRecipientUsageValue = { kind: 'unknown', reason: 'no_requests_yet' }
  const unavailable = { kind: 'unknown', reason: 'usage_unavailable' } as const
  for (const event of events) {
    if (event.type === 'request/context') {
      const w = event.data.contextWindow
      window = isNonNegInt(w) && w > 0 ? w : null
      usage = unavailable
    } else if (event.type === 'step/start' || event.type === 'llm/retry-started') {
      usage = unavailable
    } else if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
      usage = normalizeUsage(event.data.usage) ?? usageFromStream(event.data.stream) ?? unavailable
    }
  }
  return { usage, window }
}

function usageFromStream(stream: unknown): RoomRecipientUsageValue | undefined {
  if (!Array.isArray(stream)) return undefined
  for (let i = stream.length - 1; i >= 0; i -= 1) {
    const entry = stream[i] as { type?: unknown, chunk?: { type?: unknown, usage?: unknown } } | undefined
    if (entry?.type === 'chunk' && entry.chunk?.type === 'usage') {
      const parsed = normalizeUsage(entry.chunk.usage)
      if (parsed !== undefined) return parsed
    }
  }
  return undefined
}

function normalizeUsage(raw: unknown): RoomRecipientUsageValue | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const u = raw as RawUsage
  if (!isNonNegInt(u.inputTokens) || !isNonNegInt(u.outputTokens)) return undefined
  const cacheReadTokens = isNonNegInt(u.cacheReadTokens) ? u.cacheReadTokens : null
  const cacheWriteTokens = isNonNegInt(u.cacheWriteTokens) ? u.cacheWriteTokens : null
  const pressureTokens = u.inputTokens + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0)
  const totalTokens = isNonNegInt(u.totalTokens) ? u.totalTokens : null
  return {
    kind: 'known',
    pressureTokens,
    inputTokens: u.inputTokens,
    outputTokens: u.outputTokens,
    totalTokens,
    cacheReadTokens,
    cacheWriteTokens,
  }
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
