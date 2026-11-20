import type { CleanupItem, DeliveryState, RoomMessageFinality } from '@exodus/protocol'
import { invalidateRoomSummariesForMessages } from './rooms.ts'
import { settleRevokedRoomStreams } from './room-stream-projection.ts'
import type { HostStore } from './store.ts'

export function applyRoomBotLifecycle(
  store: HostStore,
  botId: string,
  kind: 'archive' | 'permanent_delete',
): CleanupItem[] {
  const now = Date.now()
  const roomIds = (store.db.prepare(`
    SELECT room_id FROM rooms WHERE coordinator_bot_id = ?
    UNION
    SELECT room_id FROM room_members WHERE bot_id = ? AND status = 'active'
    UNION
    SELECT room_id FROM room_messages WHERE author_kind = 'bot' AND author_id = ? AND finality_state = 'streaming'
  `).all(botId, botId, botId) as { room_id: string }[]).map(row => row.room_id)

  for (const roomId of roomIds) {
    const room = store.db.prepare(
      'SELECT coordinator_bot_id, coordinator_role_version, version FROM rooms WHERE room_id = ?',
    ).get(roomId) as { coordinator_bot_id: string | null, coordinator_role_version: number, version: number } | undefined
    if (room?.coordinator_bot_id === botId) {
      const nextRoleVersion = room.coordinator_role_version + 1
      const nextVersion = room.version + 1
      store.db.prepare(`UPDATE rooms SET coordinator_bot_id = NULL, coordinator_role_version = ?, version = ?, updated_at = ?
        WHERE room_id = ?`).run(nextRoleVersion, nextVersion, now, roomId)
      store.appendEvent('room/coordinator_changed', {
        roomId, coordinatorBotId: null, coordinatorRoleVersion: nextRoleVersion, version: nextVersion,
      })
    }
    const member = store.db.prepare(`UPDATE room_members
      SET status = 'removed', removed_at = ?, role_version = role_version + 1
      WHERE room_id = ? AND bot_id = ? AND status = 'active'
      RETURNING role_version`).get(now, roomId, botId) as { role_version: number } | undefined
    if (member !== undefined) {
      if (room?.coordinator_bot_id !== botId) {
        store.db.prepare('UPDATE rooms SET version = version + 1, updated_at = ? WHERE room_id = ?').run(now, roomId)
      }
      store.appendEvent('room/member_changed', {
        roomId, botId, status: 'removed', roleVersion: member.role_version,
      })
    }
    settleRevokedRoomStreams(store, roomId, botId)
    invalidateRoomSummariesForMessages(
      store, roomId, [], kind === 'permanent_delete' ? 'bot_permanently_deleted' : 'member_removed',
    )
    store.db.prepare(`UPDATE room_delegation_chains SET status = 'cancelled', updated_at = ?
      WHERE room_id = ? AND status = 'active'`).run(now, roomId)
  }

  const cancelledDeliveries = store.db.prepare(`
    UPDATE room_deliveries
    SET delivery_state = 'cancelled', lease_version = lease_version + 1, updated_at = ?
    WHERE recipient_bot_id = ? AND delivery_state IN ('pending_dispatch', 'unknown_pending_reconcile', 'native_accepted')
    RETURNING room_id, room_message_id, delivery_id, recipient_bot_id, delivery_state, receipt_ref
  `).all(now, botId) as {
    room_id: string, room_message_id: string, delivery_id: string, recipient_bot_id: string
    delivery_state: DeliveryState, receipt_ref: string | null
  }[]
  for (const row of cancelledDeliveries) {
    store.appendEvent('room/delivery_updated', {
      roomId: row.room_id, roomMessageId: row.room_message_id, deliveryId: row.delivery_id,
      recipientBotId: row.recipient_bot_id, deliveryState: row.delivery_state, receiptRef: row.receipt_ref,
    })
  }

  if (kind === 'permanent_delete') {
    const tombstoned = store.db.prepare(`
      UPDATE room_messages
      SET author_kind = 'deleted_bot_tombstone', author_id = 'deleted', updated_at = ?
      WHERE author_kind = 'bot' AND author_id = ?
      RETURNING room_id, room_message_id, seq, content_version, finality_state
    `).all(now, botId) as {
      room_id: string, room_message_id: string, seq: number, content_version: number, finality_state: RoomMessageFinality
    }[]
    for (const msg of tombstoned) {
      store.appendEvent('room/message_updated', {
        roomId: msg.room_id, roomMessageId: msg.room_message_id, seq: msg.seq,
        contentVersion: msg.content_version, finalityState: msg.finality_state,
      })
    }
    store.db.prepare(`UPDATE room_bounded_summaries SET generator_bot_id = 'deleted' WHERE generator_bot_id = ?`).run(botId)
    store.db.prepare('DELETE FROM room_consumption_ledger WHERE bot_id = ?').run(botId)
    store.db.prepare(`DELETE FROM room_replay_dependencies WHERE binding_id IN (
      SELECT binding_id FROM session_bindings WHERE kind = 'room_member' AND bot_id = ?)`).run(botId)
  }

  return [
    { kind: 'room_coordinator', state: 'completed', detail: 'room membership, coordinator role, summaries, and chains updated' },
    { kind: 'room_pending_delivery', state: 'completed', detail: 'pending room deliveries retired' },
    {
      kind: 'room_shared_tombstone',
      state: 'completed',
      detail: kind === 'permanent_delete' ? 'shared room messages tombstoned' : 'shared room messages retained for archive',
    },
  ]
}
