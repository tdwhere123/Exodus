import type { CleanupItem, LifecycleOpKind } from '@exodus/protocol'
import { botAlayaWorkspaceId } from './alaya-ports.ts'
import { advanceAlayaGrantVersion, botLifecycle } from './alaya-source-access.ts'
import { denied } from './errors.ts'
import type { HostStore } from './store.ts'

export type PurgeAlayaPrivate = (botId: string) => Promise<{ readonly purged: boolean, readonly detail: string }>
const hooks = new WeakMap<HostStore, PurgeAlayaPrivate>()
const running = new WeakMap<HostStore, Map<string, Promise<CleanupItem>>>()

export function registerAlayaPrivatePurge(store: HostStore, hook: PurgeAlayaPrivate): void {
  hooks.set(store, hook)
}

// Runs inside the Bot lifecycle intent transaction so async cleanup cannot reopen access.
export function beginAlayaBotLifecycle(store: HostStore, botId: string, kind: LifecycleOpKind): CleanupItem[] {
  const state = botLifecycle(store, botId)
  if (kind === 'restore') {
    if (state !== 'active') throw denied('restoration requires an active Bot')
    store.db.prepare("UPDATE alaya_sources SET privacy_state = 'active' WHERE owner_bot_id = ? AND privacy_state = 'archived'").run(botId)
    return [
      { kind: 'alaya_grants', state: 'completed', detail: 'previous grant suspensions and revocations retained' },
      { kind: 'alaya_private_memory', state: 'completed', detail: 'archived private memory retained' },
    ]
  }
  const deleting = kind === 'permanent_delete'
  if (deleting ? state !== 'deleted_tombstone' : state !== 'archiving_pending' && state !== 'archived') {
    throw denied('Alaya cleanup requires a committed Bot lifecycle barrier')
  }
  const version = advanceAlayaGrantVersion(store)
  store.db.prepare(`UPDATE alaya_source_grants SET state = ?, grant_version = ?, reason = ?
    WHERE grantee_kind = 'bot' AND grantee_id = ? AND state <> 'revoked'`)
    .run(deleting ? 'revoked' : 'suspended', version, deleting ? 'Bot permanently deleted' : 'Bot archived', botId)
  store.db.prepare(`INSERT INTO alaya_grant_revocations
    SELECT source_ref, grantee_kind, grantee_id, grant_version FROM alaya_source_grants
    WHERE grantee_kind = 'bot' AND grantee_id = ? AND grant_version = ?
    ON CONFLICT DO UPDATE SET grant_version = excluded.grant_version`).run(botId, version)
  store.db.prepare(`UPDATE alaya_work_delegations SET retired = 1, excerpt_text = ''
    WHERE caller_bot_id = ? OR target_bot_id = ?`).run(botId, botId)
  const grants: CleanupItem = {
    kind: 'alaya_grants', state: 'completed', detail: deleting ? 'Bot grants revoked' : 'Bot grants suspended',
  }
  if (!deleting) {
    store.db.prepare(`INSERT INTO alaya_grant_revocations
      SELECT g.source_ref, g.grantee_kind, g.grantee_id, ? FROM alaya_source_grants g
      WHERE g.state = 'active' AND g.source_ref IN (
        SELECT source_ref FROM alaya_sources WHERE owner_bot_id = ? AND audience_scope = 'agent_private'
      ) ON CONFLICT DO UPDATE SET grant_version = excluded.grant_version`).run(version, botId)
    store.db.prepare(`UPDATE alaya_sources SET privacy_state = 'archived'
      WHERE owner_bot_id = ? AND audience_scope = 'agent_private' AND privacy_state = 'active'`).run(botId)
    return [grants, { kind: 'alaya_private_memory', state: 'completed', detail: 'retained for archive' }]
  }
  erasePrivateAlayaMetadata(store, botId, version)
  return [grants, readPrivateAlayaCleanup(store, botId)]
}

function erasePrivateAlayaMetadata(store: HostStore, botId: string, version: number): void {
  const workspace = botAlayaWorkspaceId(botId)
  const data = store.db.prepare(`SELECT 1 FROM alaya_sources
    WHERE owner_bot_id = ? AND audience_scope = 'agent_private' AND privacy_state <> 'erased'
    UNION ALL SELECT 1 FROM alaya_memory_index WHERE workspace_id = ?
    UNION ALL SELECT 1 FROM alaya_capture_intents WHERE owner_bot_id = ? LIMIT 1`).get(botId, workspace, botId)
  if (data !== undefined) store.db.prepare("INSERT OR IGNORE INTO alaya_private_purges VALUES (?, 'pending', NULL)").run(botId)
  store.db.prepare(`UPDATE alaya_source_grants SET state = 'revoked', grant_version = ?, reason = 'private source erased'
    WHERE state <> 'revoked' AND source_ref IN (
      SELECT source_ref FROM alaya_sources WHERE owner_bot_id = ? AND audience_scope = 'agent_private'
    )`).run(version, botId)
  store.db.prepare(`UPDATE alaya_sources SET privacy_state = 'erased', excerpt_text = '', alaya_source_id = NULL, alaya_root_id = NULL
    WHERE owner_bot_id = ? AND audience_scope = 'agent_private'`).run(botId)
  store.db.prepare(`UPDATE alaya_sources SET author_json = json_remove(author_json, '$.botName')
    WHERE author_bot_id = ?`).run(botId)
  store.db.prepare(`UPDATE alaya_work_delegations SET retired = 1, excerpt_text = '' WHERE source_ref IN (
    SELECT source_ref FROM alaya_sources WHERE owner_bot_id = ? AND audience_scope = 'agent_private'
  )`).run(botId)
  store.db.prepare('DELETE FROM alaya_memory_index WHERE workspace_id = ?').run(workspace)
  store.db.prepare('DELETE FROM alaya_memory_workspace_index WHERE workspace_id = ?').run(workspace)
  store.db.prepare('DELETE FROM alaya_capture_intents WHERE owner_bot_id = ?').run(botId)
  store.db.prepare(`DELETE FROM alaya_context_snapshots WHERE binding_id IN (
    SELECT binding_id FROM session_bindings WHERE bot_id = ? OR caller_bot_id = ?
  )`).run(botId, botId)
  // Keep replay witnesses for other Bots while dropping privately owned delivered bytes.
  store.db.prepare(`UPDATE alaya_context_snapshots SET
    entries_json = COALESCE((SELECT json_group_array(json(e.value)) FROM json_each(entries_json) e
      WHERE NOT EXISTS (SELECT 1 FROM alaya_sources s WHERE s.owner_bot_id = ? AND s.privacy_state = 'erased'
        AND s.source_ref = json_extract(e.value, '$.sourceRef'))), '[]'),
    evidence_json = json_set(evidence_json, '$.fragments',
      json((SELECT json_group_array(json(CASE
        WHEN EXISTS (SELECT 1 FROM alaya_sources s WHERE s.owner_bot_id = ? AND s.privacy_state = 'erased'
          AND s.source_ref = json_extract(f.value, '$.sourceRef'))
        THEN json_set(f.value, '$.deliveredText', NULL, '$.contentRef', NULL, '$.deliveredRange', NULL, '$.trimOutcome', 'unmappable')
        ELSE f.value END)) FROM json_each(evidence_json, '$.fragments') f)))
  `).run(botId, botId)
}

function readPrivateAlayaCleanup(store: HostStore, botId: string): CleanupItem {
  const row = store.db.prepare('SELECT state, detail FROM alaya_private_purges WHERE bot_id = ?')
    .get(botId) as Pick<CleanupItem, 'state' | 'detail'> | undefined
  return { kind: 'alaya_private_memory', ...(row ?? { state: 'completed', detail: 'no private Alaya data to purge' }) }
}

export async function finishAlayaPrivatePurge(store: HostStore, botId: string, hook = hooks.get(store)): Promise<CleanupItem> {
  const item = readPrivateAlayaCleanup(store, botId)
  if (item.state === 'completed' || hook === undefined) return item
  let active = running.get(store)
  if (active === undefined) { active = new Map(); running.set(store, active) }
  const existing = active.get(botId)
  if (existing !== undefined) return existing
  const work = reconcilePurge(store, botId, hook).finally(() => active.delete(botId))
  active.set(botId, work)
  return work
}

async function reconcilePurge(store: HostStore, botId: string, hook: PurgeAlayaPrivate): Promise<CleanupItem> {
  // The hook must reconcile by stable workspace identity before retrying an unknown purge.
  let result
  try { result = await hook(botId) } catch { result = { purged: false, detail: 'private Alaya purge receipt unavailable' } }
  store.db.prepare('UPDATE alaya_private_purges SET state = ?, detail = ? WHERE bot_id = ?')
    .run(result.purged ? 'completed' : 'unknown_pending_reconcile', result.detail, botId)
  return readPrivateAlayaCleanup(store, botId)
}

export async function applyAlayaBotLifecycle(
  store: HostStore, botId: string, kind: LifecycleOpKind, purge?: PurgeAlayaPrivate,
): Promise<readonly CleanupItem[]> {
  const [grants, memory] = store.transact(() => beginAlayaBotLifecycle(store, botId, kind))
  return [grants!, kind === 'permanent_delete' ? await finishAlayaPrivatePurge(store, botId, purge) : memory!]
}

export function recoverAlayaLifecycleBarriers(store: HostStore): void {
  store.transact(() => {
    const rows = store.db.prepare(`SELECT o.op_id, o.bot_id, o.kind FROM lifecycle_ops o
      JOIN lifecycle_items i ON o.op_id = i.op_id AND i.kind = 'alaya_grants' AND i.state = 'unwired'
      JOIN bots b ON b.bot_id = o.bot_id
      WHERE (o.kind = 'permanent_delete' AND b.lifecycle_state = 'deleted_tombstone')
        OR (o.kind = 'archive' AND b.lifecycle_state IN ('archiving_pending', 'archived'))
        OR (o.kind = 'restore' AND b.lifecycle_state = 'active')
      ORDER BY o.created_at, o.rowid`).all() as { op_id: string, bot_id: string, kind: LifecycleOpKind }[]
    for (const row of rows) {
      for (const item of beginAlayaBotLifecycle(store, row.bot_id, row.kind)) {
        store.db.prepare('UPDATE lifecycle_items SET state = ?, detail = ? WHERE op_id = ? AND kind = ?')
          .run(item.state, item.detail, row.op_id, item.kind)
      }
      store.db.prepare('UPDATE lifecycle_ops SET version = version + 1 WHERE op_id = ?').run(row.op_id)
    }
  })
}
