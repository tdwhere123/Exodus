import { botId, isTerminalWorkItemStatus, workItemId, type LifecycleImpact } from '@exodus/protocol'
import { denied } from './errors.ts'
import { getBot, listBots, readSettings } from './identity.ts'
import { listAllRoomMembers, listRooms } from './rooms.ts'
import type { HostStore } from './store.ts'
import { getWorkItem } from './work-item-queries.ts'
import { workIdsAttributedTo } from './work-privacy.ts'

export function readLifecycleImpact(store: HostStore, targetId: string): LifecycleImpact {
  const target = getBot(store, targetId)
  if (target.lifecycleState === 'deleted_tombstone') throw denied('deleted Bot has no lifecycle impact to review')
  const candidates = listBots(store).filter(bot => bot.botId !== targetId && bot.lifecycleState === 'active')
    .map(bot => ({ botId: botId(bot.botId), name: bot.name }))
  const membership = new Map<string, Set<string>>()
  for (const member of listAllRoomMembers(store)) {
    if (member.status !== 'active') continue
    const members = membership.get(member.roomId) ?? new Set<string>()
    members.add(member.botId)
    membership.set(member.roomId, members)
  }
  const rooms = listRooms(store, { includeArchived: true })
  const memberRooms = rooms.filter(room => membership.get(room.roomId)?.has(targetId))
    .map(({ roomId, name }) => ({ roomId, name }))
  const coordinatorRooms = rooms.filter(room => room.coordinatorBotId === targetId).map(room => ({
    roomId: room.roomId, name: room.name, version: room.version,
    eligibleSuccessors: room.lifecycleState === 'active'
      ? candidates.filter(candidate => membership.get(room.roomId)?.has(candidate.botId)) : [],
  }))
  const activeWorkItems = workIdsAttributedTo(store, targetId).map(id => getWorkItem(store, id))
    .filter(work => !work.cancelRequested && !isTerminalWorkItemStatus(work.status))
    .map(work => ({ workItemId: workItemId(work.workItemId), title: work.title, status: work.status }))
  const { count: enabledRoutineCount } = store.db.prepare('SELECT COUNT(*) AS count FROM routines WHERE owner_bot_id = ? AND enabled = 1')
    .get(targetId) as { count: number }
  return {
    version: target.version, isPrimary: readSettings(store).primaryBotId === targetId,
    primaryCandidates: candidates, coordinatorRooms, memberRooms, activeWorkItems,
    pendingDeliveryCount: pendingDeliveries(store, targetId), enabledRoutineCount,
  }
}

function pendingDeliveries(store: HostStore, botId: string): number {
  const outstanding = "('pending_dispatch', 'unknown_pending_reconcile', 'native_accepted')"
  const row = store.db.prepare(`
    SELECT COUNT(*) AS count FROM (
      SELECT delivery_id FROM room_deliveries WHERE recipient_bot_id = ? AND delivery_state IN ${outstanding}
      UNION ALL
      SELECT o.delivery_id FROM outbox o JOIN session_bindings b ON b.binding_id = o.binding_id
      WHERE COALESCE(b.bot_id, b.caller_bot_id) = ? AND o.delivery_state IN ${outstanding}
        AND NOT EXISTS (SELECT 1 FROM room_deliveries r WHERE r.delivery_id = o.delivery_id)
    )
  `).get(botId, botId) as { count: number }
  return row.count
}
