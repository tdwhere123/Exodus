import { botId, roomId, sourceRef } from '@exodus/protocol'
import type { AlayaAclKernel } from './alaya-ports.ts'
import {
  activeAlayaRoom, activeAlayaRoomMember, alayaGrant, alayaSource, botLifecycle,
  canReadAlayaSource, type AlayaSourceRow,
} from './alaya-source-access.ts'
import { getBinding } from './bindings.ts'
import { digestStableJson } from './digest.ts'
import { denied, invalid, payloadConflict } from './errors.ts'
import type { HostStore } from './store.ts'
import { getWorkItem, requireRunnableWork } from './work-item-queries.ts'

type DelegationInput = Parameters<AlayaAclKernel['delegateWorkExcerpt']>[0]
type DelegationRow = {
  delegation_id: string, payload_digest: string, work_item_id: string, caller_bot_id: string, target_bot_id: string,
  target_binding_id: string, source_ref: string, source_version: number, excerpt_text: string, room_id: string | null, retired: number,
}
const MAX_EXCERPT_CHARS = 4096

export function createAlayaWorkDelegation(store: HostStore) {
  return {
    delegateWorkExcerpt: (input: DelegationInput) => store.transact(() => admitDelegation(store, input)),
    readDelegatedWorkExcerpts: (input: { readonly workItemId: string, readonly targetBindingId: string, readonly dshSessionId: string }) =>
      readDelegatedWorkExcerpts(store, input),
    canPublishDelegatedWorkToRoom: (workItemId: string, targetRoomId: string) =>
      canPublishDelegatedWorkToRoom(store, workItemId, targetRoomId),
  }
}

function admitDelegation(store: HostStore, input: DelegationInput): void {
  const { delegationId, workItemId, callerBotId, targetBindingId, excerptText, restrictedAudience } = input
  if (delegationId.trim().length === 0 || excerptText.trim().length === 0 || excerptText.length > MAX_EXCERPT_CHARS) {
    throw invalid('delegation requires a stable identity and bounded excerpt')
  }
  const digest = digestStableJson(input)
  const prior = store.db.prepare('SELECT payload_digest FROM alaya_work_delegations WHERE delegation_id = ?')
    .get(delegationId) as { payload_digest: string } | undefined
  if (prior !== undefined) {
    if (prior.payload_digest !== digest) throw payloadConflict(delegationId)
    return
  }
  const item = getWorkItem(store, workItemId), target = getBinding(store, targetBindingId)
  requireRunnableWork(item)
  const targetBotId = target.botId
  const workRoom = item.audienceScope.roomId
  const targetRoom = restrictedAudience.kind === 'room_verified' ? restrictedAudience.roomId : null
  if (item.ownerBotId !== callerBotId || item.audienceScope.kind !== 'restricted_delegation'
    || target.kind !== 'bot_fork' || target.status !== 'active' || target.workItemId !== workItemId
    || targetBotId === null || targetBotId === callerBotId || botLifecycle(store, targetBotId) !== 'active'
    || !item.audienceScope.allowedBotIds.includes(targetBotId)
    || item.audienceScope.allowedBotIds.some(id => id !== targetBotId && id !== callerBotId)
    || (workRoom !== null && (!activeAlayaRoomMember(store, workRoom, targetBotId) || !activeAlayaRoomMember(store, workRoom, callerBotId)))
    || (restrictedAudience.kind === 'bot_only' ? restrictedAudience.botId !== targetBotId : targetRoom !== workRoom)) {
    throw denied('delegation requires the attributed WorkItem and independent recipient binding')
  }
  const source = alayaSource(store, input.sourceRef)
  if (source === undefined || !canReadAlayaSource(store, { kind: 'bot_execution', botId: callerBotId, roomId: null }, source)
    || !source.excerpt_text.includes(excerptText)) throw denied('delegated excerpt is outside the caller source authority')
  if (targetRoom !== null && !roomWideDelivery(store, targetRoom, source)) throw denied('delegation source is not deliverable to the Room')
  store.db.prepare(`INSERT INTO alaya_work_delegations (delegation_id, payload_digest, work_item_id, caller_bot_id,
    target_bot_id, target_binding_id, source_ref, source_version, excerpt_text, room_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(delegationId, digest, workItemId, callerBotId, targetBotId, targetBindingId, source.source_ref, source.source_version, excerptText, targetRoom)
}

export function readDelegatedWorkExcerpts(
  store: HostStore, input: { readonly workItemId: string, readonly targetBindingId: string, readonly dshSessionId: string },
) {
  const rows = store.db.prepare('SELECT * FROM alaya_work_delegations WHERE target_binding_id = ? ORDER BY rowid')
    .all(input.targetBindingId) as DelegationRow[]
  if (rows.length === 0) return []
  const binding = getBinding(store, input.targetBindingId)
  const work = getWorkItem(store, input.workItemId)
  requireRunnableWork(work)
  if (binding.status !== 'active' || binding.kind !== 'bot_fork' || binding.workItemId !== work.workItemId
    || binding.dshSessionId !== input.dshSessionId || binding.botId === null || botLifecycle(store, binding.botId) !== 'active') {
    throw denied('delegation does not belong to this live WorkItem Session')
  }
  if (work.audienceScope.roomId !== null && (!activeAlayaRoomMember(store, work.audienceScope.roomId, work.ownerBotId)
    || !activeAlayaRoomMember(store, work.audienceScope.roomId, binding.botId))) throw denied('delegation Room membership was retired')
  return rows.map(row => {
    if (row.work_item_id !== input.workItemId || row.target_bot_id !== binding.botId || !delegationLive(store, row)) {
      throw denied('delegated source authorization changed', { kind: 'requires_clean_session', invalidatedSourceRefs: [row.source_ref] })
    }
    return {
      sourceRef: sourceRef(row.source_ref), sourceVersion: row.source_version, excerptText: row.excerpt_text,
      restrictedAudience: row.room_id === null
        ? { kind: 'bot_only' as const, botId: botId(row.target_bot_id) }
        : { kind: 'room_verified' as const, roomId: roomId(row.room_id) },
    }
  })
}

function delegationLive(store: HostStore, row: DelegationRow): boolean {
  const source = alayaSource(store, row.source_ref)
  return row.retired === 0 && source?.source_version === row.source_version
    && canReadAlayaSource(store, { kind: 'bot_execution', botId: botId(row.caller_bot_id), roomId: null }, source)
    && (row.room_id === null || roomWideDelivery(store, row.room_id, source))
}

function roomWideDelivery(store: HostStore, room: string, row: AlayaSourceRow): boolean {
  if (!activeAlayaRoom(store, room) || alayaGrant(store, row.source_ref, 'room', room) !== 'active') return false
  const members = store.db.prepare("SELECT bot_id FROM room_members WHERE room_id = ? AND status = 'active'")
    .all(room) as { bot_id: string }[]
  return members.length > 0 && members.every(member => canReadAlayaSource(store, {
    kind: 'bot_execution', botId: botId(member.bot_id), roomId: roomId(room),
  }, row))
}

export function hasAlayaWorkDelegation(store: HostStore, bindingId: string): boolean {
  return store.db.prepare('SELECT 1 FROM alaya_work_delegations WHERE target_binding_id = ? LIMIT 1').get(bindingId) !== undefined
}

export function canPublishDelegatedWorkToRoom(store: HostStore, workItemId: string, room: string): boolean {
  const rows = store.db.prepare('SELECT * FROM alaya_work_delegations WHERE work_item_id = ?').all(workItemId) as DelegationRow[]
  return rows.length > 0 && rows.every(row => row.room_id === room && delegationLive(store, row))
}
