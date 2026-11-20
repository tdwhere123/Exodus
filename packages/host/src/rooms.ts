import { randomUUID } from 'node:crypto'
import {
  parseRoomDelivery, parseRoomMember, parseRoomMessage, parseRoomReadState, parseRoomRecord,
  type RoomDelivery, type RoomMember, type RoomMessage, type RoomReadState, type RoomRecord,
} from '@exodus/protocol'
import { requestRoomDeliveryCancellation } from './delivery-port.ts'
import { digestStableJson } from './digest.ts'
import { denied, invalid, notFound, payloadConflict, versionConflict } from './errors.ts'
import { readSettings, requireActiveBot } from './identity.ts'
import { settleRevokedRoomStreams } from './room-stream-projection.ts'
import type { HostStore } from './store.ts'

export type CreateRoomInput = {
  readonly requestId: string
  readonly name: string
  readonly initialBotIds?: readonly string[]
  readonly coordinatorBotId?: string
}
export type RemoveRoomMemberInput = {
  readonly roomId: string
  readonly botId: string
  readonly expectedVersion: number
  readonly nextCoordinatorBotId?: string | null
}

type RoomRow = {
  room_id: string, name: string, coordinator_bot_id: string | null, coordinator_role_version: number
  lifecycle_state: string, version: number, created_at: number, updated_at: number
}
type MemberRow = {
  room_id: string, bot_id: string, status: string, role_version: number, joined_at: number, removed_at: number | null
}
type SummaryRow = {
  summary_id: string, from_seq: number, to_seq: number
  source_message_ids_json: string, correction_message_ids_json: string
}

export function getRoom(store: HostStore, roomId: string): { room: RoomRecord, members: RoomMember[] } {
  return { room: loadRoom(store, roomId), members: listRoomMembers(store, roomId) }
}

export function listRooms(store: HostStore, input: { includeArchived?: boolean } = {}): RoomRecord[] {
  const where = input.includeArchived === true ? '' : `WHERE lifecycle_state = 'active'`
  return (store.db.prepare(
    `SELECT * FROM rooms ${where} ORDER BY created_at ASC, room_id ASC`,
  ).all() as RoomRow[]).map(toRoom)
}

export function listRoomMembers(store: HostStore, roomId: string): RoomMember[] {
  return (store.db.prepare(
    'SELECT * FROM room_members WHERE room_id = ? ORDER BY joined_at ASC, bot_id ASC',
  ).all(roomId) as MemberRow[]).map(toMember)
}

export function listAllRoomMembers(store: HostStore): RoomMember[] {
  return (store.db.prepare(
    'SELECT * FROM room_members ORDER BY room_id ASC, joined_at ASC, bot_id ASC',
  ).all() as MemberRow[]).map(toMember)
}

export function listRoomProjectionSnapshot(store: HostStore): {
  rooms: RoomRecord[], roomMembers: RoomMember[], roomMessages: RoomMessage[], roomDeliveries: RoomDelivery[], roomReadStates: RoomReadState[]
} {
  return {
    rooms: listRooms(store, { includeArchived: true }),
    roomMembers: listAllRoomMembers(store),
    roomMessages: (store.db.prepare('SELECT * FROM room_messages ORDER BY room_id ASC, seq ASC').all() as {
      room_message_id: string, room_id: string, seq: number, author_kind: string, author_id: string
      reply_to_message_id: string | null, body: string, rich_anchors_json: string, content_version: number
      finality_state: string, binding_id: string | null, dsh_session_id: string | null, native_turn: number | null
      native_step: number | null, native_attempt_id: string | null, native_message_id: string | null
      dsh_source_ref: string | null, delegation_chain_id: string | null, created_at: number, updated_at: number
    }[]).map(r => parseRoomMessage({
      roomMessageId: r.room_message_id, roomId: r.room_id, seq: r.seq, authorKind: r.author_kind, authorId: r.author_id,
      replyToMessageId: r.reply_to_message_id, body: r.body, richAnchors: JSON.parse(r.rich_anchors_json) as string[],
      contentVersion: r.content_version, finalityState: r.finality_state, bindingId: r.binding_id, dshSessionId: r.dsh_session_id,
      nativeTurn: r.native_turn, nativeStep: r.native_step, nativeAttemptId: r.native_attempt_id, nativeMessageId: r.native_message_id,
      dshSourceRef: r.dsh_source_ref, delegationChainId: r.delegation_chain_id, createdAt: r.created_at, updatedAt: r.updated_at,
    })),
    roomDeliveries: (store.db.prepare('SELECT * FROM room_deliveries ORDER BY created_at ASC, delivery_id ASC').all() as {
      delivery_id: string, request_id: string, room_id: string, room_message_id: string, recipient_bot_id: string
      binding_id: string, dsh_session_id: string, native_request_id: string, coordinator_role_version: number | null
      delivery_state: string, receipt_ref: string | null, retry_count: number, lease_version: number, created_at: number, updated_at: number
    }[]).map(r => parseRoomDelivery({
      deliveryId: r.delivery_id, requestId: r.request_id, roomId: r.room_id, roomMessageId: r.room_message_id,
      recipientBotId: r.recipient_bot_id, bindingId: r.binding_id, dshSessionId: r.dsh_session_id,
      nativeRequestId: r.native_request_id, coordinatorRoleVersion: r.coordinator_role_version, deliveryState: r.delivery_state,
      receiptRef: r.receipt_ref, retryCount: r.retry_count, leaseVersion: r.lease_version, createdAt: r.created_at, updatedAt: r.updated_at,
    })),
    roomReadStates: (store.db.prepare('SELECT * FROM room_message_read_state ORDER BY room_id ASC, room_message_id ASC').all() as {
      room_id: string, room_message_id: string, seen_content_version: number, seen_is_final: number, updated_at: number
    }[]).map(r => parseRoomReadState({
      roomId: r.room_id, roomMessageId: r.room_message_id, seenContentVersion: r.seen_content_version,
      seenIsFinal: r.seen_is_final === 1, updatedAt: r.updated_at,
    })),
  }
}

export function requireActiveRoom(store: HostStore, roomId: string): RoomRecord {
  const room = loadRoom(store, roomId)
  if (room.lifecycleState !== 'active') throw denied(`room "${roomId}" is archived`)
  return room
}

export function requireActiveRoomMember(store: HostStore, roomId: string, botId: string): RoomMember {
  const row = memberRow(store, roomId, botId)
  if (row === undefined) throw notFound('room_member', botId)
  const member = toMember(row)
  if (member.status !== 'active') throw denied(`bot "${botId}" is not an active room member`)
  requireActiveBot(store, botId)
  return member
}

export function createRoom(store: HostStore, input: CreateRoomInput): { room: RoomRecord, members: RoomMember[] } {
  const name = input.name.trim()
  if (name.length === 0) throw invalid('room name is required')
  const initialBotIds = [...new Set(input.initialBotIds ?? [])]
  const digest = digestStableJson({ name, initialBotIds, coordinatorBotId: input.coordinatorBotId ?? null })
  return store.transact(() => {
    const existing = store.db.prepare('SELECT payload_digest, room_id FROM rooms WHERE request_id = ?')
      .get(input.requestId) as { payload_digest: string, room_id: string } | undefined
    if (existing !== undefined) {
      if (existing.payload_digest !== digest) throw payloadConflict(input.requestId)
      return getRoom(store, existing.room_id)
    }
    const coordinatorBotId = resolveCreateCoordinator(store, input.coordinatorBotId)
    const memberIds = [...new Set([coordinatorBotId, ...initialBotIds])]
    for (const botId of memberIds) requireActiveBot(store, botId)
    const now = Date.now(), roomId = randomUUID()
    store.db.prepare(`INSERT INTO rooms (
      room_id, request_id, payload_digest, name, coordinator_bot_id, coordinator_role_version,
      lifecycle_state, version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, NULL, 0, 'active', 0, ?, ?)`).run(roomId, input.requestId, digest, name, now, now)
    for (const botId of memberIds) insertMember(store, roomId, botId, now)
    store.db.prepare('UPDATE rooms SET coordinator_bot_id = ? WHERE room_id = ?').run(coordinatorBotId, roomId)
    store.appendEvent('room/created', { roomId, coordinatorBotId, version: 0 })
    return getRoom(store, roomId)
  })
}

export function addRoomMember(
  store: HostStore, roomId: string, botId: string, expectedVersion: number,
): { room: RoomRecord, member: RoomMember } {
  return store.transact(() => {
    expectVersion(requireActiveRoom(store, roomId), expectedVersion)
    requireActiveBot(store, botId)
    const current = memberRow(store, roomId, botId)
    if (current?.status === 'active') throw invalid(`bot "${botId}" is already a room member`)
    const now = Date.now()
    if (current === undefined) insertMember(store, roomId, botId, now)
    else store.db.prepare(`UPDATE room_members SET status = 'active', removed_at = NULL, role_version = role_version + 1
      WHERE room_id = ? AND bot_id = ?`).run(roomId, botId)
    bumpRoom(store, roomId, now)
    const member = toMember(memberRow(store, roomId, botId)!)
    store.appendEvent('room/member_changed', { roomId, botId, status: member.status, roleVersion: member.roleVersion })
    return { room: loadRoom(store, roomId), member }
  })
}

export function removeRoomMember(
  store: HostStore, input: RemoveRoomMemberInput,
): { room: RoomRecord, member: RoomMember } {
  return store.transact(() => {
    const room = requireActiveRoom(store, input.roomId)
    expectVersion(room, input.expectedVersion)
    requireActiveRoomMember(store, input.roomId, input.botId)
    const now = Date.now()
    bumpRoom(store, input.roomId, now)
    if (room.coordinatorBotId === input.botId) {
      if (input.nextCoordinatorBotId === input.botId) throw invalid('successor Coordinator must be another member')
      applyCoordinator(store, room, input.nextCoordinatorBotId, now)
    } else if (input.nextCoordinatorBotId !== undefined) {
      throw invalid('nextCoordinatorBotId is only valid when removing the coordinator')
    }
    store.db.prepare(`UPDATE room_members SET status = 'removed', removed_at = ?, role_version = role_version + 1
      WHERE room_id = ? AND bot_id = ?`).run(now, input.roomId, input.botId)
    store.db.prepare(`UPDATE session_bindings SET status = 'closed', version = version + 1
      WHERE kind = 'room_member' AND room_id = ? AND bot_id = ? AND status = 'active'`).run(input.roomId, input.botId)
    retirePendingRoomDeliveries(store, { roomId: input.roomId, recipientBotId: input.botId })
    settleRevokedRoomStreams(store, input.roomId, input.botId)
    invalidateRoomSummariesForMessages(store, input.roomId, [], 'member_removed')
    const member = toMember(memberRow(store, input.roomId, input.botId)!)
    store.appendEvent('room/member_changed', {
      roomId: input.roomId, botId: input.botId, status: member.status, roleVersion: member.roleVersion,
    })
    return { room: loadRoom(store, input.roomId), member }
  })
}

export function handoffCoordinator(
  store: HostStore, roomId: string, nextCoordinatorBotId: string, expectedVersion: number,
): RoomRecord {
  return store.transact(() => {
    const room = requireActiveRoom(store, roomId)
    expectVersion(room, expectedVersion)
    if (room.coordinatorBotId === nextCoordinatorBotId) return room
    const now = Date.now()
    bumpRoom(store, roomId, now)
    applyCoordinator(store, room, nextCoordinatorBotId, now)
    return loadRoom(store, roomId)
  })
}

export function archiveRoom(store: HostStore, roomId: string, expectedVersion: number): RoomRecord {
  return store.transact(() => {
    expectVersion(requireActiveRoom(store, roomId), expectedVersion)
    const now = Date.now()
    store.db.prepare(`UPDATE rooms SET lifecycle_state = 'archived', version = version + 1, updated_at = ?
      WHERE room_id = ?`).run(now, roomId)
    retirePendingRoomDeliveries(store, { roomId })
    store.db.prepare(`INSERT INTO room_publication_cutoffs (binding_id, native_turn)
      SELECT b.binding_id, MAX(t.turn) FROM session_bindings b JOIN turn_bindings t ON t.dsh_session_id = b.dsh_session_id
      WHERE b.kind = 'room_member' AND b.room_id = ? GROUP BY b.binding_id
      ON CONFLICT(binding_id) DO UPDATE SET native_turn = MAX(native_turn, excluded.native_turn)`).run(roomId)
    settleRevokedRoomStreams(store, roomId)
    store.db.prepare(`UPDATE routines SET enabled = 0, version = version + 1, updated_at = ?
      WHERE enabled = 1 AND origin_binding_id IN (
        SELECT binding_id FROM session_bindings WHERE kind = 'room_member' AND room_id = ?
      )`).run(now, roomId)
    store.db.prepare(`UPDATE room_delegation_chains SET status = 'cancelled', updated_at = ?
      WHERE room_id = ? AND status = 'active'`).run(now, roomId)
    const next = loadRoom(store, roomId)
    store.appendEvent('room/archived', { roomId, version: next.version })
    return next
  })
}

export function restoreRoom(store: HostStore, roomId: string, expectedVersion: number): RoomRecord {
  return store.transact(() => {
    const room = loadRoom(store, roomId)
    if (room.lifecycleState !== 'archived') throw denied(`room "${roomId}" is not archived`)
    expectVersion(room, expectedVersion)
    if (pendingRoomCancellationIds(store, roomId).length > 0) throw denied('Room Inbox cancellation is pending reconciliation')
    store.db.prepare(`UPDATE rooms SET lifecycle_state = 'active', version = version + 1, updated_at = ?
      WHERE room_id = ?`).run(Date.now(), roomId)
    const next = loadRoom(store, roomId)
    store.appendEvent('room/restored', { roomId, version: next.version })
    return next
  })
}

export function retirePendingRoomDeliveries(
  store: HostStore, input: { readonly roomId: string, readonly recipientBotId?: string },
): void {
  for (const { delivery_id } of roomOutbox(store, input.roomId, input.recipientBotId ?? null, false)) {
    requestRoomDeliveryCancellation(store, delivery_id)
  }
}

export function pendingRoomCancellationIds(store: HostStore, roomId: string, botId: string | null = null): string[] {
  return roomOutbox(store, roomId, botId, true).map(row => row.delivery_id)
}

function roomOutbox(store: HostStore, roomId: string, botId: string | null, pending: boolean): { delivery_id: string }[] {
  return store.db.prepare(`SELECT o.delivery_id FROM outbox o JOIN session_bindings b ON b.binding_id = o.binding_id
    WHERE b.kind = 'room_member' AND b.room_id = ? AND (? IS NULL OR b.bot_id = ?)
      AND o.room_cancel_requested = ? AND o.delivery_state IN
        ${pending ? "('unknown_pending_reconcile')" : "('pending_dispatch', 'unknown_pending_reconcile', 'native_accepted')"}`)
    .all(roomId, botId, botId, pending ? 1 : 0) as { delivery_id: string }[]
}

export function invalidateRoomSummariesForMessages(
  store: HostStore, roomId: string, messageIds: readonly string[], reason: string, correctionMessageId?: string,
): void {
  const summaries = store.db.prepare(
    'SELECT * FROM room_bounded_summaries WHERE room_id = ? AND invalidated = 0',
  ).all(roomId) as SummaryRow[]
  const seqs = messageSeqs(store, roomId, messageIds)
  for (const summary of summaries) {
    if (!summaryIsAffected(summary, messageIds, seqs)) continue
    const corrections = JSON.parse(summary.correction_message_ids_json) as string[]
    if (correctionMessageId !== undefined && !corrections.includes(correctionMessageId)) corrections.push(correctionMessageId)
    store.db.prepare(`UPDATE room_bounded_summaries
      SET invalidated = 1, invalidation_reason = ?, correction_message_ids_json = ? WHERE summary_id = ?`)
      .run(reason, JSON.stringify(corrections), summary.summary_id)
    store.appendEvent('room/summary_updated', { roomId, summaryId: summary.summary_id, invalidated: true })
  }
}

function loadRoom(store: HostStore, roomId: string): RoomRecord {
  const row = store.db.prepare('SELECT * FROM rooms WHERE room_id = ?').get(roomId) as RoomRow | undefined
  if (row === undefined) throw notFound('room', roomId)
  return toRoom(row)
}

function memberRow(store: HostStore, roomId: string, botId: string): MemberRow | undefined {
  return store.db.prepare('SELECT * FROM room_members WHERE room_id = ? AND bot_id = ?')
    .get(roomId, botId) as MemberRow | undefined
}

function resolveCreateCoordinator(store: HostStore, explicit?: string): string {
  if (explicit !== undefined) return requireActiveBot(store, explicit).botId
  const primary = readSettings(store).primaryBotId
  if (primary === null) throw invalid('room create requires a coordinator')
  return requireActiveBot(store, primary).botId
}

function applyCoordinator(store: HostStore, room: RoomRecord, nextId: string | null | undefined, now: number): void {
  // Vacancy stays paused; never auto-elect another member.
  const coordinatorBotId = nextId === undefined ? null : nextId
  if (coordinatorBotId !== null) requireActiveRoomMember(store, room.roomId, coordinatorBotId)
  store.db.prepare(`UPDATE rooms SET coordinator_bot_id = ?, coordinator_role_version = coordinator_role_version + 1,
    updated_at = ? WHERE room_id = ?`).run(coordinatorBotId, now, room.roomId)
  const next = loadRoom(store, room.roomId)
  store.appendEvent('room/coordinator_changed', {
    roomId: room.roomId, coordinatorBotId: next.coordinatorBotId,
    coordinatorRoleVersion: next.coordinatorRoleVersion, version: next.version,
  })
}

function insertMember(store: HostStore, roomId: string, botId: string, now: number): void {
  store.db.prepare(`INSERT INTO room_members (room_id, bot_id, status, role_version, joined_at, removed_at)
    VALUES (?, ?, 'active', 0, ?, NULL)`).run(roomId, botId, now)
}

function bumpRoom(store: HostStore, roomId: string, now: number): void {
  store.db.prepare('UPDATE rooms SET version = version + 1, updated_at = ? WHERE room_id = ?').run(now, roomId)
}

function expectVersion(room: RoomRecord, expected: number): void {
  if (room.version !== expected) throw versionConflict('room', expected, room.version)
}

function messageSeqs(store: HostStore, roomId: string, messageIds: readonly string[]): number[] {
  if (messageIds.length === 0) return []
  return (store.db.prepare(
    `SELECT seq FROM room_messages WHERE room_id = ? AND room_message_id IN (${messageIds.map(() => '?').join(',')})`,
  ).all(roomId, ...messageIds) as { seq: number }[]).map(row => row.seq)
}

function summaryIsAffected(summary: SummaryRow, messageIds: readonly string[], seqs: readonly number[]): boolean {
  if (messageIds.length === 0) return true
  const sources = JSON.parse(summary.source_message_ids_json) as string[]
  return messageIds.some(id => sources.includes(id)) || seqs.some(seq => seq >= summary.from_seq && seq <= summary.to_seq)
}

function toRoom(row: RoomRow): RoomRecord {
  return parseRoomRecord({
    roomId: row.room_id, name: row.name, coordinatorBotId: row.coordinator_bot_id,
    coordinatorRoleVersion: row.coordinator_role_version, lifecycleState: row.lifecycle_state,
    version: row.version, createdAt: row.created_at, updatedAt: row.updated_at,
  })
}

function toMember(row: MemberRow): RoomMember {
  return parseRoomMember({
    roomId: row.room_id, botId: row.bot_id, status: row.status,
    roleVersion: row.role_version, joinedAt: row.joined_at, removedAt: row.removed_at,
  })
}
