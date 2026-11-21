import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function seedAlayaMemoryAndEdge(wsDir: string, firstId: string, secondId: string, evidenceRef: string): void {
  const db = new DatabaseSync(join(wsDir, 'alaya.db'))
  try {
    db.function('alaya_utc_order_key', { deterministic: true }, (value: unknown) => new Date(String(value)).toISOString())
    const ws = db.prepare('SELECT workspace_id FROM workspaces LIMIT 1').get() as { workspace_id: string }
    const run = db.prepare('SELECT run_id FROM runs WHERE workspace_id = ? LIMIT 1').get(ws.workspace_id) as { run_id: string } | undefined
    const runId = run?.run_id ?? 'run-seed-1'
    if (run === undefined) {
      db.prepare("INSERT INTO runs (run_id, workspace_id, surface_id, started_at, status) VALUES (?, ?, NULL, '2026-11-21T00:00:00.000Z', 'active')").run(runId, ws.workspace_id)
    }
    const maxRev = (db.prepare('SELECT COALESCE(MAX(revision), 0) AS rev FROM event_log').get() as { rev: number }).rev
    const insertEvt = db.prepare(`
      INSERT INTO event_log (event_id, event_type, entity_type, entity_id, workspace_id, run_id, caused_by, revision, payload_json, created_at)
      VALUES (?, 'soul.memory.created', 'memory_entry', ?, ?, ?, 'test-seed', ?, '{}', '2026-11-21T00:00:00.000Z')
    `)
    insertEvt.run(`evt-${firstId}`, firstId, ws.workspace_id, runId, maxRev + 1)
    insertEvt.run(`evt-${secondId}`, secondId, ws.workspace_id, runId, maxRev + 2)
    const insertMem = db.prepare(`
      INSERT INTO memory_entries (
        object_id, object_kind, schema_version, lifecycle_state, created_at, updated_at,
        created_by, dimension, source_kind, formation_kind, scope_class, content,
        domain_tags, evidence_refs, workspace_id, run_id, surface_id, storage_tier,
        activation_score, retention_score, manifestation_state, retention_state, decay_profile, confidence
      ) VALUES (?, 'memory_entry', 1, 'active', '2026-11-21T00:00:00.000Z', '2026-11-21T00:00:00.000Z',
        'test', 'preference', 'user', 'explicit', 'project', ?, '["theme"]', ?, ?, ?, NULL, 'hot', 0.9, 0.9, 'full_eligible', 'canon', 'stable', 0.95)
    `)
    insertMem.run(firstId, 'User prefers sage green over neon colors in Exodus workspace.', JSON.stringify([evidenceRef]), ws.workspace_id, runId)
    insertMem.run(secondId, 'User likes quiet Japanese Zen spacing in Exodus UI.', JSON.stringify([evidenceRef]), ws.workspace_id, runId)
    db.prepare(`
      INSERT INTO path_relations (
        path_id, workspace_id, anchors_json, constitution_json, effect_vector_json,
        plasticity_state_json, lifecycle_json, legitimacy_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '2026-11-21T00:00:00.000Z', '2026-11-21T00:00:00.000Z')
    `).run(
      'path-seed-1',
      ws.workspace_id,
      JSON.stringify({ source_anchor: { kind: 'object', object_id: firstId }, target_anchor: { kind: 'object', object_id: secondId } }),
      JSON.stringify({ relation_kind: 'supports', why_this_relation_exists: ['test'] }),
      JSON.stringify({ salience: 0.5, recall_bias: 0.5, verification_bias: 0, unfinishedness_bias: 0, default_manifestation_preference: 'lens_entry' }),
      JSON.stringify({ strength: 0.5, direction_bias: 'source_to_target', stability_class: 'stable', support_events_count: 1, contradiction_events_count: 0 }),
      JSON.stringify({ status: 'active', retirement_rule: 'manual' }),
      JSON.stringify({ evidence_basis: ['test'], governance_class: 'recall_allowed' }),
    )
  } finally {
    db.close()
  }
}
