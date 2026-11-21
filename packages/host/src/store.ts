import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { HostEvent } from '@exodus/protocol'
import { MODEL_CONNECTIONS_MIGRATION_SQL } from './model-connections-schema.ts'
import { RICH_UI_MIGRATION_SQL } from './rich-ui-schema.ts'
import { ROOM_AUTHORITY_MIGRATION_SQL, ROOM_MIGRATION_SQL } from './room-schema.ts'

const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE bots (
    bot_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    avatar_kind TEXT NOT NULL,
    avatar_hue_index INTEGER,
    avatar_resource_ref TEXT,
    default_provider_id TEXT,
    default_model_id TEXT,
    default_effort TEXT,
    skill_filter_policy TEXT,
    readiness_state TEXT NOT NULL,
    lifecycle_state TEXT NOT NULL,
    version INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE workspace_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    primary_bot_id TEXT,
    permission_preset_ref TEXT NOT NULL,
    global_emergency_stop INTEGER NOT NULL,
    version INTEGER NOT NULL
  );

  CREATE TABLE session_bindings (
    binding_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    bot_id TEXT,
    caller_bot_id TEXT,
    room_id TEXT,
    work_item_id TEXT,
    dsh_session_id TEXT NOT NULL,
    parent_binding_id TEXT,
    cut_point_ref TEXT,
    cwd TEXT,
    workspace_target TEXT,
    status TEXT NOT NULL,
    lease_version INTEGER NOT NULL,
    version INTEGER NOT NULL
  );

  CREATE UNIQUE INDEX session_bindings_active_session
    ON session_bindings (dsh_session_id) WHERE status = 'active';

  CREATE TABLE accepted_requests (
    request_id TEXT PRIMARY KEY,
    payload_digest TEXT NOT NULL,
    binding_id TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    text TEXT NOT NULL,
    mode TEXT NOT NULL,
    admission_state TEXT NOT NULL,
    delivery_state TEXT NOT NULL,
    native_request_id TEXT,
    native_receipt_ref TEXT,
    retry_count INTEGER NOT NULL,
    lease_version INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE outbox (
    delivery_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL,
    binding_id TEXT NOT NULL,
    dsh_session_id TEXT NOT NULL,
    native_request_id TEXT NOT NULL,
    payload_digest TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    text TEXT NOT NULL,
    mode TEXT NOT NULL,
    delivery_state TEXT NOT NULL,
    receipt_ref TEXT,
    retry_count INTEGER NOT NULL,
    lease_version INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE turn_bindings (
    dsh_session_id TEXT NOT NULL,
    turn INTEGER NOT NULL,
    request_id TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    PRIMARY KEY (dsh_session_id, turn)
  );

  CREATE TABLE lifecycle_ops (
    op_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE lifecycle_items (
    op_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    state TEXT NOT NULL,
    detail TEXT,
    PRIMARY KEY (op_id, kind)
  );

  CREATE TABLE event_log (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE message_read_state (
    binding_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    content_version INTEGER NOT NULL,
    PRIMARY KEY (binding_id, message_id)
  );

  CREATE TABLE alert_state (
    scope_kind TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    unread_message_state INTEGER NOT NULL,
    work_pending_review INTEGER NOT NULL,
    action_required_count INTEGER NOT NULL,
    PRIMARY KEY (scope_kind, scope_id)
  );

  CREATE TABLE batch_creates (
    request_id TEXT PRIMARY KEY,
    payload_digest TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  INSERT INTO workspace_settings (
    id, primary_bot_id, permission_preset_ref, global_emergency_stop, version
  ) VALUES (1, NULL, 'workspace-write-ask', 0, 0);
  `,
  `
  CREATE TABLE bot_creations (
    request_id TEXT PRIMARY KEY,
    payload_digest TEXT NOT NULL,
    bot_id TEXT,
    dsh_session_id TEXT,
    cwd TEXT,
    created_at INTEGER NOT NULL
  );
  `,
  `
  CREATE UNIQUE INDEX session_bindings_session_owner ON session_bindings(dsh_session_id);
  CREATE UNIQUE INDEX session_bindings_main_owner ON session_bindings(bot_id) WHERE kind = 'bot_main' AND status = 'active';
  CREATE UNIQUE INDEX session_bindings_room_owner ON session_bindings(bot_id,room_id) WHERE kind = 'room_member' AND status = 'active';
  CREATE TABLE IF NOT EXISTS host_owner (id INTEGER PRIMARY KEY CHECK(id = 1), token TEXT NOT NULL, pid INTEGER NOT NULL, started TEXT NOT NULL);
  ALTER TABLE outbox ADD COLUMN next_attempt_at INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE native_projection_cursors (session_id TEXT PRIMARY KEY, seq INTEGER NOT NULL);
  CREATE TABLE native_actions (binding_id TEXT NOT NULL, action_id TEXT NOT NULL, pending INTEGER NOT NULL, PRIMARY KEY(binding_id, action_id));
  CREATE TABLE message_versions (
    binding_id TEXT NOT NULL, message_id TEXT NOT NULL, content_version INTEGER NOT NULL,
    PRIMARY KEY(binding_id, message_id)
  );
  CREATE TABLE creation_intents (
    request_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, delegated INTEGER NOT NULL,
    items_json TEXT NOT NULL, payload_digest TEXT NOT NULL
  );
  CREATE TABLE lifecycle_targets (
    op_id TEXT NOT NULL, session_id TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL,
    receipt_ref TEXT, PRIMARY KEY(op_id, session_id, kind)
  );
  `,
  `CREATE TABLE batch_create_items (request_id TEXT NOT NULL, item_id TEXT NOT NULL, bot_id TEXT NOT NULL, PRIMARY KEY(request_id,item_id));
   ALTER TABLE creation_intents ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0;`,
  `
  CREATE TABLE work_items (
    work_item_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    payload_digest TEXT NOT NULL,
    parent_work_item_id TEXT,
    title TEXT NOT NULL,
    goal TEXT NOT NULL,
    acceptance_criteria TEXT NOT NULL,
    owner_bot_id TEXT NOT NULL,
    origin_binding_id TEXT NOT NULL,
    origin_message_id TEXT,
    audience_scope_json TEXT NOT NULL,
    active_attempt_id TEXT,
    status TEXT NOT NULL,
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    work_pending_review INTEGER NOT NULL DEFAULT 0,
    retry_budget_used INTEGER NOT NULL DEFAULT 0,
    max_retries INTEGER NOT NULL DEFAULT 3,
    next_attempt_at INTEGER,
    version INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE work_attempts (
    attempt_id TEXT PRIMARY KEY,
    work_item_id TEXT NOT NULL,
    attempt_no INTEGER NOT NULL,
    executor_kind TEXT NOT NULL,
    binding_id TEXT,
    planned_session_id TEXT,
    dsh_session_id TEXT,
    native_request_id TEXT,
    frozen_config_json TEXT NOT NULL,
    lease_owner_id TEXT NOT NULL,
    lease_epoch INTEGER NOT NULL,
    retry_count INTEGER NOT NULL DEFAULT 0,
    usage_json TEXT NOT NULL,
    deliverable_refs_json TEXT NOT NULL,
    result_summary TEXT,
    status TEXT NOT NULL,
    error_json TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (work_item_id, attempt_no)
  );
  CREATE TABLE work_attempt_late_evidence (
    evidence_id TEXT PRIMARY KEY,
    work_item_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    lease_epoch INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE work_result_anchors (
    anchor_id TEXT PRIMARY KEY,
    work_item_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL UNIQUE,
    origin_binding_id TEXT NOT NULL,
    origin_message_id TEXT,
    summary TEXT,
    deliverable_refs_json TEXT NOT NULL,
    status TEXT NOT NULL,
    delivery_mode TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE work_writable_grants (
    grant_id TEXT PRIMARY KEY,
    binding_id TEXT NOT NULL,
    work_item_id TEXT,
    root_path TEXT NOT NULL,
    authority_version INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE action_required_items (
    action_id TEXT PRIMARY KEY,
    binding_id TEXT NOT NULL,
    dsh_session_id TEXT,
    work_item_id TEXT,
    attempt_id TEXT,
    attempt_epoch INTEGER,
    kind TEXT NOT NULL,
    native_ref TEXT,
    status TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0,
    summary TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    resolution_json TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE routines (
    routine_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    payload_digest TEXT NOT NULL,
    owner_bot_id TEXT NOT NULL,
    origin_binding_id TEXT NOT NULL,
    title TEXT NOT NULL,
    source_kind TEXT NOT NULL,
    trigger_spec_json TEXT NOT NULL,
    policy_scope_json TEXT NOT NULL,
    cooldown_ms INTEGER NOT NULL,
    grace_window_ms INTEGER NOT NULL DEFAULT 300000,
    last_triggered_at INTEGER,
    enabled INTEGER NOT NULL DEFAULT 1,
    version INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE routine_dispatches (
    routine_id TEXT NOT NULL,
    dedupe_key TEXT NOT NULL,
    occurrence_at INTEGER,
    delivery_id TEXT,
    status TEXT NOT NULL,
    reason TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (routine_id, dedupe_key)
  );
  CREATE TABLE workspace_write_leases (
    lease_id TEXT PRIMARY KEY,
    normalized_scope TEXT NOT NULL,
    owner_kind TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    lease_epoch INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,
  `ALTER TABLE creation_intents ADD COLUMN work_item_id TEXT;`,
  `
  CREATE TABLE IF NOT EXISTS routine_occurrences (
    routine_id TEXT NOT NULL,
    dedupe_key TEXT NOT NULL,
    occurrence_at INTEGER,
    delivery_id TEXT,
    status TEXT NOT NULL,
    reason TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE routine_occurrences_upgrade (
    routine_id TEXT NOT NULL,
    dedupe_key TEXT NOT NULL,
    occurrence_at INTEGER,
    delivery_id TEXT,
    status TEXT NOT NULL,
    reason TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (routine_id, dedupe_key)
  );
  INSERT INTO routine_occurrences_upgrade
    SELECT routine_id, dedupe_key, occurrence_at, delivery_id, status, reason, created_at FROM routine_occurrences;
  CREATE TABLE IF NOT EXISTS routine_dispatches AS SELECT * FROM routine_occurrences WHERE 0;
  INSERT OR IGNORE INTO routine_occurrences_upgrade
    SELECT routine_id, dedupe_key, occurrence_at, delivery_id, status, reason, created_at FROM routine_dispatches;
  DROP TABLE routine_occurrences;
  DROP TABLE routine_dispatches;
  ALTER TABLE routine_occurrences_upgrade RENAME TO routine_occurrences;
  `,
  ROOM_MIGRATION_SQL,
  ROOM_AUTHORITY_MIGRATION_SQL,
  `
  ALTER TABLE bots ADD COLUMN avatar_spec_json TEXT;
  UPDATE bots SET avatar_spec_json = CASE
    WHEN avatar_kind = 'image' THEN json_object('kind', 'image', 'resourceRef', coalesce(avatar_resource_ref, ''))
    ELSE json_object('kind', 'hue', 'hueIndex', coalesce(avatar_hue_index, 0))
  END
  WHERE avatar_spec_json IS NULL;
  `,
  `
  ALTER TABLE accepted_requests ADD COLUMN execution_overridden INTEGER NOT NULL DEFAULT 0 CHECK (execution_overridden IN (0, 1));
  CREATE INDEX accepted_fork_execution_overrides ON accepted_requests (binding_id) WHERE execution_overridden = 1;
  `,
  RICH_UI_MIGRATION_SQL,
  MODEL_CONNECTIONS_MIGRATION_SQL,
]

function processStart(pid: number): string {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]!
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent'
    throw new Error('cannot verify previous Host execution owner', { cause: error })
  }
}

export type SqlValue = null | number | bigint | string | Uint8Array

export class HostStore {
  readonly db: DatabaseSync
  readonly ownerToken = randomUUID()
  private readonly eventListeners = new Set<(event: HostEvent) => void>()
  private pendingEvents: HostEvent[] | undefined

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.db.exec('PRAGMA foreign_keys = ON')
    try {
      this.acquireOwner()
      this.migrate()
    } catch (error) {
      this.releaseOwnerQuietly()
      this.db.close()
      throw error
    }
  }

  private acquireOwner(): void {
    this.transact(() => {
      this.db.exec('CREATE TABLE IF NOT EXISTS host_owner (id INTEGER PRIMARY KEY CHECK(id = 1), token TEXT NOT NULL, pid INTEGER NOT NULL, started TEXT NOT NULL)')
      const old = this.db.prepare('SELECT token, pid, started FROM host_owner WHERE id = 1').get() as { token: string, pid: number, started: string } | undefined
      if (old !== undefined && processStart(old.pid) === old.started) throw new Error('another Host owns this database')
      this.db.prepare('INSERT OR REPLACE INTO host_owner VALUES (1, ?, ?, ?)').run(this.ownerToken, process.pid, processStart(process.pid))
    })
  }

  private releaseOwnerQuietly(): void {
    try {
      this.db.prepare('DELETE FROM host_owner WHERE id = 1 AND token = ?').run(this.ownerToken)
    } catch { /* host_owner may not exist if acquireOwner failed before commit */ }
  }

  journalMode(): string {
    const row = this.db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined
    const mode = row?.journal_mode
    if (typeof mode !== 'string') throw new Error('sqlite journal_mode is missing')
    return mode.toLowerCase()
  }

  onEvent(listener: (event: HostEvent) => void): () => void {
    this.eventListeners.add(listener)
    return () => { this.eventListeners.delete(listener) }
  }

  transact<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    const batch: HostEvent[] = []
    this.pendingEvents = batch
    try {
      const result = fn()
      this.db.exec('COMMIT')
      this.pendingEvents = undefined
      this.notifyEvents(batch)
      return result
    } catch (error) {
      this.pendingEvents = undefined
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  appendEvent(type: string, payload: Readonly<Record<string, unknown>>): number {
    const createdAt = Date.now()
    const result = this.db.prepare(
      'INSERT INTO event_log (type, payload_json, created_at) VALUES (?, ?, ?)',
    ).run(type, JSON.stringify(payload), createdAt)
    const event: HostEvent = { seq: Number(result.lastInsertRowid), type, createdAt, payload }
    if (this.pendingEvents !== undefined) this.pendingEvents.push(event)
    else this.notifyEvents([event])
    return event.seq
  }

  private closed = false

  close(): void {
    if (this.closed) return
    this.closed = true
    this.eventListeners.clear()
    this.pendingEvents = undefined
    this.db.prepare('DELETE FROM host_owner WHERE id = 1 AND token = ?').run(this.ownerToken)
    this.db.close()
  }

  private notifyEvents(events: readonly HostEvent[]): void {
    if (events.length === 0 || this.eventListeners.size === 0) return
    for (const event of events) {
      for (const listener of [...this.eventListeners]) {
        try { listener(event) } catch { /* live listeners must not fail the writer */ }
      }
    }
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id INTEGER PRIMARY KEY,
        applied_at INTEGER NOT NULL
      )
    `)
    const applied = this.db.prepare('SELECT id FROM schema_migrations').all() as { id: number }[]
    const have = new Set(applied.map(row => row.id))
    for (const [index, sql] of MIGRATIONS.entries()) {
      const id = index + 1
      if (have.has(id)) continue
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.db.exec(sql)
        this.db.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)').run(id, Date.now())
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    }
  }
}
