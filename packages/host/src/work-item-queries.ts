import {
  canTransitionWorkAttempt, canTransitionWorkItem, isTerminalWorkItemStatus,
  parseWorkAttempt, parseWorkItem, parseWorkItemStatus, parseWorkResultAnchor,
  type WorkAttempt, type WorkAttemptStatus, type WorkItem, type WorkItemStatus, type WorkResultAnchor,
} from '@exodus/protocol'
import { denied, invalid, notFound } from './errors.ts'
import type { HostStore } from './store.ts'

export const OPEN_ATTEMPTS = `status NOT IN ('completed','failed','cancelled','interrupted')`
export const FINAL_WORK = new Set<WorkAttemptStatus>(['completed', 'failed'])

export type ItemRow = {
  work_item_id: string, request_id: string, payload_digest: string, parent_work_item_id: string | null
  title: string, goal: string, acceptance_criteria: string, owner_bot_id: string, origin_binding_id: string
  origin_message_id: string | null, audience_scope_json: string, active_attempt_id: string | null, status: string
  cancel_requested: number, work_pending_review: number, retry_budget_used: number, max_retries: number
  next_attempt_at: number | null, version: number, created_at: number, updated_at: number
}
export type AttemptRow = {
  attempt_id: string, work_item_id: string, attempt_no: number, executor_kind: string, binding_id: string | null
  planned_session_id: string | null, dsh_session_id: string | null, native_request_id: string | null
  frozen_config_json: string, lease_owner_id: string, lease_epoch: number, retry_count: number, usage_json: string
  deliverable_refs_json: string, result_summary: string | null, status: string, error_json: string | null
  created_at: number, updated_at: number
}
export type AnchorRow = {
  anchor_id: string, work_item_id: string, attempt_id: string, origin_binding_id: string, origin_message_id: string | null
  summary: string | null, deliverable_refs_json: string, status: string, delivery_mode: string, created_at: number
}

export type AttemptAuthority = {
  readonly workItemId: string
  readonly workVersion: number
  readonly attemptId: string
  readonly sessionId: string | null
  readonly leaseEpoch: number
}
export type WorkTurns = Map<string, { turn: number, authority: AttemptAuthority, started: boolean }>

export function attemptAuthority(item: WorkItem, attempt: WorkAttempt): AttemptAuthority {
  return {
    workItemId: item.workItemId, workVersion: item.version, attemptId: attempt.attemptId,
    sessionId: attempt.dshSessionId, leaseEpoch: attempt.leaseEpoch,
  }
}

/** All Attempt writes use this comparison inside the transaction that applies their effects. */
export function compareAttemptAuthority(store: HostStore, authority: AttemptAuthority): boolean {
  return store.db.prepare(`
    SELECT 1 FROM work_items
    WHERE work_item_id = ? AND version = ? AND active_attempt_id = ? AND cancel_requested = 0
      AND EXISTS (SELECT 1 FROM work_attempts
        WHERE attempt_id = work_items.active_attempt_id AND work_item_id = work_items.work_item_id
          AND dsh_session_id IS ? AND lease_epoch = ?)
  `).get(authority.workItemId, authority.workVersion, authority.attemptId, authority.sessionId, authority.leaseEpoch) !== undefined
}

export function getWorkItem(store: HostStore, workItemId: string): WorkItem {
  const row = store.db.prepare('SELECT * FROM work_items WHERE work_item_id = ?').get(workItemId) as ItemRow | undefined
  if (row === undefined) throw notFound('work_item', workItemId)
  return readItem(row)
}

export function listWorkItems(store: HostStore, filter: {
  readonly ownerBotId?: string, readonly originBindingId?: string, readonly status?: WorkItemStatus
} = {}): WorkItem[] {
  return selectWhere<ItemRow>(store, 'work_items', {
    owner_bot_id: filter.ownerBotId, origin_binding_id: filter.originBindingId,
    status: filter.status === undefined ? undefined : parseWorkItemStatus(filter.status),
  }).map(readItem)
}

export function listAttempts(store: HostStore, workItemId: string): WorkAttempt[] {
  getWorkItem(store, workItemId)
  return (store.db.prepare(
    'SELECT * FROM work_attempts WHERE work_item_id = ? ORDER BY attempt_no ASC',
  ).all(workItemId) as AttemptRow[]).map(readAttempt)
}

export function getAttempt(store: HostStore, attemptId: string): WorkAttempt {
  return readAttempt(requireAttemptRow(store, attemptId))
}

export function listResultAnchors(store: HostStore, filter: {
  readonly workItemId?: string, readonly originBindingId?: string
} = {}): WorkResultAnchor[] {
  return selectWhere<AnchorRow>(store, 'work_result_anchors', {
    work_item_id: filter.workItemId, origin_binding_id: filter.originBindingId,
  }).map(readAnchor)
}

export function findAttemptForSession(store: HostStore, sessionId: string): WorkAttempt | undefined {
  const row = store.db.prepare(
    `SELECT * FROM work_attempts WHERE dsh_session_id = ? OR planned_session_id = ?
     ORDER BY attempt_no DESC LIMIT 1`,
  ).get(sessionId, sessionId) as AttemptRow | undefined
  return row === undefined ? undefined : readAttempt(row)
}

export function requireText(value: string, label: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) throw invalid(`${label} is required`)
  return trimmed
}

export function requireRunnableWork(item: WorkItem): void {
  if (item.cancelRequested || item.status === 'cancelled') throw denied('work item is cancelled')
  if (isTerminalWorkItemStatus(item.status)) throw denied('work item is terminal')
}

export function requireDispatchableWork(item: WorkItem): void {
  if (item.cancelRequested || item.status === 'cancelled') throw denied('work item is cancelled')
  if (item.status === 'open' || item.status === 'failed') return
  if (item.activeAttemptId !== null) throw denied('work item already has an active attempt')
  throw denied('work item is not runnable')
}

export function requireParentAdmissible(store: HostStore, parentWorkItemId: string | null): void {
  if (parentWorkItemId === null) return
  const parent = getWorkItem(store, parentWorkItemId)
  if (parent.cancelRequested || parent.status === 'cancelled') throw denied('parent work item is cancelled')
  if (isTerminalWorkItemStatus(parent.status)) throw denied('parent work item is terminal')
}

export function requireAttemptRow(store: HostStore, attemptId: string): AttemptRow {
  const row = store.db.prepare('SELECT * FROM work_attempts WHERE attempt_id = ?').get(attemptId) as AttemptRow | undefined
  if (row === undefined) throw notFound('work_attempt', attemptId)
  return row
}

export function nextInt(store: HostStore, column: 'attempt_no' | 'lease_epoch', workItemId: string): number {
  const row = store.db.prepare(
    `SELECT IFNULL(MAX(${column}), 0) AS n FROM work_attempts WHERE work_item_id = ?`,
  ).get(workItemId) as { n: number }
  return row.n + 1
}

export function setWorkStatus(
  store: HostStore, item: WorkItem, status: WorkItemStatus, now: number, activeAttemptId: string | null,
): void {
  if (item.status !== status && !canTransitionWorkItem(item.status, status)) {
    throw denied(`illegal work item transition ${item.status} -> ${status}`)
  }
  store.db.prepare(
    'UPDATE work_items SET status = ?, active_attempt_id = ?, version = version + 1, updated_at = ? WHERE work_item_id = ?',
  ).run(status, activeAttemptId, now, item.workItemId)
}

export function setAttemptStatus(store: HostStore, attempt: WorkAttempt, status: WorkAttemptStatus, now: number): void {
  if (attempt.status !== status && !canTransitionWorkAttempt(attempt.status, status)) {
    throw denied(`illegal work attempt transition ${attempt.status} -> ${status}`)
  }
  store.db.prepare('UPDATE work_attempts SET status = ?, updated_at = ? WHERE attempt_id = ?').run(status, now, attempt.attemptId)
}

export function descendantIds(store: HostStore, workItemId: string): string[] {
  const rows = store.db.prepare(`WITH RECURSIVE tree(work_item_id) AS (
      SELECT work_item_id FROM work_items WHERE parent_work_item_id = ?
      UNION ALL SELECT child.work_item_id FROM work_items child JOIN tree ON child.parent_work_item_id = tree.work_item_id
    ) SELECT work_item_id FROM tree`).all(workItemId) as Array<{ work_item_id: string }>
  return rows.map(row => row.work_item_id)
}

export function cancelOpenAttempts(store: HostStore, workItemId: string, now: number): { attemptIds: string[], sessionIds: string[] } {
  const rows = store.db.prepare(
    `SELECT attempt_id, planned_session_id, dsh_session_id FROM work_attempts WHERE work_item_id = ? AND ${OPEN_ATTEMPTS}`,
  ).all(workItemId) as Array<{ attempt_id: string, planned_session_id: string | null, dsh_session_id: string | null }>
  store.db.prepare(`UPDATE work_attempts SET status = 'cancelled', updated_at = ? WHERE work_item_id = ? AND ${OPEN_ATTEMPTS}`)
    .run(now, workItemId)
  const sessionIds: string[] = []
  for (const row of rows) {
    if (row.planned_session_id !== null) sessionIds.push(row.planned_session_id)
    if (row.dsh_session_id !== null) sessionIds.push(row.dsh_session_id)
  }
  return { attemptIds: rows.map(row => row.attempt_id), sessionIds }
}

export function fenceAttempts(store: HostStore, workItemId: string, now: number): void {
  store.db.prepare(
    `UPDATE work_attempts SET lease_epoch = lease_epoch + 1, updated_at = ? WHERE work_item_id = ? AND ${OPEN_ATTEMPTS}`,
  ).run(now, workItemId)
  store.db.prepare(`UPDATE workspace_write_leases SET lease_epoch = a.lease_epoch FROM work_attempts a
    WHERE owner_kind = 'work_attempt' AND owner_id = a.attempt_id AND a.work_item_id = ? AND a.${OPEN_ATTEMPTS}`)
    .run(workItemId)
}

export function selectWhere<T>(store: HostStore, table: string, equals: Record<string, string | undefined>): T[] {
  const clauses: string[] = []
  const params: string[] = []
  for (const [column, value] of Object.entries(equals)) {
    if (value === undefined) continue
    clauses.push(`${column} = ?`)
    params.push(value)
  }
  const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`
  return store.db.prepare(`SELECT * FROM ${table} ${where} ORDER BY created_at ASC`).all(...params) as T[]
}

export function readItem(row: ItemRow): WorkItem {
  return parseWorkItem({
    workItemId: row.work_item_id, parentWorkItemId: row.parent_work_item_id, title: row.title, goal: row.goal,
    acceptanceCriteria: row.acceptance_criteria, ownerBotId: row.owner_bot_id, originBindingId: row.origin_binding_id,
    originMessageId: row.origin_message_id, audienceScope: JSON.parse(row.audience_scope_json),
    activeAttemptId: row.active_attempt_id, status: row.status, cancelRequested: row.cancel_requested === 1,
    workPendingReview: row.work_pending_review === 1, retryBudgetUsed: row.retry_budget_used, maxRetries: row.max_retries,
    nextAttemptAt: row.next_attempt_at, version: row.version, createdAt: row.created_at, updatedAt: row.updated_at,
  })
}

export function readAttempt(row: AttemptRow): WorkAttempt {
  return parseWorkAttempt({
    attemptId: row.attempt_id, workItemId: row.work_item_id, attemptNo: row.attempt_no, executorKind: row.executor_kind,
    bindingId: row.binding_id, dshSessionId: row.dsh_session_id, nativeRequestId: row.native_request_id,
    frozenConfig: JSON.parse(row.frozen_config_json), leaseOwnerId: row.lease_owner_id, leaseEpoch: row.lease_epoch,
    retryCount: row.retry_count, usage: JSON.parse(row.usage_json), deliverableRefs: JSON.parse(row.deliverable_refs_json),
    resultSummary: row.result_summary, status: row.status,
    error: row.error_json === null ? null : JSON.parse(row.error_json), createdAt: row.created_at, updatedAt: row.updated_at,
  })
}

export function readAnchor(row: AnchorRow): WorkResultAnchor {
  return parseWorkResultAnchor({
    anchorId: row.anchor_id, workItemId: row.work_item_id, attemptId: row.attempt_id, originBindingId: row.origin_binding_id,
    originMessageId: row.origin_message_id, summary: row.summary, deliverableRefs: JSON.parse(row.deliverable_refs_json),
    status: row.status, deliveryMode: row.delivery_mode, createdAt: row.created_at,
  })
}
