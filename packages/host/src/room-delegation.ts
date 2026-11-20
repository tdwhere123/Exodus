import { randomUUID } from 'node:crypto'
import type { RoomRecord } from '@exodus/protocol'
import { managedBindingBySession } from './bindings.ts'
import { denied } from './errors.ts'
import type { NativeRuntime } from './native-runtime.ts'
import { requireActiveRoomMember } from './rooms.ts'
import type { HostStore } from './store.ts'

const MAX_DELEGATION_DEPTH = 2
const MAX_ROOT_DISPATCHES = 5

export type RoomDelegationCaller = { readonly sessionId: string, readonly turn: number }
type DelegationParent = { botId: string, messageId: string, requestId: string, chainId: string | null }
type Chain = {
  chain_id: string, depth: number, root_user_request_id: string, root_room_message_id: string,
  total_dispatches: number, max_depth: number, max_total_dispatches: number, status: string
}

export function delegationStopped() {
  return denied('delegation chain stopped: limit reached', { kind: 'stopped_limit_reached' })
}

export function resolveRoomDelegationParent(
  store: HostStore, native: NativeRuntime, room: RoomRecord, caller: RoomDelegationCaller,
): DelegationParent {
  const binding = managedBindingBySession(store, caller.sessionId)
  if (binding?.kind !== 'room_member' || binding.status !== 'active' || binding.roomId !== room.roomId
    || room.coordinatorBotId === null || binding.botId !== room.coordinatorBotId
    || native.currentTurn(caller.sessionId) !== caller.turn) throw denied('Room delegation requires the active Coordinator Turn')
  requireActiveRoomMember(store, room.roomId, binding.botId)
  const parent = store.db.prepare(`SELECT d.request_id, m.room_message_id, m.delegation_chain_id, d.coordinator_role_version
    FROM turn_bindings t JOIN room_deliveries d ON d.binding_id = ? AND d.dsh_session_id = t.dsh_session_id
      AND d.request_id = t.request_id
    JOIN room_messages m ON m.room_message_id = d.room_message_id
    WHERE t.dsh_session_id = ? AND t.turn = ?
      AND t.turn > COALESCE((SELECT native_turn FROM room_publication_cutoffs WHERE binding_id = d.binding_id), -1)`)
    .get(binding.bindingId, caller.sessionId, caller.turn) as {
      request_id: string, room_message_id: string, delegation_chain_id: string | null, coordinator_role_version: number
    } | undefined
  if (parent === undefined || parent.coordinator_role_version !== room.coordinatorRoleVersion) {
    throw denied('Room delegation requires current Coordinator lineage')
  }
  return { botId: binding.botId, messageId: parent.room_message_id, requestId: parent.request_id, chainId: parent.delegation_chain_id }
}

export function advanceRoomDelegation(
  store: HostStore, roomId: string, parent: DelegationParent, recipients: number,
): { id: string, status: 'active' | 'stopped_limit_reached' } {
  const now = Date.now()
  const insert = store.db.prepare('INSERT INTO room_delegation_chains VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  const enclosing = parent.chainId === null ? undefined : store.db.prepare(
    'SELECT * FROM room_delegation_chains WHERE chain_id = ? AND room_id = ?',
  ).get(parent.chainId, roomId) as Chain | undefined
  if (parent.chainId !== null && enclosing === undefined) throw denied('Room delegation lineage is missing')
  const rootMessageId = enclosing?.root_room_message_id ?? parent.messageId
  let root = store.db.prepare(`SELECT * FROM room_delegation_chains
    WHERE room_id = ? AND root_room_message_id = ? AND parent_chain_id IS NULL AND depth = 0`).get(roomId, rootMessageId) as Chain | undefined
  if (root === undefined) {
    if (enclosing !== undefined) throw denied('Room delegation root is missing')
    const id = randomUUID()
    insert.run(id, roomId, parent.requestId, rootMessageId, null, 0, 0, MAX_DELEGATION_DEPTH, MAX_ROOT_DISPATCHES, 'active', now, now)
    root = { chain_id: id, root_user_request_id: parent.requestId, root_room_message_id: rootMessageId,
      depth: 0, total_dispatches: 0, max_depth: MAX_DELEGATION_DEPTH, max_total_dispatches: MAX_ROOT_DISPATCHES, status: 'active' }
  }
  if (root.status === 'cancelled') throw denied('Room delegation lineage was retired')
  if (root.status === 'stopped_limit_reached') throw delegationStopped()
  const depth = (enclosing ?? root).depth + 1
  const stopped = depth > root.max_depth || root.total_dispatches + recipients > root.max_total_dispatches
  const status = stopped ? 'stopped_limit_reached' : 'active'
  const total = root.total_dispatches + (stopped ? 0 : recipients)
  const id = randomUUID()
  store.db.prepare('UPDATE room_delegation_chains SET total_dispatches = ?, status = ?, updated_at = ? WHERE chain_id = ?')
    .run(total, status, now, root.chain_id)
  insert.run(id, roomId, root.root_user_request_id, rootMessageId, (enclosing ?? root).chain_id,
    depth, total, root.max_depth, root.max_total_dispatches, status, now, now)
  if (stopped) store.appendEvent('room/delegation_stopped', {
    roomId, chainId: id, status, depth, totalDispatches: total,
  })
  return { id, status }
}
