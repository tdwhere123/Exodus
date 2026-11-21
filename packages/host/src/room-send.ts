import { createHash, randomUUID } from 'node:crypto'
import { parseRoomDelivery, parseRoomMessage, parseRoomReadState, type CancelRoomDeliveryResult, type FrozenSendSnapshot, type NativeDeliveryPort, type QuoteRef, type RoomDelivery, type RoomMessage, type RoomMessagesPage, type RoomMentionTarget, type RoomRecord, type SendRoomMessageResult, type SessionBinding } from '@exodus/protocol'
import { getBinding, insertBinding, listBindings, supersedeBinding } from './bindings.ts'
import { HostNativeDelivery, requestRoomDeliveryCancellation, settleRoomDeliveryCancellation } from './delivery-port.ts'
import { digestStableJson } from './digest.ts'
import { denied, invalid, notFound, payloadConflict } from './errors.ts'
import { readSettings, requireActiveBot } from './identity.ts'
import type { NativeRuntime } from './native-runtime.ts'
import { resolveFileRefPath } from './path.ts'
import { effectiveWorkspaceRoots } from './workspace-roots-schema.ts'
import { readWorkspaceResource, resolvePublicWorkspaceCwd } from './workspace-private-paths.ts'
import { assertQuoteAudience, verifyQuoteMessageRefs } from './rich-ui-views.ts'
import { advanceRoomDelegation, delegationStopped, resolveRoomDelegationParent, type RoomDelegationCaller } from './room-delegation.ts'
import { resolveRoomSendTargets, type RoomSendTargetResult } from './room-mentions.ts'
import {
  invalidateRoomSummariesForMessages, requireActiveRoom, requireActiveRoomMember,
} from './rooms.ts'
import { allocateNextRoomSeq } from './room-stream-projection.ts'
import { dispatchOrReconcile, drainDispatches, getAcceptedRequest, installResourcePolicy, type AcceptedSend } from './send.ts'
import type { HostStore } from './store.ts'

export type SendRoomMessageInput = {
  readonly requestId: string, readonly roomId: string, readonly text: string
  readonly mentions?: readonly RoomMentionTarget[], readonly replyToMessageId?: string | null
  readonly cwd?: string | null, readonly fileRefs?: readonly { readonly path: string }[]
  readonly quoteRefs?: readonly QuoteRef[]
}

export type PrivateMemberDeliveryInput = {
  readonly requestId: string, readonly roomId: string, readonly botId: string
  readonly bindingId: string, readonly text: string, readonly cwd?: string | null
}

type MessageRow = {
  room_message_id: string, room_id: string, seq: number, author_kind: string, author_id: string
  reply_to_message_id: string | null, body: string, rich_anchors_json: string, content_version: number
  finality_state: string, binding_id: string | null, dsh_session_id: string | null, native_turn: number | null
  native_step: number | null, native_attempt_id: string | null, native_message_id: string | null
  dsh_source_ref: string | null, delegation_chain_id: string | null, created_at: number, updated_at: number
}
type DeliveryRow = {
  delivery_id: string, request_id: string, room_id: string, room_message_id: string, recipient_bot_id: string
  binding_id: string, dsh_session_id: string, native_request_id: string, coordinator_role_version: number | null
  delivery_state: string, receipt_ref: string | null, retry_count: number, lease_version: number
  created_at: number, updated_at: number
}
type Targets = Extract<RoomSendTargetResult, { kind: 'ok' }>
type PlannedBinding = { botId: string, roleVersion: number, existing?: SessionBinding, replace?: true, sessionId: string }

export async function sendRoomMessage(
  store: HostStore, native: NativeRuntime, workspaceRoot: string | undefined, input: SendRoomMessageInput,
  port: NativeDeliveryPort = new HostNativeDelivery(store, native), caller?: RoomDelegationCaller,
): Promise<SendRoomMessageResult> {
  installResourcePolicy(store, () => workspaceRoot)
  const text = input.text.trim()
  if (text.length === 0) throw invalid('send text is required')
  const replyTo = input.replyToMessageId ?? null
  const payload = {
    roomId: input.roomId, text, replyToMessageId: replyTo, cwd: input.cwd ?? null,
    fileRefs: (input.fileRefs ?? []).map(ref => ref.path),
    ...(input.quoteRefs?.length ? { quoteRefs: input.quoteRefs } : {}),
  }
  const digest = digestStableJson({ ...payload, mentions: input.mentions ?? null, caller: caller ?? null })
  const legacyDigest = caller === undefined && !input.quoteRefs?.length
    ? digestStableJson({ ...payload, mentions: input.mentions ?? [], delegationChainId: null }) : null
  const replay = replayAccepted(store, input.requestId, digest, legacyDigest)
  if (replay !== undefined) {
    await dispatchPending(store, port, replay.deliveries)
    return { kind: 'accepted', message: replay.message, deliveries: deliveriesFor(store, replay.message.roomMessageId) }
  }
  if (readSettings(store).globalEmergencyStop) throw denied('global emergency stop is active')
  const verifiedQuotes = input.quoteRefs?.length ? await verifyQuoteMessageRefs(store, native, input.quoteRefs) : undefined
  const room = requireActiveRoom(store, input.roomId)
  const targets = resolveRoomSendTargets(store, room, input)
  if (targets.kind === 'rejected') return { kind: 'rejected_targets', error: targets.error }
  assertQuoteAudience(store, input.quoteRefs, targets.botIds, room.roomId, verifiedQuotes)
  if (caller !== undefined) resolveRoomDelegationParent(store, native, room, caller)
  if (replyTo !== null) assertReplyInRoom(store, input.roomId, replyTo)
  const cwd = resolvePublicWorkspaceCwd(store, effectiveWorkspaceRoots(store, workspaceRoot), input.cwd ?? null)
  const planned: PlannedBinding[] = targets.botIds.map(botId => {
    const roleVersion = requireActiveRoomMember(store, room.roomId, botId).roleVersion
    const existing = roomBinding(store, room.roomId, botId)
    if (existing === undefined) return { botId, roleVersion, sessionId: `session-${randomUUID()}` }
    if (requiresCleanRoomSession(store, existing.bindingId)) {
      return { botId, roleVersion, existing, replace: true, sessionId: `session-${randomUUID()}` }
    }
    return { botId, roleVersion, existing, sessionId: existing.dshSessionId }
  })
  const provisioning = store.db.prepare('INSERT INTO room_session_intents VALUES (?, ?, ?, ?, ?)')
  const created: string[] = []
  let committed
  try {
    for (const plan of planned) {
      if (plan.existing !== undefined && !plan.replace) continue
      provisioning.run(plan.sessionId, room.roomId, plan.botId, room.version, plan.roleVersion)
      created.push(plan.sessionId)
      await native.createSession(cwd, plan.sessionId)
    }
    committed = store.transact(() => commitRoomSend(store, native, workspaceRoot, {
      input, digest, legacyDigest, text, replyTo, cwd, room, targets, planned, caller, verifiedQuotes,
    }))
  } finally {
    await deleteRoomSessionOrphans(store, native, created)
  }
  if (committed.kind === 'stopped') throw delegationStopped()
  await Promise.allSettled(planned.filter(plan => plan.replace).map(async plan => {
    const previous = plan.existing!
    await native.stopSession(previous.dshSessionId)
    const pending = store.db.prepare('SELECT delivery_id FROM outbox WHERE binding_id = ? AND room_cancel_requested = 1')
      .all(previous.bindingId) as { delivery_id: string }[]
    await drainDispatches(store, pending.map(delivery => delivery.delivery_id))
    for (const delivery of pending) await settleRoomDeliveryCancellation(store, native, delivery.delivery_id)
  }))
  await dispatchPending(store, port, committed.deliveries)
  return { kind: 'accepted', message: committed.message, deliveries: deliveriesFor(store, committed.message.roomMessageId) }
}

export async function acceptPrivateMemberDelivery(
  store: HostStore, native: NativeRuntime, workspaceRoot: string | undefined,
  input: PrivateMemberDeliveryInput,
  port: NativeDeliveryPort = new HostNativeDelivery(store, native),
): Promise<AcceptedSend> {
  installResourcePolicy(store, () => workspaceRoot)
  const text = input.text.trim()
  if (text.length === 0) throw invalid('send text is required')
  const digest = digestStableJson({
    kind: 'private_room_member', roomId: input.roomId, botId: input.botId,
    bindingId: input.bindingId, text, cwd: input.cwd ?? null,
  })
  const prepared = store.transact(() => {
    const existing = store.db.prepare('SELECT payload_digest FROM accepted_requests WHERE request_id = ?')
      .get(input.requestId) as { payload_digest: string } | undefined
    if (existing !== undefined) {
      if (existing.payload_digest !== digest) throw payloadConflict(input.requestId)
      const accepted = getAcceptedRequest(store, input.requestId)!
      const outbox = store.db.prepare('SELECT delivery_id FROM outbox WHERE request_id = ? AND binding_id = ?')
        .get(input.requestId, accepted.bindingId) as { delivery_id: string } | undefined
      return { accepted, deliveryId: outbox?.delivery_id ?? null }
    }
    if (readSettings(store).globalEmergencyStop) throw denied('global emergency stop is active')
    const room = requireActiveRoom(store, input.roomId)
    requireActiveRoomMember(store, room.roomId, input.botId)
    const binding = getBinding(store, input.bindingId)
    if (binding.kind !== 'room_member' || binding.roomId !== room.roomId || binding.botId !== input.botId || binding.status !== 'active') {
      throw denied('Room member binding is not active')
    }
    const cwd = resolvePublicWorkspaceCwd(store, effectiveWorkspaceRoots(store, workspaceRoot), input.cwd === undefined ? binding.cwd : input.cwd)
    const snapshot = freezeRoomSnapshot(store, workspaceRoot, binding, cwd, [], room.coordinatorRoleVersion)
    const now = Date.now(), deliveryId = randomUUID(), snapshotJson = JSON.stringify(snapshot)
    // Private Room member delivery writes ONLY accepted_requests + outbox: zero room_messages row and zero seq.
    store.db.prepare(`INSERT INTO accepted_requests (
      request_id, payload_digest, binding_id, snapshot_json, text, mode,
      admission_state, delivery_state, native_request_id, native_receipt_ref,
      retry_count, lease_version, created_at, updated_at, execution_overridden
    ) VALUES (?, ?, ?, ?, ?, 'queue', 'accepted', 'pending_dispatch', ?, NULL, 0, 0, ?, ?, 0)`)
      .run(input.requestId, digest, binding.bindingId, snapshotJson, text, input.requestId, now, now)
    store.db.prepare(`INSERT INTO outbox (
      delivery_id, request_id, binding_id, dsh_session_id, native_request_id,
      payload_digest, snapshot_json, text, mode, delivery_state, receipt_ref,
      retry_count, lease_version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queue', 'pending_dispatch', NULL, 0, 0, ?, ?)`)
      .run(deliveryId, input.requestId, binding.bindingId, binding.dshSessionId, input.requestId,
        digest, snapshotJson, text, now, now)
    return {
      accepted: {
        requestId: input.requestId, bindingId: binding.bindingId, dshSessionId: binding.dshSessionId,
        nativeRequestId: input.requestId, snapshot, deliveryState: 'pending_dispatch' as const, receiptRef: null,
      },
      deliveryId,
    }
  })
  if (prepared.deliveryId === null || (prepared.accepted.deliveryState !== 'pending_dispatch'
    && prepared.accepted.deliveryState !== 'unknown_pending_reconcile')) {
    return prepared.accepted
  }
  return dispatchOrReconcile(store, port, prepared.deliveryId)
}

export async function deleteRoomSessionOrphans(
  store: HostStore, native: NativeRuntime, sessionIds?: readonly string[],
): Promise<void> {
  const intents = store.db.prepare('SELECT session_id FROM room_session_intents').all() as { session_id: string }[]
  for (const { session_id: id } of intents) {
    if (sessionIds !== undefined && !sessionIds.includes(id)) continue
    const result = await native.deletePrivateSession(id)
    if (result.kind === 'accepted') store.db.prepare('DELETE FROM room_session_intents WHERE session_id = ?').run(id)
  }
}

export async function cancelRoomDelivery(
  store: HostStore, native: NativeRuntime,
  input: { readonly roomId: string, readonly roomMessageId: string, readonly deliveryId?: string | null },
): Promise<CancelRoomDeliveryResult> {
  const rows = store.transact(() => {
    const message = loadMessage(store, input.roomMessageId)
    if (message?.room_id !== input.roomId) throw notFound('room_message', input.roomMessageId)
    const rows = loadTargetDeliveries(store, input)
    for (const row of rows) requestRoomDeliveryCancellation(store, row.delivery_id)
    return rows
  })
  await reconcileRoomCancellations(store, native, rows.map(row => row.delivery_id))
  const deliveries = rows.map(row => toDelivery(loadDelivery(store, row.delivery_id)!))
  return {
    cancelledDeliveryIds: deliveries.filter(row => row.deliveryState === 'cancelled').map(row => row.deliveryId),
    alreadyClaimedDeliveryIds: deliveries.filter(row => row.deliveryState === 'native_accepted').map(row => row.deliveryId),
    deliveries,
  }
}

export async function reconcileRoomCancellations(store: HostStore, native: NativeRuntime, ids: readonly string[]): Promise<void> {
  await Promise.all(ids.map(async id => {
    await drainDispatches(store, [id])
    await settleRoomDeliveryCancellation(store, native, id)
  }))
}

export function listRoomMessages(
  store: HostStore,
  input: { readonly roomId: string, readonly afterSeq?: number | null, readonly beforeSeq?: number | null, readonly limit?: number },
): RoomMessagesPage {
  if (store.db.prepare('SELECT 1 FROM rooms WHERE room_id = ?').get(input.roomId) === undefined) throw notFound('room', input.roomId)
  const limit = input.limit ?? 50, clauses = ['room_id = ?'], args: Array<string | number> = [input.roomId]
  if (input.afterSeq !== undefined && input.afterSeq !== null) { clauses.push('seq > ?'); args.push(input.afterSeq) }
  if (input.beforeSeq !== undefined && input.beforeSeq !== null) { clauses.push('seq < ?'); args.push(input.beforeSeq) }
  const rows = store.db.prepare(`SELECT * FROM room_messages WHERE ${clauses.join(' AND ')} ORDER BY seq ASC LIMIT ?`)
    .all(...args, limit + 1) as MessageRow[]
  const hasMore = rows.length > limit, messages = rows.slice(0, limit).map(toMessage)
  const ids = messages.map(message => message.roomMessageId)
  return {
    messages, hasMore,
    deliveries: ids.length === 0 ? [] : deliveriesForIds(store, input.roomId, ids),
    readStates: ids.length === 0 ? [] : readStatesFor(store, input.roomId, ids),
  }
}
function commitRoomSend(
  store: HostStore, native: NativeRuntime, workspaceRoot: string | undefined,
  send: {
    input: SendRoomMessageInput, digest: string, legacyDigest: string | null, text: string, replyTo: string | null, cwd: string | null,
    room: RoomRecord, targets: Targets, planned: readonly PlannedBinding[], caller: RoomDelegationCaller | undefined,
    verifiedQuotes: ReadonlySet<string> | undefined
  },
): { kind: 'accepted', message: RoomMessage, deliveries: RoomDelivery[] } | { kind: 'stopped' } {
  const { input, digest, legacyDigest, text, replyTo, cwd, planned, caller, verifiedQuotes } = send
  const replay = replayAccepted(store, input.requestId, digest, legacyDigest)
  if (replay !== undefined) return { kind: 'accepted', ...replay }
  if (readSettings(store).globalEmergencyStop) throw denied('global emergency stop is active')
  const room = requireActiveRoom(store, input.roomId)
  const targets = resolveRoomSendTargets(store, room, input)
  if (targets.kind !== 'ok' || targets.botIds.length !== planned.length || targets.botIds.some((id, i) => id !== planned[i]!.botId)
    || (send.targets.usesCoordinator && room.coordinatorRoleVersion !== send.room.coordinatorRoleVersion)
    || (planned.some(plan => plan.existing === undefined || plan.replace) && room.version !== send.room.version)) {
    throw denied('Room routing changed before acceptance')
  }
  assertQuoteAudience(store, input.quoteRefs, targets.botIds, room.roomId, verifiedQuotes)
  const currentBindings = planned.map(plan => {
    const member = requireActiveRoomMember(store, room.roomId, plan.botId)
    const current = roomBinding(store, room.roomId, plan.botId)
    if (member.roleVersion !== plan.roleVersion
      || (plan.existing !== undefined && (current?.bindingId !== plan.existing.bindingId
        || current.dshSessionId !== plan.existing.dshSessionId
        || requiresCleanRoomSession(store, current.bindingId) !== (plan.replace === true)))
      || (plan.existing === undefined && current !== undefined && requiresCleanRoomSession(store, current.bindingId))) {
      throw denied('Room member binding changed before acceptance')
    }
    return current
  })
  const parent = caller === undefined ? undefined : resolveRoomDelegationParent(store, native, room, caller)
  const chain = parent === undefined ? undefined : advanceRoomDelegation(store, room.roomId, parent, planned.length)
  const stopped = chain?.status === 'stopped_limit_reached'
  const now = Date.now(), roomMessageId = randomUUID(), seq = allocateNextRoomSeq(store, room.roomId)
  if (replyTo !== null && !stopped) {
    assertReplyInRoom(store, room.roomId, replyTo)
    invalidateRoomSummariesForMessages(store, room.roomId, [replyTo], 'correction_appended', roomMessageId)
  }
  insertTimelineMessage(store, {
    id: roomMessageId, roomId: room.roomId, seq, authorKind: stopped ? 'delegation_notice' : parent === undefined ? 'user' : 'bot',
    authorId: stopped ? 'system' : parent?.botId ?? 'user', replyTo: stopped ? null : replyTo,
    body: stopped ? 'Automatic Room delegation stopped because its limit was reached.' : text,
    anchors: stopped ? [] : targets.files.map(item => item.path), chainId: chain?.id ?? null, now,
  })
  store.db.prepare('INSERT INTO room_send_requests (request_id, payload_digest, room_id, room_message_id, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(input.requestId, digest, room.roomId, roomMessageId, now)
  store.appendEvent('room/message_updated', {
    roomId: room.roomId, roomMessageId, seq, contentVersion: 1, finalityState: 'committed_complete',
  })
  if (stopped) return { kind: 'stopped' }
  const roots = effectiveWorkspaceRoots(store, workspaceRoot)
  resolvePublicWorkspaceCwd(store, roots, cwd)
  const paths = [
    ...(input.fileRefs ?? []).map(ref => resolveFileRefPath(roots, cwd, ref.path)),
    ...targets.files.map(ref => resolveFileRefPath(roots, cwd ?? workspaceRoot ?? null, ref.path)),
  ]
  const fileRefs = [...new Set(paths)]
    .map(path => ({ path, version: createHash('sha256').update(readWorkspaceResource(store, cwd, path)).digest('hex') }))
  const deliveries = planned.map((plan, index) => {
    let binding = currentBindings[index]
    if (plan.replace && binding !== undefined) {
      const pending = store.db.prepare(`SELECT delivery_id FROM outbox WHERE binding_id = ?
        AND delivery_state IN ('pending_dispatch', 'unknown_pending_reconcile', 'native_accepted')`)
        .all(binding.bindingId) as { delivery_id: string }[]
      for (const delivery of pending) requestRoomDeliveryCancellation(store, delivery.delivery_id)
      binding = supersedeBinding(store, binding.bindingId, plan.sessionId)
      store.db.prepare('DELETE FROM room_session_intents WHERE session_id = ?').run(plan.sessionId)
    }
    if (binding === undefined) {
      binding = insertBinding(store, { kind: 'room_member', botId: plan.botId, roomId: room.roomId, dshSessionId: plan.sessionId, cwd })
      store.db.prepare('DELETE FROM room_session_intents WHERE session_id = ?').run(plan.sessionId)
    }
    const snapshot = freezeRoomSnapshot(store, workspaceRoot, binding, cwd, fileRefs, room.coordinatorRoleVersion)
    return insertRoomDelivery(store, {
      requestId: input.requestId, digest, roomId: room.roomId, roomMessageId, botId: plan.botId, binding, snapshot,
      coordinatorRoleVersion: room.coordinatorRoleVersion, text, now,
    })
  })
  return { kind: 'accepted', message: toMessage(loadMessage(store, roomMessageId)!), deliveries }
}
function insertTimelineMessage(store: HostStore, input: {
  id: string, roomId: string, seq: number, authorKind: string, authorId: string, replyTo: string | null
  body: string, anchors: readonly string[], chainId: string | null, now: number
}): void {
  store.db.prepare(`INSERT INTO room_messages (
    room_message_id, room_id, seq, author_kind, author_id, reply_to_message_id, body, rich_anchors_json,
    content_version, finality_state, binding_id, dsh_session_id, native_turn, native_step, native_attempt_id,
    native_message_id, dsh_source_ref, last_applied_native_seq, last_applied_stream_cursor, delegation_chain_id,
    created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'committed_complete', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, ?)`)
    .run(input.id, input.roomId, input.seq, input.authorKind, input.authorId, input.replyTo, input.body,
      JSON.stringify(input.anchors), input.chainId, input.now, input.now)
}
function insertRoomDelivery(store: HostStore, input: {
  requestId: string, digest: string, roomId: string, roomMessageId: string, botId: string
  binding: SessionBinding, snapshot: FrozenSendSnapshot, coordinatorRoleVersion: number, text: string, now: number
}): RoomDelivery {
  const deliveryId = randomUUID(), nativeRequestId = `${input.requestId}:${input.botId}`, snapshotJson = JSON.stringify(input.snapshot)
  store.db.prepare(`INSERT INTO outbox (
    delivery_id, request_id, binding_id, dsh_session_id, native_request_id, payload_digest, snapshot_json, text, mode,
    delivery_state, receipt_ref, retry_count, lease_version, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queue', 'pending_dispatch', NULL, 0, 0, ?, ?)`)
    .run(deliveryId, input.requestId, input.binding.bindingId, input.binding.dshSessionId, nativeRequestId,
      input.digest, snapshotJson, input.text, input.now, input.now)
  store.db.prepare(`INSERT INTO room_deliveries (
    delivery_id, request_id, room_id, room_message_id, recipient_bot_id, binding_id, dsh_session_id, native_request_id,
    payload_digest, coordinator_role_version, snapshot_json, delivery_state, receipt_ref, retry_count, lease_version,
    created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_dispatch', NULL, 0, 0, ?, ?)`)
    .run(deliveryId, input.requestId, input.roomId, input.roomMessageId, input.botId, input.binding.bindingId,
      input.binding.dshSessionId, nativeRequestId, input.digest, input.coordinatorRoleVersion, snapshotJson, input.now, input.now)
  return toDelivery(loadDelivery(store, deliveryId)!)
}
function freezeRoomSnapshot(
  store: HostStore, workspaceRoot: string | undefined, binding: SessionBinding, cwd: string | null,
  fileRefs: FrozenSendSnapshot['fileRefs'], coordinatorRoleVersion: number,
): FrozenSendSnapshot {
  const bot = requireActiveBot(store, binding.botId!)
  if (bot.readinessState !== 'ready' || bot.defaultProviderId === null || bot.defaultModelId === null) {
    throw denied('bot model is unavailable')
  }
  return {
    providerId: bot.defaultProviderId, modelId: bot.defaultModelId, effort: bot.defaultEffort, cwd, fileRefs,
    bindingId: binding.bindingId, coordinatorRoleVersion: String(coordinatorRoleVersion),
    workspaceRoot: workspaceRoot ?? null,
  }
}

function replayAccepted(
  store: HostStore, requestId: string, digest: string, legacyDigest: string | null,
): { message: RoomMessage, deliveries: RoomDelivery[] } | undefined {
  const row = store.db.prepare('SELECT payload_digest, room_message_id FROM room_send_requests WHERE request_id = ?')
    .get(requestId) as { payload_digest: string, room_message_id: string } | undefined
  if (row === undefined) return undefined
  if (row.payload_digest !== digest && row.payload_digest !== legacyDigest) throw payloadConflict(requestId)
  const message = toMessage(loadMessage(store, row.room_message_id)!)
  if (message.authorKind === 'delegation_notice') throw delegationStopped()
  return { message, deliveries: deliveriesFor(store, message.roomMessageId) }
}
function assertReplyInRoom(store: HostStore, roomId: string, replyTo: string): void {
  const row = loadMessage(store, replyTo)
  if (row === undefined || row.room_id !== roomId) throw notFound('room_message', replyTo)
}
function roomBinding(store: HostStore, roomId: string, botId: string): SessionBinding | undefined {
  return listBindings(store).find(binding =>
    binding.kind === 'room_member' && binding.roomId === roomId && binding.botId === botId && binding.status === 'active')
}
function requiresCleanRoomSession(store: HostStore, bindingId: string): boolean {
  return store.db.prepare('SELECT 1 FROM alaya_room_clean_sessions WHERE binding_id = ?').get(bindingId) !== undefined
}
async function dispatchPending(store: HostStore, port: NativeDeliveryPort, deliveries: readonly RoomDelivery[]): Promise<void> {
  await Promise.all(deliveries
    .filter(item => item.deliveryState === 'pending_dispatch' || item.deliveryState === 'unknown_pending_reconcile')
    .map(item => dispatchOrReconcile(store, port, item.deliveryId).catch(() => undefined)))
}
function loadTargetDeliveries(
  store: HostStore, input: { roomId: string, roomMessageId: string, deliveryId?: string | null },
): DeliveryRow[] {
  if (input.deliveryId !== undefined && input.deliveryId !== null) {
    const row = loadDelivery(store, input.deliveryId)
    if (row === undefined || row.room_id !== input.roomId || row.room_message_id !== input.roomMessageId) {
      throw notFound('room_delivery', input.deliveryId)
    }
    return [row]
  }
  return store.db.prepare('SELECT * FROM room_deliveries WHERE room_id = ? AND room_message_id = ? ORDER BY created_at ASC')
    .all(input.roomId, input.roomMessageId) as DeliveryRow[]
}
function deliveriesFor(store: HostStore, roomMessageId: string): RoomDelivery[] {
  return deliveriesForIds(store, undefined, [roomMessageId])
}
function deliveriesForIds(store: HostStore, roomId: string | undefined, ids: readonly string[]): RoomDelivery[] {
  const where = roomId === undefined ? `room_message_id IN (${ids.map(() => '?').join(',')})` : `room_id = ? AND room_message_id IN (${ids.map(() => '?').join(',')})`
  const args = roomId === undefined ? ids : [roomId, ...ids]
  return (store.db.prepare(`SELECT * FROM room_deliveries WHERE ${where} ORDER BY created_at ASC`).all(...args) as DeliveryRow[]).map(toDelivery)
}
function readStatesFor(store: HostStore, roomId: string, ids: readonly string[]) {
  return (store.db.prepare(`SELECT * FROM room_message_read_state WHERE room_id = ? AND room_message_id IN (${ids.map(() => '?').join(',')})`)
    .all(roomId, ...ids) as { room_id: string, room_message_id: string, seen_content_version: number, seen_is_final: number, updated_at: number }[])
    .map(row => parseRoomReadState({
      roomId: row.room_id, roomMessageId: row.room_message_id, seenContentVersion: row.seen_content_version,
      seenIsFinal: row.seen_is_final === 1, updatedAt: row.updated_at,
    }))
}
function loadMessage(store: HostStore, id: string): MessageRow | undefined {
  return store.db.prepare('SELECT * FROM room_messages WHERE room_message_id = ?').get(id) as MessageRow | undefined
}
function loadDelivery(store: HostStore, id: string): DeliveryRow | undefined {
  return store.db.prepare('SELECT * FROM room_deliveries WHERE delivery_id = ?').get(id) as DeliveryRow | undefined
}
function toMessage(row: MessageRow): RoomMessage {
  return parseRoomMessage({
    roomMessageId: row.room_message_id, roomId: row.room_id, seq: row.seq, authorKind: row.author_kind,
    authorId: row.author_id, replyToMessageId: row.reply_to_message_id, body: row.body,
    richAnchors: JSON.parse(row.rich_anchors_json) as string[], contentVersion: row.content_version,
    finalityState: row.finality_state, bindingId: row.binding_id, dshSessionId: row.dsh_session_id,
    nativeTurn: row.native_turn, nativeStep: row.native_step, nativeAttemptId: row.native_attempt_id,
    nativeMessageId: row.native_message_id, dshSourceRef: row.dsh_source_ref,
    delegationChainId: row.delegation_chain_id, createdAt: row.created_at, updatedAt: row.updated_at,
  })
}
function toDelivery(row: DeliveryRow): RoomDelivery {
  return parseRoomDelivery({
    deliveryId: row.delivery_id, requestId: row.request_id, roomId: row.room_id, roomMessageId: row.room_message_id,
    recipientBotId: row.recipient_bot_id, bindingId: row.binding_id, dshSessionId: row.dsh_session_id,
    nativeRequestId: row.native_request_id, coordinatorRoleVersion: row.coordinator_role_version,
    deliveryState: row.delivery_state, receiptRef: row.receipt_ref, retryCount: row.retry_count,
    leaseVersion: row.lease_version, createdAt: row.created_at, updatedAt: row.updated_at,
  })
}
