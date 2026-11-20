import { isAbsolute, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { invalid } from './errors.ts'
import type { HostStore } from './store.ts'

export type WriteLeaseOwnerKind = string

export type AcquireWriteLeaseInput = {
  readonly scopePath: string
  readonly ownerKind: WriteLeaseOwnerKind
  readonly ownerId: string
  readonly leaseEpoch: number
  readonly parentOwnerId?: string
}

export type AcquireWriteLeaseResult =
  | { readonly acquired: true, readonly leaseId: string }
  | { readonly acquired: false, readonly conflictOwnerId: string, readonly conflictScope: string }

type LeaseRow = {
  lease_id: string
  normalized_scope: string
  owner_kind: string
  owner_id: string
  lease_epoch: number
}

export function normalizeWriteScope(scopePath: string): string {
  if (scopePath.trim().length === 0) throw invalid('write scope path is required')
  return resolve(scopePath)
}

export function pathsOverlap(a: string, b: string): boolean {
  const left = normalizeWriteScope(a)
  const right = normalizeWriteScope(b)
  if (left === right) return true
  return isInside(left, right) || isInside(right, left)
}

export function acquireWriteLease(store: HostStore, input: AcquireWriteLeaseInput): AcquireWriteLeaseResult {
  return store.transact(() => applyWriteLease(store, input))
}

export function applyWriteLease(store: HostStore, input: AcquireWriteLeaseInput): AcquireWriteLeaseResult {
  const scope = normalizeWriteScope(input.scopePath)
  if (input.ownerId.trim().length === 0) throw invalid('write lease ownerId is required')
  if (!Number.isSafeInteger(input.leaseEpoch) || input.leaseEpoch < 1) {
    throw invalid('write lease epoch must be a positive integer')
  }
  const existing = store.db.prepare(
    `SELECT lease_id FROM workspace_write_leases
     WHERE owner_id = ? AND lease_epoch = ? AND normalized_scope = ?`,
  ).get(input.ownerId, input.leaseEpoch, scope) as { lease_id: string } | undefined
  if (existing !== undefined) return { acquired: true, leaseId: existing.lease_id }
  for (const row of listWriteLeases(store)) {
    if (row.owner_id === input.ownerId || row.owner_id === input.parentOwnerId) continue
    if (!pathsOverlap(row.normalized_scope, scope)) continue
    return { acquired: false, conflictOwnerId: row.owner_id, conflictScope: row.normalized_scope }
  }
  const leaseId = randomUUID()
  store.db.prepare(
    `INSERT INTO workspace_write_leases (
      lease_id, normalized_scope, owner_kind, owner_id, lease_epoch, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(leaseId, scope, input.ownerKind, input.ownerId, input.leaseEpoch, Date.now())
  return { acquired: true, leaseId }
}

export function releaseWriteLease(store: HostStore, ownerId: string, leaseEpoch: number): void {
  store.db.prepare(
    'DELETE FROM workspace_write_leases WHERE owner_id = ? AND lease_epoch = ?',
  ).run(ownerId, leaseEpoch)
}

export function roomTurnLeaseOwner(sessionId: string, turn: number): string {
  return `${sessionId}/${turn}`
}

export function settleStoppedSessionLeases(store: HostStore, sessionId: string, receiptRef: string): void {
  const released = store.db.prepare(`DELETE FROM workspace_write_leases
    WHERE (owner_kind = 'work_attempt' AND owner_id IN (SELECT attempt_id FROM work_attempts
      WHERE dsh_session_id = ? OR planned_session_id = ?))
    OR (owner_kind = 'room_member' AND (instr(owner_id, ? || '/') = 1 OR owner_id IN (
      SELECT binding_id FROM session_bindings WHERE kind = 'room_member' AND dsh_session_id = ?)))
    OR (owner_kind = 'native_tool' AND instr(owner_id, ? || '/') = 1)`).run(sessionId, sessionId, sessionId, sessionId, sessionId)
  if (released.changes > 0) store.appendEvent('work/session-stopped', { sessionId, receiptRef })
}

export function listWriteLeases(store: HostStore): readonly LeaseRow[] {
  return store.db.prepare(
    'SELECT lease_id, normalized_scope, owner_kind, owner_id, lease_epoch FROM workspace_write_leases',
  ).all() as LeaseRow[]
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}
