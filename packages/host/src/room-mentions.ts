import { botId, type RoomMentionTarget, type RoomRecord, type RoomTargetError, type RoomTargetFailure } from '@exodus/protocol'
import { denied, HostError } from './errors.ts'
import { getBot } from './identity.ts'
import { listRoomMembers, requireActiveRoomMember } from './rooms.ts'
import type { HostStore } from './store.ts'

export type RoomSendTargetInput = { readonly text: string, readonly mentions?: readonly RoomMentionTarget[] }
export type RoomSendTargetResult =
  | { readonly kind: 'ok', readonly botIds: readonly string[], readonly files: readonly Extract<RoomMentionTarget, { kind: 'file' }>[], readonly usesCoordinator: boolean }
  | { readonly kind: 'rejected', readonly error: RoomTargetError }
const TOKEN = /[A-Za-z0-9][A-Za-z0-9._/-]*/

export function parseRoomMentionText(text: string): RoomMentionTarget[] {
  const mentions: RoomMentionTarget[] = []
  let i = 0
  while (i < text.length) {
    if (isLineStart(text, i)) {
      const fenceEnd = skipFencedBlock(text, i)
      if (fenceEnd !== i) { i = fenceEnd; continue }
      if (isBlockQuoteLine(text, i)) { i = skipLine(text, i); continue }
    }
    const ticks = countTicks(text, i)
    if (ticks > 0) {
      const close = findClosingTicks(text, i + ticks, ticks)
      i = close === -1 ? i + ticks : close + ticks
      continue
    }
    if (text[i] === '@' && isMentionBoundary(text, i)) {
      const match = TOKEN.exec(text.slice(i + 1))
      if (match !== null && match.index === 0) {
        mentions.push(toMention(stripTrailingDot(match[0])))
        i += 1 + match[0].length
        continue
      }
    }
    i += 1
  }
  return mentions
}
export function resolveRoomSendTargets(
  store: HostStore, room: RoomRecord, input: RoomSendTargetInput,
): RoomSendTargetResult {
  const mentions = input.mentions ?? parseRoomMentionText(input.text)
  const files = mentions.filter(item => item.kind === 'file')
  const bots = mentions.filter(item => item.kind === 'bot')
  const members = listRoomMembers(store, room.roomId)
  const explicit = input.mentions === undefined
    ? bots.map(item => ({ ...item, botId: resolveParsedBotId(store, members, item.botId) }))
    : bots
  if (explicit.length === 0) {
    if (room.coordinatorBotId === null) throw denied('room has no active coordinator')
    try { requireActiveRoomMember(store, room.roomId, room.coordinatorBotId) }
    catch { throw denied('room has no active coordinator') }
    return { kind: 'ok', botIds: [room.coordinatorBotId], files, usesCoordinator: true }
  }
  const invalidTargets: RoomTargetFailure[] = []
  const botIds: string[] = []
  const seen = new Set<string>()
  for (const mention of explicit) {
    const failure = classifyBotTarget(store, members, mention.botId)
    if (failure !== undefined) {
      invalidTargets.push({ botId: botId(mention.botId), label: mention.label ?? mention.botId, reason: failure })
      continue
    }
    if (seen.has(mention.botId)) continue
    seen.add(mention.botId)
    botIds.push(mention.botId)
  }
  if (invalidTargets.length > 0) {
    return {
      kind: 'rejected',
      error: {
        kind: 'room_target_invalid',
        roomId: room.roomId,
        allInvalid: botIds.length === 0,
        invalidTargets,
        message: 'one or more room mention targets are invalid',
      },
    }
  }
  return { kind: 'ok', botIds, files, usesCoordinator: false }
}
function resolveParsedBotId(
  store: HostStore, members: readonly { botId: string }[], token: string,
): string {
  if (members.some(member => member.botId === token)) return token
  const named = members.filter(member => {
    try { return getBot(store, member.botId).name === token } catch { return false }
  })
  return named.length === 1 ? named[0]!.botId : token
}
function classifyBotTarget(store: HostStore, members: ReturnType<typeof listRoomMembers>, botId: string): RoomTargetFailure['reason'] | undefined {
  try {
    const bot = getBot(store, botId)
    if (bot.lifecycleState === 'deleted_tombstone') return 'bot_deleted'
    if (bot.lifecycleState !== 'active') return 'bot_archived'
  } catch (error) {
    if (error instanceof HostError && error.code === 'not_found') return 'bot_not_found'
    throw error
  }
  const member = members.find(row => row.botId === botId)
  if (member === undefined || member.status !== 'active') return 'not_room_member'
  return undefined
}
function toMention(token: string): RoomMentionTarget {
  if (token.includes('/') || token.includes('\\') || /\.[A-Za-z0-9]{1,8}$/.test(token)) {
    return { kind: 'file', path: token, label: token }
  }
  return { kind: 'bot', botId: botId(token), label: token }
}
function stripTrailingDot(token: string): string {
  return /\.[A-Za-z0-9]{1,8}$/.test(token) ? token : token.replace(/\.+$/, '')
}
function isLineStart(text: string, i: number): boolean {
  return i === 0 || text[i - 1] === '\n'
}
function isBlockQuoteLine(text: string, i: number): boolean {
  return /^( {0,3})>/.test(text.slice(i, text.indexOf('\n', i) === -1 ? text.length : text.indexOf('\n', i)))
}
function skipLine(text: string, i: number): number {
  const nl = text.indexOf('\n', i)
  return nl === -1 ? text.length : nl + 1
}
function skipFencedBlock(text: string, start: number): number {
  const nl = text.indexOf('\n', start)
  const header = text.slice(start, nl === -1 ? text.length : nl)
  const open = /^( {0,3})(`{3,}|~{3,})/.exec(header)
  if (open === null) return start
  const marker = open[2]!, char = marker[0]!, min = marker.length
  let i = nl === -1 ? text.length : nl + 1
  while (i < text.length) {
    const end = text.indexOf('\n', i)
    const line = text.slice(i, end === -1 ? text.length : end)
    const close = /^( {0,3})(`{3,}|~{3,})\s*$/.exec(line)
    if (close !== null && close[2]![0] === char && close[2]!.length >= min) return end === -1 ? text.length : end + 1
    if (end === -1) return text.length
    i = end + 1
  }
  return text.length
}
function countTicks(text: string, i: number): number {
  if (text[i] !== '`') return 0
  let n = 0
  while (text[i + n] === '`') n += 1
  return n
}
function findClosingTicks(text: string, from: number, ticks: number): number {
  let i = from
  while (i < text.length) {
    const at = text.indexOf('`', i)
    if (at === -1) return -1
    const run = countTicks(text, at)
    if (run === ticks) return at
    i = at + run
  }
  return -1
}
function isMentionBoundary(text: string, at: number): boolean {
  if (at === 0) return true
  const prev = text[at - 1]!
  return /[\s([{<"']/.test(prev)
}
