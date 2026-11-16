import { randomUUID } from 'node:crypto'
import {
  UNWIRED_LIFECYCLE_CONSUMERS, type CleanupItem, type CleanupItemKind, type CleanupItemState,
  type LifecycleOp, type LifecycleOpKind,
} from '@exodus/protocol'
import { closeBindingsForBot, reopenMainBindings, sessionIdsForBot } from './bindings.ts'
import { drainMainCreation, ensureMainBinding } from './bot-creation.ts'
import { denied, notFound, versionConflict } from './errors.ts'
import { getBot, readSettings, requireActiveBot, setBotLifecycle } from './identity.ts'
import type { NativeRuntime } from './native-runtime.ts'
import type { HostStore } from './store.ts'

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
    writeOp(store, opId, 'restore', botId, unwired())
    store.appendEvent('bot/restored', { botId })
    return readOp(store, opId)
  })
  // Archive may have fenced publication while the original Main was acquiring.
  // Reuse its durable planned identity; do not restore cancelled inputs or grants.
  await ensureMainBinding(store, native, botId)
  return operation
}
export async function recoverLifecycle(store: HostStore, native: NativeRuntime): Promise<void> {
  const rows = store.db.prepare("SELECT op_id FROM lifecycle_ops o WHERE kind IN ('archive', 'permanent_delete') AND EXISTS (SELECT 1 FROM lifecycle_targets t WHERE t.op_id = o.op_id AND t.state != 'completed') ORDER BY created_at").all() as { op_id: string }[]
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
    store.db.prepare('UPDATE creation_intents SET revoked=1 WHERE session_id IN (SELECT dsh_session_id FROM session_bindings WHERE bot_id=?)').run(botId)
    const items: CleanupItem[] = [
      item('dispatch_barrier', 'completed', 'new acceptance blocked'),
      item('claim_barrier', 'completed', 'native shared Inbox/Step blocked'),
      item('dsh_private_session', 'pending', null),
      item('dsh_private_attachment', kind === 'archive' ? 'completed' : 'pending', kind === 'archive' ? 'retained for archive' : null),
      item('exodus_private_snapshot', kind === 'archive' ? 'completed' : 'pending', kind === 'archive' ? 'retained for archive' : null),
      item('exodus_event_redaction', 'completed', 'event log contains identities, not private bodies'),
      ...unwired(),
    ]
    writeOp(store, id, kind, botId, items)
    for (const session of sessionIdsForBot(store, botId)) {
      for (const targetKind of kind === 'archive' ? ['session'] : ['attachment', 'session']) {
        store.db.prepare('INSERT INTO lifecycle_targets VALUES (?, ?, ?, ?, NULL)').run(id, session, targetKind, 'pending')
      }
    }
    store.db.prepare("UPDATE accepted_requests SET delivery_state = 'cancelled', text = '' WHERE binding_id IN (SELECT binding_id FROM session_bindings WHERE bot_id = ?) AND delivery_state != 'native_accepted'").run(botId)
    store.db.prepare("UPDATE outbox SET delivery_state = 'cancelled', text = '' WHERE binding_id IN (SELECT binding_id FROM session_bindings WHERE bot_id = ?) AND delivery_state != 'native_accepted'").run(botId)
    if (kind === 'permanent_delete') {
      purgePrivateState(store, botId)
      setItem(store, id, 'exodus_private_snapshot', 'completed', 'private metadata purged')
    }
    store.appendEvent(kind === 'archive' ? 'bot/archive-intent' : 'bot/delete-intent', { botId, opId: id })
    return id
  })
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
  // Retirement is already durable. Wait even when creation has not acquired a native writer yet.
  await drainMainCreation(store, op.botId)
  const targets = store.db.prepare("SELECT session_id, kind FROM lifecycle_targets WHERE op_id = ? AND state != 'completed' ORDER BY kind, session_id").all(opId) as { session_id: string, kind: string }[]
  const allTargets = store.db.prepare('SELECT DISTINCT session_id FROM lifecycle_targets WHERE op_id=?').all(opId) as { session_id: string }[]
  for (const target of targets) {
    let result
    try {
      // Quiesce first; attachment refs must be captured/cleaned before JSONL deletion.
      result = target.kind === 'attachment'
        ? await native.stopSession(target.session_id).then(() => native.deletePrivateAttachments(target.session_id, allTargets.map(row => row.session_id)))
        : op.kind === 'archive' ? await native.stopSession(target.session_id) : await native.deletePrivateSession(target.session_id)
    } catch { result = { kind: 'unknown' as const } }
    store.transact(() => {
      store.db.prepare('UPDATE lifecycle_targets SET state = ?, receipt_ref = ? WHERE op_id = ? AND session_id = ? AND kind = ?')
        .run(result.kind === 'accepted' ? 'completed' : 'unknown_pending_reconcile', result.kind === 'accepted' ? result.receiptRef : null, opId, target.session_id, target.kind)
      store.db.prepare('UPDATE lifecycle_ops SET version = version + 1 WHERE op_id = ?').run(opId)
    })
    // Never destroy the only native attachment evidence while its cleanup is unknown.
    if (target.kind === 'attachment' && result.kind !== 'accepted') break
  }
  store.transact(() => {
    for (const [targetKind, itemKind] of [['session', 'dsh_private_session'], ['attachment', 'dsh_private_attachment']] as const) {
      const rows = store.db.prepare('SELECT state FROM lifecycle_targets WHERE op_id = ? AND kind = ?').all(opId, targetKind) as { state: string }[]
      if (rows.length === 0 && op.kind === 'archive' && targetKind === 'attachment') continue
      setItem(store, opId, itemKind, rows.every(row => row.state === 'completed') ? 'completed' : 'unknown_pending_reconcile', 'per-session receipts retained')
    }
    const remaining = store.db.prepare("SELECT COUNT(*) AS n FROM lifecycle_targets WHERE op_id = ? AND state != 'completed'").get(opId) as { n: number }
    if (op.kind === 'archive' && remaining.n === 0 && getBot(store, op.botId).lifecycleState === 'archiving_pending') setBotLifecycle(store, op.botId, 'archived')
  })
}

function purgePrivateState(store: HostStore, botId: string): void {
  for (const sessionId of sessionIdsForBot(store, botId)) {
    store.db.prepare('DELETE FROM turn_bindings WHERE dsh_session_id = ?').run(sessionId)
    store.db.prepare('DELETE FROM creation_intents WHERE session_id = ?').run(sessionId)
    store.db.prepare('DELETE FROM native_projection_cursors WHERE session_id = ?').run(sessionId)
  }
  const bindings = store.db.prepare('SELECT binding_id FROM session_bindings WHERE bot_id = ?').all(botId) as { binding_id: string }[]
  for (const { binding_id: id } of bindings) {
    for (const table of ['accepted_requests', 'outbox', 'message_read_state', 'message_versions', 'native_actions']) store.db.prepare(`DELETE FROM ${table} WHERE binding_id = ?`).run(id)
    store.db.prepare("DELETE FROM alert_state WHERE scope_kind = 'binding' AND scope_id = ?").run(id)
  }
  store.db.prepare('UPDATE bots SET default_provider_id = NULL, default_model_id = NULL, default_effort = NULL, skill_filter_policy = NULL, readiness_state = ? WHERE bot_id = ?').run('model_unavailable', botId)
  store.db.prepare('UPDATE session_bindings SET cwd = NULL, workspace_target = NULL, cut_point_ref = NULL, parent_binding_id = NULL, work_item_id = NULL WHERE bot_id = ?').run(botId)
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
function latestOp(store: HostStore, botId: string, kind: LifecycleOpKind): LifecycleOp | undefined {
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
function unwired(): CleanupItem[] { return UNWIRED_LIFECYCLE_CONSUMERS.map(kind => item(kind, 'unwired', 'paused consumer; apply existing barriers before activation')) }
