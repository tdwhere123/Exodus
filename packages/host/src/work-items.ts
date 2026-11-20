import { randomUUID } from 'node:crypto'
import {
  isTerminalWorkAttemptStatus, isTerminalWorkItemStatus,
  parseFrozenSendSnapshot, parseMaxRetries, parseUsage, parseWorkAudienceScope,
  parseWorkExecutorKind, parseWorkResultDeliveryMode,
  type FrozenSendSnapshot, type Usage, type WorkAttempt, type WorkAttemptError, type WorkAttemptStatus,
  type WorkAudienceScope, type WorkDeliverableRef, type WorkExecutorKind, type WorkItem,
  type WorkResultAnchor, type WorkResultDeliveryMode,
} from '@exodus/protocol'
import { getBinding } from './bindings.ts'
import { digestStableJson } from './digest.ts'
import { denied, invalid, payloadConflict, versionConflict } from './errors.ts'
import { readSettings, requireActiveBot } from './identity.ts'
import type { HostStore } from './store.ts'
import {
  attemptAuthority, cancelOpenAttempts, compareAttemptAuthority, descendantIds, fenceAttempts, FINAL_WORK, getAttempt, getWorkItem,
  listAttempts, nextInt, OPEN_ATTEMPTS, readAnchor, requireDispatchableWork,
  requireParentAdmissible, requireRunnableWork, requireText, setAttemptStatus, setWorkStatus,
  type AnchorRow, type AttemptAuthority,
} from './work-item-queries.ts'
import { hasDeletedWorkAttribution, privateWorkUsage } from './work-privacy.ts'
import { releaseWriteLease } from './workspace-write-gate.ts'

export { eraseBotPrivateWorkPayloads } from './work-privacy.ts'

export {
  findAttemptForSession, getAttempt, getWorkItem, listAttempts, listResultAnchors, listWorkItems,
  requireDispatchableWork,
} from './work-item-queries.ts'

const UNUSED: Usage = { kind: 'unknown', reason: 'attempt has not reported usage' }

export type CreateWorkItemInput = {
  readonly requestId: string, readonly ownerBotId: string, readonly originBindingId: string
  readonly originMessageId?: string | null, readonly parentWorkItemId?: string | null
  readonly title: string, readonly goal: string, readonly acceptanceCriteria: string
  readonly audienceScope?: WorkAudienceScope, readonly maxRetries?: number
}
export type ListWorkItemsFilter = { readonly ownerBotId?: string, readonly originBindingId?: string, readonly status?: WorkItem['status'] }
export type ListResultAnchorsFilter = { readonly workItemId?: string, readonly originBindingId?: string }
export type PlanAttemptInput = {
  readonly workItemId: string, readonly executorKind: WorkExecutorKind, readonly frozenConfig: FrozenSendSnapshot
  readonly leaseOwnerId: string, readonly plannedSessionId?: string
}
export type CommitAttemptOutcomeInput = {
  readonly authority: AttemptAuthority, readonly status: WorkAttemptStatus
  readonly usage: Usage, readonly deliverableRefs: readonly WorkDeliverableRef[]
  readonly resultSummary: string | null, readonly error: WorkAttemptError | null, readonly deliveryMode?: WorkResultDeliveryMode
}
export type CommitAttemptResult =
  | { readonly applied: true, readonly workItem: WorkItem, readonly attempt: WorkAttempt, readonly anchor: WorkResultAnchor | null }
  | { readonly applied: false, readonly archivedLate: true }
export type ReserveWorkRetryResult =
  | { readonly allowed: true, readonly retryBudgetUsed: number, readonly nextAttemptAt: number }
  | { readonly allowed: false, readonly reason: string }
export type CancelWorkResult = {
  readonly workItem: WorkItem, readonly cancelledAttemptIds: readonly string[], readonly cancelledSessionIds: readonly string[]
}
export type WritableGrant = {
  readonly grantId: string, readonly bindingId: string, readonly workItemId: string | null
  readonly rootPath: string, readonly authorityVersion: number, readonly createdAt: number
}

export function createWorkItem(store: HostStore, input: CreateWorkItemInput): WorkItem {
  const title = requireText(input.title, 'work item title')
  const goal = requireText(input.goal, 'work item goal')
  const maxRetries = parseMaxRetries(input.maxRetries === undefined ? 3 : input.maxRetries)
  const originMessageId = input.originMessageId === undefined ? null : input.originMessageId
  const parentWorkItemId = input.parentWorkItemId === undefined ? null : input.parentWorkItemId
  const audience = parseWorkAudienceScope(input.audienceScope ?? {
    kind: 'bot_private', roomId: null, allowedBotIds: [input.ownerBotId],
  })
  const digest = digestStableJson({
    ownerBotId: input.ownerBotId, originBindingId: input.originBindingId, originMessageId,
    parentWorkItemId, title, goal, acceptanceCriteria: input.acceptanceCriteria, audienceScope: audience, maxRetries,
  })
  return store.transact(() => {
    const existing = store.db.prepare('SELECT payload_digest, work_item_id FROM work_items WHERE request_id = ?')
      .get(input.requestId) as { payload_digest: string, work_item_id: string } | undefined
    if (existing !== undefined) {
      if (existing.payload_digest !== digest) throw payloadConflict(input.requestId)
      return getWorkItem(store, existing.work_item_id)
    }
    requireActiveBot(store, input.ownerBotId)
    if (getBinding(store, input.originBindingId).status !== 'active') throw denied('origin binding is not active')
    if (parentWorkItemId !== null) requireParentAdmissible(store, parentWorkItemId)
    const now = Date.now()
    const workItemId = randomUUID()
    store.db.prepare(`INSERT INTO work_items (
        work_item_id, request_id, payload_digest, parent_work_item_id, title, goal, acceptance_criteria,
        owner_bot_id, origin_binding_id, origin_message_id, audience_scope_json, active_attempt_id, status,
        cancel_requested, work_pending_review, retry_budget_used, max_retries, next_attempt_at, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'open', 0, 0, 0, ?, NULL, 0, ?, ?)`).run(
      workItemId, input.requestId, digest, parentWorkItemId, title, goal, input.acceptanceCriteria,
      input.ownerBotId, input.originBindingId, originMessageId, JSON.stringify(audience), maxRetries, now, now,
    )
    store.appendEvent('work/created', { workItemId })
    return getWorkItem(store, workItemId)
  })
}

export function planAttempt(store: HostStore, input: PlanAttemptInput): WorkAttempt {
  const executorKind = parseWorkExecutorKind(input.executorKind)
  const frozenConfig = parseFrozenSendSnapshot(input.frozenConfig)
  if (input.leaseOwnerId.trim().length === 0) throw invalid('leaseOwnerId is required')
  return store.transact(() => {
    const item = getWorkItem(store, input.workItemId)
    requireDispatchableWork(item)
    if (hasDeletedWorkAttribution(store, item.workItemId)) throw denied('work attribution has been deleted')
    requireParentAdmissible(store, item.parentWorkItemId)
    requireActiveBot(store, item.ownerBotId)
    if (readSettings(store).globalEmergencyStop) throw denied('global emergency stop is active')
    if (item.status === 'failed' && item.retryBudgetUsed >= item.maxRetries) throw denied('retry budget exhausted')
    const attemptNo = nextInt(store, 'attempt_no', input.workItemId)
    const leaseEpoch = nextInt(store, 'lease_epoch', input.workItemId)
    const now = Date.now()
    const attemptId = randomUUID()
    store.db.prepare(`INSERT INTO work_attempts (
        attempt_id, work_item_id, attempt_no, executor_kind, binding_id, planned_session_id, dsh_session_id,
        native_request_id, frozen_config_json, lease_owner_id, lease_epoch, retry_count, usage_json,
        deliverable_refs_json, result_summary, status, error_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, NULL, ?, NULL, NULL, ?, ?, ?, 0, ?, '[]', NULL, 'planned', NULL, ?, ?)`).run(
      attemptId, input.workItemId, attemptNo, executorKind, input.plannedSessionId ?? randomUUID(),
      JSON.stringify(frozenConfig), input.leaseOwnerId, leaseEpoch, JSON.stringify(UNUSED), now, now,
    )
    setWorkStatus(store, item, 'running', now, attemptId)
    store.appendEvent('attempt/planned', { workItemId: input.workItemId, attemptId, attemptNo, leaseEpoch })
    return getAttempt(store, attemptId)
  })
}

export function bindAttemptSession(
  store: HostStore, authority: AttemptAuthority,
  ids: { readonly bindingId: string, readonly dshSessionId: string, readonly nativeRequestId: string },
): AttemptAuthority {
  return store.transact(() => {
    if (!compareAttemptAuthority(store, authority)) throw denied('stale attempt authority')
    store.db.prepare(
      'UPDATE work_attempts SET binding_id = ?, dsh_session_id = ?, native_request_id = ?, updated_at = ? WHERE attempt_id = ?',
    ).run(ids.bindingId, ids.dshSessionId, ids.nativeRequestId, Date.now(), authority.attemptId)
    return { ...authority, sessionId: ids.dshSessionId }
  })
}

export function beginWorkTurn(store: HostStore, authority: AttemptAuthority): AttemptAuthority {
  return store.transact(() => {
    if (!compareAttemptAuthority(store, authority)) throw denied('stale attempt authority')
    const item = getWorkItem(store, authority.workItemId)
    const attempt = getAttempt(store, authority.attemptId)
    const now = Date.now()
    if (attempt.status === 'planned' && attempt.attemptNo > 1) {
      if (item.retryBudgetUsed >= item.maxRetries) throw denied('retry budget exhausted')
      store.db.prepare('UPDATE work_items SET retry_budget_used = retry_budget_used + 1 WHERE work_item_id = ?').run(item.workItemId)
    }
    setAttemptStatus(store, attempt, 'running', now)
    setWorkStatus(store, item, 'running', now, attempt.attemptId)
    return { ...authority, workVersion: item.version + 1 }
  })
}

export function reserveWorkRetry(
  store: HostStore, authority: AttemptAuthority, now: number,
): ReserveWorkRetryResult {
  return store.transact(() => {
    if (!compareAttemptAuthority(store, authority)) return { allowed: false, reason: 'stale attempt authority' }
    const { workItemId, attemptId } = authority
    const item = getWorkItem(store, workItemId)
    if (item.status !== 'running') return { allowed: false, reason: 'work item is not running' }
    if (item.retryBudgetUsed >= item.maxRetries) return { allowed: false, reason: 'retry budget exhausted' }
    const retryBudgetUsed = item.retryBudgetUsed + 1
    const nextAttemptAt = now + 100 * (2 ** (retryBudgetUsed - 1))
    store.db.prepare('UPDATE work_items SET retry_budget_used = ?, next_attempt_at = ?, updated_at = ? WHERE work_item_id = ?')
      .run(retryBudgetUsed, nextAttemptAt, now, workItemId)
    store.db.prepare('UPDATE work_attempts SET retry_count = retry_count + 1, updated_at = ? WHERE attempt_id = ?')
      .run(now, attemptId)
    return { allowed: true, retryBudgetUsed, nextAttemptAt }
  })
}

export function commitAttemptOutcome(store: HostStore, input: CommitAttemptOutcomeInput): CommitAttemptResult {
  return store.transact(() => applyAttemptOutcome(store, input))
}

export function applyAttemptOutcome(store: HostStore, input: CommitAttemptOutcomeInput): CommitAttemptResult {
  const usage = parseUsage(input.usage)
  const deliveryMode = parseWorkResultDeliveryMode(input.deliveryMode ?? 'ui_only')
  return applyCommit(store, input, usage, deliveryMode)
}

export function cancelWorkItem(store: HostStore, workItemId: string, expectedVersion: number, reason: string): CancelWorkResult {
  return store.transact(() => {
    const item = getWorkItem(store, workItemId)
    if (item.cancelRequested || item.status === 'cancelled') throw denied('work item is already cancelled')
    if (isTerminalWorkItemStatus(item.status)) throw denied('cannot cancel terminal work item')
    if (item.version !== expectedVersion) throw versionConflict('work_item', expectedVersion, item.version)
    const cancelledAttemptIds: string[] = []
    const cancelledSessionIds: string[] = []
    const now = Date.now()
    for (const id of [workItemId, ...descendantIds(store, workItemId)]) {
      const current = getWorkItem(store, id)
      if (current.cancelRequested || isTerminalWorkItemStatus(current.status)) continue
      store.db.prepare(
        `UPDATE work_items SET cancel_requested = 1, status = 'cancelled', active_attempt_id = NULL, version = version + 1, updated_at = ? WHERE work_item_id = ?`,
      ).run(now, id)
      const stopped = cancelOpenAttempts(store, id, now)
      cancelledAttemptIds.push(...stopped.attemptIds)
      cancelledSessionIds.push(...stopped.sessionIds)
      store.db.prepare(
        `UPDATE action_required_items SET status = 'invalidated', version = version + 1, updated_at = ? WHERE work_item_id = ? AND status = 'pending'`,
      ).run(now, id)
    }
    store.appendEvent('work/cancelled', { workItemId, reason })
    return { workItem: getWorkItem(store, workItemId), cancelledAttemptIds, cancelledSessionIds }
  })
}

export function transferWorkOwnership(store: HostStore, workItemId: string, newOwnerBotId: string, expectedVersion: number): WorkItem {
  return store.transact(() => {
    const item = getWorkItem(store, workItemId)
    if (item.cancelRequested || item.status === 'cancelled') throw denied('cannot transfer cancelled work')
    if (item.version !== expectedVersion) throw versionConflict('work_item', expectedVersion, item.version)
    requireActiveBot(store, newOwnerBotId)
    const now = Date.now()
    store.db.prepare('UPDATE work_items SET owner_bot_id = ?, version = version + 1, updated_at = ? WHERE work_item_id = ?')
      .run(newOwnerBotId, now, workItemId)
    fenceAttempts(store, workItemId, now)
    for (const childId of descendantIds(store, workItemId)) fenceAttempts(store, childId, now)
    store.appendEvent('work/transferred', { workItemId, ownerBotId: newOwnerBotId })
    return getWorkItem(store, workItemId)
  })
}

export function reclaimWorkLease(store: HostStore, workItemId: string, newLeaseOwnerId: string): WorkAttempt[] {
  if (newLeaseOwnerId.trim().length === 0) throw invalid('newLeaseOwnerId is required')
  return store.transact(() => {
    requireRunnableWork(getWorkItem(store, workItemId))
    fenceAttempts(store, workItemId, Date.now())
    store.db.prepare(
      `UPDATE work_attempts SET lease_owner_id = ? WHERE work_item_id = ? AND ${OPEN_ATTEMPTS}`,
    ).run(newLeaseOwnerId, workItemId)
    return listAttempts(store, workItemId).filter(attempt => !isTerminalWorkAttemptStatus(attempt.status))
  })
}

export function grantWritableRoot(
  store: HostStore,
  input: { readonly bindingId: string, readonly workItemId?: string | null, readonly rootPath: string, readonly authorityVersion: number },
): WritableGrant {
  if (input.rootPath.trim().length === 0) throw invalid('rootPath is required')
  if (!Number.isSafeInteger(input.authorityVersion) || input.authorityVersion < 0) {
    throw invalid('authorityVersion must be a nonnegative integer')
  }
  const workItemId = input.workItemId === undefined ? null : input.workItemId
  return store.transact(() => {
    getBinding(store, input.bindingId)
    if (workItemId !== null) getWorkItem(store, workItemId)
    const grantId = randomUUID()
    const createdAt = Date.now()
    store.db.prepare('INSERT INTO work_writable_grants (grant_id, binding_id, work_item_id, root_path, authority_version, revoked, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
      .run(grantId, input.bindingId, workItemId, input.rootPath, input.authorityVersion, createdAt)
    return { grantId, bindingId: input.bindingId, workItemId, rootPath: input.rootPath, authorityVersion: input.authorityVersion, createdAt }
  })
}

export function listActiveWritableGrants(store: HostStore, bindingId: string): WritableGrant[] {
  const rows = store.db.prepare(
    'SELECT grant_id, binding_id, work_item_id, root_path, authority_version, created_at FROM work_writable_grants WHERE binding_id = ? AND revoked = 0 ORDER BY created_at ASC, grant_id ASC',
  ).all(bindingId) as Array<{ grant_id: string, binding_id: string, work_item_id: string | null, root_path: string, authority_version: number, created_at: number }>
  return rows.map(row => ({
    grantId: row.grant_id, bindingId: row.binding_id, workItemId: row.work_item_id,
    rootPath: row.root_path, authorityVersion: row.authority_version, createdAt: row.created_at,
  }))
}

export function revokeWritableGrantsForBot(store: HostStore, botId: string): void {
  store.db.prepare(`UPDATE work_writable_grants SET revoked = 1 WHERE revoked = 0 AND (
      binding_id IN (SELECT binding_id FROM session_bindings WHERE bot_id = ? OR caller_bot_id = ?)
      OR work_item_id IN (SELECT work_item_id FROM work_items WHERE owner_bot_id = ?))`).run(botId, botId, botId)
}

function applyCommit(
  store: HostStore, input: CommitAttemptOutcomeInput, usage: Usage, deliveryMode: WorkResultDeliveryMode,
): CommitAttemptResult {
  const { authority, status } = input
  const item = getWorkItem(store, authority.workItemId)
  const attempt = getAttempt(store, authority.attemptId)
  const deleted = hasDeletedWorkAttribution(store, item.workItemId)
  const late = deleted || isTerminalWorkItemStatus(item.status) || isTerminalWorkAttemptStatus(attempt.status)
    || !compareAttemptAuthority(store, authority)
  if (late) {
    const payload = deleted ? { status, usage: privateWorkUsage(usage) } : input
    store.db.prepare('INSERT INTO work_attempt_late_evidence (evidence_id, work_item_id, attempt_id, lease_epoch, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), item.workItemId, authority.attemptId, authority.leaseEpoch, JSON.stringify(payload), Date.now())
    return { applied: false, archivedLate: true }
  }
  const now = Date.now()
  setAttemptStatus(store, attempt, status, now)
  store.db.prepare('UPDATE work_attempts SET usage_json = ?, deliverable_refs_json = ?, result_summary = ?, error_json = ?, updated_at = ? WHERE attempt_id = ?')
    .run(
      JSON.stringify(usage), JSON.stringify(input.deliverableRefs), input.resultSummary,
      input.error === null ? null : JSON.stringify(input.error), now, authority.attemptId,
    )
  const anchor = finalizePrimary(store, item, input, deliveryMode, now)
  if (isTerminalWorkAttemptStatus(status)) releaseWriteLease(store, authority.attemptId, authority.leaseEpoch)
  return { applied: true, workItem: getWorkItem(store, item.workItemId), attempt: getAttempt(store, authority.attemptId), anchor }
}

function finalizePrimary(
  store: HostStore, item: WorkItem, input: CommitAttemptOutcomeInput, deliveryMode: WorkResultDeliveryMode, now: number,
): WorkResultAnchor | null {
  const { attemptId } = input.authority
  if (FINAL_WORK.has(input.status)) {
    const workStatus = input.status as WorkItem['status']
    setWorkStatus(store, item, workStatus, now, attemptId)
    const anchor = upsertAnchor(store, item, getAttempt(store, attemptId), deliveryMode, now)
    store.db.prepare('UPDATE work_items SET work_pending_review = 1, updated_at = ? WHERE work_item_id = ?').run(now, item.workItemId)
    store.db.prepare(`INSERT INTO alert_state (scope_kind, scope_id, unread_message_state, work_pending_review, action_required_count)
      VALUES ('binding', ?, 0, 1, 0) ON CONFLICT(scope_kind, scope_id) DO UPDATE SET work_pending_review = 1`).run(item.originBindingId)
    store.appendEvent(workStatus === 'completed' ? 'work/completed' : 'attempt/ended', {
      workItemId: item.workItemId, attemptId, status: workStatus,
    })
    return anchor
  }
  if (input.status === 'waiting_user' || input.status === 'unknown_pending_reconcile') setWorkStatus(store, item, input.status, now, attemptId)
  if (input.status === 'interrupted') setWorkStatus(store, item, 'failed', now, attemptId)
  store.appendEvent('attempt/ended', { workItemId: item.workItemId, attemptId, status: input.status })
  return null
}

export function upsertAnchor(
  store: HostStore, item: WorkItem, attempt: WorkAttempt, deliveryMode: WorkResultDeliveryMode, now: number,
): WorkResultAnchor {
  const row = store.db.prepare(`INSERT INTO work_result_anchors (
      anchor_id, work_item_id, attempt_id, origin_binding_id, origin_message_id, summary,
      deliverable_refs_json, status, delivery_mode, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(attempt_id) DO UPDATE SET summary = excluded.summary,
      deliverable_refs_json = excluded.deliverable_refs_json, status = excluded.status
    RETURNING *`).get(
    randomUUID(), item.workItemId, attempt.attemptId, item.originBindingId, item.originMessageId,
    attempt.resultSummary, JSON.stringify(attempt.deliverableRefs), attempt.status, deliveryMode, now,
  ) as AnchorRow
  return readAnchor(row)
}
