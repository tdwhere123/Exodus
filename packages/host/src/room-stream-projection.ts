import { randomUUID } from 'node:crypto'
import {
  isTerminalRoomMessageFinality,
  parseRoomMessageFinality,
  parseRoomReadState,
  type RoomMessageFinality,
  type RoomReadState,
  type SessionBinding,
} from '@exodus/protocol'
import { managedBindingBySession } from './bindings.ts'
import { denied, invalid, notFound } from './errors.ts'
import { getBot } from './identity.ts'
import type { NativeAssistantStreamFrame, NativeRuntime, NativeSessionEvent } from './native-runtime.ts'
import { releaseWriteLease, roomTurnLeaseOwner } from './workspace-write-gate.ts'
import type { HostStore } from './store.ts'

export function allocateNextRoomSeq(store: HostStore, roomId: string): number {
  return (store.db.prepare('SELECT COALESCE(MAX(seq), -1) AS seq FROM room_messages WHERE room_id = ?')
    .get(roomId) as { seq: number }).seq + 1
}

type MessageRow = {
  room_message_id: string, room_id: string, seq: number, author_kind: string, author_id: string
  reply_to_message_id: string | null, body: string, rich_anchors_json: string, content_version: number
  finality_state: string, binding_id: string | null, dsh_session_id: string | null, native_turn: number | null
  native_step: number | null, native_attempt_id: string | null, native_message_id: string | null
  dsh_source_ref: string | null, last_applied_native_seq: number | null, last_applied_stream_cursor: string | null
  delegation_chain_id: string | null, created_at: number, updated_at: number
}

type StreamState = {
  readonly turn: number
  readonly step: number
  readonly blockTexts: Map<number, string>
}

const activeStreams = new WeakMap<HostStore, Map<string, StreamState>>()

function streamMap(store: HostStore): Map<string, StreamState> {
  let map = activeStreams.get(store)
  if (map === undefined) { map = new Map(); activeStreams.set(store, map) }
  return map
}

export function projectRoomStreamFrame(store: HostStore, sessionId: string, frame: NativeAssistantStreamFrame): void {
  const binding = managedBindingBySession(store, sessionId)
  if (binding === undefined || !canPublishRoomBinding(store, binding)) return
  const streams = streamMap(store)
  if (frame.type === 'start') {
    if (!roomTurnWasRevoked(store, binding.bindingId, frame.turn)
      && !roomTurnIsRestrictedRichUiAction(store, sessionId, frame.turn)
      && allocateStreamingRow(store, binding.roomId, binding.bindingId, binding.botId, sessionId, frame)) {
      streams.set(frame.attemptId, { turn: frame.turn, step: frame.step, blockTexts: new Map() })
    }
    return
  }
  const state = streams.get(frame.attemptId)
  if (state === undefined || roomTurnWasRevoked(store, binding.bindingId, state.turn)
    || roomTurnIsRestrictedRichUiAction(store, sessionId, state.turn)) return
  const cursor = formatCursor(frame.revision, frame.index)
  store.transact(() => {
    const row = loadTurnStepRow(store, binding.roomId, binding.bindingId, state.turn, state.step)
    if (row?.native_attempt_id !== frame.attemptId || !isNewerCursor(row.last_applied_stream_cursor, frame.revision, frame.index)) return
    if (frame.type === 'end') { streams.delete(frame.attemptId); return }
    if (row.finality_state !== 'streaming') return
    updateBlockText(state.blockTexts, frame.chunk)
    const nextBody = assembleBlockText(state.blockTexts)
    const changed = nextBody !== row.body
    const nextVersion = changed ? row.content_version + 1 : row.content_version
    const now = Date.now()
    store.db.prepare(`UPDATE room_messages
      SET body = ?, content_version = ?, native_attempt_id = ?, last_applied_stream_cursor = ?, updated_at = ?
      WHERE room_message_id = ? AND finality_state = 'streaming'`)
      .run(nextBody, nextVersion, frame.attemptId, cursor, now, row.room_message_id)
    if (changed) {
      store.appendEvent('room/message_updated', {
        roomId: row.room_id, roomMessageId: row.room_message_id, seq: row.seq,
        contentVersion: nextVersion, finalityState: 'streaming',
      })
    }
  })
}

export function projectRoomSessionEvent(
  store: HostStore, sessionId: string, event: NativeSessionEvent,
  options: { readonly allowMissingRowInsert?: boolean, readonly settleAttemptNow?: boolean } = {},
): void {
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt' && event.type !== 'turn/end') return
  const binding = managedBindingBySession(store, sessionId)
  if (binding === undefined || !canPublishRoomBinding(store, binding) || typeof event.data.turn !== 'number'
    || roomTurnWasRevoked(store, binding.bindingId, event.data.turn)
    || roomTurnIsRestrictedRichUiAction(store, sessionId, event.data.turn)) return
  store.transact(() => {
    if (event.type === 'assistant/message') {
      applyAssistantMessage(store, binding.roomId, binding.bindingId, binding.botId, sessionId, event, options.allowMissingRowInsert !== false)
    } else if (event.type === 'assistant/attempt') {
      applyAssistantAttempt(store, binding.roomId, binding.bindingId, event, options.settleAttemptNow === true)
    } else {
      applyTurnEnd(store, binding.roomId, binding.bindingId, event)
    }
  })
}

export async function recoverRoomProjections(store: HostStore, native: NativeRuntime): Promise<void> {
  const bindings = store.db.prepare(
    `SELECT binding_id, room_id, bot_id, dsh_session_id FROM session_bindings WHERE kind = 'room_member'`,
  ).all() as { binding_id: string, room_id: string | null, bot_id: string | null, dsh_session_id: string }[]
  for (const binding of bindings) {
    if (binding.room_id === null || binding.bot_id === null) continue
    if (getBot(store, binding.bot_id).lifecycleState === 'deleted_tombstone') continue
    let events: readonly NativeSessionEvent[]
    try { events = await native.readSessionEvents(binding.dsh_session_id) } catch { continue }
    for (const event of events) {
      projectRoomSessionEvent(store, binding.dsh_session_id, event, { allowMissingRowInsert: true, settleAttemptNow: false })
    }
    const status = native.agentStatus(binding.dsh_session_id)
    const activeTurn = status === 'running' ? native.currentTurn(binding.dsh_session_id) : null
    store.transact(() => {
      const rows = store.db.prepare(`SELECT * FROM room_messages
        WHERE binding_id = ? AND finality_state = 'streaming' AND native_turn IS NOT ?`)
        .all(binding.binding_id, activeTurn) as MessageRow[]
      for (const row of rows) settleStreamingRow(store, row)
      const leaseRows = store.db.prepare(`SELECT owner_id, lease_epoch FROM workspace_write_leases
        WHERE owner_kind = 'room_member' AND (owner_id = ? OR instr(owner_id, ? || '/') = 1)`)
        .all(binding.binding_id, binding.dsh_session_id) as { owner_id: string, lease_epoch: number }[]
      const liveOwner = activeTurn === null ? null : roomTurnLeaseOwner(binding.dsh_session_id, activeTurn)
      for (const lease of leaseRows) {
        if (lease.owner_id !== liveOwner && (lease.owner_id !== binding.binding_id || activeTurn === null)) {
          releaseWriteLease(store, lease.owner_id, lease.lease_epoch)
        }
      }
    })
  }
}

export function markRoomRead(
  store: HostStore,
  input: { readonly roomId: string, readonly roomMessageId: string, readonly seenContentVersion: number, readonly seenIsFinal: boolean },
): RoomReadState {
  if (!Number.isSafeInteger(input.seenContentVersion) || input.seenContentVersion < 0) throw invalid('invalid seenContentVersion')
  return store.transact(() => {
    if (store.db.prepare('SELECT 1 FROM rooms WHERE room_id = ?').get(input.roomId) === undefined) throw notFound('room', input.roomId)
    const message = store.db.prepare('SELECT content_version, finality_state FROM room_messages WHERE room_id = ? AND room_message_id = ?')
      .get(input.roomId, input.roomMessageId) as { content_version: number, finality_state: string } | undefined
    if (message === undefined) throw notFound('room_message', input.roomMessageId)
    if (input.seenContentVersion > message.content_version) throw invalid('seenContentVersion exceeds message contentVersion')
    if (input.seenIsFinal && (!isTerminalRoomMessageFinality(parseRoomMessageFinality(message.finality_state))
      || input.seenContentVersion !== message.content_version)) {
      throw invalid('final read requires the current terminal version, including after streaming')
    }
    const existing = store.db.prepare(
      'SELECT seen_content_version, seen_is_final, updated_at FROM room_message_read_state WHERE room_id = ? AND room_message_id = ?',
    ).get(input.roomId, input.roomMessageId) as { seen_content_version: number, seen_is_final: number, updated_at: number } | undefined
    const nextVersion = input.seenContentVersion, nextFinal = input.seenIsFinal
    if (existing !== undefined && (nextVersion < existing.seen_content_version
      || (nextVersion === existing.seen_content_version && (existing.seen_is_final === 1 || !nextFinal)))) {
      return parseRoomReadState({
        roomId: input.roomId, roomMessageId: input.roomMessageId,
        seenContentVersion: existing.seen_content_version, seenIsFinal: existing.seen_is_final === 1, updatedAt: existing.updated_at,
      })
    }
    const now = Date.now()
    store.db.prepare(`INSERT INTO room_message_read_state (room_id, room_message_id, seen_content_version, seen_is_final, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(room_id, room_message_id) DO UPDATE SET
        seen_content_version = excluded.seen_content_version, seen_is_final = excluded.seen_is_final,
        updated_at = excluded.updated_at`)
      .run(input.roomId, input.roomMessageId, nextVersion, nextFinal ? 1 : 0, now)
    store.appendEvent('room/read_updated', {
      roomId: input.roomId, roomMessageId: input.roomMessageId, seenContentVersion: nextVersion, seenIsFinal: nextFinal,
    })
    return parseRoomReadState({
      roomId: input.roomId, roomMessageId: input.roomMessageId,
      seenContentVersion: nextVersion, seenIsFinal: nextFinal, updatedAt: now,
    })
  })
}

export function rejectRoomMessageEdit(store: HostStore, roomId: string, roomMessageId: string): never {
  const exists = store.db.prepare('SELECT 1 FROM room_messages WHERE room_id = ? AND room_message_id = ?').get(roomId, roomMessageId)
  if (exists === undefined) throw notFound('room_message', roomMessageId)
  throw denied('room messages are append-only and cannot be edited in place; send a correction message instead')
}

function allocateStreamingRow(
  store: HostStore, roomId: string, bindingId: string, botId: string, sessionId: string,
  frame: Extract<NativeAssistantStreamFrame, { type: 'start' }>,
): boolean {
  return store.transact(() => {
    const existing = loadTurnStepRow(store, roomId, bindingId, frame.turn, frame.step)
    const cursor = formatCursor(frame.revision, -1)
    if (existing !== undefined) {
      if (existing.finality_state !== 'streaming' || existing.native_attempt_id === frame.attemptId
        || !isNewerCursor(existing.last_applied_stream_cursor, frame.revision, -1)) return false
      store.db.prepare(`UPDATE room_messages SET native_attempt_id = ?, last_applied_stream_cursor = ?, updated_at = ?
        WHERE room_message_id = ? AND finality_state = 'streaming'`)
        .run(frame.attemptId, cursor, Date.now(), existing.room_message_id)
      streamMap(store).delete(existing.native_attempt_id!)
      return true
    }
    const now = Date.now(), roomMessageId = randomUUID(), seq = allocateNextRoomSeq(store, roomId)
    store.db.prepare(`INSERT INTO room_messages (
      room_message_id, room_id, seq, author_kind, author_id, reply_to_message_id, body, rich_anchors_json,
      content_version, finality_state, binding_id, dsh_session_id, native_turn, native_step, native_attempt_id,
      native_message_id, dsh_source_ref, last_applied_native_seq, last_applied_stream_cursor, delegation_chain_id,
      created_at, updated_at
    ) VALUES (?, ?, ?, 'bot', ?, NULL, '', '[]', 0, 'streaming', ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, NULL, ?, ?)`)
      .run(roomMessageId, roomId, seq, botId, bindingId, sessionId, frame.turn, frame.step, frame.attemptId, cursor, now, now)
    store.appendEvent('room/message_updated', {
      roomId, roomMessageId, seq, contentVersion: 0, finalityState: 'streaming',
    })
    return true
  })
}

function applyAssistantMessage(
  store: HostStore, roomId: string, bindingId: string, botId: string, sessionId: string,
  event: NativeSessionEvent, allowMissingRowInsert: boolean,
): void {
  const data = event.data as {
    turn?: number, step?: number, interrupted?: boolean
    message?: { id?: string, content?: readonly { type?: string, text?: string }[] }
  }
  if (typeof data.turn !== 'number' || typeof data.step !== 'number' || typeof data.message?.id !== 'string') return
  const text = (data.message.content ?? []).filter(p => p.type === 'text' && typeof p.text === 'string').map(p => p.text!).join('')
  const sourceRef = `session:${sessionId}:seq:${event.seq}:message:${data.message.id}`
  const existing = loadTurnStepRow(store, roomId, bindingId, data.turn, data.step)
  const now = Date.now()
  if (existing !== undefined) {
    if (existing.last_applied_native_seq !== null && event.seq <= existing.last_applied_native_seq) return
    if (isTerminalRoomMessageFinality(parseRoomMessageFinality(existing.finality_state))) return
    const finality: RoomMessageFinality = text.length === 0 ? 'failed' : data.interrupted === true ? 'committed_interrupted' : 'committed_complete'
    const body = text.length === 0 ? existing.body : text
    const nextVersion = (body !== existing.body || (body.length > 0 && existing.content_version === 0))
      ? existing.content_version + 1 : existing.content_version
    store.db.prepare(`UPDATE room_messages
      SET body = ?, content_version = ?, finality_state = ?, native_message_id = ?, dsh_source_ref = ?,
          last_applied_native_seq = ?, updated_at = ?
      WHERE room_message_id = ? AND finality_state = 'streaming'`)
      .run(body, nextVersion, finality, data.message.id, sourceRef, event.seq, now, existing.room_message_id)
    store.appendEvent('room/message_updated', {
      roomId, roomMessageId: existing.room_message_id, seq: existing.seq, contentVersion: nextVersion, finalityState: finality,
    })
    return
  }
  if (!allowMissingRowInsert || text.length === 0) return
  const finality: RoomMessageFinality = data.interrupted === true ? 'committed_interrupted' : 'committed_complete'
  const roomMessageId = randomUUID(), seq = allocateNextRoomSeq(store, roomId)
  store.db.prepare(`INSERT INTO room_messages (
    room_message_id, room_id, seq, author_kind, author_id, reply_to_message_id, body, rich_anchors_json,
    content_version, finality_state, binding_id, dsh_session_id, native_turn, native_step, native_attempt_id,
    native_message_id, dsh_source_ref, last_applied_native_seq, last_applied_stream_cursor, delegation_chain_id,
    created_at, updated_at
  ) VALUES (?, ?, ?, 'bot', ?, NULL, ?, '[]', 1, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, NULL, ?, ?)`)
    .run(roomMessageId, roomId, seq, botId, text, finality, bindingId, sessionId, data.turn, data.step, data.message.id, sourceRef, event.seq, now, now)
  store.appendEvent('room/message_updated', { roomId, roomMessageId, seq, contentVersion: 1, finalityState: finality })
}

function applyAssistantAttempt(
  store: HostStore, roomId: string, bindingId: string, event: NativeSessionEvent, settleNow: boolean,
): void {
  const data = event.data as { turn?: number, step?: number }
  if (typeof data.turn !== 'number' || typeof data.step !== 'number') return
  const existing = loadTurnStepRow(store, roomId, bindingId, data.turn, data.step)
  if (existing === undefined) return
  if (existing.last_applied_native_seq !== null && event.seq <= existing.last_applied_native_seq) return
  if (isTerminalRoomMessageFinality(parseRoomMessageFinality(existing.finality_state))) return
  if (!settleNow) {
    store.db.prepare('UPDATE room_messages SET last_applied_native_seq = ? WHERE room_message_id = ?').run(event.seq, existing.room_message_id)
    return
  }
  settleStreamingRow(store, existing, event.seq)
}

function applyTurnEnd(store: HostStore, roomId: string, bindingId: string, event: NativeSessionEvent): void {
  const rows = store.db.prepare(`SELECT * FROM room_messages
    WHERE room_id = ? AND binding_id = ? AND native_turn = ? AND finality_state = 'streaming'
      AND (last_applied_native_seq IS NULL OR last_applied_native_seq < ?)`)
    .all(roomId, bindingId, event.data.turn as number, event.seq) as MessageRow[]
  for (const row of rows) settleStreamingRow(store, row, event.seq)
}

export function settleRevokedRoomStreams(store: HostStore, roomId: string, botId: string | null = null): void {
  const rows = store.db.prepare(`SELECT * FROM room_messages
    WHERE room_id = ? AND finality_state = 'streaming' AND (? IS NULL OR author_id = ?)`)
    .all(roomId, botId, botId) as MessageRow[]
  for (const row of rows) settleStreamingRow(store, row)
}

function settleStreamingRow(store: HostStore, row: MessageRow, seq = row.last_applied_native_seq): void {
  const finality = row.body.length > 0 ? 'committed_interrupted' : 'failed'
  store.db.prepare(`UPDATE room_messages SET finality_state = ?, last_applied_native_seq = ?, updated_at = ?
    WHERE room_message_id = ?`).run(finality, seq, Date.now(), row.room_message_id)
  if (row.native_attempt_id !== null) streamMap(store).delete(row.native_attempt_id)
  store.appendEvent('room/message_updated', {
    roomId: row.room_id, roomMessageId: row.room_message_id, seq: row.seq, contentVersion: row.content_version, finalityState: finality,
  })
}

export function canPublishRoomBinding(
  store: HostStore, binding: SessionBinding,
): binding is SessionBinding & { roomId: string, botId: string } {
  if (binding.kind !== 'room_member' || binding.status !== 'active' || binding.roomId === null || binding.botId === null) return false
  return store.db.prepare(`SELECT 1 FROM rooms r JOIN room_members m ON m.room_id = r.room_id
    JOIN bots b ON b.bot_id = m.bot_id WHERE r.room_id = ? AND m.bot_id = ?
    AND r.lifecycle_state = 'active' AND m.status = 'active' AND b.lifecycle_state = 'active'`).get(binding.roomId, binding.botId) !== undefined
}

export function roomTurnWasRevoked(store: HostStore, id: string, turn: number): boolean {
  return store.db.prepare('SELECT 1 FROM room_publication_cutoffs WHERE binding_id = ? AND native_turn >= ?').get(id, turn) !== undefined
}

export function roomTurnIsRestrictedRichUiAction(store: HostStore, sessionId: string, turn: number): boolean {
  return store.db.prepare(`
    SELECT 1 FROM turn_bindings t
    JOIN rich_ui_actions a ON a.request_id = t.request_id
    WHERE t.dsh_session_id = ? AND t.turn = ? AND a.audience_kind != 'room_shared'
  `).get(sessionId, turn) !== undefined
}

function loadTurnStepRow(store: HostStore, roomId: string, bindingId: string, turn: number, step: number): MessageRow | undefined {
  return store.db.prepare(
    'SELECT * FROM room_messages WHERE room_id = ? AND binding_id = ? AND native_turn = ? AND native_step = ?',
  ).get(roomId, bindingId, turn, step) as MessageRow | undefined
}

function updateBlockText(blocks: Map<number, string>, chunk: Record<string, unknown>): void {
  const index = typeof chunk.index === 'number' ? chunk.index : 0
  if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
    blocks.set(index, (blocks.get(index) ?? '') + chunk.text)
  } else if (chunk.type === 'block-end' && typeof chunk.block === 'object' && chunk.block !== null) {
    const block = chunk.block as { type?: unknown, text?: unknown }
    if (block.type === 'text' && typeof block.text === 'string') blocks.set(index, block.text)
  }
}

function assembleBlockText(blocks: Map<number, string>): string {
  return [...blocks.entries()].sort(([a], [b]) => a - b).map(([, text]) => text).join('')
}

function formatCursor(revision: number, index: number): string {
  return `${revision}:${index}`
}

function isNewerCursor(previous: string | null, revision: number, index: number): boolean {
  if (previous === null) return true
  const [prevRevRaw, prevIdxRaw] = previous.split(':')
  const prevRev = Number(prevRevRaw), prevIdx = Number(prevIdxRaw)
  if (!Number.isSafeInteger(prevRev) || !Number.isSafeInteger(prevIdx)) return true
  return revision > prevRev || (revision === prevRev && index > prevIdx)
}
