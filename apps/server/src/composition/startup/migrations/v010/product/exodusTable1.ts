// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const exodusTable1Ddl = [
  `CREATE TABLE exodus_bots (
      bot_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      avatar TEXT,
      identity_color TEXT NOT NULL,
      lifecycle TEXT NOT NULL CHECK (lifecycle IN ('active', 'archived', 'deleting', 'deleted')),
      deletion_barrier_at TEXT,
      is_main INTEGER NOT NULL DEFAULT 0 CHECK (is_main IN (0, 1)),
      default_provider_instance_id TEXT,
      default_model TEXT,
      default_effort TEXT,
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, voice_profile_json TEXT,
      CHECK ((deletion_barrier_at IS NOT NULL) = (lifecycle IN ('deleting', 'deleted'))),
      CHECK (is_main = 0 OR lifecycle = 'active'),
      CHECK ((default_provider_instance_id IS NULL) = (default_model IS NULL)),
      CHECK (default_effort IS NULL OR default_model IS NOT NULL)
    ) STRICT
  `,
  `CREATE TABLE exodus_bot_project_grants (
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      project_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, access TEXT NOT NULL
    DEFAULT 'read' CHECK(access IN ('read', 'work')),
      PRIMARY KEY (bot_id, project_id)
    ) STRICT
  `,
  `CREATE TABLE exodus_persona_pointers (
      owner_kind TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      document_kind TEXT NOT NULL,
      current_revision INTEGER CHECK (current_revision IS NULL OR current_revision >= 1),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (owner_kind, owner_id, document_kind),
      FOREIGN KEY (owner_kind, owner_id, document_kind, current_revision)
        REFERENCES exodus_persona_versions (owner_kind, owner_id, document_kind, revision)
    ) STRICT
  `,
  `CREATE TABLE exodus_bot_skill_configs (
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      skill_id TEXT NOT NULL CHECK (length(trim(skill_id)) > 0),
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      version INTEGER NOT NULL CHECK (version >= 1),
      updated_at TEXT NOT NULL, delegated_workers INTEGER NOT NULL
    DEFAULT 0 CHECK(delegated_workers IN (0,1)), automation INTEGER NOT NULL
    DEFAULT 0 CHECK(automation IN (0,1)),
      PRIMARY KEY (bot_id, skill_id)
    ) STRICT
  `,
  `CREATE TABLE exodus_bot_batches (
      batch_request_id TEXT PRIMARY KEY CHECK (length(trim(batch_request_id)) > 0),
      initiator_kind TEXT NOT NULL CHECK (initiator_kind IN ('user', 'bot')),
      initiator_bot_id TEXT REFERENCES exodus_bots(bot_id),
      initiator_binding_id TEXT REFERENCES exodus_execution_bindings(binding_id),
      source_ref TEXT REFERENCES exodus_source_refs(source_id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (
        (initiator_kind = 'bot') = (
          initiator_bot_id IS NOT NULL
          AND initiator_binding_id IS NOT NULL
          AND source_ref IS NOT NULL
        )
      )
    ) STRICT
  `,
  `CREATE TABLE exodus_bot_batch_items (
      batch_request_id TEXT NOT NULL REFERENCES exodus_bot_batches(batch_request_id),
      item_key TEXT NOT NULL CHECK (length(trim(item_key)) > 0),
      item_index INTEGER NOT NULL CHECK (item_index >= 0),
      item_digest TEXT NOT NULL CHECK (length(trim(item_digest)) > 0),
      item_payload_json TEXT NOT NULL CHECK (json_valid(item_payload_json)),
      status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
      bot_id TEXT REFERENCES exodus_bots(bot_id),
      error_code TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (batch_request_id, item_key),
      CHECK ((status = 'succeeded') = (bot_id IS NOT NULL)),
      CHECK ((status = 'failed') = (error_code IS NOT NULL AND error_message IS NOT NULL))
    ) STRICT
  `,
  `CREATE TABLE exodus_bot_deletion_jobs (
      job_id TEXT PRIMARY KEY CHECK (length(trim(job_id)) > 0),
      bot_id TEXT NOT NULL UNIQUE REFERENCES exodus_bots(bot_id),
      barrier_at TEXT NOT NULL CHECK (length(trim(barrier_at)) > 0),
      status TEXT NOT NULL CHECK (
        status IN ('barrier_active', 'cleaning', 'completed', 'failed_retryable')
      ),
      last_error TEXT,
      started_at TEXT NOT NULL CHECK (length(trim(started_at)) > 0),
      updated_at TEXT NOT NULL CHECK (length(trim(updated_at)) > 0),
      completed_at TEXT CHECK (completed_at IS NULL OR length(trim(completed_at)) > 0),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
      CHECK ((completed_at IS NOT NULL) = (status = 'completed'))
    ) STRICT
  `,
  `CREATE TABLE exodus_bot_deletion_steps (
      job_id TEXT NOT NULL REFERENCES exodus_bot_deletion_jobs(job_id),
      step_kind TEXT NOT NULL CHECK (
        step_kind IN (
          'stop_active_runs',
          'cleanup_observation_rules',
          'cleanup_rich_content',
          'cleanup_persona',
          'cleanup_private_sessions',
          'cleanup_attachments_and_avatar',
          'cleanup_execution_snapshots',
          'finalize_tombstone'
        )
      ),
      status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      detail_json TEXT CHECK (detail_json IS NULL OR json_valid(detail_json)),
      last_error TEXT,
      updated_at TEXT NOT NULL CHECK (length(trim(updated_at)) > 0),
      completed_at TEXT CHECK (completed_at IS NULL OR length(trim(completed_at)) > 0),
      PRIMARY KEY (job_id, step_kind),
      CHECK ((completed_at IS NOT NULL) = (status = 'completed'))
    ) STRICT
  `,
  `CREATE TABLE exodus_conversations (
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
  `,
  `CREATE TABLE "exodus_execution_bindings" (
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
      ) VIRTUAL, environment_id TEXT NOT NULL DEFAULT 'local',
      CHECK (kind = 'ephemeral_worker' OR conversation_id IS NOT NULL),
      CHECK ((invalidation_reason IS NOT NULL) = (status = 'invalidated')),
      FOREIGN KEY (conversation_id, conversation_kind) REFERENCES exodus_conversations(conversation_id, kind),
      FOREIGN KEY (conversation_id, conversation_bot_id) REFERENCES exodus_conversations(conversation_id, bot_id),
      UNIQUE (binding_id, conversation_id, bot_id, kind, scope_project_key)
    ) STRICT
  `,
  `CREATE TABLE exodus_current_bindings (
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
  `,
  `CREATE TABLE exodus_binding_source_dependencies (
      binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      project_id TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (project_id, binding_id)
    ) STRICT, WITHOUT ROWID
  `,
  `CREATE TABLE exodus_execution_snapshots (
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
  `,
  `CREATE TABLE exodus_execution_adoptions (
      observation_id INTEGER PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES exodus_execution_snapshots(run_id),
      adoption_json TEXT NOT NULL CHECK (json_valid(adoption_json)),
      CHECK (run_id IS json_extract(adoption_json, '$.runId'))
    ) STRICT
  `,
  `CREATE TABLE exodus_context_evidence (
      run_id TEXT NOT NULL,
      snapshot_id TEXT NOT NULL,
      assembly_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('prepared', 'rejected', 'submitted', 'unknown')),
      rejection TEXT,
      evidence_json TEXT NOT NULL CHECK (json_valid(evidence_json)),
      PRIMARY KEY (run_id, snapshot_id, assembly_id)
    ) STRICT
  `,
  `CREATE TABLE exodus_chapter_anchors (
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
  `,
];
