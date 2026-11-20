import {
  botId,
  bindingId,
  parseRoomRecipientContextUsage,
  type BindingContextUsage,
  type RoomContextUsageResult,
  type RoomRecipientContextUsage,
  type RoomRecipientUsageValue,
} from '@exodus/protocol'
import { getBinding } from './bindings.ts'
import { denied } from './errors.ts'
import { parseForkCutPoint } from './fork-session.ts'
import { getBot } from './identity.ts'
import type { NativeRuntime, NativeSessionEvent } from './native-runtime.ts'
import { getRoom } from './rooms.ts'
import type { HostStore } from './store.ts'

type BindingRow = { binding_id: string, dsh_session_id: string }
type RawUsage = {
  inputTokens?: unknown, outputTokens?: unknown, totalTokens?: unknown
  cacheReadTokens?: unknown, cacheWriteTokens?: unknown
}

export async function readBindingUsage(store: HostStore, native: NativeRuntime, bindingId: string): Promise<BindingContextUsage> {
  const binding = getBinding(store, bindingId)
  if (binding.botId === null || (binding.kind !== 'bot_main' && binding.kind !== 'bot_fork')) {
    throw denied('binding context usage requires a Main or Fork binding')
  }
  const forkCut = binding.kind === 'bot_fork' ? parseForkCutPoint(binding.cutPointRef) : undefined
  if (binding.kind === 'bot_fork' && !forkCut) throw denied('binding context usage requires a valid Fork cut point')
  const { usage, window } = await readLatestRequest(native, binding.dshSessionId, forkCut?.cutSeq)
  return {
    bindingId: binding.bindingId,
    botId: botId(binding.botId),
    sessionKind: binding.kind === 'bot_main' ? 'main' : 'fork',
    lastActual: usage,
    nextEstimate: { kind: 'unknown', reason: 'estimate_not_exposed' },
    contextWindow: window ?? null,
  }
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
  const { usage, window } = await readLatestRequest(native, binding.dsh_session_id)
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

async function readLatestRequest(native: NativeRuntime, sessionId: string, inheritedThrough = -1): Promise<ReturnType<typeof foldLatestRequest>> {
  try {
    return foldLatestRequest(await native.readSessionEvents(sessionId), inheritedThrough)
  } catch {
    return { usage: { kind: 'unknown', reason: 'usage_unavailable' }, window: null }
  }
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

function foldLatestRequest(events: readonly NativeSessionEvent[], inheritedThrough: number): {
  usage: RoomRecipientUsageValue, window: number | null | undefined
} {
  let window: number | null | undefined
  let usage: RoomRecipientUsageValue = { kind: 'unknown', reason: 'no_requests_yet' }
  const unavailable = { kind: 'unknown', reason: 'usage_unavailable' } as const
  for (const event of events) {
    // DSH logs context only when it changes. A Fork inherits that baseline,
    // but only events from its own requests can establish actual usage.
    if (event.type === 'request/context') {
      const w = event.data.contextWindow
      window = isNonNegInt(w) && w > 0 ? w : null
      if (event.seq > inheritedThrough) usage = unavailable
    } else if (event.seq <= inheritedThrough) {
      continue
    } else if (event.type === 'step/start' || event.type === 'llm/retry-started') {
      usage = unavailable
    } else if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
      usage = normalizeUsage(event.data.usage) ?? usageFromStream(event.data.stream) ?? unavailable
    }
  }
  return { usage, window: usage.kind === 'unknown' && usage.reason === 'no_requests_yet' ? undefined : window }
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
  if (!isNonNegInt(pressureTokens)) return undefined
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
