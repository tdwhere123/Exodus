import type { Usage } from '@exodus/protocol'
import type { HostStore } from './store.ts'

const attribution = `
  SELECT work_item_id, owner_bot_id AS bot_id FROM work_items
  UNION ALL
  SELECT w.work_item_id, COALESCE(b.bot_id, b.caller_bot_id)
    FROM work_items w JOIN session_bindings b ON b.binding_id = w.origin_binding_id
  UNION ALL
  SELECT work_item_id, COALESCE(bot_id, caller_bot_id) FROM session_bindings WHERE work_item_id IS NOT NULL
  UNION ALL
  SELECT a.work_item_id, COALESCE(b.bot_id, b.caller_bot_id)
    FROM work_attempts a JOIN session_bindings b ON b.binding_id = a.binding_id
`

export function workIdsAttributedTo(store: HostStore, botId: string): string[] {
  return (store.db.prepare(`SELECT DISTINCT work_item_id FROM (${attribution}) WHERE bot_id = ?`)
    .all(botId) as { work_item_id: string }[]).map(row => row.work_item_id)
}

export function hasDeletedWorkAttribution(store: HostStore, workItemId: string): boolean {
  return store.db.prepare(`
    SELECT 1 FROM (${attribution}) a JOIN bots b ON b.bot_id = a.bot_id
    WHERE a.work_item_id = ? AND b.lifecycle_state = 'deleted_tombstone'
  `).get(workItemId) !== undefined
}

const DELETED_USAGE = { kind: 'unknown', reason: 'private work payload deleted' } as const

export function privateWorkUsage(usage: Usage): Usage {
  return usage.kind === 'known' ? usage : DELETED_USAGE
}

export function eraseBotPrivateWorkPayloads(store: HostStore, botId: string): void {
  store.transact(() => {
    for (const id of workIdsAttributedTo(store, botId)) eraseWorkPayloads(store, id)
    eraseActions(store, 'binding_id IN (SELECT binding_id FROM session_bindings WHERE bot_id = ? OR caller_bot_id = ?)', botId, botId)
    store.db.prepare(`UPDATE routines SET title = 'Deleted', trigger_spec_json = '{}', policy_scope_json = '{}'
      WHERE owner_bot_id = ?`).run(botId)
    const routineIds = (store.db.prepare('SELECT routine_id FROM routines WHERE owner_bot_id = ?')
      .all(botId) as { routine_id: string }[]).map(row => row.routine_id)
    for (const routineId of routineIds) {
      const prefix = `routine:${routineId}:%`
      store.db.prepare('DELETE FROM outbox WHERE request_id LIKE ?').run(prefix)
      store.db.prepare('DELETE FROM accepted_requests WHERE request_id LIKE ?').run(prefix)
    }
    store.db.prepare(`DELETE FROM work_writable_grants WHERE binding_id IN
      (SELECT binding_id FROM session_bindings WHERE bot_id = ? OR caller_bot_id = ?)`).run(botId, botId)
  })
}

function eraseWorkPayloads(store: HostStore, id: string): void {
  const bindings = 'SELECT binding_id FROM session_bindings WHERE work_item_id = ?'
  const scrubResources = (column: string) => `json_remove(json_set(${column}, '$.cwd', NULL,
    '$.fileRefs', json('[]')), '$.workspaceRoot')`
  store.db.prepare(`UPDATE work_items SET title = 'Deleted', goal = 'Deleted', acceptance_criteria = '',
    origin_message_id = NULL, updated_at = ? WHERE work_item_id = ?`).run(Date.now(), id)
  store.db.prepare(`UPDATE work_attempts SET result_summary = NULL, deliverable_refs_json = '[]',
    error_json = NULL, frozen_config_json = ${scrubResources('frozen_config_json')},
    usage_json = CASE WHEN json_extract(usage_json, '$.kind') = 'unknown' THEN ? ELSE usage_json END
    WHERE work_item_id = ?`).run(JSON.stringify(DELETED_USAGE), id)
  store.db.prepare(`UPDATE work_attempt_late_evidence SET payload_json = json_object(
    'status', json_extract(payload_json, '$.status'), 'usage',
    json(CASE WHEN json_extract(payload_json, '$.usage.kind') = 'unknown' THEN ? ELSE json_extract(payload_json, '$.usage') END))
    WHERE work_item_id = ?`).run(JSON.stringify(DELETED_USAGE), id)
  store.db.prepare(`UPDATE work_result_anchors SET summary = NULL, deliverable_refs_json = '[]', origin_message_id = NULL
    WHERE work_item_id = ?`).run(id)
  eraseActions(store, 'work_item_id = ?', id)
  store.db.prepare(`UPDATE event_log SET payload_json = json_remove(payload_json, '$.reason')
    WHERE type = 'work/cancelled' AND json_extract(payload_json, '$.workItemId') = ?`).run(id)
  store.db.prepare('DELETE FROM creation_intents WHERE work_item_id = ?').run(id)
  for (const table of ['outbox', 'accepted_requests']) {
    store.db.prepare(`UPDATE ${table} SET text = '', snapshot_json = ${scrubResources('snapshot_json')},
      delivery_state = CASE WHEN delivery_state IN ('pending_dispatch', 'unknown_pending_reconcile', 'native_accepted')
        THEN 'cancelled' ELSE delivery_state END, lease_version = lease_version + 1
      WHERE binding_id IN (${bindings})`).run(id)
  }
  store.db.prepare(`DELETE FROM turn_bindings WHERE dsh_session_id IN
    (SELECT dsh_session_id FROM session_bindings WHERE work_item_id = ?)`).run(id)
  store.db.prepare(`DELETE FROM work_writable_grants WHERE work_item_id = ? OR binding_id IN (${bindings})`).run(id, id)
  store.db.prepare(`UPDATE session_bindings SET cwd = NULL, workspace_target = NULL, status = 'closed',
    version = version + 1 WHERE work_item_id = ? AND (cwd IS NOT NULL OR workspace_target IS NOT NULL OR status = 'active')`).run(id)
}

function eraseActions(store: HostStore, predicate: string, ...args: string[]): void {
  store.db.prepare(`UPDATE action_required_items SET summary = 'Deleted', payload_json = '{}',
    version = version + (status = 'pending'), status = CASE WHEN status = 'pending' THEN 'invalidated' ELSE status END,
    resolution_json = CASE WHEN resolution_json IS NULL THEN NULL ELSE json_set(resolution_json, '$.detail', NULL) END,
    updated_at = ? WHERE ${predicate}`).run(Date.now(), ...args)
}
