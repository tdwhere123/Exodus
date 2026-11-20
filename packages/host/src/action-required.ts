import { randomUUID } from 'node:crypto'
import {
  isTerminalWorkAttemptStatus,
  parseActionRequiredItem,
  parseActionRequiredKind,
  type ActionRequiredItem,
  type ActionRequiredKind,
  type ActionRequiredResolution,
  type WorkAttemptStatus,
} from '@exodus/protocol'
import { getBinding } from './bindings.ts'
import { denied, invalid, notFound, versionConflict } from './errors.ts'
import { readSettings, requireActiveBot } from './identity.ts'
import type { NativeRuntime } from './native-runtime.ts'
import type { HostStore } from './store.ts'
import { getAttempt, getWorkItem } from './work-items.ts'

export type UpsertActionRequiredInput = {
  readonly actionId?: string
  readonly bindingId: string
  readonly dshSessionId?: string | null
  readonly workItemId?: string | null
  readonly attemptId?: string | null
  readonly attemptEpoch?: number | null
  readonly kind: ActionRequiredKind
  readonly nativeRef?: string | null
  readonly summary: string
  readonly payload?: Record<string, unknown>
}

export type ListActionRequiredFilter = {
  readonly bindingId?: string
  readonly workItemId?: string
  readonly includeResolved?: boolean
}

export type RespondActionRequiredInput = {
  readonly actionId: string
  readonly expectedVersion: number
  readonly expectedAttemptEpoch?: number | null
  readonly decision: string
  readonly answers?: Record<string, unknown>
  readonly note?: string
}

export type ReconcileApprovalsResult = {
  readonly interruptedActionIds: readonly string[]
  readonly reconcileActionIds: readonly string[]
}

type ActionRow = {
  action_id: string
  binding_id: string
  dsh_session_id: string | null
  work_item_id: string | null
  attempt_id: string | null
  attempt_epoch: number | null
  kind: string
  native_ref: string | null
  status: string
  version: number
  summary: string
  payload_json: string
  resolution_json: string | null
  created_at: number
  updated_at: number
}

export function upsertActionRequired(store: HostStore, input: UpsertActionRequiredInput): ActionRequiredItem {
  return store.transact(() => applyUpsertActionRequired(store, input))
}

export function applyUpsertActionRequired(store: HostStore, input: UpsertActionRequiredInput): ActionRequiredItem {
  const kind = parseActionRequiredKind(input.kind)
  const summary = input.summary.trim()
  if (summary.length === 0) throw invalid('action required summary is required')
  const attemptEpoch = input.attemptEpoch ?? null
  if (attemptEpoch !== null && (!Number.isSafeInteger(attemptEpoch) || attemptEpoch < 1)) {
    throw invalid('attemptEpoch must be a positive integer')
  }
  const dshSessionId = input.dshSessionId ?? null
  const workItemId = input.workItemId ?? null
  const attemptId = input.attemptId ?? null
  const nativeRef = input.nativeRef ?? null
  const payloadJson = JSON.stringify(input.payload ?? {})
  getBinding(store, input.bindingId)
  if (workItemId !== null) getWorkItem(store, workItemId)
  if (attemptId !== null) getAttempt(store, attemptId)
  const now = Date.now()
  const existing = findExistingAction(store, input.actionId, input.bindingId, kind, nativeRef)
  let actionId: string
  if (existing !== undefined) {
    if (existing.status !== 'pending') throw denied(`cannot update ${existing.status} action "${existing.action_id}"`)
    actionId = existing.action_id
    store.db.prepare(`UPDATE action_required_items SET
        dsh_session_id = ?, work_item_id = ?, attempt_id = ?, attempt_epoch = ?,
        kind = ?, native_ref = ?, summary = ?, payload_json = ?, version = version + 1, updated_at = ?
      WHERE action_id = ?`).run(
      dshSessionId, workItemId, attemptId, attemptEpoch, kind, nativeRef, summary, payloadJson, now, actionId,
    )
  } else {
    actionId = input.actionId ?? randomUUID()
    store.db.prepare(`INSERT INTO action_required_items (
        action_id, binding_id, dsh_session_id, work_item_id, attempt_id, attempt_epoch,
        kind, native_ref, status, version, summary, payload_json, resolution_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, NULL, ?, ?)`).run(
      actionId, input.bindingId, dshSessionId, workItemId, attemptId, attemptEpoch,
      kind, nativeRef, summary, payloadJson, now, now,
    )
  }
  refreshActionAlertCount(store, input.bindingId)
  store.appendEvent('action/updated', { actionId, bindingId: input.bindingId, kind, status: 'pending' })
  return readAction(requireActionRow(store, actionId))
}

export function listActionRequired(store: HostStore, filter: ListActionRequiredFilter = {}): ActionRequiredItem[] {
  const clauses: string[] = []
  const params: string[] = []
  if (filter.bindingId !== undefined) { clauses.push('binding_id = ?'); params.push(filter.bindingId) }
  if (filter.workItemId !== undefined) { clauses.push('work_item_id = ?'); params.push(filter.workItemId) }
  if (filter.includeResolved !== true) clauses.push("status = 'pending'")
  const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`
  const rows = store.db.prepare(`SELECT * FROM action_required_items ${where} ORDER BY created_at ASC, action_id ASC`)
    .all(...params) as ActionRow[]
  return rows.map(readAction)
}

export async function respondActionRequired(
  store: HostStore,
  native: NativeRuntime,
  input: RespondActionRequiredInput,
): Promise<ActionRequiredItem> {
  const precheck = validateActionResponse(store, input)
  const sessionId = precheck.item.dshSessionId ?? precheck.bindingDshSessionId
  if (precheck.item.kind === 'native_approval') {
    if (input.decision !== 'allow' && input.decision !== 'deny') {
      throw invalid('approval decision must be "allow" or "deny"')
    }
    if (precheck.item.nativeRef === null) throw invalid('native_approval action is missing nativeRef')
    const outcome = await native.answerLiveApproval({
      sessionId,
      approvalId: precheck.item.nativeRef,
      decision: input.decision,
    })
    if (outcome === 'not_live') {
      markActionInterrupted(store, precheck.item)
      throw denied('approval waiter is no longer live; action marked interrupted', { status: 'interrupted' })
    }
  } else if (precheck.item.kind === 'native_user_question') {
    if (precheck.item.nativeRef === null) throw invalid('native_user_question action is missing nativeRef')
    if (precheck.item.status === 'resolved') return precheck.item
    await native.answerUserQuestion({
      sessionId,
      callId: precheck.item.nativeRef,
      answers: input.answers ?? {},
    })
    const settled = settleNativeQuestion(store, sessionId, precheck.item.nativeRef)
    if (settled === undefined) throw denied('question is no longer eligible for resolution')
    return settled
  } else if (input.decision.trim().length === 0) {
    throw invalid('action decision is required')
  }

  return commitActionResolution(store, input)
}

export function settleNativeQuestion(store: HostStore, sessionId: string, callId: string): ActionRequiredItem | undefined {
  return store.transact(() => {
    const row = store.db.prepare(`SELECT * FROM action_required_items WHERE dsh_session_id = ?
      AND kind = 'native_user_question' AND native_ref = ? AND status IN ('pending', 'resolved')`)
      .get(sessionId, callId) as ActionRow | undefined
    if (row === undefined || row.status === 'resolved') return row === undefined ? undefined : readAction(row)
    const now = Date.now()
    store.db.prepare(`UPDATE action_required_items SET status = 'resolved', version = version + 1,
      resolution_json = ?, updated_at = ? WHERE action_id = ?`)
      .run(JSON.stringify({ outcome: 'answered', detail: null, resolvedAt: now }), now, row.action_id)
    refreshActionAlertCount(store, row.binding_id)
    store.appendEvent('action/resolved', { actionId: row.action_id, bindingId: row.binding_id, kind: row.kind, decision: 'answered' })
    return readAction(requireActionRow(store, row.action_id))
  })
}

export function reconcileInterruptedApprovals(store: HostStore, native: NativeRuntime): ReconcileApprovalsResult {
  const liveIds = new Set(native.listLiveApprovalIds())
  return store.transact(() => {
    const rows = store.db.prepare(
      "SELECT * FROM action_required_items WHERE kind = 'native_approval' AND status = 'pending' ORDER BY created_at ASC, action_id ASC",
    ).all() as ActionRow[]
    const interruptedActionIds: string[] = []
    const reconcileActionIds: string[] = []
    const affectedBindings = new Set<string>()
    const now = Date.now()

    for (const row of rows) {
      if (row.native_ref !== null && liveIds.has(row.native_ref)) continue
      const resolution: ActionRequiredResolution = {
        outcome: 'interrupted',
        detail: { note: 'approval waiter was lost across Host restart or session termination' },
        resolvedAt: now,
      }
      store.db.prepare(`UPDATE action_required_items
        SET status = 'interrupted', version = version + 1, resolution_json = ?, updated_at = ?
        WHERE action_id = ? AND status = 'pending'`).run(JSON.stringify(resolution), now, row.action_id)
      interruptedActionIds.push(row.action_id)
      affectedBindings.add(row.binding_id)
      store.appendEvent('action/updated', { actionId: row.action_id, bindingId: row.binding_id, kind: row.kind, status: 'interrupted' })

      const pairedId = maybeInsertReconcileAction(store, row, now)
      if (pairedId !== undefined) reconcileActionIds.push(pairedId)
    }

    for (const bindingId of affectedBindings) refreshActionAlertCount(store, bindingId)
    return { interruptedActionIds, reconcileActionIds }
  })
}

function validateActionResponse(store: HostStore, input: RespondActionRequiredInput): {
  readonly item: ActionRequiredItem
  readonly bindingDshSessionId: string
} {
  if (readSettings(store).globalEmergencyStop) throw denied('global emergency stop is active')
  const item = readAction(requireActionRow(store, input.actionId))
  const answered = item.kind === 'native_user_question' && item.status === 'resolved' && item.resolution?.outcome === 'answered'
  if (item.version !== input.expectedVersion && !(answered && item.version === input.expectedVersion + 1)) {
    throw versionConflict('action_required', input.expectedVersion, item.version)
  }
  if (item.status !== 'pending' && !answered) {
    throw denied(`action "${input.actionId}" is already ${item.status} and cannot be answered`, { status: item.status })
  }
  if (item.attemptId !== null) {
    const attempt = getAttempt(store, item.attemptId)
    if (item.dshSessionId !== null && attempt.dshSessionId !== null && attempt.dshSessionId !== item.dshSessionId) {
      throw denied('action attempt does not own this session')
    }
    if (input.expectedAttemptEpoch !== undefined && input.expectedAttemptEpoch !== null && attempt.leaseEpoch !== input.expectedAttemptEpoch) {
      throw versionConflict('attempt_epoch', input.expectedAttemptEpoch, attempt.leaseEpoch)
    }
    if (item.attemptEpoch !== null && attempt.leaseEpoch !== item.attemptEpoch) {
      throw versionConflict('attempt_epoch', item.attemptEpoch, attempt.leaseEpoch)
    }
  } else if (input.expectedAttemptEpoch !== undefined && input.expectedAttemptEpoch !== null && item.attemptEpoch !== null && item.attemptEpoch !== input.expectedAttemptEpoch) {
    throw versionConflict('attempt_epoch', input.expectedAttemptEpoch, item.attemptEpoch)
  }

  const binding = getBinding(store, item.bindingId)
  if ((item.kind === 'native_approval' || item.kind === 'native_user_question') && binding.status !== 'active') {
    throw denied(`binding "${binding.bindingId}" is not active`)
  }
  const ownerBotId = binding.botId ?? binding.callerBotId
  if (ownerBotId !== null) requireActiveBot(store, ownerBotId)
  if (item.workItemId !== null) {
    const workItem = getWorkItem(store, item.workItemId)
    if (workItem.cancelRequested || workItem.status === 'cancelled') throw denied('work item is cancelled')
    requireActiveBot(store, workItem.ownerBotId)
  }
  return { item, bindingDshSessionId: binding.dshSessionId }
}

function markActionInterrupted(store: HostStore, item: ActionRequiredItem): void {
  store.transact(() => {
    const now = Date.now()
    const resolution: ActionRequiredResolution = {
      outcome: 'interrupted',
      detail: { note: 'approval waiter was not live when response arrived' },
      resolvedAt: now,
    }
    store.db.prepare(`UPDATE action_required_items
      SET status = 'interrupted', version = version + 1, resolution_json = ?, updated_at = ?
      WHERE action_id = ? AND status = 'pending'`).run(JSON.stringify(resolution), now, item.actionId)
    refreshActionAlertCount(store, item.bindingId)
    store.appendEvent('action/updated', { actionId: item.actionId, bindingId: item.bindingId, kind: item.kind, status: 'interrupted' })
  })
}

function commitActionResolution(store: HostStore, input: RespondActionRequiredInput): ActionRequiredItem {
  return store.transact(() => {
    const row = requireActionRow(store, input.actionId)
    if (row.version !== input.expectedVersion) {
      throw versionConflict('action_required', input.expectedVersion, row.version)
    }
    if (row.status !== 'pending') {
      throw denied(`action "${input.actionId}" is already ${row.status} and cannot be answered`, { status: row.status })
    }
    const now = Date.now()
    const hasDetail = input.answers !== undefined || input.note !== undefined
    const resolution: ActionRequiredResolution = {
      outcome: input.decision,
      detail: hasDetail
        ? { ...(input.answers === undefined ? {} : { answers: input.answers }), ...(input.note === undefined ? {} : { note: input.note }) }
        : null,
      resolvedAt: now,
    }
    const result = store.db.prepare(`UPDATE action_required_items
      SET status = 'resolved', version = version + 1, resolution_json = ?, updated_at = ?
      WHERE action_id = ? AND version = ? AND status = 'pending'`).run(
      JSON.stringify(resolution), now, input.actionId, input.expectedVersion,
    )
    if (result.changes === 0) throw versionConflict('action_required', input.expectedVersion, row.version)
    refreshActionAlertCount(store, row.binding_id)
    store.appendEvent('action/resolved', { actionId: row.action_id, bindingId: row.binding_id, kind: row.kind, decision: input.decision })
    return readAction(requireActionRow(store, row.action_id))
  })
}

function maybeInsertReconcileAction(store: HostStore, row: ActionRow, now: number): string | undefined {
  if (row.attempt_id === null) return undefined
  const attempt = store.db.prepare('SELECT status, lease_epoch FROM work_attempts WHERE attempt_id = ?')
    .get(row.attempt_id) as { status: string, lease_epoch: number } | undefined
  if (attempt === undefined || isTerminalWorkAttemptStatus(attempt.status as WorkAttemptStatus)) return undefined
  const existing = store.db.prepare(
    "SELECT action_id FROM action_required_items WHERE binding_id = ? AND kind = 'reconcile_required' AND native_ref = ? AND status = 'pending'",
  ).get(row.binding_id, row.action_id) as { action_id: string } | undefined
  if (existing !== undefined) return undefined

  const actionId = randomUUID()
  const payload = {
    interruptedActionId: row.action_id,
    note: 'native approval waiter lost across restart; reconcile attempt state before retrying or cancelling',
  }
  store.db.prepare(`INSERT INTO action_required_items (
      action_id, binding_id, dsh_session_id, work_item_id, attempt_id, attempt_epoch,
      kind, native_ref, status, version, summary, payload_json, resolution_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'reconcile_required', ?, 'pending', 0, ?, ?, NULL, ?, ?)`).run(
    actionId, row.binding_id, row.dsh_session_id, row.work_item_id, row.attempt_id, attempt.lease_epoch,
    row.action_id, `Reconcile interrupted approval: ${row.summary}`, JSON.stringify(payload), now, now,
  )
  store.appendEvent('action/updated', { actionId, bindingId: row.binding_id, kind: 'reconcile_required', status: 'pending' })
  return actionId
}

function findExistingAction(
  store: HostStore,
  actionId: string | undefined,
  bindingId: string,
  kind: ActionRequiredKind,
  nativeRef: string | null,
): ActionRow | undefined {
  if (actionId !== undefined) {
    return store.db.prepare('SELECT * FROM action_required_items WHERE action_id = ?').get(actionId) as ActionRow | undefined
  }
  if (nativeRef === null) return undefined
  return store.db.prepare(
    "SELECT * FROM action_required_items WHERE binding_id = ? AND kind = ? AND native_ref = ? AND status = 'pending'",
  ).get(bindingId, kind, nativeRef) as ActionRow | undefined
}

export function refreshActionAlertCount(store: HostStore, bindingId: string): void {
  const row = store.db.prepare(
    `SELECT COUNT(*) AS n FROM (
      SELECT action_id FROM native_actions n WHERE binding_id = ? AND pending = 1
        AND NOT EXISTS (SELECT 1 FROM action_required_items a WHERE a.binding_id = n.binding_id
          AND a.kind = 'native_approval' AND a.native_ref = n.action_id)
      UNION ALL
      SELECT action_id FROM action_required_items WHERE binding_id = ? AND status = 'pending'
    )`,
  ).get(bindingId, bindingId) as { n: number }
  store.db.prepare(`INSERT INTO alert_state (scope_kind, scope_id, unread_message_state, work_pending_review, action_required_count)
    VALUES ('binding', ?, 0, 0, ?) ON CONFLICT(scope_kind, scope_id) DO UPDATE SET action_required_count = excluded.action_required_count`)
    .run(bindingId, row.n)
}

function requireActionRow(store: HostStore, actionId: string): ActionRow {
  const row = store.db.prepare('SELECT * FROM action_required_items WHERE action_id = ?').get(actionId) as ActionRow | undefined
  if (row === undefined) throw notFound('action_required', actionId)
  return row
}

function readAction(row: ActionRow): ActionRequiredItem {
  return parseActionRequiredItem({
    actionId: row.action_id,
    bindingId: row.binding_id,
    dshSessionId: row.dsh_session_id,
    workItemId: row.work_item_id,
    attemptId: row.attempt_id,
    attemptEpoch: row.attempt_epoch,
    kind: row.kind,
    nativeRef: row.native_ref,
    status: row.status,
    version: row.version,
    summary: row.summary,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    resolution: row.resolution_json === null ? null : JSON.parse(row.resolution_json) as ActionRequiredResolution,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  })
}
