// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const exodusTable5Ddl = [
  `CREATE TABLE exodus_project_grant_requests (
      request_id TEXT PRIMARY KEY CHECK (length(trim(request_id)) > 0),
      target_kind TEXT NOT NULL CHECK (target_kind IN ('worker_dispatch', 'main_project_switch')),
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      project_id TEXT NOT NULL CHECK (length(trim(project_id)) > 0),
      conversation_id TEXT REFERENCES exodus_conversations(conversation_id),
      work_item_id TEXT REFERENCES exodus_work_items(work_item_id),
      status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
      pending_payload_json TEXT CHECK (
        pending_payload_json IS NULL OR (
          json_valid(pending_payload_json) AND json_type(pending_payload_json) = 'object'
        )
      ),
      reason TEXT CHECK (reason IS NULL OR length(trim(reason)) > 0),
      decided_at TEXT CHECK (decided_at IS NULL OR length(trim(decided_at)) > 0),
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL CHECK (length(trim(created_at)) > 0),
      updated_at TEXT NOT NULL CHECK (length(trim(updated_at)) > 0),
      CHECK ((target_kind = 'worker_dispatch') = (work_item_id IS NOT NULL)),
      CHECK ((status = 'pending') = (decided_at IS NULL))
    ) STRICT
  `,
  `CREATE TABLE exodus_automation_reports (
      report_id TEXT PRIMARY KEY CHECK (length(trim(report_id)) > 0),
      rule_id TEXT NOT NULL REFERENCES exodus_observation_rules(rule_id),
      delivery_id TEXT NOT NULL REFERENCES exodus_observation_deliveries(delivery_id),
      work_item_id TEXT REFERENCES exodus_work_items(work_item_id),
      target_conversation_id TEXT NOT NULL REFERENCES exodus_conversations(conversation_id),
      responsible_bot_id TEXT REFERENCES exodus_bots(bot_id),
      author_label TEXT NOT NULL CHECK (length(trim(author_label)) > 0),
      source_id TEXT NOT NULL UNIQUE REFERENCES exodus_source_refs(source_id),
      source_revision INTEGER NOT NULL CHECK (source_revision >= 1),
      delivery_status TEXT NOT NULL CHECK (delivery_status IN ('delivered', 'withheld_disclosure')),
      title TEXT NOT NULL CHECK (length(trim(title)) > 0),
      summary TEXT NOT NULL CHECK (length(trim(summary)) > 0),
      body_markdown TEXT NOT NULL CHECK (length(trim(body_markdown)) > 0),
      evidence_refs_json TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(evidence_refs_json) AND json_type(evidence_refs_json) = 'array'
      ),
      withheld_reason TEXT CHECK (withheld_reason IS NULL OR length(trim(withheld_reason)) > 0),
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL CHECK (length(trim(created_at)) > 0),
      updated_at TEXT NOT NULL CHECK (length(trim(updated_at)) > 0),
      CHECK (delivery_status = 'withheld_disclosure' OR withheld_reason IS NULL)
    ) STRICT
  `,
  `CREATE TABLE exodus_persona_versions (
      owner_kind TEXT NOT NULL CHECK (owner_kind IN ('product', 'user', 'bot')),
      owner_id TEXT NOT NULL,
      document_kind TEXT NOT NULL CHECK (
        document_kind IN ('public_baseline', 'about_me', 'self_agreement', 'self_habits')
      ),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      digest TEXT NOT NULL CHECK (length(digest) = 64 AND digest NOT GLOB '*[^0-9a-f]*'),
      byte_length INTEGER NOT NULL CHECK (byte_length >= 0 AND byte_length <= 65536),
      char_length INTEGER NOT NULL CHECK (char_length >= 0),
      relative_path TEXT NOT NULL CHECK (
        length(relative_path) > 0
        AND instr(relative_path, '..') = 0
        AND instr(relative_path, char(0)) = 0
      ),
      created_at TEXT NOT NULL,
      trigger_source TEXT NOT NULL CHECK (
        trigger_source IN (
          'seed', 'user_edit', 'bot_self_agreement', 'bot_self_habits',
          'user_revert', 'user_reset', 'product_release'
        )
      ),
      source_ref TEXT,
      previous_revision INTEGER CHECK (previous_revision IS NULL OR previous_revision >= 1),
      PRIMARY KEY (owner_kind, owner_id, document_kind, revision),
      CHECK (
        (document_kind = 'public_baseline' AND owner_kind = 'product' AND owner_id = ''
          AND trigger_source = 'product_release')
        OR (document_kind = 'about_me' AND owner_kind = 'user' AND owner_id = ''
          AND trigger_source IN ('user_edit', 'user_revert', 'user_reset'))
        OR (document_kind = 'self_agreement' AND owner_kind = 'bot' AND length(owner_id) > 0
          AND trigger_source IN ('bot_self_agreement', 'user_revert', 'user_reset'))
        OR (document_kind = 'self_habits' AND owner_kind = 'bot' AND length(owner_id) > 0
          AND trigger_source IN ('seed', 'bot_self_habits', 'user_revert', 'user_reset'))
      ),
      CHECK (previous_revision IS NULL OR previous_revision < revision)
    ) STRICT
  `,
  `CREATE TABLE exodus_source_change_counter (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      next_seq INTEGER NOT NULL CHECK (next_seq >= 0)
    ) STRICT
  `,
  `CREATE TABLE exodus_space_layout (
      scope_key TEXT PRIMARY KEY,
      revision INTEGER NOT NULL CHECK (revision >= 1),
      document_json TEXT NOT NULL CHECK (json_valid(document_json)),
      updated_at TEXT NOT NULL
    ) STRICT
  `,
  `CREATE TABLE "exodus_draft_proposals" (
      proposal_id TEXT PRIMARY KEY,
      environment_id TEXT NOT NULL,
      resource_kind TEXT NOT NULL CHECK (resource_kind IN ('workspace_file', 'managed_document')),
      project_id TEXT,
      relative_path TEXT,
      cwd TEXT,
      document_id TEXT,
      base_digest TEXT NOT NULL CHECK (length(base_digest) = 64),
      patch TEXT,
      content TEXT,
      author_kind TEXT NOT NULL CHECK (author_kind IN ('bot', 'user')),
      author_bot_id TEXT,
      author_label TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'applying', 'applied', 'rejected', 'stale')),
      claim_digest TEXT,
      claim_revision TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (patch IS NOT NULL OR content IS NOT NULL),
      CHECK (
        (status = 'applying' AND claim_digest IS NOT NULL AND length(claim_digest) = 64)
        OR (status <> 'applying' AND claim_digest IS NULL)
      ),
      CHECK (
        (
          resource_kind = 'workspace_file'
          AND project_id IS NOT NULL
          AND relative_path IS NOT NULL
          AND cwd IS NOT NULL
          AND document_id IS NULL
        )
        OR (
          resource_kind = 'managed_document'
          AND document_id IS NOT NULL
          AND project_id IS NULL
          AND relative_path IS NULL
          AND cwd IS NULL
        )
      )
    ) STRICT
  `,
  `CREATE TABLE exodus_work_origin_confirmations (
      attempt_id TEXT PRIMARY KEY REFERENCES exodus_work_attempts(attempt_id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('unconfirmed', 'confirmed')),
      owed_at TEXT NOT NULL
    ) STRICT, WITHOUT ROWID
  `,
  `CREATE TABLE exodus_bot_host_grants (
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      environment_id TEXT NOT NULL CHECK (
        length(environment_id) > 0 AND environment_id <> 'local'
      ),
      project_id TEXT CHECK (project_id IS NULL OR length(project_id) > 0),
      project_key TEXT NOT NULL CHECK (project_key = COALESCE(project_id, '')),
      capability_ceiling_json TEXT NOT NULL CHECK (
        json_valid(capability_ceiling_json) AND json_type(capability_ceiling_json) = 'array'
      ),
      status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      revoked_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (bot_id, environment_id, project_key),
      CHECK ((revoked_at IS NOT NULL) = (status = 'revoked'))
    ) STRICT
  `,
  `CREATE TABLE exodus_ssh_managed_peers (
      connection_key TEXT PRIMARY KEY CHECK (length(connection_key) > 0),
      alias TEXT NOT NULL CHECK (length(trim(alias)) > 0),
      hostname TEXT NOT NULL CHECK (length(trim(hostname)) > 0),
      username TEXT,
      port INTEGER CHECK (port IS NULL OR (port >= 1 AND port <= 65535)),
      environment_id TEXT,
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT
  `,
  `CREATE TABLE exodus_work_origin_notice_receipts (
      attempt_id TEXT PRIMARY KEY REFERENCES exodus_work_attempts(attempt_id) ON DELETE CASCADE,
      delivered_at TEXT NOT NULL
    ) STRICT, WITHOUT ROWID
  `,
  `CREATE TABLE exodus_usage_cost_ledger (
      run_id TEXT PRIMARY KEY,
      attempt_id TEXT NOT NULL DEFAULT '',
      bot_id TEXT NOT NULL,
      provider_instance_id TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      input_tokens INTEGER,
      output_tokens INTEGER,
      cost_units REAL,
      cost_state TEXT NOT NULL CHECK (cost_state IN ('known', 'unknown')),
      token_state TEXT NOT NULL CHECK (token_state IN ('known', 'partial', 'unknown')),
      CHECK ((cost_state = 'known') = (cost_units IS NOT NULL)),
      CHECK (cost_units IS NULL OR cost_units >= 0),
      CHECK (token_state <> 'unknown' OR (input_tokens IS NULL AND output_tokens IS NULL)),
      CHECK (token_state <> 'known' OR (input_tokens IS NOT NULL AND output_tokens IS NOT NULL))
    ) STRICT
  `,
];
