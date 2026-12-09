// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const engineTable2Ddl = [
  `CREATE TABLE orchestration_v2_projection_provider_session_bindings (
      provider_session_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      PRIMARY KEY (provider_session_id, thread_id)
    )`,
  `CREATE TABLE "orchestration_v2_effect_outbox" (
      effect_id TEXT PRIMARY KEY,
      command_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      effect_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (
        status IN ('pending', 'running', 'succeeded', 'failed', 'cancelled')
      ),
      outcome_code TEXT CHECK (
        outcome_code IS NULL OR outcome_code IN (
          'succeeded', 'denied', 'failed', 'cancelled', 'unreadable', 'unknown_native_effect'
        )
      ),
      attempt_count INTEGER NOT NULL DEFAULT 0,
      available_at TEXT NOT NULL,
      lease_owner TEXT,
      lease_expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      last_error TEXT,
      CHECK ((
        (status IN ('pending', 'running') AND outcome_code IS NULL)
        OR (status = 'succeeded' AND outcome_code = 'succeeded')
        OR (status = 'failed' AND outcome_code IN ('failed', 'denied', 'unreadable'))
        OR (status = 'cancelled' AND outcome_code IN ('cancelled', 'denied', 'unknown_native_effect'))
      ) IS TRUE)
    )`,
  `CREATE VIRTUAL TABLE orchestration_v2_message_search USING fts5(
      text,
      content = '',
      contentless_delete = 1,
      tokenize = 'trigram remove_diacritics 1'
    )`,
  `CREATE TABLE orchestration_v2_projection_turn_item_counts (
      thread_id TEXT NOT NULL,
      run_key TEXT NOT NULL,
      item_count INTEGER NOT NULL,
      PRIMARY KEY (thread_id, run_key)
    ) WITHOUT ROWID
  `,
  `CREATE TABLE orchestration_v2_projection_thread_item_counts (
      thread_id TEXT PRIMARY KEY,
      item_count INTEGER NOT NULL
    ) WITHOUT ROWID
  `,
  `CREATE TABLE projection_projects (
      project_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      workspace_root TEXT NOT NULL,
      scripts_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      default_model_selection_json TEXT,
      default_thread_env_mode TEXT,
      favicon_path TEXT,
      auto_pull INTEGER NOT NULL DEFAULT 0,
      project_icon_json TEXT,
      pinned_at TEXT,
      archived_at TEXT,
      has_custom_title INTEGER NOT NULL DEFAULT 0,
      tracked_folders_json TEXT NOT NULL DEFAULT '[]'
    )`,
];
