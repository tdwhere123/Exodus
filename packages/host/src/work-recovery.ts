import { isTerminalWorkAttemptStatus, type SessionBinding, type WorkAttempt, type WorkItem } from '@exodus/protocol'
import { applyUpsertActionRequired, reconcileInterruptedApprovals } from './action-required.ts'
import { getBinding } from './bindings.ts'
import { HostNativeDelivery } from './delivery-port.ts'
import { mergeWorkResult, parseForkCutPoint } from './fork-session.ts'
import { getBot, readSettings } from './identity.ts'
import { applyAttemptOutcome, beginWorkTurn, commitAttemptOutcome, getAttempt, getWorkItem, reclaimWorkLease } from './work-items.ts'
import { attemptAuthority, compareAttemptAuthority, type AttemptAuthority } from './work-item-queries.ts'
import type { NativeRuntime, NativeSessionEvent } from './native-runtime.ts'
import type { HostStore } from './store.ts'
import { failPlannedAttempt } from './worker-dispatch.ts'
import { listWriteLeases, releaseWriteLease, settleStoppedSessionLeases } from './workspace-write-gate.ts'
import { hasDeletedWorkAttribution } from './work-privacy.ts'

export async function recoverWorkItems(store: HostStore, native: NativeRuntime): Promise<void> {
  await reconcileCancelledWriters(store, native)
  const rows = store.db.prepare(`
    SELECT work_item_id FROM work_items WHERE status IN ('open','running','waiting_user','unknown_pending_reconcile')
    ORDER BY created_at, work_item_id
  `).all() as { work_item_id: string }[]
  for (const row of rows) reclaimWorkLease(store, row.work_item_id, store.ownerToken)
  reconcileInterruptedApprovals(store, native)
  for (const row of rows) await recoverOneWorkItem(store, native, row.work_item_id)
  repairCompletedAnchors(store)
}

async function reconcileCancelledWriters(store: HostStore, native: NativeRuntime): Promise<void> {
  const stopped = store.db.prepare(`
    SELECT DISTINCT COALESCE(a.dsh_session_id, a.planned_session_id) AS session_id
    FROM workspace_write_leases l JOIN work_attempts a ON a.attempt_id = l.owner_id
    JOIN work_items w ON w.work_item_id = a.work_item_id
    WHERE w.cancel_requested = 1 OR a.status = 'cancelled'
  `).all() as { session_id: string }[]
  for (const { session_id } of stopped) await reconcileStop(store, native, session_id)
  for (const lease of listWriteLeases(store)) {
    if (lease.owner_kind !== 'native_tool') continue
    const [id, turn] = lease.owner_id.split('/')
    if (!id || !turn) continue
    const events = await readChildEvents(native, id)
    if (events?.some(event => event.type === 'turn/end' && event.data.turn === Number(turn)) && !inspectTurns(events).uncertain) {
      releaseWriteLease(store, lease.owner_id, lease.lease_epoch)
    }
  }
}

async function reconcileStop(store: HostStore, native: NativeRuntime, sessionId: string): Promise<void> {
  try {
    const result = await native.stopSession(sessionId)
    if (result.kind === 'accepted') store.transact(() => settleStoppedSessionLeases(store, sessionId, result.receiptRef))
  } catch {
    // An unsuccessful stop still owns its write scope.
  }
}

function repairCompletedAnchors(store: HostStore): void {
  const rows = store.db.prepare(`
    SELECT a.attempt_id, a.work_item_id
    FROM work_attempts a JOIN work_items w ON w.active_attempt_id = a.attempt_id
    JOIN session_bindings origin ON origin.binding_id = w.origin_binding_id
    LEFT JOIN work_result_anchors r ON r.attempt_id = a.attempt_id
    WHERE a.status = 'completed' AND w.status = 'completed' AND r.attempt_id IS NULL
      AND origin.status = 'active'
  `).all() as { attempt_id: string, work_item_id: string }[]
  for (const row of rows) {
    if (!hasDeletedWorkAttribution(store, row.work_item_id)) {
      const attempt = getAttempt(store, row.attempt_id)
      // Fork merge creates its result anchor in the same transaction as completion.
      if (attempt.executorKind !== 'bot_fork') mergeWorkResult(store, { workItemId: row.work_item_id, attemptId: row.attempt_id })
    }
  }
}

async function recoverOneWorkItem(store: HostStore, native: NativeRuntime, workItemId: string): Promise<void> {
  const item = getWorkItem(store, workItemId)
  if (item.activeAttemptId === null) return
  const attempt = getAttempt(store, item.activeAttemptId)
  if (isTerminalWorkAttemptStatus(attempt.status)) return
  const binding = getBinding(store, attempt.frozenConfig.bindingId)
  const halted = readSettings(store).globalEmergencyStop || getBot(store, item.ownerBotId).lifecycleState !== 'active'
  if (halted || binding.status !== 'active') {
    if (binding.workItemId === workItemId) await reconcileStop(store, native, binding.dshSessionId)
    return
  }
  const authority = attemptAuthority(item, attempt)
  if (attempt.dshSessionId === null) {
    if (binding.workItemId === workItemId) await recoverBeforeCreation(store, native, item, binding, authority)
    return
  }
  await reconcileBoundAttempt(store, native, item, attempt, binding, authority)
}

async function recoverBeforeCreation(
  store: HostStore, native: NativeRuntime, item: WorkItem, binding: SessionBinding, authority: AttemptAuthority,
): Promise<void> {
  const intent = store.db.prepare(`
    SELECT delivery_id FROM outbox WHERE binding_id = ? AND delivery_state = 'pending_dispatch' AND lease_version = 0
  `).get(binding.bindingId) as { delivery_id: string } | undefined
  if (intent === undefined) {
    markUncertain(store, item, binding, authority, 'native creation has no unsubmitted brief')
    return
  }
  // Session creation precedes binding the native identity, and dispatch requires that identity.
  // Discard an unused native shell, if one reached disk, before retiring the unsubmitted brief.
  let deleted = false
  try { deleted = (await native.deletePrivateSession(binding.dshSessionId)).kind === 'accepted' } catch { /* retain the fence */ }
  if (deleted) {
    failPlannedAttempt(store, authority, binding.bindingId, intent.delivery_id, new Error('Host restarted before native creation completed'))
  } else {
    markUncertain(store, item, binding, authority, 'native creation cleanup is unconfirmed')
  }
}

async function reconcileBoundAttempt(
  store: HostStore, native: NativeRuntime, item: WorkItem, attempt: WorkAttempt, binding: SessionBinding,
  authority: AttemptAuthority,
): Promise<void> {
  const events = await readChildEvents(native, binding.dshSessionId)
  if (events === undefined) {
    markUncertain(store, item, binding, authority, 'native Session log is unavailable')
    return
  }
  const cut = parseForkCutPoint(binding.cutPointRef)?.cutSeq ?? -1
  const inspection = inspectTurns(events.filter(event => event.seq > cut))
  if (inspection.uncertain) {
    markUncertain(store, item, binding, authority, 'native Turn or tool call has no durable end')
    return
  }
  if (inspection.end !== undefined) {
    const reason = (inspection.end.data.reason as { kind: string }).kind
    const status = workTurnStatus(binding.kind, reason)
    if (status === undefined || (status === 'waiting_user' && attempt.status === status && attempt.resultSummary === inspection.summary)) return
    if (attempt.status === 'planned' && reason === 'completed') {
      if (!compareAttemptAuthority(store, authority)) return
      authority = beginWorkTurn(store, authority)
    }
    commitAttemptOutcome(store, {
      authority, status, usage: attempt.usage, deliverableRefs: attempt.deliverableRefs,
      resultSummary: inspection.summary,
      error: reason === 'completed' ? null : { code: 'TURN_ENDED', message: `native turn ${reason}`, transient: false },
    })
    return
  }
  if (attempt.nativeRequestId === null) return
  const delivery = store.db.prepare(`
    SELECT payload_digest FROM outbox WHERE dsh_session_id = ? AND native_request_id = ?
      AND delivery_state IN ('pending_dispatch', 'unknown_pending_reconcile')
  `).get(binding.dshSessionId, attempt.nativeRequestId) as { payload_digest: string } | undefined
  if (delivery === undefined) return
  const evidence = await new HostNativeDelivery(store, native).reconcile({
    dshSessionId: binding.dshSessionId, nativeRequestId: attempt.nativeRequestId, payloadDigest: delivery.payload_digest,
  })
  if (evidence.kind === 'unknown') markUncertain(store, item, binding, authority, 'native delivery receipt is unknown')
}

async function readChildEvents(native: NativeRuntime, sessionId: string): Promise<readonly NativeSessionEvent[] | undefined> {
  try { return await native.readSessionEvents(sessionId) } catch { return undefined }
}

function inspectTurns(events: readonly NativeSessionEvent[]) {
  const openTurns = new Set<unknown>()
  const openTools = new Set<string>()
  let end: NativeSessionEvent | undefined
  let lastUserSeq = -1
  for (const event of events) {
    const { turn, callId, message } = event.data as { turn?: number, callId?: string, message?: { toolCallId?: string } }
    if (event.type === 'turn/start') openTurns.add(turn)
    else if (event.type === 'turn/end') {
      openTurns.delete(turn)
      end = event
    } else if (event.type === 'tool/call' && callId !== undefined) openTools.add(callId)
    else if (event.type === 'tool/result') openTools.delete(callId ?? message?.toolCallId ?? '')
    else if (event.type === 'user/message') lastUserSeq = event.seq
  }
  const lastAssistant = events.findLast(event => event.type === 'assistant/message' && event.data.turn === end?.data.turn)
  const message = lastAssistant?.data.message as { content: { type: string, text?: string }[] } | undefined
  const summary = message?.content.filter(part => part.type === 'text').map(part => part.text).join('') ?? null
  return { end, summary, uncertain: openTurns.size > 0 || openTools.size > 0 || lastUserSeq > (end?.seq ?? -1) }
}

export function workTurnStatus(kind: SessionBinding['kind'], reason: string) {
  if (reason === 'completed') return kind === 'bot_fork' ? 'waiting_user' : 'completed'
  if (reason === 'aborted' || reason === 'interrupted') return 'interrupted'
  if (reason === 'error' || reason === 'blocked' || reason === 'max-tokens') return 'failed'
  return undefined
}

function markUncertain(store: HostStore, item: WorkItem, binding: SessionBinding, authority: AttemptAuthority, detail: string): void {
  store.transact(() => {
    if (item.status === 'unknown_pending_reconcile') {
      if (!compareAttemptAuthority(store, authority)) return
    } else {
      const result = applyAttemptOutcome(store, {
        authority, status: 'unknown_pending_reconcile', usage: getAttempt(store, authority.attemptId).usage,
        deliverableRefs: [], resultSummary: null,
        error: { code: 'UNCERTAIN_EXTERNAL_WRITE', message: detail, transient: true },
      })
      if (!result.applied) return
    }
    applyUpsertActionRequired(store, {
      bindingId: binding.bindingId, dshSessionId: authority.sessionId, workItemId: item.workItemId,
      attemptId: authority.attemptId, attemptEpoch: authority.leaseEpoch, kind: 'reconcile_required',
      nativeRef: authority.attemptId, summary: `Reconcile required: ${detail}`, payload: { detail },
    })
  })
}
