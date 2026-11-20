import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { insertBinding } from '../src/bindings.ts'
import { createBot, setBotLifecycle } from '../src/identity.ts'
import { createRoutine, evaluateRoutineTrigger, updateRoutine } from '../src/routines.ts'
import {
  addRoomMember, archiveRoom, createRoom, getRoom, handoffCoordinator, listRooms,
  removeRoomMember, requireActiveRoom, restoreRoom,
} from '../src/rooms.ts'
import { HostStore } from '../src/store.ts'

const stores: HostStore[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})

function open(): HostStore {
  const store = new HostStore(':memory:')
  stores.push(store)
  return store
}

function seedBots(store: HostStore) {
  const alpha = createBot(store, { name: 'Alpha' })
  const beta = createBot(store, { name: 'Beta' })
  const gamma = createBot(store, { name: 'Gamma' })
  return { store, alpha, beta, gamma }
}

describe('room membership and coordinator', () => {
  it('creates a room with the primary bot as coordinator and does not open member sessions', () => {
    const { store, alpha, beta } = seedBots(open())
    const created = createRoom(store, { requestId: 'room-1', name: 'Ops', initialBotIds: [beta.botId] })
    expect(created.room.coordinatorBotId).toBe(alpha.botId)
    expect(created.room.lifecycleState).toBe('active')
    expect(created.members.map(member => member.botId).sort()).toEqual([alpha.botId, beta.botId].sort())
    expect(store.db.prepare(`SELECT COUNT(*) AS n FROM session_bindings WHERE kind = 'room_member'`).get()).toEqual({ n: 0 })
    const again = createRoom(store, { requestId: 'room-1', name: 'Ops', initialBotIds: [beta.botId] })
    expect(again.room.roomId).toBe(created.room.roomId)
    expect(() => createRoom(store, { requestId: 'room-1', name: 'Other' })).toThrow(/different payload/)
  })

  it('adds and removes members without auto-electing a coordinator', () => {
    const { store, alpha, beta, gamma } = seedBots(open())
    const { room } = createRoom(store, { requestId: 'room-2', name: 'Ops', initialBotIds: [beta.botId] })
    const added = addRoomMember(store, room.roomId, gamma.botId, room.version)
    expect(added.member.status).toBe('active')
    expect(store.db.prepare(`SELECT COUNT(*) AS n FROM session_bindings WHERE kind = 'room_member'`).get()).toEqual({ n: 0 })
    const removed = removeRoomMember(store, {
      roomId: room.roomId, botId: alpha.botId, expectedVersion: added.room.version,
    })
    expect(removed.room.coordinatorBotId).toBeNull()
    expect(removed.member.status).toBe('removed')
    expect(getRoom(store, room.roomId).members.find(member => member.botId === beta.botId)?.status).toBe('active')
    expect(() => requireActiveRoom(store, room.roomId)).not.toThrow()
  })

  it('hands the coordinator off atomically when the current coordinator is removed', () => {
    const { store, alpha, beta } = seedBots(open())
    const { room } = createRoom(store, { requestId: 'room-3', name: 'Ops', initialBotIds: [beta.botId] })
    const removed = removeRoomMember(store, {
      roomId: room.roomId, botId: alpha.botId, expectedVersion: room.version, nextCoordinatorBotId: beta.botId,
    })
    expect(removed.room.coordinatorBotId).toBe(beta.botId)
    expect(removed.room.coordinatorRoleVersion).toBe(room.coordinatorRoleVersion + 1)
  })

  it('closes the member binding, retires unclaimed deliveries, and invalidates summaries', () => {
    const { store, alpha, beta } = seedBots(open())
    const { room } = createRoom(store, { requestId: 'room-4', name: 'Ops', initialBotIds: [beta.botId] })
    const binding = insertBinding(store, {
      kind: 'room_member', botId: beta.botId, roomId: room.roomId, dshSessionId: 'room-beta', cwd: null,
    })
    const now = Date.now(), deliveryId = randomUUID(), messageId = randomUUID()
    store.db.prepare(`INSERT INTO room_messages (
      room_message_id, room_id, seq, author_kind, author_id, reply_to_message_id, body, rich_anchors_json,
      content_version, finality_state, created_at, updated_at
    ) VALUES (?, ?, 0, 'user', 'user', NULL, 'hi', '[]', 1, 'committed_complete', ?, ?)`).run(messageId, room.roomId, now, now)
    const snapshot = JSON.stringify({
      providerId: 'p', modelId: 'm', effort: null, cwd: null, fileRefs: [], bindingId: binding.bindingId,
      coordinatorRoleVersion: '0',
    })
    store.db.prepare(`INSERT INTO outbox (
      delivery_id, request_id, binding_id, dsh_session_id, native_request_id, payload_digest, snapshot_json, text, mode,
      delivery_state, retry_count, lease_version, created_at, updated_at
    ) VALUES (?, 'req', ?, 'room-beta', 'native-1', 'digest', ?, 'hi', 'queue', 'pending_dispatch', 0, 0, ?, ?)`)
      .run(deliveryId, binding.bindingId, snapshot, now, now)
    store.db.prepare(`INSERT INTO room_deliveries (
      delivery_id, request_id, room_id, room_message_id, recipient_bot_id, binding_id, dsh_session_id, native_request_id,
      payload_digest, coordinator_role_version, snapshot_json, delivery_state, retry_count, lease_version, created_at, updated_at
    ) VALUES (?, 'req', ?, ?, ?, ?, 'room-beta', 'native-1', 'digest', 0, ?, 'pending_dispatch', 0, 0, ?, ?)`)
      .run(deliveryId, room.roomId, messageId, beta.botId, binding.bindingId, snapshot, now, now)
    store.db.prepare(`INSERT INTO room_bounded_summaries (
      summary_id, room_id, from_seq, to_seq, source_message_ids_json, source_versions_json, correction_message_ids_json,
      authority_version, generator_bot_id, model_contract_json, summary_text, invalidated, invalidation_reason, created_at
    ) VALUES (?, ?, 0, 0, ?, ?, '[]', 0, ?, ?, 'note', 0, NULL, ?)`).run(
      randomUUID(), room.roomId, JSON.stringify([messageId]), JSON.stringify({ [messageId]: 1 }), beta.botId,
      JSON.stringify({ providerId: 'p', modelId: 'm', effort: null }), now,
    )
    const removed = removeRoomMember(store, { roomId: room.roomId, botId: beta.botId, expectedVersion: room.version })
    expect(removed.member.status).toBe('removed')
    expect(store.db.prepare('SELECT status FROM session_bindings WHERE binding_id = ?').get(binding.bindingId))
      .toEqual({ status: 'closed' })
    expect(store.db.prepare('SELECT delivery_state FROM room_deliveries WHERE delivery_id = ?').get(deliveryId))
      .toEqual({ delivery_state: 'cancelled' })
    expect(store.db.prepare('SELECT delivery_state FROM outbox WHERE delivery_id = ?').get(deliveryId))
      .toEqual({ delivery_state: 'cancelled' })
    expect(store.db.prepare('SELECT invalidated FROM room_bounded_summaries').get()).toEqual({ invalidated: 1 })
  })

  it('does not reroute already accepted deliveries when the coordinator is handed off', () => {
    const { store, alpha, beta } = seedBots(open())
    const { room } = createRoom(store, { requestId: 'room-5', name: 'Ops', initialBotIds: [beta.botId] })
    const binding = insertBinding(store, {
      kind: 'room_member', botId: alpha.botId, roomId: room.roomId, dshSessionId: 'room-alpha', cwd: null,
    })
    const now = Date.now(), deliveryId = randomUUID(), messageId = randomUUID()
    const snapshot = JSON.stringify({
      providerId: 'p', modelId: 'm', effort: null, cwd: null, fileRefs: [], bindingId: binding.bindingId,
      coordinatorRoleVersion: '0',
    })
    store.db.prepare(`INSERT INTO room_messages (
      room_message_id, room_id, seq, author_kind, author_id, body, rich_anchors_json, content_version, finality_state, created_at, updated_at
    ) VALUES (?, ?, 0, 'user', 'user', 'hi', '[]', 1, 'committed_complete', ?, ?)`).run(messageId, room.roomId, now, now)
    store.db.prepare(`INSERT INTO room_deliveries (
      delivery_id, request_id, room_id, room_message_id, recipient_bot_id, binding_id, dsh_session_id, native_request_id,
      payload_digest, coordinator_role_version, snapshot_json, delivery_state, receipt_ref, retry_count, lease_version, created_at, updated_at
    ) VALUES (?, 'req', ?, ?, ?, ?, 'room-alpha', 'native-1', 'digest', 0, ?, 'native_accepted', 'receipt', 0, 1, ?, ?)`)
      .run(deliveryId, room.roomId, messageId, alpha.botId, binding.bindingId, snapshot, now, now)
    const next = handoffCoordinator(store, room.roomId, beta.botId, room.version)
    expect(next.coordinatorBotId).toBe(beta.botId)
    expect(store.db.prepare('SELECT recipient_bot_id, delivery_state FROM room_deliveries WHERE delivery_id = ?').get(deliveryId))
      .toEqual({ recipient_bot_id: alpha.botId, delivery_state: 'native_accepted' })
  })

  it('archives pending work and pauses room-scoped routines without deleting history, then restore leaves them cancelled', () => {
    const { store, alpha, beta } = seedBots(open())
    const { room } = createRoom(store, { requestId: 'room-6', name: 'Ops', initialBotIds: [beta.botId] })
    const binding = insertBinding(store, {
      kind: 'room_member', botId: alpha.botId, roomId: room.roomId, dshSessionId: 'room-alpha', cwd: null,
    })
    const routine = createRoutine(store, {
      requestId: 'rtn-1', ownerBotId: alpha.botId, originBindingId: binding.bindingId, title: 'Digest',
      sourceKind: 'schedule', triggerSpec: { cron: '0 9 * * *' }, policyScope: { kind: 'room' }, cooldownMs: 1,
    })
    const now = Date.now(), deliveryId = randomUUID(), messageId = randomUUID()
    store.db.prepare(`INSERT INTO room_messages (
      room_message_id, room_id, seq, author_kind, author_id, body, rich_anchors_json, content_version, finality_state, created_at, updated_at
    ) VALUES (?, ?, 0, 'user', 'user', 'keep', '[]', 1, 'committed_complete', ?, ?)`).run(messageId, room.roomId, now, now)
    const snapshot = JSON.stringify({
      providerId: 'p', modelId: 'm', effort: null, cwd: null, fileRefs: [], bindingId: binding.bindingId,
      coordinatorRoleVersion: '0',
    })
    store.db.prepare(`INSERT INTO outbox (
      delivery_id, request_id, binding_id, dsh_session_id, native_request_id, payload_digest, snapshot_json, text, mode,
      delivery_state, retry_count, lease_version, created_at, updated_at
    ) VALUES (?, 'req', ?, 'room-alpha', 'native-1', 'digest', ?, 'hi', 'queue', 'pending_dispatch', 0, 0, ?, ?)`)
      .run(deliveryId, binding.bindingId, snapshot, now, now)
    store.db.prepare(`INSERT INTO room_deliveries (
      delivery_id, request_id, room_id, room_message_id, recipient_bot_id, binding_id, dsh_session_id, native_request_id,
      payload_digest, coordinator_role_version, snapshot_json, delivery_state, retry_count, lease_version, created_at, updated_at
    ) VALUES (?, 'req', ?, ?, ?, ?, 'room-alpha', 'native-1', 'digest', 0, ?, 'pending_dispatch', 0, 0, ?, ?)`)
      .run(deliveryId, room.roomId, messageId, alpha.botId, binding.bindingId, snapshot, now, now)
    store.db.prepare(`INSERT INTO room_delegation_chains (
      chain_id, room_id, root_user_request_id, root_room_message_id, parent_chain_id, depth, total_dispatches,
      max_depth, max_total_dispatches, status, created_at, updated_at
    ) VALUES (?, ?, 'root', ?, NULL, 0, 0, 3, 8, 'active', ?, ?)`).run(randomUUID(), room.roomId, messageId, now, now)
    const archived = archiveRoom(store, room.roomId, room.version)
    expect(archived.lifecycleState).toBe('archived')
    expect(listRooms(store)).toEqual([])
    expect(listRooms(store, { includeArchived: true })).toHaveLength(1)
    expect(store.db.prepare('SELECT delivery_state FROM room_deliveries').get()).toEqual({ delivery_state: 'cancelled' })
    expect(store.db.prepare('SELECT enabled FROM routines WHERE routine_id = ?').get(routine.routineId)).toEqual({ enabled: 0 })
    expect(store.db.prepare('SELECT status FROM room_delegation_chains').get()).toEqual({ status: 'cancelled' })
    expect(store.db.prepare('SELECT body FROM room_messages').get()).toEqual({ body: 'keep' })
    const restored = restoreRoom(store, room.roomId, archived.version)
    expect(restored.lifecycleState).toBe('active')
    expect(store.db.prepare('SELECT delivery_state FROM room_deliveries').get()).toEqual({ delivery_state: 'cancelled' })
    expect(store.db.prepare('SELECT enabled FROM routines WHERE routine_id = ?').get(routine.routineId)).toEqual({ enabled: 0 })
  })

  it('enforces Coordinator membership in SQLite and versions non-Coordinator removal', () => {
    const { store, alpha, beta, gamma } = seedBots(open())
    const { room } = createRoom(store, { requestId: 'coordinator-invariant', name: 'Ops', initialBotIds: [beta.botId] })
    expect(() => store.db.prepare('UPDATE rooms SET coordinator_bot_id = ? WHERE room_id = ?').run(gamma.botId, room.roomId))
      .toThrow(/active member/)
    expect(() => store.db.prepare("UPDATE room_members SET status = 'removed' WHERE room_id = ? AND bot_id = ?").run(room.roomId, alpha.botId))
      .toThrow(/handoff/)
    expect(() => store.db.prepare('DELETE FROM room_members WHERE room_id = ? AND bot_id = ?').run(room.roomId, alpha.botId))
      .toThrow(/handoff/)
    const removed = removeRoomMember(store, { roomId: room.roomId, botId: beta.botId, expectedVersion: room.version })
    expect(removed.room).toMatchObject({ coordinatorBotId: alpha.botId, version: room.version + 1 })
  })

  it('retires Routine outbox and request mirrors and blocks all Routine admission for an archived Room', () => {
    const { store, alpha } = seedBots(open())
    const { room } = createRoom(store, { requestId: 'routine-room', name: 'Ops' })
    const binding = insertBinding(store, {
      kind: 'room_member', botId: alpha.botId, roomId: room.roomId, dshSessionId: 'routine-room-session', cwd: null,
    })
    const input = { requestId: 'routine', ownerBotId: alpha.botId, originBindingId: binding.bindingId, title: 'Digest',
      sourceKind: 'schedule' as const, triggerSpec: { cron: '* * * * *' }, policyScope: { kind: 'room' }, cooldownMs: 1 }
    const routine = createRoutine(store, input)
    const trigger = { routineId: routine.routineId, dedupeKey: 'first', hasNewEvent: true, now: Date.now(), eventPayload: input.triggerSpec }
    const result = evaluateRoutineTrigger(store, trigger)
    expect(result).toMatchObject({ status: 'dispatched', deliveryId: expect.any(String) })
    archiveRoom(store, room.roomId, room.version)
    expect(store.db.prepare('SELECT delivery_state FROM outbox WHERE delivery_id = ?').get(result.deliveryId)).toEqual({ delivery_state: 'cancelled' })
    expect(store.db.prepare('SELECT delivery_state FROM accepted_requests WHERE binding_id = ?').get(binding.bindingId))
      .toEqual({ delivery_state: 'cancelled' })
    expect(() => createRoutine(store, { ...input, requestId: 'new-routine' })).toThrow(/archived/)
    expect(() => updateRoutine(store, routine.routineId, routine.version + 1, true)).toThrow(/archived/)
    store.db.prepare('UPDATE routines SET enabled = 1 WHERE routine_id = ?').run(routine.routineId)
    expect(evaluateRoutineTrigger(store, { ...trigger, dedupeKey: 'after-archive' })).toMatchObject({
      status: 'policy_denied', deliveryId: null,
    })
  })

  it('rejects archived bots, version mismatches, and adding a duplicate member', () => {
    const { store, alpha, beta } = seedBots(open())
    const { room } = createRoom(store, { requestId: 'room-7', name: 'Ops', initialBotIds: [beta.botId] })
    setBotLifecycle(store, beta.botId, 'archived')
    expect(() => addRoomMember(store, room.roomId, beta.botId, room.version)).toThrow(/not active/)
    const other = createBot(store, { name: 'Delta' })
    expect(() => addRoomMember(store, room.roomId, other.botId, room.version + 9)).toThrow(/does not match/)
    addRoomMember(store, room.roomId, other.botId, room.version)
    const latest = getRoom(store, room.roomId).room
    expect(() => addRoomMember(store, room.roomId, other.botId, latest.version)).toThrow(/already a room member/)
    expect(alpha.botId).toBe(getRoom(store, room.roomId).room.coordinatorBotId)
  })
})
