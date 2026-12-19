// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const exodusTable6Ddl = [
  `CREATE TABLE exodus_work_items (
      work_item_id TEXT PRIMARY KEY CHECK (length(trim(work_item_id)) > 0),
      title TEXT CHECK (title IS NULL OR length(trim(title)) > 0),
      goal TEXT NOT NULL CHECK (length(trim(goal)) > 0),
      completion_condition TEXT NOT NULL CHECK (length(trim(completion_condition)) > 0),
      origin_conversation_id TEXT REFERENCES exodus_conversations(conversation_id),
      origin_binding_id TEXT REFERENCES exodus_execution_bindings(binding_id),
      origin_message_id TEXT CHECK (origin_message_id IS NULL OR length(trim(origin_message_id)) > 0),
      origin_initiator_kind TEXT NOT NULL CHECK (
        origin_initiator_kind IN ('bot', 'automation', 'workflow_step')
      ),
      origin_initiator_bot_id TEXT REFERENCES exodus_bots(bot_id),
      origin_delivery_id TEXT REFERENCES exodus_observation_deliveries(delivery_id),
      workflow_run_id TEXT CHECK (workflow_run_id IS NULL OR length(trim(workflow_run_id)) > 0),
      workflow_step_name TEXT CHECK (workflow_step_name IS NULL OR length(trim(workflow_step_name)) > 0),
      origin_audience_json TEXT NOT NULL CHECK (
        json_valid(origin_audience_json) AND json_type(origin_audience_json) = 'object'
      ),
      responsible_bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      project_id TEXT CHECK (project_id IS NULL OR length(trim(project_id)) > 0),
      target_environment_id TEXT NOT NULL DEFAULT 'local' CHECK (length(trim(target_environment_id)) > 0),
      remote_project_id TEXT CHECK (remote_project_id IS NULL OR length(trim(remote_project_id)) > 0),
      workspace_strategy TEXT NOT NULL DEFAULT 'project_root' CHECK (
        workspace_strategy IN ('project_root', 'worktree', 'isolated_scratch')
      ),
      status TEXT NOT NULL CHECK (
        status IN ('open', 'running', 'completed', 'cancelled', 'waiting', 'rejected')
      ),
      waiting_reason TEXT CHECK (
        waiting_reason IS NULL
        OR waiting_reason IN (
          'failed', 'user_decision', 'unknown_outcome', 'project_grant_approval', 'host_grant_approval'
        )
      ),
      rejection_reason TEXT CHECK (rejection_reason IS NULL OR length(trim(rejection_reason)) > 0),
      causal_root_id TEXT CHECK (causal_root_id IS NULL OR length(trim(causal_root_id)) > 0),
      causal_depth INTEGER NOT NULL DEFAULT 0 CHECK (causal_depth >= 0),
      current_attempt_id TEXT,
      result_source_id TEXT REFERENCES exodus_source_refs(source_id),
      result_source_revision INTEGER CHECK (
        result_source_revision IS NULL OR result_source_revision >= 1
      ),
      artifacts_json TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(artifacts_json) AND json_type(artifacts_json) = 'array'
      ),
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK ((workflow_run_id IS NOT NULL) = (workflow_step_name IS NOT NULL)),
      CHECK ((origin_initiator_bot_id IS NOT NULL) = (origin_initiator_kind = 'bot')),
      CHECK (
        (
          origin_initiator_kind = 'bot'
          AND origin_conversation_id IS NOT NULL
          AND origin_binding_id IS NOT NULL
          AND origin_delivery_id IS NULL
          AND workflow_run_id IS NULL
        )
        OR (
          origin_initiator_kind = 'automation'
          AND origin_conversation_id IS NULL
          AND origin_binding_id IS NULL
          AND origin_message_id IS NULL
          AND origin_delivery_id IS NOT NULL
          AND workflow_run_id IS NULL
        )
        OR (
          origin_initiator_kind = 'workflow_step'
          AND origin_conversation_id IS NULL
          AND origin_binding_id IS NULL
          AND origin_message_id IS NULL
          AND origin_delivery_id IS NULL
          AND workflow_run_id IS NOT NULL
        )
      ),
      CHECK ((waiting_reason IS NOT NULL) = (status = 'waiting')),
      CHECK (rejection_reason IS NULL OR status = 'rejected'),
      CHECK ((result_source_id IS NOT NULL) = (result_source_revision IS NOT NULL)),
      UNIQUE (work_item_id, origin_conversation_id, origin_binding_id),
      FOREIGN KEY (work_item_id, current_attempt_id)
        REFERENCES exodus_work_attempts(work_item_id, attempt_id) DEFERRABLE INITIALLY DEFERRED,
      FOREIGN KEY (workflow_run_id, workflow_step_name)
        REFERENCES workflow_steps(run_id, name)
    ) STRICT
  `,
  `CREATE TABLE exodus_host_grant_requests (
      request_id TEXT PRIMARY KEY CHECK (length(trim(request_id)) > 0),
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      environment_id TEXT NOT NULL CHECK (
        length(trim(environment_id)) > 0 AND environment_id <> 'local'
      ),
      project_id TEXT CHECK (project_id IS NULL OR length(trim(project_id)) > 0),
      work_item_id TEXT NOT NULL REFERENCES exodus_work_items(work_item_id),
      status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
      pending_payload_json TEXT NOT NULL CHECK (
        json_valid(pending_payload_json) AND json_type(pending_payload_json) = 'object'
      ),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT
  `,
  `CREATE TABLE exodus_fork_remote_focus (
      binding_id TEXT PRIMARY KEY REFERENCES exodus_execution_bindings(binding_id),
      default_target_environment_id TEXT NOT NULL CHECK (
        length(trim(default_target_environment_id)) > 0
        AND default_target_environment_id <> 'local'
      ),
      default_remote_project_id TEXT CHECK (
        default_remote_project_id IS NULL OR length(trim(default_remote_project_id)) > 0
      ),
      updated_at TEXT NOT NULL
    ) STRICT
  `,
  `CREATE TABLE exodus_remote_worker_leases (
      receipt_key TEXT PRIMARY KEY CHECK (length(trim(receipt_key)) > 0),
      workspace_strategy TEXT NOT NULL CHECK (
        workspace_strategy IN ('project_root', 'worktree', 'isolated_scratch')
      ),
      project_id TEXT,
      workspace_path TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      binding_id TEXT NOT NULL,
      run_id TEXT,
      phase TEXT NOT NULL CHECK (
        phase IN ('running', 'completed', 'failed', 'cancelled', 'unknown')
      ),
      completion_wake TEXT NOT NULL CHECK (completion_wake IN ('origin', 'never')),
      result_text TEXT,
      diff_ref TEXT,
      commit_ref TEXT,
      usage_json TEXT CHECK (usage_json IS NULL OR json_valid(usage_json)),
      returns_json TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(returns_json) AND json_type(returns_json) = 'array'
      ),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT
  `,
  `CREATE TABLE exodus_remote_worker_returns (
      return_id TEXT PRIMARY KEY CHECK (length(trim(return_id)) > 0),
      attempt_id TEXT NOT NULL REFERENCES exodus_work_attempts(attempt_id),
      kind TEXT NOT NULL CHECK (kind IN ('approval', 'question')),
      audience TEXT NOT NULL CHECK (audience IN ('user', 'bot')),
      prompt TEXT NOT NULL CHECK (length(trim(prompt)) > 0),
      created_at TEXT NOT NULL
    ) STRICT
  `,
  `CREATE TABLE exodus_remote_worker_notices (
      notice_id TEXT PRIMARY KEY NOT NULL,
      attempt_id TEXT NOT NULL REFERENCES exodus_work_attempts(attempt_id),
      kind TEXT NOT NULL CHECK (kind IN ('question', 'confirmed')),
      text TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('unknown', 'completed', 'failed', 'cancelled')),
      grants_json TEXT NOT NULL CHECK (json_valid(grants_json)),
      created_at TEXT NOT NULL,
      delivered_at TEXT
    ) STRICT
  `,
  `CREATE TABLE exodus_calendar_checkpoints (
      subscription_id TEXT PRIMARY KEY
        REFERENCES exodus_observation_cursors(subscription_id) ON DELETE CASCADE,
      cursor_version INTEGER NOT NULL CHECK (cursor_version >= 1),
      state_json TEXT NOT NULL CHECK (json_valid(state_json))
    ) STRICT
  `,
  `CREATE TABLE "exodus_external_accounts" (
      account_id TEXT PRIMARY KEY CHECK (length(trim(account_id)) > 0),
      connector_kind TEXT NOT NULL CHECK (length(trim(connector_kind)) > 0 AND length(connector_kind) <= 64),
      subject TEXT NOT NULL CHECK (length(trim(subject)) > 0),
      scopes_json TEXT NOT NULL CHECK (json_valid(scopes_json) AND json_type(scopes_json) = 'array'),
      credential_scope_key TEXT NOT NULL UNIQUE CHECK (length(credential_scope_key) = 64),
      status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'revoked')),
      secret_generation INTEGER NOT NULL CHECK (secret_generation >= 1),
      published_generation INTEGER CHECK (published_generation IS NULL OR published_generation >= 1),
      authorize_url TEXT,
      token_url TEXT,
      probe_url TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revoked_at TEXT, gmail_identity_hash TEXT
    CHECK (gmail_identity_hash IS NULL OR
      (connector_kind = 'google-gmail' AND length(gmail_identity_hash) = 96
        AND gmail_identity_hash NOT GLOB '*[^a-f0-9]*')),
      CHECK (status <> 'revoked' OR revoked_at IS NOT NULL),
      CHECK (connector_kind <> 'standard-imap' OR (authorize_url IS NULL AND token_url IS NULL AND probe_url IS NULL))
    ) STRICT
  `,
];
