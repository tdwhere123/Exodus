// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const workspaceTable1Ddl = [
  `CREATE TABLE exodus_checkpoint_scopes (
      scope_id TEXT PRIMARY KEY NOT NULL,
      payload_json TEXT NOT NULL CHECK (json_extract(payload_json, '$.id') IS scope_id),
      thread_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.threadId')) STORED NOT NULL,
      run_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.runId')) STORED,
      node_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.nodeId')) STORED NOT NULL,
      kind TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.kind')) STORED NOT NULL,
      ordinal_within_parent INTEGER GENERATED ALWAYS AS (json_extract(payload_json, '$.ordinalWithinParent')) STORED NOT NULL
    )`,
  `CREATE TABLE exodus_checkpoints (
      checkpoint_id TEXT PRIMARY KEY NOT NULL,
      payload_json TEXT NOT NULL CHECK (json_extract(payload_json, '$.id') IS checkpoint_id),
      thread_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.threadId')) STORED NOT NULL,
      scope_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.scopeId')) STORED NOT NULL,
      run_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.runId')) STORED,
      node_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.nodeId')) STORED NOT NULL,
      ordinal_within_scope INTEGER GENERATED ALWAYS AS (json_extract(payload_json, '$.ordinalWithinScope')) STORED NOT NULL,
      app_run_ordinal INTEGER GENERATED ALWAYS AS (json_extract(payload_json, '$.appRunOrdinal')) STORED,
      status TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.status')) STORED NOT NULL
    )`,
  `CREATE TABLE exodus_projects (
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
    ) STRICT`,
  `CREATE TABLE pull_request_files_viewed (
      provider TEXT NOT NULL,
      host TEXT NOT NULL,
      repository TEXT NOT NULL,
      number INTEGER NOT NULL,
      viewer TEXT NOT NULL,
      path TEXT NOT NULL,
      revision TEXT,
      viewed_at TEXT NOT NULL,
      PRIMARY KEY (provider, host, repository, number, viewer, path)
    ) WITHOUT ROWID
  `,
  `CREATE TABLE pull_request_review_guides (
      host TEXT NOT NULL,
      repository TEXT NOT NULL,
      number INTEGER NOT NULL,
      guide_json TEXT NOT NULL,
      PRIMARY KEY (host, repository, number)
    ) WITHOUT ROWID
  `,
  `CREATE TABLE issue_tracker_bindings (
      project_id TEXT PRIMARY KEY,
      tracker TEXT NOT NULL,
      scope TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      additional_scopes TEXT NOT NULL DEFAULT '[]',
      account_id TEXT
    ) WITHOUT ROWID
  `,
  `CREATE TABLE task_folders (
      root TEXT PRIMARY KEY,
      real_root TEXT NOT NULL,
      project_id TEXT NOT NULL,
      project_root TEXT NOT NULL,
      anchor TEXT NOT NULL,
      project_path TEXT NOT NULL,
      project_is_worktree INTEGER NOT NULL,
      repositories_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    )`,
  `CREATE TABLE issue_tracker_accounts (
      tracker TEXT NOT NULL,
      account_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (tracker, account_id)
    ) WITHOUT ROWID
  `,
  `CREATE TABLE auth_pairing_links (
      id TEXT PRIMARY KEY,
      credential TEXT NOT NULL UNIQUE,
      method TEXT NOT NULL,
      scopes TEXT NOT NULL,
      subject TEXT NOT NULL,
      label TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      revoked_at TEXT,
      proof_key_thumbprint TEXT,
      requires_connect_approval INTEGER NOT NULL DEFAULT 0,
      requested_client_json TEXT,
      connect_denied INTEGER NOT NULL DEFAULT 0
    )`,
  `CREATE TABLE auth_sessions (
      session_id TEXT PRIMARY KEY,
      subject TEXT NOT NULL,
      scopes TEXT NOT NULL,
      method TEXT NOT NULL,
      client_label TEXT,
      client_ip_address TEXT,
      client_user_agent TEXT,
      client_device_type TEXT NOT NULL DEFAULT 'unknown',
      client_os TEXT,
      client_browser TEXT,
      issued_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_connected_at TEXT,
      revoked_at TEXT,
      client_surface TEXT,
      client_app_version TEXT,
      proof_key_thumbprint TEXT
    , peer_link_attested INTEGER NOT NULL DEFAULT 0
      CHECK (
        peer_link_attested IN (0, 1)
        AND (peer_link_attested = 0 OR (subject = 'mcp-client' AND method = 'bearer-access-token'))
      ), desktop_bootstrap_attested INTEGER NOT NULL DEFAULT 0
    CHECK (
      desktop_bootstrap_attested IN (0, 1)
      AND (
        desktop_bootstrap_attested = 0
        OR (subject = 'desktop-bootstrap' AND method = 'bearer-access-token' AND proof_key_thumbprint IS NULL)
      )
    ))`,
  `CREATE TABLE peer_environment_links (
      environment_id TEXT PRIMARY KEY,
      secret_name TEXT NOT NULL,
      label TEXT NOT NULL,
      urls_json TEXT NOT NULL,
      access TEXT NOT NULL,
      linked_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_reached_at TEXT,
      last_error TEXT,
      fenced INTEGER NOT NULL DEFAULT 0
    )`,
  `CREATE TABLE auth_connect_devices (
      proof_key_thumbprint TEXT PRIMARY KEY,
      client_json TEXT,
      approved_at TEXT NOT NULL
    )`,
  `CREATE TABLE workflow_runs (
      run_id TEXT PRIMARY KEY,
      workflow TEXT NOT NULL,
      version INTEGER NOT NULL,
      engine_tag TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      detail TEXT,
      result_json TEXT,
      pauses INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      ended_at TEXT,
      -- What a run was started with, for the cleanup of a cancelled run whose body is gone.
      input_json TEXT,
      -- The run that invoked this one and the wait it sits in, so it hears how this one ended.
      parent_run_id TEXT,
      parent_wait TEXT,
      -- A run its agent gave up on waits for a person: resuming starts the agent's whole job again.
      held INTEGER NOT NULL DEFAULT 0,
      -- When an ended run's engine journal was deleted; the run's own rows stay.
      engine_pruned_at TEXT
    )`,
  `CREATE TABLE workflow_steps (
      run_id TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      detail TEXT,
      thread_id TEXT,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      -- The linked environment an agent step's thread is in; null for this one.
      environment_id TEXT,
      -- What a step produced, for a person reading the run. The engine keeps its own copy to replay.
      result_json TEXT,
      -- An agent that returns data also says something at the end; a person reads that first.
      said TEXT,
      -- The agent step's own turn, so cancelling its run stops that turn and not the whole thread.
      turn_id TEXT,
      PRIMARY KEY (run_id, name)
    )`,
  `CREATE TABLE workflow_waits (
      run_id TEXT NOT NULL,
      name TEXT NOT NULL,
      workflow TEXT NOT NULL,
      token TEXT NOT NULL,
      key TEXT,
      schema_json TEXT NOT NULL,
      request_json TEXT,
      deadline TEXT,
      opened_at TEXT NOT NULL,
      signalled_at TEXT,
      -- What the engine itself looks at to end this wait, such as a pull request's checks.
      watch_json TEXT,
      -- What a wait was woken with, kept until the run is past it, so a wake lost to a crash is redone.
      woke_json TEXT,
      PRIMARY KEY (run_id, name)
    )`,
  `CREATE TABLE workflow_mail (
      signal_id TEXT PRIMARY KEY,
      address TEXT NOT NULL,
      value_json TEXT NOT NULL,
      expires_at TEXT NOT NULL
    )`,
  `CREATE TABLE workflow_marks (
      run_id TEXT NOT NULL,
      name TEXT NOT NULL,
      count INTEGER NOT NULL,
      PRIMARY KEY (run_id, name)
    )`,
  `CREATE TABLE workflow_signals (
      signal_id TEXT PRIMARY KEY,
      kept_until TEXT NOT NULL
    )`,
  `CREATE TABLE workflow_triggers (
      trigger_id TEXT PRIMARY KEY,
      next_at TEXT NOT NULL
    )`,
  `CREATE TABLE workflow_hooks (
      hook_id TEXT PRIMARY KEY,
      token TEXT NOT NULL
    )`,
  `CREATE TABLE workflow_store (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
];
