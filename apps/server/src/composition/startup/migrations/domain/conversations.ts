import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const createConversationSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_conversations (
      conversation_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('main', 'room', 'fork')),
      bot_id TEXT REFERENCES exodus_bots(bot_id),
      room_id TEXT UNIQUE,
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK ((bot_id IS NULL) = (kind = 'room')),
      CHECK ((room_id IS NOT NULL) = (kind = 'room')),
      UNIQUE (conversation_id, kind),
      UNIQUE (conversation_id, bot_id)
    ) STRICT
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS exodus_conversations_main_idx ON exodus_conversations(bot_id)
    WHERE kind = 'main'
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS exodus_conversations_bot_idx ON exodus_conversations(bot_id, kind)`;

  // The target thread ID exists before the native thread is launched.
  yield* sql`
    CREATE TABLE IF NOT EXISTS "exodus_execution_bindings" (
      binding_id TEXT PRIMARY KEY,
      conversation_id TEXT REFERENCES exodus_conversations(conversation_id),
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      kind TEXT NOT NULL CHECK (kind IN ('bot_main', 'room_member', 'bot_fork', 'ephemeral_worker')),
      generation INTEGER NOT NULL CHECK (generation >= 1),
      project_id TEXT CHECK (project_id IS NULL OR length(project_id) > 0),
      cwd TEXT NOT NULL,
      thread_id TEXT NOT NULL UNIQUE,
      provider_thread_id TEXT,
      provider_session_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('valid', 'invalidated')),
      invalidation_reason TEXT,
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      conversation_kind TEXT GENERATED ALWAYS AS (
        CASE kind WHEN 'bot_main' THEN 'main' WHEN 'bot_fork' THEN 'fork' WHEN 'room_member' THEN 'room' END
      ) VIRTUAL,
      conversation_bot_id TEXT GENERATED ALWAYS AS (
        CASE WHEN kind IN ('bot_main', 'bot_fork') THEN bot_id END
      ) VIRTUAL,
      scope_project_key TEXT GENERATED ALWAYS AS (
        CASE WHEN kind = 'room_member' THEN COALESCE(project_id, '') ELSE '' END
      ) VIRTUAL,
      CHECK (kind = 'ephemeral_worker' OR conversation_id IS NOT NULL),
      CHECK ((invalidation_reason IS NOT NULL) = (status = 'invalidated')),
      FOREIGN KEY (conversation_id, conversation_kind) REFERENCES exodus_conversations(conversation_id, kind),
      FOREIGN KEY (conversation_id, conversation_bot_id) REFERENCES exodus_conversations(conversation_id, bot_id),
      UNIQUE (binding_id, conversation_id, bot_id, kind, scope_project_key)
    ) STRICT
  `;

  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS exodus_execution_bindings_generation_idx
    ON exodus_execution_bindings (conversation_id, bot_id, kind, generation)
    WHERE kind <> 'ephemeral_worker'
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_execution_bindings_bot_project_idx
    ON exodus_execution_bindings (bot_id, project_id, status)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_execution_bindings_conversation_idx
    ON exodus_execution_bindings(conversation_id)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_current_bindings (
      binding_id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      binding_kind TEXT NOT NULL CHECK (binding_kind IN ('bot_main', 'room_member', 'bot_fork')),
      scope_project_id TEXT CHECK (
        scope_project_id IS NULL OR (binding_kind = 'room_member' AND length(scope_project_id) > 0)
      ),
      scope_project_key TEXT GENERATED ALWAYS AS (COALESCE(scope_project_id, '')) VIRTUAL,
      version INTEGER NOT NULL CHECK (version >= 1),
      updated_at TEXT NOT NULL,
      FOREIGN KEY (binding_id, conversation_id, bot_id, binding_kind, scope_project_key)
        REFERENCES exodus_execution_bindings(binding_id, conversation_id, bot_id, kind, scope_project_key)
    ) STRICT
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS exodus_current_bindings_conversation_idx
    ON exodus_current_bindings (conversation_id) WHERE binding_kind <> 'room_member'
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS exodus_current_bindings_room_member_idx
    ON exodus_current_bindings (conversation_id, bot_id, scope_project_key) WHERE binding_kind = 'room_member'
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_binding_source_dependencies (
      binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      project_id TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (project_id, binding_id)
    ) STRICT, WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_execution_snapshots (
      snapshot_id TEXT NOT NULL PRIMARY KEY,
      snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
      binding_id TEXT GENERATED ALWAYS AS (json_extract(snapshot_json, '$.bindingId'))
        VIRTUAL NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      binding_generation INTEGER GENERATED ALWAYS AS (json_extract(snapshot_json, '$.bindingGeneration'))
        VIRTUAL NOT NULL CHECK (binding_generation >= 1),
      thread_id TEXT GENERATED ALWAYS AS (json_extract(snapshot_json, '$.t3ThreadId')) VIRTUAL NOT NULL,
      run_id TEXT UNIQUE,
      CHECK (snapshot_id IS json_extract(snapshot_json, '$.snapshotId'))
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_execution_snapshots_binding_idx
    ON exodus_execution_snapshots (binding_id, binding_generation, snapshot_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_execution_snapshots_thread_idx
    ON exodus_execution_snapshots (thread_id, snapshot_id)
  `;
  // A run can report adoption again after a resume. Keep the earlier observations.
  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_execution_adoptions (
      observation_id INTEGER PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES exodus_execution_snapshots(run_id),
      adoption_json TEXT NOT NULL CHECK (json_valid(adoption_json)),
      CHECK (run_id IS json_extract(adoption_json, '$.runId'))
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_execution_adoptions_run_idx
    ON exodus_execution_adoptions (run_id, observation_id)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_context_evidence (
      run_id TEXT NOT NULL,
      snapshot_id TEXT NOT NULL,
      assembly_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('prepared', 'rejected', 'submitted', 'unknown')),
      rejection TEXT,
      evidence_json TEXT NOT NULL CHECK (json_valid(evidence_json)),
      PRIMARY KEY (run_id, snapshot_id, assembly_id)
    ) STRICT
  `;

  yield* createConversationExpansionSchema;
});

/** Tables absorbed into 003 after the EngineBaseline snapshot; skipped when those tables already exist. */
export const createConversationExpansionSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_chapter_anchors (
      anchor_id TEXT PRIMARY KEY CHECK (length(trim(anchor_id)) > 0),
      conversation_id TEXT NOT NULL REFERENCES exodus_conversations(conversation_id),
      binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      thread_id TEXT NOT NULL CHECK (length(trim(thread_id)) > 0),
      turn_item_id TEXT CHECK (turn_item_id IS NULL OR length(trim(turn_item_id)) > 0),
      kind TEXT NOT NULL CHECK (
        kind IN ('user_mark', 'project_switch', 'date_boundary', 'compaction_hint')
      ),
      title TEXT NOT NULL CHECK (length(trim(title)) > 0),
      project_id TEXT CHECK (project_id IS NULL OR length(project_id) > 0),
      display_order INTEGER NOT NULL CHECK (display_order >= 0),
      anchored_at TEXT NOT NULL CHECK (length(trim(anchored_at)) > 0),
      metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (
        json_valid(metadata_json) AND json_type(metadata_json) = 'object'
      ),
      deleted_at TEXT CHECK (deleted_at IS NULL OR length(trim(deleted_at)) > 0),
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_chapter_anchors_conversation_order_idx
    ON exodus_chapter_anchors (conversation_id, display_order, anchor_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_chapter_anchors_binding_kind_idx
    ON exodus_chapter_anchors (conversation_id, binding_id, kind)
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_chapter_anchors_preserve_invariants
    BEFORE UPDATE ON exodus_chapter_anchors
    WHEN NEW.anchor_id <> OLD.anchor_id
      OR NEW.conversation_id <> OLD.conversation_id
      OR NEW.binding_id <> OLD.binding_id
      OR NEW.thread_id <> OLD.thread_id
      OR NEW.turn_item_id IS NOT OLD.turn_item_id
      OR NEW.kind <> OLD.kind
      OR NEW.created_at <> OLD.created_at
      OR NEW.version < OLD.version
      OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
    BEGIN
      SELECT RAISE(ABORT, 'Chapter anchor identity, kind, and tombstone are immutable');
    END
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_compaction_records (
      compaction_id TEXT PRIMARY KEY CHECK (length(trim(compaction_id)) > 0),
      conversation_id TEXT NOT NULL REFERENCES exodus_conversations(conversation_id),
      binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      thread_id TEXT NOT NULL CHECK (length(trim(thread_id)) > 0),
      settled_run_id TEXT CHECK (settled_run_id IS NULL OR length(trim(settled_run_id)) > 0),
      provider_thread_id TEXT NOT NULL CHECK (length(trim(provider_thread_id)) > 0),
      session_file TEXT CHECK (session_file IS NULL OR length(trim(session_file)) > 0),
      pi_entry_id TEXT NOT NULL CHECK (length(trim(pi_entry_id)) > 0),
      first_kept_entry_id TEXT CHECK (
        first_kept_entry_id IS NULL OR length(trim(first_kept_entry_id)) > 0
      ),
      summary_text TEXT NOT NULL,
      covered_run_ordinal_from INTEGER NOT NULL CHECK (covered_run_ordinal_from >= 0),
      covered_run_ordinal_to INTEGER NOT NULL CHECK (
        covered_run_ordinal_to >= covered_run_ordinal_from
      ),
      constituent_sources_json TEXT NOT NULL CHECK (
        json_valid(constituent_sources_json) AND json_type(constituent_sources_json) = 'array'
      ),
      before_token_count INTEGER CHECK (
        before_token_count IS NULL OR before_token_count >= 0
      ),
      after_token_count INTEGER CHECK (
        after_token_count IS NULL OR after_token_count >= 0
      ),
      created_at TEXT NOT NULL
    ) STRICT
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS exodus_compaction_records_binding_entry_idx
    ON exodus_compaction_records (binding_id, pi_entry_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_compaction_records_conversation_idx
    ON exodus_compaction_records (conversation_id, binding_id, created_at DESC)
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_compaction_records_immutable
    BEFORE UPDATE ON exodus_compaction_records
    WHEN NEW.compaction_id <> OLD.compaction_id
      OR NEW.conversation_id <> OLD.conversation_id
      OR NEW.binding_id <> OLD.binding_id
      OR NEW.thread_id <> OLD.thread_id
      OR NEW.pi_entry_id <> OLD.pi_entry_id
      OR NEW.created_at <> OLD.created_at
    BEGIN
      SELECT RAISE(ABORT, 'Compaction record identity and locator are immutable');
    END
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_handoff_evidence (
      handoff_id TEXT PRIMARY KEY CHECK (length(trim(handoff_id)) > 0),
      conversation_id TEXT NOT NULL REFERENCES exodus_conversations(conversation_id),
      source_binding_id TEXT REFERENCES exodus_execution_bindings(binding_id),
      target_binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      target_run_id TEXT CHECK (target_run_id IS NULL OR length(trim(target_run_id)) > 0),
      reason TEXT NOT NULL CHECK (
        reason IN (
          'project_switch_resume',
          'restart_with_summary',
          'invalidation_replacement',
          'fork_summary_continuation'
        )
      ),
      compaction_id TEXT REFERENCES exodus_compaction_records(compaction_id),
      included_sources_json TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(included_sources_json) AND json_type(included_sources_json) = 'array'
      ),
      excluded_sources_json TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(excluded_sources_json) AND json_type(excluded_sources_json) = 'array'
      ),
      dropped_mixed_summary INTEGER NOT NULL DEFAULT 0 CHECK (dropped_mixed_summary IN (0, 1)),
      summary_dropped_reason TEXT CHECK (
        summary_dropped_reason IS NULL OR length(trim(summary_dropped_reason)) > 0
      ),
      created_at TEXT NOT NULL,
      delivered_at TEXT CHECK (delivered_at IS NULL OR length(trim(delivered_at)) > 0)
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_handoff_evidence_target_binding_idx
    ON exodus_handoff_evidence (target_binding_id, created_at DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_handoff_evidence_target_run_idx
    ON exodus_handoff_evidence (target_run_id)
  `;
});
