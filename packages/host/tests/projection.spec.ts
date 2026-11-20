import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { insertBinding } from '../src/bindings.ts'
import { createBot } from '../src/identity.ts'
import { eventsSince, searchRoom } from '../src/projection.ts'
import { createRoom } from '../src/rooms.ts'
import { markRoomRead } from '../src/room-stream-projection.ts'
import { readRoomAlerts } from '../src/room-projection.ts'
import { HostStore } from '../src/store.ts'
import { createWorkItem } from '../src/work-items.ts'

const stores: HostStore[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})

function open(): HostStore {
  const store = new HostStore(':memory:')
  stores.push(store)
  return store
}

function seedRoom(store: HostStore) {
  const alpha = createBot(store, { name: 'Alpha' })
  const beta = createBot(store, { name: 'Beta' })
  const created = createRoom(store, { requestId: 'room-ops', name: 'Ops', initialBotIds: [beta.botId] })
  return { store, alpha, beta, room: created.room }
}

function insertMessage(
  store: HostStore,
  roomId: string,
  input: {
    seq: number
    authorKind: string
    authorId: string
    body: string
    finality: string
    contentVersion?: number
    createdAt?: number
  },
): string {
  const id = randomUUID()
  const now = input.createdAt ?? Date.now()
  store.db.prepare(`INSERT INTO room_messages (
    room_message_id, room_id, seq, author_kind, author_id, reply_to_message_id, body, rich_anchors_json,
    content_version, finality_state, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, NULL, ?, '[]', ?, ?, ?, ?)`).run(
    id, roomId, input.seq, input.authorKind, input.authorId, input.body,
    input.contentVersion ?? 1, input.finality, now, now,
  )
  return id
}

describe('room read projections', () => {
  it('computes live room alerts and clears unread after a final read', () => {
    const { store, alpha, room } = seedRoom(open())
    insertMessage(store, room.roomId, {
      seq: 0, authorKind: 'user', authorId: 'user', body: 'hello', finality: 'committed_complete',
    })
    const unreadId = insertMessage(store, room.roomId, {
      seq: 1, authorKind: 'bot', authorId: alpha.botId, body: 'reply from bot', finality: 'committed_complete',
    })
    const binding = insertBinding(store, {
      kind: 'room_member', botId: alpha.botId, roomId: room.roomId, dshSessionId: 'room-alpha', cwd: null,
    })
    createWorkItem(store, {
      requestId: 'work-1', ownerBotId: alpha.botId, originBindingId: binding.bindingId,
      title: 'Review', goal: 'ship', acceptanceCriteria: 'done',
    })
    store.db.prepare('UPDATE work_items SET work_pending_review = 1 WHERE origin_binding_id = ?').run(binding.bindingId)
    const now = Date.now()
    store.db.prepare(`INSERT INTO action_required_items (
      action_id, binding_id, dsh_session_id, work_item_id, attempt_id, attempt_epoch,
      kind, native_ref, status, version, summary, payload_json, resolution_json, created_at, updated_at
    ) VALUES (?, ?, NULL, NULL, NULL, NULL, 'native_approval', NULL, 'pending', 0, 'need you', '{}', NULL, ?, ?)`).run(
      randomUUID(), binding.bindingId, now, now,
    )
    expect(readRoomAlerts(store, room.roomId)).toEqual({
      unreadMessageState: 1, workPendingReview: 1, actionRequiredCount: 1,
    })
    markRoomRead(store, {
      roomId: room.roomId, roomMessageId: unreadId, seenContentVersion: 1, seenIsFinal: true,
    })
    expect(readRoomAlerts(store, room.roomId)).toEqual({
      unreadMessageState: 0, workPendingReview: 1, actionRequiredCount: 1,
    })
  })

  it('searches committed room text and excludes failed and deleted authors', () => {
    const { store, alpha, room } = seedRoom(open())
    const other = createRoom(store, { requestId: 'room-other', name: 'Other' }).room
    insertMessage(store, room.roomId, {
      seq: 0, authorKind: 'bot', authorId: alpha.botId, body: 'unique needle in ops', finality: 'committed_complete',
    })
    insertMessage(store, room.roomId, {
      seq: 1, authorKind: 'bot', authorId: alpha.botId, body: 'unique needle failed', finality: 'failed',
    })
    insertMessage(store, room.roomId, {
      seq: 2, authorKind: 'deleted_bot_tombstone', authorId: alpha.botId, body: 'unique needle tombstone',
      finality: 'committed_complete',
    })
    insertMessage(store, other.roomId, {
      seq: 0, authorKind: 'user', authorId: 'user', body: 'unique needle elsewhere', finality: 'committed_complete',
    })
    const hits = searchRoom(store, { query: 'UNIQUE NEEDLE' })
    expect(hits.map(hit => hit.excerpt).join(' ')).toContain('unique needle in ops')
    expect(hits.some(hit => hit.excerpt.includes('failed') || hit.excerpt.includes('tombstone'))).toBe(false)
    const scoped = searchRoom(store, { query: 'unique needle', roomId: room.roomId })
    expect(scoped).toHaveLength(1)
    expect(scoped[0]?.roomId).toBe(room.roomId)
    expect(() => searchRoom(store, { query: '   ' })).toThrow(/empty/)
    expect(() => searchRoom(store, { query: 'x', roomId: 'missing-room' })).toThrow(/not found/)
  })

  it('includes latest room and main binding previews on resync', () => {
    const store = open()
    const alpha = createBot(store, { name: 'Alpha' })
    const binding = insertBinding(store, {
      kind: 'bot_main', botId: alpha.botId, dshSessionId: 'main-alpha', cwd: null,
    })
    const now = Date.now()
    store.db.prepare(`INSERT INTO accepted_requests (
      request_id, payload_digest, binding_id, snapshot_json, text, mode,
      admission_state, delivery_state, native_request_id, native_receipt_ref,
      retry_count, lease_version, created_at, updated_at
    ) VALUES ('preview-1', 'digest', ?, '{}', 'latest main text', 'queue',
      'accepted', 'native_accepted', 'nr-1', 'receipt', 0, 0, ?, ?)`).run(binding.bindingId, now, now)
    const room = createRoom(store, { requestId: 'room-preview', name: 'Ops' }).room
    insertMessage(store, room.roomId, {
      seq: 0, authorKind: 'bot', authorId: alpha.botId, body: 'latest room text', finality: 'committed_complete',
    })
    insertMessage(store, room.roomId, {
      seq: 1, authorKind: 'bot', authorId: alpha.botId, body: 'should not preview', finality: 'failed',
    })
    const page = eventsSince(store, { kind: 'resync' })
    expect(page.kind).toBe('resync')
    if (page.kind !== 'resync') throw new Error('expected resync')
    const roomPreview = page.snapshot.latestPreviews?.find(item => item.scopeKind === 'room' && item.scopeId === room.roomId)
    const bindingPreview = page.snapshot.latestPreviews?.find(item => item.scopeKind === 'binding' && item.scopeId === binding.bindingId)
    expect(roomPreview?.excerpt).toBe('latest room text')
    expect(bindingPreview?.excerpt).toBe('latest main text')
    expect(page.snapshot.alerts[`room:${room.roomId}`]?.unreadMessageState).toBe(1)
  })
})
