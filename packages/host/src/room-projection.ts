import {
  parseRoomMessageAuthorKind,
  roomId,
  roomMessageId,
  type AlertCounts,
  type LatestPreview,
  type RoomSearchHit,
} from '@exodus/protocol'
import { invalid, notFound } from './errors.ts'
import type { HostStore } from './store.ts'

const COMMITTED = "finality_state IN ('committed_complete', 'committed_interrupted')"
const PREVIEW_LIMIT = 160

export function readRoomAlerts(store: HostStore, roomId: string): AlertCounts {
  if (store.db.prepare('SELECT 1 FROM rooms WHERE room_id = ?').get(roomId) === undefined) {
    throw notFound('room', roomId)
  }
  return {
    unreadMessageState: countUnreadRoomMessages(store, roomId),
    workPendingReview: countRoomWorkPendingReview(store, roomId),
    actionRequiredCount: countRoomActionRequired(store, roomId),
  }
}

export function searchRoom(
  store: HostStore,
  input: { readonly query: string, readonly roomId?: string, readonly limit?: number },
): RoomSearchHit[] {
  const query = input.query.trim()
  if (query.length === 0) throw invalid('search query must not be empty')
  if (input.roomId !== undefined) requireRoom(store, input.roomId)
  const limit = resolveSearchLimit(input.limit)
  const rows = store.db.prepare(`
    SELECT room_id, room_message_id, seq, author_kind, author_id, body, created_at
    FROM room_messages
    WHERE ${COMMITTED} AND author_kind != 'deleted_bot_tombstone'
      AND lower(body) LIKE lower(?) ESCAPE char(92)
      AND (? IS NULL OR room_id = ?)
    ORDER BY created_at DESC, seq DESC
    LIMIT ?
  `).all(likePattern(query), input.roomId ?? null, input.roomId ?? null, limit) as RoomSearchRow[]
  return rows.map(row => toSearchHit(row, query))
}

export function listLatestPreviews(store: HostStore): LatestPreview[] {
  return [...roomPreviews(store), ...bindingPreviews(store)]
}

function countUnreadRoomMessages(store: HostStore, roomId: string): number {
  const row = store.db.prepare(`
    SELECT COUNT(*) AS n FROM room_messages m
    LEFT JOIN room_message_read_state r
      ON r.room_id = m.room_id AND r.room_message_id = m.room_message_id
    WHERE m.room_id = ? AND ${COMMITTED} AND m.author_kind != 'user'
      AND (r.room_message_id IS NULL OR r.seen_content_version < m.content_version OR r.seen_is_final = 0)
  `).get(roomId) as { n: number }
  return row.n
}

function countRoomWorkPendingReview(store: HostStore, roomId: string): number {
  const row = store.db.prepare(`
    SELECT COUNT(*) AS n FROM work_items
    WHERE work_pending_review = 1 AND origin_binding_id IN (
      SELECT binding_id FROM session_bindings WHERE kind = 'room_member' AND room_id = ?
    )
  `).get(roomId) as { n: number }
  return row.n
}

function countRoomActionRequired(store: HostStore, roomId: string): number {
  const row = store.db.prepare(`
    SELECT COUNT(*) AS n FROM action_required_items
    WHERE status = 'pending' AND binding_id IN (
      SELECT binding_id FROM session_bindings WHERE kind = 'room_member' AND room_id = ?
    )
  `).get(roomId) as { n: number }
  return row.n
}

function requireRoom(store: HostStore, roomId: string): void {
  if (store.db.prepare('SELECT 1 FROM rooms WHERE room_id = ?').get(roomId) === undefined) {
    throw notFound('room', roomId)
  }
}

function resolveSearchLimit(limit: number | undefined): number {
  if (limit === undefined) return 50
  if (!Number.isSafeInteger(limit) || limit < 1) throw invalid('search limit must be a positive integer')
  return Math.min(limit, 200)
}

function likePattern(query: string): string {
  return `%${query.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')}%`
}

type RoomSearchRow = {
  room_id: string
  room_message_id: string
  seq: number
  author_kind: string
  author_id: string
  body: string
  created_at: number
}

function toSearchHit(row: RoomSearchRow, query: string): RoomSearchHit {
  return {
    roomId: roomId(row.room_id),
    roomMessageId: roomMessageId(row.room_message_id),
    seq: row.seq,
    authorKind: parseRoomMessageAuthorKind(row.author_kind),
    authorId: row.author_id,
    excerpt: excerptAround(row.body, query),
    createdAt: row.created_at,
  }
}

function roomPreviews(store: HostStore): LatestPreview[] {
  const rows = store.db.prepare(`
    SELECT room_id AS scopeId, body, updated_at AS updatedAt FROM (
      SELECT room_id, body, updated_at,
        row_number() OVER (PARTITION BY room_id ORDER BY seq DESC) AS rn
      FROM room_messages WHERE ${COMMITTED}
    ) WHERE rn = 1
  `).all() as { scopeId: string, body: string, updatedAt: number }[]
  return rows.map(row => ({
    scopeKind: 'room' as const, scopeId: row.scopeId, excerpt: truncatePreview(row.body), updatedAt: row.updatedAt,
  }))
}

function bindingPreviews(store: HostStore): LatestPreview[] {
  const rows = store.db.prepare(`
    SELECT binding_id AS scopeId, text AS body, updated_at AS updatedAt FROM (
      SELECT r.binding_id, r.text, r.updated_at,
        row_number() OVER (PARTITION BY r.binding_id ORDER BY r.created_at DESC, r.request_id DESC) AS rn
      FROM accepted_requests r
      INNER JOIN session_bindings b ON b.binding_id = r.binding_id
      WHERE b.kind = 'bot_main' AND b.status = 'active' AND length(trim(r.text)) > 0
    ) WHERE rn = 1
  `).all() as { scopeId: string, body: string, updatedAt: number }[]
  return rows.map(row => ({
    scopeKind: 'binding' as const, scopeId: row.scopeId, excerpt: truncatePreview(row.body), updatedAt: row.updatedAt,
  }))
}

function truncatePreview(text: string): string {
  const plain = text.replace(/\s+/g, ' ').trim()
  return plain.length <= PREVIEW_LIMIT ? plain : plain.slice(0, PREVIEW_LIMIT)
}

function excerptAround(body: string, query: string): string {
  const plain = body.replace(/\s+/g, ' ').trim()
  const index = plain.toLowerCase().indexOf(query.toLowerCase())
  if (index <= 40) return truncatePreview(plain)
  return truncatePreview(`…${plain.slice(index - 40)}`)
}
