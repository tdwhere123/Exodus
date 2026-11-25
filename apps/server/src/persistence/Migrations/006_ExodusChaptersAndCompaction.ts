import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE exodus_chapter_anchors (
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
    CREATE INDEX exodus_chapter_anchors_conversation_order_idx
    ON exodus_chapter_anchors (conversation_id, display_order, anchor_id)
  `;
  yield* sql`
    CREATE INDEX exodus_chapter_anchors_binding_kind_idx
    ON exodus_chapter_anchors (conversation_id, binding_id, kind)
  `;
  yield* sql`
    CREATE TRIGGER exodus_chapter_anchors_preserve_invariants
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
    CREATE TABLE exodus_compaction_records (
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
    CREATE UNIQUE INDEX exodus_compaction_records_binding_entry_idx
    ON exodus_compaction_records (binding_id, pi_entry_id)
  `;
  yield* sql`
    CREATE INDEX exodus_compaction_records_conversation_idx
    ON exodus_compaction_records (conversation_id, binding_id, created_at DESC)
  `;
  yield* sql`
    CREATE TRIGGER exodus_compaction_records_immutable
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
    CREATE TABLE exodus_handoff_evidence (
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
    CREATE INDEX exodus_handoff_evidence_target_binding_idx
    ON exodus_handoff_evidence (target_binding_id, created_at DESC)
  `;
  yield* sql`
    CREATE INDEX exodus_handoff_evidence_target_run_idx
    ON exodus_handoff_evidence (target_run_id)
  `;
});
