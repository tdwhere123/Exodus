// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const exodusTable3Ddl = [
  `CREATE TABLE exodus_automation_grants (
      grant_id TEXT PRIMARY KEY CHECK (length(trim(grant_id)) > 0),
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      project_id TEXT CHECK (project_id IS NULL OR length(trim(project_id)) > 0),
      ceiling_json TEXT NOT NULL CHECK ((
        json_valid(ceiling_json)
        AND json_type(ceiling_json) = 'object'
        AND json_type(ceiling_json, '$.schemaVersion') = 'integer'
        AND ceiling_json ->> '$.schemaVersion' = 1
        AND json_type(ceiling_json, '$.sourceSelectors') = 'array'
        AND json_type(ceiling_json, '$.triggers') = 'array'
        AND json_type(ceiling_json, '$.allowedActions') = 'array'
        AND json_type(ceiling_json, '$.allowedToolIds') = 'array'
        AND json_type(ceiling_json, '$.runtimeCeiling') = 'object'
        AND json_type(ceiling_json, '$.allowedAudiences') = 'array'
        AND json_type(ceiling_json, '$.minIntervalMs') = 'integer'
        AND (ceiling_json ->> '$.minIntervalMs') >= 0
        AND json_type(ceiling_json, '$.quotaWindowMs') = 'integer'
        AND (ceiling_json ->> '$.quotaWindowMs') >= 1000
        AND json_type(ceiling_json, '$.maxRunsPerWindow') = 'integer'
        AND (ceiling_json ->> '$.maxRunsPerWindow') >= 1
        AND json_type(ceiling_json, '$.maxCostUnitsPerWindow') IN ('null', 'integer', 'real')
        AND json_type(ceiling_json, '$.maxConcurrency') = 'integer'
        AND (ceiling_json ->> '$.maxConcurrency') >= 1
        AND json_type(ceiling_json, '$.maxDepth') = 'integer'
        AND (ceiling_json ->> '$.maxDepth') >= 0
        AND json_type(ceiling_json, '$.maxFanOut') = 'integer'
        AND (ceiling_json ->> '$.maxFanOut') >= 1
        AND json_type(ceiling_json, '$.allowWebhook') IN ('true', 'false')
        AND json_type(ceiling_json, '$.allowOfflineCatchup') IN ('true', 'false')
      ) IS TRUE),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      revoked_at TEXT CHECK (revoked_at IS NULL OR length(trim(revoked_at)) > 0),
      command_request_id TEXT NOT NULL
        REFERENCES exodus_command_receipts(request_id) DEFERRABLE INITIALLY DEFERRED,
      created_at TEXT NOT NULL CHECK (length(trim(created_at)) > 0),
      updated_at TEXT NOT NULL CHECK (length(trim(updated_at)) > 0),
      UNIQUE (grant_id, bot_id)
    ) STRICT
  `,
  `CREATE TABLE "exodus_observation_rules" (
      rule_id TEXT PRIMARY KEY CHECK (length(trim(rule_id)) > 0),
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      executor_kind TEXT NOT NULL CHECK (executor_kind IN ('bot_worker', 'deterministic_workflow')),
      responsible_bot_id TEXT REFERENCES exodus_bots(bot_id),
      target_project_id TEXT CHECK (target_project_id IS NULL OR length(trim(target_project_id)) > 0),
      workflow_name TEXT,
      creator_kind TEXT NOT NULL CHECK (creator_kind IN ('user', 'bot')),
      grant_id TEXT,
      grant_revision INTEGER CHECK (grant_revision IS NULL OR grant_revision >= 1),
      action_json TEXT NOT NULL CHECK ((
        json_valid(action_json)
        AND json_type(action_json) = 'object'
        AND json_type(action_json, '$.schemaVersion') = 'integer'
        AND action_json ->> '$.schemaVersion' = 1
        AND json_type(action_json, '$.executorKind') = 'text'
        AND json_type(action_json, '$.toolIds') = 'array'
        AND json_type(action_json, '$.audience') = 'object'
        AND json_type(action_json, '$.subject') = 'text'
        AND length(trim(action_json ->> '$.subject', char(9, 10, 11, 12, 13, 32))) > 0
        AND json_type(action_json, '$.params') = 'object'
      ) IS TRUE),
      pending_proposal_json TEXT CHECK (
        pending_proposal_json IS NULL OR (
          json_valid(pending_proposal_json)
          AND json_type(pending_proposal_json) = 'object'
          AND json_type(pending_proposal_json, '$.schemaVersion') = 'integer'
          AND pending_proposal_json ->> '$.schemaVersion' = 1
          AND json_type(pending_proposal_json, '$.proposalDigest') = 'text'
          AND length(trim(pending_proposal_json ->> '$.proposalDigest')) > 0
          AND json_type(pending_proposal_json, '$.expectedRuleVersion') = 'integer'
          AND (pending_proposal_json ->> '$.expectedRuleVersion') >= 1
          AND json_type(pending_proposal_json, '$.expectedGrantRevision') IN ('null', 'integer')
          AND json_type(pending_proposal_json, '$.requestId') = 'text'
          AND length(trim(pending_proposal_json ->> '$.requestId')) > 0
          AND json_type(pending_proposal_json, '$.proposedAction') = 'object'
        ) IS TRUE
      ),
      resume_after_sequence INTEGER CHECK (resume_after_sequence IS NULL OR resume_after_sequence >= 0),
      coalesce_window_ms INTEGER NOT NULL DEFAULT 0 CHECK (coalesce_window_ms >= 0),
      offline_catchup_enabled INTEGER NOT NULL DEFAULT 0 CHECK (offline_catchup_enabled IN (0, 1)),
      max_wakes_per_window INTEGER NOT NULL DEFAULT 10 CHECK (max_wakes_per_window >= 1),
      quota_window_ms INTEGER NOT NULL DEFAULT 3600000 CHECK (quota_window_ms >= 1000),
      status TEXT NOT NULL CHECK (
        status IN ('active', 'paused', 'awaiting_approval', 'revoked', 'unbound')
      ),
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, report_target_conversation_id TEXT REFERENCES exodus_conversations(conversation_id),
      CHECK (action_json ->> '$.executorKind' = executor_kind),
      CHECK ((grant_id IS NULL) = (grant_revision IS NULL)),
      CHECK (grant_id IS NULL OR responsible_bot_id IS NOT NULL),
      CHECK (executor_kind <> 'bot_worker' OR responsible_bot_id IS NOT NULL),
      CHECK (
        (executor_kind = 'deterministic_workflow' AND workflow_name IS NOT NULL
          AND length(trim(workflow_name, char(9, 10, 11, 12, 13, 32))) > 0)
        OR (executor_kind <> 'deterministic_workflow' AND workflow_name IS NULL)
      ),
      CHECK (creator_kind <> 'bot' OR responsible_bot_id IS NOT NULL),
      CHECK (creator_kind <> 'bot' OR status IN ('awaiting_approval', 'revoked', 'unbound') OR grant_id IS NOT NULL),
      CHECK (status <> 'awaiting_approval' OR pending_proposal_json IS NOT NULL),
      UNIQUE (subscription_id, rule_id),
      FOREIGN KEY (grant_id, responsible_bot_id)
        REFERENCES exodus_automation_grants(grant_id, bot_id)
    ) STRICT
  `,
  `CREATE TABLE exodus_source_disclosure_grants (
      disclosure_id TEXT PRIMARY KEY CHECK (length(trim(disclosure_id)) > 0),
      target_bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      rule_id TEXT REFERENCES exodus_observation_rules(rule_id),
      source_id TEXT REFERENCES exodus_source_refs(source_id),
      source_revision INTEGER CHECK (source_revision IS NULL OR source_revision >= 1),
      subscription_id TEXT REFERENCES exodus_observation_subscriptions(subscription_id),
      expires_at TEXT CHECK (expires_at IS NULL OR length(trim(expires_at)) > 0),
      revoked_at TEXT CHECK (revoked_at IS NULL OR length(trim(revoked_at)) > 0),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      command_request_id TEXT NOT NULL
        REFERENCES exodus_command_receipts(request_id) DEFERRABLE INITIALLY DEFERRED,
      created_at TEXT NOT NULL CHECK (length(trim(created_at)) > 0),
      updated_at TEXT NOT NULL CHECK (length(trim(updated_at)) > 0),
      CHECK ((source_id IS NOT NULL) = (source_revision IS NOT NULL)),
      CHECK (
        (source_id IS NOT NULL AND subscription_id IS NULL)
        OR (source_id IS NULL AND subscription_id IS NOT NULL)
      )
    ) STRICT
  `,
  `CREATE TABLE exodus_observation_coverage_intervals (
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      cursor_version INTEGER NOT NULL CHECK (cursor_version >= 1),
      interval_ordinal INTEGER NOT NULL CHECK (interval_ordinal >= 0),
      coverage_mode TEXT NOT NULL CHECK (
        coverage_mode IN ('full_catchup', 'latest_snapshot', 'history_gap')
      ),
      covered_from_at TEXT CHECK (
        covered_from_at IS NULL OR covered_from_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
      ),
      covered_through_at TEXT CHECK (
        covered_through_at IS NULL OR covered_through_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
      ),
      gap_reason TEXT,
      created_at TEXT NOT NULL CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'), coverage_details_json TEXT
        CHECK (coverage_details_json IS NULL OR json_valid(coverage_details_json)),
      PRIMARY KEY (subscription_id, cursor_version, interval_ordinal),
      CHECK (
        (coverage_mode = 'history_gap' AND gap_reason IS NOT NULL
          AND length(trim(gap_reason, char(9, 10, 11, 12, 13, 32))) > 0)
        OR (coverage_mode <> 'history_gap' AND gap_reason IS NULL)
      ),
      CHECK (
        covered_from_at IS NULL OR covered_through_at IS NULL
        OR covered_from_at <= covered_through_at
      )
    ) STRICT
  `,
  `CREATE TABLE exodus_work_attempts (
      attempt_id TEXT PRIMARY KEY CHECK (length(trim(attempt_id)) > 0),
      work_item_id TEXT NOT NULL REFERENCES exodus_work_items(work_item_id),
      attempt_ordinal INTEGER NOT NULL CHECK (attempt_ordinal >= 1),
      binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      child_thread_id TEXT NOT NULL UNIQUE CHECK (length(trim(child_thread_id)) > 0),
      launch_mode TEXT NOT NULL CHECK (
        launch_mode IN ('parent_run_delegation', 'idle_standalone')
      ),
      parent_run_id TEXT CHECK (parent_run_id IS NULL OR length(trim(parent_run_id)) > 0),
      delegated_task_id TEXT CHECK (
        delegated_task_id IS NULL OR length(trim(delegated_task_id)) > 0
      ),
      run_id TEXT CHECK (run_id IS NULL OR length(trim(run_id)) > 0),
      execution_snapshot_id TEXT CHECK (
        execution_snapshot_id IS NULL OR length(trim(execution_snapshot_id)) > 0
      ),
      phase TEXT NOT NULL CHECK (
        phase IN ('accepted', 'dispatch_unknown', 'result_pending', 'result_committed')
      ),
      terminal_outcome TEXT CHECK (
        terminal_outcome IS NULL
        OR terminal_outcome IN ('completed', 'failed', 'cancelled', 'interrupted', 'unknown')
      ),
      result_source_id TEXT REFERENCES exodus_source_refs(source_id),
      result_source_revision INTEGER CHECK (
        result_source_revision IS NULL OR result_source_revision >= 1
      ),
      failure_reason TEXT CHECK (failure_reason IS NULL OR length(trim(failure_reason)) > 0),
      is_archived_late_result INTEGER NOT NULL DEFAULT 0 CHECK (is_archived_late_result IN (0, 1)),
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, target_environment_id TEXT NOT NULL DEFAULT 'local', remote_project_id TEXT, workspace_strategy TEXT NOT NULL DEFAULT 'project_root', dispatch_receipt_key TEXT, remote_run_json TEXT, completion_wake TEXT NOT NULL DEFAULT 'origin', remote_dispatch_prompt TEXT, remote_allowed_tool_ids_json TEXT CHECK (remote_allowed_tool_ids_json IS NULL OR (json_valid(remote_allowed_tool_ids_json) AND json_type(remote_allowed_tool_ids_json) = 'array')),
      UNIQUE (work_item_id, attempt_ordinal),
      UNIQUE (work_item_id, attempt_id),
      CHECK ((parent_run_id IS NOT NULL) = (launch_mode = 'parent_run_delegation')),
      CHECK (delegated_task_id IS NULL OR launch_mode = 'parent_run_delegation'),
      CHECK ((terminal_outcome IS NOT NULL) = (phase = 'result_committed')),
      CHECK ((result_source_id IS NOT NULL) = (result_source_revision IS NOT NULL)),
      CHECK (result_source_id IS NULL OR phase = 'result_committed'),
      CHECK (
        failure_reason IS NULL
        OR (terminal_outcome IS NOT NULL AND terminal_outcome <> 'completed')
      ),
      CHECK (is_archived_late_result = 0 OR phase = 'result_committed')
    ) STRICT
  `,
  `CREATE TABLE "exodus_work_deliveries" (
      delivery_id TEXT PRIMARY KEY CHECK (length(trim(delivery_id)) > 0),
      work_item_id TEXT NOT NULL REFERENCES exodus_work_items(work_item_id),
      attempt_id TEXT NOT NULL REFERENCES exodus_work_attempts(attempt_id),
      target_conversation_id TEXT REFERENCES exodus_conversations(conversation_id),
      target_binding_id TEXT REFERENCES exodus_execution_bindings(binding_id),
      kind TEXT NOT NULL CHECK (
        kind IN ('result_published', 'archived_late_result', 'waiting_notice', 'cancelled_notice')
      ),
      result_source_id TEXT REFERENCES exodus_source_refs(source_id),
      result_source_revision INTEGER CHECK (
        result_source_revision IS NULL OR result_source_revision >= 1
      ),
      published_at TEXT NOT NULL,
      ui_delivered_at TEXT,
      user_viewed_at TEXT,
      observed_by_run_id TEXT CHECK (
        observed_by_run_id IS NULL OR length(trim(observed_by_run_id)) > 0
      ),
      observed_at TEXT,
      version INTEGER NOT NULL CHECK (version >= 1),
      CHECK ((target_conversation_id IS NOT NULL) = (target_binding_id IS NOT NULL)),
      CHECK ((result_source_id IS NOT NULL) = (result_source_revision IS NOT NULL)),
      CHECK ((observed_by_run_id IS NOT NULL) = (observed_at IS NOT NULL)),
      UNIQUE (attempt_id, kind),
      FOREIGN KEY (work_item_id, attempt_id)
        REFERENCES exodus_work_attempts(work_item_id, attempt_id),
      FOREIGN KEY (work_item_id, target_conversation_id, target_binding_id)
        REFERENCES exodus_work_items(work_item_id, origin_conversation_id, origin_binding_id)
    ) STRICT
  `,
  `CREATE TABLE exodus_ui_views (
      view_id TEXT PRIMARY KEY CHECK (length(trim(view_id)) > 0),
      author_kind TEXT NOT NULL CHECK (author_kind IN ('bot', 'system')),
      author_bot_id TEXT REFERENCES exodus_bots(bot_id),
      origin_binding_id TEXT REFERENCES exodus_execution_bindings(binding_id),
      conversation_id TEXT NOT NULL REFERENCES exodus_conversations(conversation_id),
      room_id TEXT REFERENCES exodus_rooms(room_id),
      work_item_id TEXT REFERENCES exodus_work_items(work_item_id),
      project_id TEXT CHECK (project_id IS NULL OR length(trim(project_id)) > 0),
      source_version INTEGER NOT NULL CHECK (source_version >= 1),
      title TEXT,
      state_json TEXT NOT NULL DEFAULT '{}' CHECK (
        json_valid(state_json)
        AND json_type(state_json) = 'object'
        AND length(state_json) <= 32768
      ),
      nodes_json TEXT NOT NULL CHECK (
        json_valid(nodes_json)
        AND json_type(nodes_json) = 'array'
        AND length(nodes_json) <= 262144
      ),
      referenced_sources_json TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(referenced_sources_json)
        AND json_type(referenced_sources_json) = 'array'
      ),
      saved_name TEXT CHECK (
        saved_name IS NULL OR (length(trim(saved_name)) > 0 AND length(saved_name) <= 120)
      ),
      pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
      reusable INTEGER NOT NULL DEFAULT 0 CHECK (reusable IN (0, 1)),
      saved_at TEXT CHECK ((saved_at IS NOT NULL) = (saved_name IS NOT NULL OR pinned = 1 OR reusable = 1)),
      status TEXT NOT NULL CHECK (status IN ('active', 'invalidated', 'deleted')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      CHECK ((author_bot_id IS NOT NULL) = (author_kind = 'bot')),
      CHECK (author_kind <> 'bot' OR origin_binding_id IS NOT NULL),
      CHECK ((deleted_at IS NOT NULL) = (status = 'deleted'))
    ) STRICT
  `,
];
