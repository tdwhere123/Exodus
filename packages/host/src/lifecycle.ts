import { randomUUID } from 'node:crypto'
import {
  type CleanupItem, type CleanupItemKind, type CleanupItemState,
  type LifecycleOp, type LifecycleOpKind,
} from '@exodus/protocol'
import { isTerminalWorkItemStatus } from '@exodus/protocol'
import { beginAlayaBotLifecycle, finishAlayaPrivatePurge, recoverAlayaLifecycleBarriers } from './alaya-lifecycle.ts'
import { closeBindingsForBot, reopenMainBindings, sessionIdsForBot } from './bindings.ts'
import { drainMainCreation, ensureMainBinding } from './bot-creation.ts'
import { purgeBotCharterFile } from './charters.ts'
import { denied, notFound, versionConflict } from './errors.ts'
import { getBot, readSettings, requireActiveBot, setBotLifecycle } from './identity.ts'
import type { NativeRuntime } from './native-runtime.ts'
import { applyRoomBotLifecycle } from './room-lifecycle.ts'
import type { HostStore } from './store.ts'
import { cancelWorkItem, getWorkItem, revokeWritableGrantsForBot } from './work-items.ts'
import { eraseBotPrivateWorkPayloads, workIdsAttributedTo } from './work-privacy.ts'
import { settleStoppedSessionLeases } from './workspace-write-gate.ts'

export function lifecycleBarrierActive(store: HostStore, botId: string): boolean {
  return getBot(store, botId).lifecycleState !== 'active'
}
export async function archiveBot(store: HostStore, native: NativeRuntime, botId: string, successor: string | null, expectedVersion: number | null = null): Promise<LifecycleOp> {
  if (getBot(store, botId).lifecycleState === 'deleted_tombstone') throw denied('permanent delete is irreversible')
  return beginLifecycle(store, native, botId, 'archive', successor, expectedVersion)
}
export async function permanentlyDeleteBot(store: HostStore, native: NativeRuntime, botId: string, successor: string | null, expectedVersion: number | null = null): Promise<LifecycleOp> {
  const old = latestOp(store, botId, 'permanent_delete')
  if (old !== undefined) { await resumeOp(store, native, old.opId); return readOp(store, old.opId) }
  return beginLifecycle(store, native, botId, 'permanent_delete', successor, expectedVersion)
}
export async function restoreBot(store: HostStore, native: NativeRuntime, botId: string, expectedVersion: number | null = null): Promise<LifecycleOp> {
  if (getBot(store, botId).lifecycleState !== 'archived') throw denied('only a completed archive can be restored; deletion is irreversible')
  const operation = store.transact(() => {
    const bot = getBot(store, botId)
    if (expectedVersion !== null && bot.version !== expectedVersion) throw versionConflict('Bot lifecycle', expectedVersion, bot.version)
    const opId = randomUUID()
    setBotLifecycle(store, botId, 'active')
    reopenMainBindings(store, botId)
    writeOp(store, opId, 'restore', botId, beginAlayaBotLifecycle(store, botId, 'restore'))
    store.appendEvent('bot/restored', { botId })
    return readOp(store, opId)
  })
  // Archive may have fenced publication while the original Main was acquiring.
  // Reuse its durable planned identity; do not restore cancelled inputs or grants.
  await ensureMainBinding(store, native, botId)
  return operation
}
export async function recoverLifecycle(store: HostStore, native: NativeRuntime): Promise<void> {
  recoverAlayaLifecycleBarriers(store)
  const rows = store.db.prepare(`
    SELECT o.op_id FROM lifecycle_ops o JOIN bots b ON b.bot_id = o.bot_id
    WHERE o.kind IN ('archive', 'permanent_delete') AND (
      EXISTS (SELECT 1 FROM lifecycle_targets t WHERE t.op_id = o.op_id AND t.state != 'completed')
      OR EXISTS (SELECT 1 FROM lifecycle_items i WHERE i.op_id = o.op_id
        AND (i.state = 'pending' OR (i.kind = 'alaya_private_memory' AND i.state = 'unknown_pending_reconcile')))
      OR (o.kind = 'archive' AND b.lifecycle_state = 'archiving_pending' AND o.op_id = (
        SELECT op_id FROM lifecycle_ops WHERE bot_id = o.bot_id AND kind = 'archive'
        ORDER BY created_at DESC, rowid DESC LIMIT 1
      ))
    ) ORDER BY o.created_at, o.rowid
  `).all() as { op_id: string }[]
  for (const row of rows) await resumeOp(store, native, row.op_id)
}

async function beginLifecycle(store: HostStore, native: NativeRuntime, botId: string, kind: 'archive' | 'permanent_delete', successor: string | null, expectedVersion: number | null): Promise<LifecycleOp> {
  const existing = latestOp(store, botId, kind)
  if (existing !== undefined && getBot(store, botId).lifecycleState !== 'active') {
    await resumeOp(store, native, existing.opId); return readOp(store, existing.opId)
  }
  const opId = store.transact(() => {
    const bot = getBot(store, botId)
    if (expectedVersion !== null && bot.version !== expectedVersion) throw versionConflict('Bot lifecycle', expectedVersion, bot.version)
    handOffPrimary(store, botId, successor)
    const id = randomUUID()
    // Commit irreversible intent BEFORE any external cleanup. It can never restore.
    setBotLifecycle(store, botId, kind === 'permanent_delete' ? 'deleted_tombstone' : 'archiving_pending',
      kind === 'permanent_delete' ? { name: 'Deleted', avatar: { kind: 'hue', hueIndex: 0 } } : {})
    closeBindingsForBot(store, botId)
    store.db.prepare('UPDATE creation_intents SET revoked=1 WHERE session_id IN (SELECT dsh_session_id FROM session_bindings WHERE bot_id=? OR caller_bot_id=?)').run(botId, botId)
    const roomItems = applyRoomBotLifecycle(store, botId, kind)
    const items: CleanupItem[] = [
      item('dispatch_barrier', 'completed', 'new acceptance blocked'),
      item('claim_barrier', 'completed', 'native shared Inbox/Step blocked'),
      item('dsh_private_session', 'pending', null),
      item('dsh_private_attachment', kind === 'archive' ? 'completed' : 'pending', kind === 'archive' ? 'retained for archive' : null),
      item('exodus_private_snapshot', kind === 'archive' ? 'completed' : 'pending', kind === 'archive' ? 'retained for archive' : null),
      item('exodus_event_redaction', 'completed', 'event log contains identities, not private bodies'),
      item('running_work', 'pending', null),
      ...roomItems,
      ...beginAlayaBotLifecycle(store, botId, kind),
    ]
    writeOp(store, id, kind, botId, items)
    for (const session of sessionIdsForBot(store, botId)) {
      for (const targetKind of kind === 'archive' ? ['session'] : ['attachment', 'session']) {
        store.db.prepare('INSERT INTO lifecycle_targets VALUES (?, ?, ?, ?, NULL)').run(id, session, targetKind, 'pending')
      }
    }
    retireDeliveries(store, botId)
    if (kind === 'permanent_delete') {
      purgePrivateState(store, botId)
    }
    store.appendEvent(kind === 'archive' ? 'bot/archive-intent' : 'bot/delete-intent', { botId, opId: id })
    return id
  })
  fenceRunningWork(store, botId, kind)
  await resumeOp(store, native, opId)
  return readOp(store, opId)
}

const pending = new WeakMap<HostStore, Map<string, Promise<void>>>()
export async function drainLifecycle(store: HostStore): Promise<void> {
  await Promise.allSettled([...(pending.get(store)?.values() ?? [])])
}
function resumeOp(store: HostStore, native: NativeRuntime, opId: string): Promise<void> {
  let active = pending.get(store)
  if (active === undefined) { active = new Map(); pending.set(store, active) }
  const old = active.get(opId)
  if (old !== undefined) return old
  const work = finishOp(store, native, opId).finally(() => active.delete(opId))
  active.set(opId, work); return work
}
async function finishOp(store: HostStore, native: NativeRuntime, opId: string): Promise<void> {
  const op = readOp(store, opId)
  if (op.kind === 'archive' || op.kind === 'permanent_delete') fenceRunningWork(store, op.botId, op.kind)
  // Retirement is already durable. Wait even when creation has not acquired a native writer yet.
  await drainMainCreation(store, op.botId)
  const targets = store.db.prepare("SELECT session_id, kind FROM lifecycle_targets WHERE op_id = ? AND state != 'completed' ORDER BY kind, session_id").all(opId) as { session_id: string, kind: string }[]
  const allTargets = store.db.prepare('SELECT DISTINCT session_id FROM lifecycle_targets WHERE op_id=?').all(opId) as { session_id: string }[]
  for (const target of targets) {
    let result
    try {
      // Quiesce first; attachment refs must be captured/cleaned before JSONL deletion.
      if (target.kind === 'attachment') {
        result = await native.stopSession(target.session_id)
        if (result.kind === 'accepted') result = await native.deletePrivateAttachments(target.session_id, allTargets.map(row => row.session_id))
      } else {
        result = op.kind === 'archive' ? await native.stopSession(target.session_id) : await native.deletePrivateSession(target.session_id)
      }
    } catch { result = { kind: 'unknown' as const } }
    store.transact(() => {
      store.db.prepare('UPDATE lifecycle_targets SET state = ?, receipt_ref = ? WHERE op_id = ? AND session_id = ? AND kind = ?')
        .run(result.kind === 'accepted' ? 'completed' : 'unknown_pending_reconcile', result.kind === 'accepted' ? result.receiptRef : null, opId, target.session_id, target.kind)
      store.db.prepare('UPDATE lifecycle_ops SET version = version + 1 WHERE op_id = ?').run(opId)
      if (result.kind === 'accepted' && target.kind === 'session') settleStoppedSessionLeases(store, target.session_id, result.receiptRef)
    })
    // Never destroy the only native attachment evidence while its cleanup is unknown.
    if (target.kind === 'attachment' && result.kind !== 'accepted') break
  }
  const outcomes: CleanupItem[] = []
  if (op.kind === 'permanent_delete') {
    if (op.items.some(entry => entry.kind === 'exodus_private_snapshot' && entry.state === 'pending')) {
      outcomes.push(purgePrivateCharter(store, op.botId))
    }
    outcomes.push(await finishAlayaPrivatePurge(store, op.botId))
  }
  store.transact(() => {
    let changed = false
    for (const outcome of outcomes) {
      const previous = op.items.find(entry => entry.kind === outcome.kind)
      if (previous?.state === outcome.state && previous.detail === outcome.detail) continue
      setItem(store, opId, outcome.kind, outcome.state, outcome.detail)
      store.db.prepare('UPDATE lifecycle_ops SET version = version + 1 WHERE op_id = ?').run(opId)
      changed = true
    }
    finalizeFromReceipts(store, op, changed)
  })
}

function purgePrivateCharter(store: HostStore, botId: string): CleanupItem {
  try {
    purgeBotCharterFile(store, botId)
    return item('exodus_private_snapshot', 'completed', 'private metadata and Bot charter purged')
  } catch {
    return item('exodus_private_snapshot', 'pending', 'Bot charter file cleanup pending')
  }
}

function finalizeFromReceipts(store: HostStore, op: LifecycleOp, reconciled: boolean): void {
  let complete = true
  for (const [target, item] of [['session', 'dsh_private_session'], ['attachment', 'dsh_private_attachment']] as const) {
    if (op.kind === 'archive' && target === 'attachment') continue
    const outstanding = store.db.prepare("SELECT 1 FROM lifecycle_targets WHERE op_id = ? AND kind = ? AND state != 'completed' LIMIT 1").get(op.opId, target)
    const state = outstanding === undefined ? 'completed' : 'unknown_pending_reconcile'
    complete &&= state === 'completed'
    if (op.items.find(entry => entry.kind === item)?.state === state) continue
    setItem(store, op.opId, item, state, 'per-session receipts retained')
    reconciled = true
  }
  const workState = runningWorkItemState(store, op)
  if (op.items.find(entry => entry.kind === 'running_work')?.state !== workState) {
    setItem(store, op.opId, 'running_work', workState, workState === 'completed' ? 'owned work cancelled' : 'worker session stop unknown')
    reconciled = true
  }
  if (!complete || (op.kind === 'permanent_delete' && store.db.prepare(
    "SELECT 1 FROM lifecycle_items WHERE op_id = ? AND kind = 'exodus_private_snapshot' AND state != 'completed'",
  ).get(op.opId) !== undefined)) return
  let bot = getBot(store, op.botId)
  if (op.kind === 'archive') {
    if (bot.lifecycleState !== 'archiving_pending' || latestOp(store, op.botId, 'archive')?.opId !== op.opId) return
    bot = setBotLifecycle(store, op.botId, 'archived')
  } else if (!reconciled) return
  store.appendEvent('bot/lifecycle_finalized', {
    botId: bot.botId, opId: op.opId, lifecycleState: bot.lifecycleState, version: bot.version,
  })
}

function fenceRunningWork(store: HostStore, botId: string, kind: 'archive' | 'permanent_delete'): void {
  const now = Date.now()
  store.db.prepare('UPDATE routines SET enabled = 0, version = version + 1, updated_at = ? WHERE owner_bot_id = ?').run(now, botId)
  revokeWritableGrantsForBot(store, botId)
  const extraSessions = new Set<string>()
  for (const workItemId of workIdsAttributedTo(store, botId)) {
    if (kind === 'permanent_delete') {
      const sessions = store.db.prepare(`SELECT dsh_session_id FROM session_bindings WHERE work_item_id = ?
        AND kind IN ('ephemeral_worker', 'bot_fork')`).all(workItemId) as { dsh_session_id: string }[]
      for (const session of sessions) extraSessions.add(session.dsh_session_id)
    }
    const current = getWorkItem(store, workItemId)
    if (current.cancelRequested || isTerminalWorkItemStatus(current.status)) continue
    const cancelled = cancelWorkItem(store, current.workItemId, current.version, 'bot lifecycle')
    for (const sessionId of cancelled.cancelledSessionIds) extraSessions.add(sessionId)
  }
  addMissingWorkTargets(store, botId, kind, extraSessions)
  if (kind === 'permanent_delete') eraseBotPrivateWorkPayloads(store, botId)
}

function addMissingWorkTargets(
  store: HostStore, botId: string, kind: 'archive' | 'permanent_delete', extraSessions: ReadonlySet<string>,
): void {
  const op = latestOp(store, botId, kind)
  if (op === undefined) return
  const known = new Set(
    (store.db.prepare('SELECT session_id FROM lifecycle_targets WHERE op_id = ?').all(op.opId) as { session_id: string }[])
      .map(row => row.session_id),
  )
  for (const sessionId of extraSessions) {
    if (known.has(sessionId)) continue
    known.add(sessionId)
    for (const targetKind of kind === 'archive' ? ['session'] : ['attachment', 'session']) {
      store.db.prepare('INSERT INTO lifecycle_targets VALUES (?, ?, ?, ?, NULL)').run(op.opId, sessionId, targetKind, 'pending')
    }
  }
}

function retireDeliveries(store: HostStore, botId: string): void {
  for (const table of ['accepted_requests', 'outbox']) {
    store.db.prepare(`
      UPDATE ${table} SET delivery_state = 'cancelled', text = '', lease_version = lease_version + 1, updated_at = ?
      WHERE binding_id IN (SELECT binding_id FROM session_bindings WHERE bot_id = ? OR caller_bot_id = ?)
        AND delivery_state IN ('pending_dispatch', 'unknown_pending_reconcile', 'native_accepted')
    `).run(Date.now(), botId, botId)
  }
}

function purgePrivateState(store: HostStore, botId: string): void {
  for (const sessionId of sessionIdsForBot(store, botId)) {
    store.db.prepare('DELETE FROM turn_bindings WHERE dsh_session_id = ?').run(sessionId)
    store.db.prepare('DELETE FROM creation_intents WHERE session_id = ?').run(sessionId)
    store.db.prepare('DELETE FROM native_projection_cursors WHERE session_id = ?').run(sessionId)
  }
  const bindings = store.db.prepare('SELECT binding_id FROM session_bindings WHERE bot_id = ? OR caller_bot_id = ?').all(botId, botId) as { binding_id: string }[]
  for (const { binding_id: id } of bindings) {
    for (const table of ['accepted_requests', 'outbox', 'message_read_state', 'message_versions', 'native_actions']) store.db.prepare(`DELETE FROM ${table} WHERE binding_id = ?`).run(id)
    store.db.prepare("DELETE FROM alert_state WHERE scope_kind = 'binding' AND scope_id = ?").run(id)
  }
  store.db.prepare(`UPDATE bots SET default_provider_id = NULL, default_model_id = NULL, default_effort = NULL,
    skill_filter_policy = NULL, system_prompt = NULL, default_cwd = NULL, readiness_state = ? WHERE bot_id = ?`).run('model_unavailable', botId)
  store.db.prepare('DELETE FROM charter_documents WHERE bot_id = ?').run(botId)
  store.db.prepare(`UPDATE session_bindings SET cwd = NULL, workspace_target = NULL, cut_point_ref = NULL, parent_binding_id = NULL,
    work_item_id = CASE WHEN kind IN ('ephemeral_worker', 'bot_fork') THEN work_item_id ELSE NULL END
    WHERE bot_id = ? OR caller_bot_id = ?`).run(botId, botId)
  // Keep only the immutable Session identity: deletion/restart must never forget its fence.
  store.db.prepare('UPDATE bot_creations SET cwd = NULL WHERE bot_id = ?').run(botId)
  const batches = store.db.prepare('SELECT request_id, result_json FROM batch_creates').all() as { request_id: string, result_json: string }[]
  for (const batch of batches) {
    const result = JSON.parse(batch.result_json) as { bots: { botId: string }[] }
    result.bots = result.bots.map(bot => bot.botId === botId ? getBot(store, botId) : bot)
    store.db.prepare('UPDATE batch_creates SET result_json = ? WHERE request_id = ?').run(JSON.stringify(result), batch.request_id)
  }
}
function handOffPrimary(store: HostStore, botId: string, successor: string | null): void {
  if (readSettings(store).primaryBotId !== botId) return
  if (successor === botId) throw denied('cannot hand primary to the retiring Bot')
  if (successor !== null) requireActiveBot(store, successor)
  store.db.prepare('UPDATE workspace_settings SET primary_bot_id = ?, version = version + 1 WHERE id = 1').run(successor)
}
export function readOp(store: HostStore, opId: string): LifecycleOp {
  const op = store.db.prepare('SELECT kind, bot_id, version FROM lifecycle_ops WHERE op_id = ?').get(opId) as { kind: LifecycleOpKind, bot_id: string, version: number } | undefined
  if (op === undefined) throw notFound('lifecycle_op', opId)
  const items = store.db.prepare('SELECT kind, state, detail FROM lifecycle_items WHERE op_id = ?').all(opId) as { kind: CleanupItemKind, state: CleanupItemState, detail: string | null }[]
  return { opId, kind: op.kind, botId: op.bot_id, version: op.version, items }
}
export function latestOp(store: HostStore, botId: string, kind: LifecycleOpKind): LifecycleOp | undefined {
  const row = store.db.prepare('SELECT op_id FROM lifecycle_ops WHERE bot_id = ? AND kind = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(botId, kind) as { op_id: string } | undefined
  return row === undefined ? undefined : readOp(store, row.op_id)
}
function writeOp(store: HostStore, id: string, kind: LifecycleOpKind, botId: string, items: readonly CleanupItem[]): void {
  store.db.prepare('INSERT INTO lifecycle_ops VALUES (?, ?, ?, 0, ?)').run(id, kind, botId, Date.now())
  for (const entry of items) store.db.prepare('INSERT INTO lifecycle_items VALUES (?, ?, ?, ?)').run(id, entry.kind, entry.state, entry.detail)
}
function setItem(store: HostStore, id: string, kind: CleanupItemKind, state: CleanupItemState, detail: string | null): void {
  store.db.prepare('UPDATE lifecycle_items SET state = ?, detail = ? WHERE op_id = ? AND kind = ?').run(state, detail, id, kind)
}
function item(kind: CleanupItemKind, state: CleanupItemState, detail: string | null): CleanupItem { return { kind, state, detail } }
function runningWorkItemState(store: HostStore, op: LifecycleOp): CleanupItemState {
  const rows = store.db.prepare(`
    SELECT t.state AS state FROM lifecycle_targets t
    JOIN session_bindings b ON b.dsh_session_id = t.session_id
    WHERE t.op_id = ? AND b.kind IN ('ephemeral_worker', 'bot_fork') AND (b.bot_id = ? OR b.caller_bot_id = ?)
  `).all(op.opId, op.botId, op.botId) as { state: string }[]
  if (rows.some(row => row.state === 'unknown_pending_reconcile')) return 'unknown_pending_reconcile'
  if (rows.some(row => row.state !== 'completed')) return 'pending'
  return 'completed'
}
