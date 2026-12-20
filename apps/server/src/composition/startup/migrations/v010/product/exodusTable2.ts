// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const exodusTable2Ddl = [
  `CREATE TABLE exodus_event_progress (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      schema_version INTEGER NOT NULL CHECK (schema_version > 0),
      projected_through INTEGER NOT NULL CHECK (projected_through >= 0),
      prune_mark INTEGER CHECK (prune_mark >= 0),
      marked_at TEXT,
      pruned_through INTEGER CHECK (pruned_through >= 0),
      CHECK ((prune_mark IS NULL) = (marked_at IS NULL))
    ) STRICT`,
  `CREATE TABLE exodus_domain_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      aggregate_kind TEXT NOT NULL,
      stream_id TEXT NOT NULL,
      stream_version INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      command_id TEXT,
      causation_event_id TEXT,
      correlation_id TEXT,
      actor_kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      metadata_json TEXT NOT NULL,
      application_event_version INTEGER NOT NULL DEFAULT 1
    ) STRICT`,
  `CREATE TABLE exodus_timeline_positions (
      thread_id TEXT NOT NULL,
      turn_item_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      PRIMARY KEY (thread_id, turn_item_id),
      UNIQUE (thread_id, ordinal)
    ) STRICT`,
  `CREATE TABLE exodus_runs (
      run_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      provider TEXT NOT NULL,
      provider_thread_id TEXT,
      status TEXT NOT NULL,
      requested_at TEXT NOT NULL,
      completed_at TEXT,
      payload_json TEXT NOT NULL,
      provider_instance_id TEXT
    )`,
  `CREATE TABLE exodus_run_attempts (
      attempt_id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT NOT NULL,
      payload_json TEXT NOT NULL CHECK (json_extract(payload_json, '$.id') IS attempt_id),
      run_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.runId')) STORED NOT NULL,
      attempt_ordinal INTEGER GENERATED ALWAYS AS (json_extract(payload_json, '$.attemptOrdinal')) STORED NOT NULL,
      root_node_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.rootNodeId')) STORED NOT NULL,
      provider_thread_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.providerThreadId')) STORED NOT NULL,
      provider_turn_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.providerTurnId')) STORED,
      status TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.status')) STORED NOT NULL
    )`,
  `CREATE TABLE exodus_runtime_threads (
      provider_thread_id TEXT PRIMARY KEY NOT NULL,
      payload_json TEXT NOT NULL CHECK (json_extract(payload_json, '$.id') IS provider_thread_id),
      thread_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.appThreadId')) STORED,
      owner_node_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.ownerNodeId')) STORED,
      driver TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.driver')) STORED NOT NULL,
      provider_instance_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.providerInstanceId')) STORED NOT NULL,
      provider_session_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.providerSessionId')) STORED,
      status TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.status')) STORED NOT NULL,
      first_run_ordinal INTEGER GENERATED ALWAYS AS (json_extract(payload_json, '$.firstRunOrdinal')) STORED,
      last_run_ordinal INTEGER GENERATED ALWAYS AS (json_extract(payload_json, '$.lastRunOrdinal')) STORED,
      updated_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.updatedAt')) STORED NOT NULL
    )`,
  `CREATE TABLE exodus_runtime_turns (
      provider_turn_id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT NOT NULL,
      payload_json TEXT NOT NULL CHECK (json_extract(payload_json, '$.id') IS provider_turn_id),
      provider_thread_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.providerThreadId')) STORED NOT NULL,
      node_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.nodeId')) STORED NOT NULL,
      run_attempt_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.runAttemptId')) STORED,
      ordinal INTEGER GENERATED ALWAYS AS (json_extract(payload_json, '$.ordinal')) STORED NOT NULL,
      status TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.status')) STORED NOT NULL,
      started_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.startedAt')) STORED,
      completed_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.completedAt')) STORED
    )`,
  // The last event thread identifies detached sessions during recovery. Active
  // membership is many-to-many and only changes on explicit attach or detach.
  `CREATE TABLE exodus_runtime_sessions (
      provider_session_id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT NOT NULL,
      payload_json TEXT NOT NULL CHECK (json_extract(payload_json, '$.id') IS provider_session_id),
      provider_instance_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.providerInstanceId')) STORED NOT NULL,
      status TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.status')) STORED NOT NULL,
      updated_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.updatedAt')) STORED NOT NULL
    )`,
  `CREATE TABLE exodus_runtime_session_bindings (
      provider_session_id TEXT NOT NULL REFERENCES exodus_runtime_sessions(provider_session_id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL,
      PRIMARY KEY (provider_session_id, thread_id)
    ) WITHOUT ROWID`,
  `CREATE TABLE exodus_runtime_interactions (
      runtime_request_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      run_id TEXT,
      provider_turn_id TEXT,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      payload_json TEXT NOT NULL
    )`,
  `CREATE TABLE exodus_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      node_id TEXT,
      role TEXT NOT NULL,
      streaming INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      search_text TEXT
    )`,
  `CREATE VIRTUAL TABLE exodus_message_search USING fts5(
      text,
      content = '',
      contentless_delete = 1,
      tokenize = 'trigram remove_diacritics 1'
    )`,
  `CREATE TABLE exodus_compaction_records (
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
  `,
  `CREATE TABLE exodus_handoff_evidence (
      handoff_id TEXT UNIQUE CHECK (length(trim(handoff_id)) > 0),
      conversation_id TEXT REFERENCES exodus_conversations(conversation_id),
      source_binding_id TEXT REFERENCES exodus_execution_bindings(binding_id),
      target_binding_id TEXT REFERENCES exodus_execution_bindings(binding_id),
      target_run_id TEXT CHECK (target_run_id IS NULL OR length(trim(target_run_id)) > 0),
      reason TEXT CHECK (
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
      created_at TEXT,
      delivered_at TEXT CHECK (delivered_at IS NULL OR length(trim(delivered_at)) > 0),
      context_handoff_id TEXT UNIQUE,
      context_transfer_id TEXT UNIQUE,
      thread_id TEXT,
      source_thread_id TEXT,
      target_thread_id TEXT,
      type TEXT,
      status TEXT,
      updated_at TEXT,
      payload_json TEXT,
      CHECK (
        (handoff_id IS NOT NULL AND conversation_id IS NOT NULL AND target_binding_id IS NOT NULL
          AND reason IS NOT NULL AND created_at IS NOT NULL AND context_handoff_id IS NULL
          AND context_transfer_id IS NULL AND thread_id IS NULL AND source_thread_id IS NULL
          AND target_thread_id IS NULL AND type IS NULL AND status IS NULL
          AND updated_at IS NULL AND payload_json IS NULL)
        OR
        (handoff_id IS NULL AND conversation_id IS NULL AND source_binding_id IS NULL
          AND target_binding_id IS NULL AND reason IS NULL AND created_at IS NULL
          AND compaction_id IS NULL AND delivered_at IS NULL AND included_sources_json = '[]'
          AND excluded_sources_json = '[]' AND dropped_mixed_summary = 0 AND summary_dropped_reason IS NULL
          AND status IS NOT NULL AND updated_at IS NOT NULL AND payload_json IS NOT NULL
          AND (
            (context_handoff_id IS NOT NULL AND context_transfer_id IS NULL
              AND thread_id IS NOT NULL AND target_run_id IS NOT NULL
              AND source_thread_id IS NULL AND target_thread_id IS NULL AND type IS NULL)
            OR
            (context_transfer_id IS NOT NULL AND context_handoff_id IS NULL AND thread_id IS NULL
              AND source_thread_id IS NOT NULL AND target_thread_id IS NOT NULL AND type IS NOT NULL)
          ))
      )
    ) STRICT
  `,
  `CREATE TABLE "exodus_effect_outbox" (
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
  `CREATE TABLE exodus_command_receipts (
      request_id TEXT UNIQUE,
      receipt_id TEXT UNIQUE,
      command TEXT,
      request_digest TEXT,
      payload_hash TEXT,
      outcome_json TEXT CHECK (
        outcome_json IS NULL OR CASE WHEN json_valid(outcome_json) THEN
          COALESCE(
            (outcome_json ->> '$.kind' = 'success' AND json_type(outcome_json, '$.value') IS NOT NULL)
            OR (outcome_json ->> '$.kind' = 'error' AND json_type(outcome_json, '$.error') = 'object'),
            0
          )
        ELSE 0 END
      ),
      attempt_id TEXT,
      native_commands_json TEXT NOT NULL DEFAULT '[]' CHECK (
        CASE WHEN json_valid(native_commands_json)
          THEN json_type(native_commands_json) = 'array' ELSE 0 END
      ),
      created_at TEXT,
      command_id TEXT UNIQUE,
      aggregate_kind TEXT,
      aggregate_id TEXT,
      accepted_at TEXT,
      result_sequence INTEGER,
      status TEXT,
      error TEXT,
      command_type TEXT,
      result_proof_json TEXT CHECK (
        result_proof_json IS NULL OR (
          json_valid(result_proof_json)
          AND json_type(result_proof_json) = 'object'
          AND json_type(result_proof_json, '$.schemaVersion') = 'integer'
          AND result_proof_json ->> '$.schemaVersion' = 1
          AND json_type(result_proof_json, '$.commandType') = 'text'
          AND json_type(result_proof_json, '$.target') = 'object'
          AND json_type(result_proof_json, '$.outcome') = 'object'
          AND json_type(result_proof_json, '$.affectedRunIds') = 'array'
        ) IS TRUE
      ),
      -- Product requests and native commands have independent idempotency key spaces.
      -- Each row owns one complete receipt; a request may reference several native receipts.
      CHECK ((
        request_id IS NOT NULL AND receipt_id IS NOT NULL AND command IS NOT NULL
        AND request_digest IS NOT NULL AND payload_hash IS NOT NULL
        AND outcome_json IS NOT NULL AND created_at IS NOT NULL
        AND command_id IS NULL AND aggregate_kind IS NULL AND aggregate_id IS NULL
        AND accepted_at IS NULL AND result_sequence IS NULL AND status IS NULL
        AND error IS NULL AND command_type IS NULL AND result_proof_json IS NULL
      ) OR (
        command_id IS NOT NULL AND aggregate_kind IS NOT NULL AND aggregate_id IS NOT NULL
        AND accepted_at IS NOT NULL AND result_sequence IS NOT NULL
        AND status IS NOT NULL AND command_type IS NOT NULL
        AND request_id IS NULL AND receipt_id IS NULL AND command IS NULL
        AND request_digest IS NULL AND payload_hash IS NULL AND outcome_json IS NULL
        AND created_at IS NULL AND attempt_id IS NULL AND native_commands_json = '[]'
      ))
    ) STRICT
  `,
  `CREATE TABLE exodus_rooms (
      room_id TEXT PRIMARY KEY CHECK (length(trim(room_id)) > 0),
      conversation_id TEXT NOT NULL UNIQUE REFERENCES exodus_conversations(conversation_id),
      name TEXT NOT NULL CHECK (length(trim(name)) > 0),
      coordinator_bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      project_id TEXT CHECK (project_id IS NULL OR length(trim(project_id)) > 0),
      next_seq INTEGER NOT NULL DEFAULT 1 CHECK (next_seq >= 1),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      conversation_kind TEXT GENERATED ALWAYS AS ('room') VIRTUAL,
      FOREIGN KEY (conversation_id, conversation_kind)
        REFERENCES exodus_conversations(conversation_id, kind)
    ) STRICT
  `,
  `CREATE TABLE exodus_room_members (
      room_id TEXT NOT NULL REFERENCES exodus_rooms(room_id),
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      status TEXT NOT NULL CHECK (status IN ('active', 'removed')),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      joined_at TEXT NOT NULL,
      removed_at TEXT CHECK (removed_at IS NULL OR length(trim(removed_at)) > 0),
      updated_at TEXT NOT NULL,
      CHECK ((removed_at IS NOT NULL) = (status = 'removed')),
      PRIMARY KEY (room_id, bot_id)
    ) STRICT
  `,
  `CREATE TABLE exodus_room_messages (
      message_id TEXT PRIMARY KEY CHECK (length(trim(message_id)) > 0),
      room_id TEXT NOT NULL REFERENCES exodus_rooms(room_id),
      seq INTEGER NOT NULL CHECK (seq >= 1),
      author_kind TEXT NOT NULL CHECK (author_kind IN ('user', 'bot', 'system')),
      author_bot_id TEXT REFERENCES exodus_bots(bot_id),
      source_id TEXT NOT NULL UNIQUE REFERENCES exodus_source_refs(source_id),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      publication_status TEXT NOT NULL CHECK (
        publication_status IN ('publishing', 'committed', 'interrupted', 'deleted')
      ),
      reply_to_message_id TEXT REFERENCES exodus_room_messages(message_id),
      mentions_json TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(mentions_json) AND json_type(mentions_json) = 'array'
      ),
      body_text TEXT NOT NULL,
      native_thread_id TEXT CHECK (native_thread_id IS NULL OR length(trim(native_thread_id)) > 0),
      native_run_id TEXT CHECK (native_run_id IS NULL OR length(trim(native_run_id)) > 0),
      native_message_id TEXT CHECK (native_message_id IS NULL OR length(trim(native_message_id)) > 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK ((author_bot_id IS NOT NULL) = (author_kind = 'bot')),
      CHECK (native_run_id IS NULL OR native_thread_id IS NOT NULL),
      UNIQUE (room_id, seq),
      UNIQUE (room_id, message_id),
      FOREIGN KEY (room_id, reply_to_message_id)
        REFERENCES exodus_room_messages(room_id, message_id)
    ) STRICT
  `,
  `CREATE TABLE exodus_recipient_deliveries (
      delivery_id TEXT PRIMARY KEY CHECK (length(trim(delivery_id)) > 0),
      room_id TEXT NOT NULL REFERENCES exodus_rooms(room_id),
      message_id TEXT NOT NULL REFERENCES exodus_room_messages(message_id),
      message_revision INTEGER NOT NULL CHECK (message_revision >= 1),
      recipient_bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      binding_generation INTEGER NOT NULL CHECK (binding_generation >= 1),
      command_id TEXT NOT NULL UNIQUE CHECK (length(trim(command_id)) > 0),
      status TEXT NOT NULL CHECK (
        status IN ('accepted', 'dispatching', 'native_accepted', 'rejected', 'unknown', 'cancelled')
      ),
      frozen_input_json TEXT NOT NULL CHECK (
        json_valid(frozen_input_json) AND json_type(frozen_input_json) = 'object'
      ),
      native_thread_id TEXT CHECK (native_thread_id IS NULL OR length(trim(native_thread_id)) > 0),
      native_run_id TEXT CHECK (native_run_id IS NULL OR length(trim(native_run_id)) > 0),
      error_code TEXT CHECK (error_code IS NULL OR length(trim(error_code)) > 0),
      error_message TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (status <> 'native_accepted' OR native_thread_id IS NOT NULL),
      CHECK (native_run_id IS NULL OR native_thread_id IS NOT NULL),
      UNIQUE (message_id, recipient_bot_id),
      FOREIGN KEY (room_id, message_id)
        REFERENCES exodus_room_messages(room_id, message_id)
    ) STRICT
  `,
  `CREATE TABLE exodus_forks (
      fork_conversation_id TEXT PRIMARY KEY REFERENCES exodus_conversations(conversation_id),
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      origin_conversation_id TEXT NOT NULL REFERENCES exodus_conversations(conversation_id),
      origin_binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      origin_thread_id TEXT NOT NULL CHECK (length(trim(origin_thread_id)) > 0),
      origin_cut_run_id TEXT,
      origin_turn_item_id TEXT,
      origin_display_order INTEGER CHECK (origin_display_order IS NULL OR origin_display_order >= 0),
      mode TEXT NOT NULL CHECK (mode IN ('native_fork', 'summary_continuation')),
      project_id TEXT CHECK (project_id IS NULL OR length(trim(project_id)) > 0),
      binding_id TEXT NOT NULL UNIQUE REFERENCES exodus_execution_bindings(binding_id),
      model_override_provider_instance_id TEXT,
      model_override_model TEXT,
      model_override_effort TEXT,
      handoff_id TEXT REFERENCES exodus_handoff_evidence(handoff_id),
      title TEXT NOT NULL CHECK (length(trim(title)) > 0),
      status TEXT NOT NULL CHECK (status IN ('pending_native_fork', 'active', 'failed', 'archived')),
      failure_reason TEXT,
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (fork_conversation_id <> origin_conversation_id),
      CHECK (binding_id <> origin_binding_id),
      CHECK (
        (mode = 'native_fork' AND origin_cut_run_id IS NOT NULL AND length(trim(origin_cut_run_id)) > 0)
        OR (mode = 'summary_continuation' AND origin_cut_run_id IS NULL)
      ),
      CHECK (
        (
          model_override_provider_instance_id IS NULL
          AND model_override_model IS NULL
          AND model_override_effort IS NULL
        )
        OR (
          model_override_provider_instance_id IS NOT NULL
          AND length(trim(model_override_provider_instance_id)) > 0
          AND model_override_model IS NOT NULL
          AND length(trim(model_override_model)) > 0
          AND (
            model_override_effort IS NULL
            OR length(trim(model_override_effort)) > 0
          )
        )
      ),
      CHECK (
        (status = 'failed' AND failure_reason IS NOT NULL AND length(trim(failure_reason)) > 0)
        OR (status <> 'failed' AND failure_reason IS NULL)
      )
    ) STRICT
  `,
  `CREATE TABLE exodus_fork_bring_backs (
      bring_back_id TEXT PRIMARY KEY CHECK (length(trim(bring_back_id)) > 0),
      fork_conversation_id TEXT NOT NULL REFERENCES exodus_forks(fork_conversation_id),
      target_conversation_id TEXT NOT NULL REFERENCES exodus_conversations(conversation_id),
      target_binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      cited_source_id TEXT NOT NULL REFERENCES exodus_source_refs(source_id),
      cited_source_revision INTEGER NOT NULL CHECK (cited_source_revision >= 1),
      summary_text TEXT NOT NULL CHECK (length(trim(summary_text)) > 0),
      created_source_id TEXT NOT NULL UNIQUE REFERENCES exodus_source_refs(source_id),
      created_at TEXT NOT NULL,
      CHECK (fork_conversation_id <> target_conversation_id),
      CHECK (cited_source_id <> created_source_id)
    ) STRICT
  `,
  `CREATE TABLE exodus_observation_cursors (
      subscription_id TEXT PRIMARY KEY REFERENCES exodus_observation_subscriptions(subscription_id),
      cursor_value TEXT,
      coverage_mode TEXT NOT NULL CHECK (coverage_mode IN ('full_catchup', 'latest_snapshot', 'history_gap')),
      covered_from_at TEXT,
      covered_through_at TEXT,
      gap_reason TEXT,
      last_sync_at TEXT NOT NULL,
      version INTEGER NOT NULL CHECK (version >= 1), coverage_details_json TEXT
        CHECK (coverage_details_json IS NULL OR json_valid(coverage_details_json)),
      CHECK (
        (coverage_mode = 'history_gap' AND gap_reason IS NOT NULL
          AND length(trim(gap_reason, char(9, 10, 11, 12, 13, 32))) > 0)
        OR (coverage_mode <> 'history_gap' AND gap_reason IS NULL)
      )
    ) STRICT
  `,
  `CREATE TABLE exodus_observation_correlations (
      correlation_id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES exodus_observation_events(event_id),
      target_kind TEXT NOT NULL CHECK (target_kind IN ('conversation', 'room', 'work_item', 'project', 'pull_request', 'issue')),
      target_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (event_id, target_kind, target_id)
    ) STRICT
  `,
];
