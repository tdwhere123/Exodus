import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE exodus_observation_subscriptions (
      subscription_id TEXT PRIMARY KEY,
      source_kind TEXT NOT NULL CHECK (source_kind IN ('schedule', 'webhook', 'pull_request', 'issue', 'workflow')),
      target_key TEXT NOT NULL,
      credential_scope_key TEXT NOT NULL,
      filter_digest TEXT NOT NULL,
      owner_kind TEXT NOT NULL CHECK (owner_kind IN ('user_private', 'project', 'room', 'bot_private')),
      owner_id TEXT NOT NULL CHECK (owner_kind <> 'user_private' OR owner_id = 'user'),
      owner_bot_id TEXT GENERATED ALWAYS AS (CASE WHEN owner_kind = 'bot_private' THEN owner_id END)
        VIRTUAL REFERENCES exodus_bots(bot_id),
      project_id TEXT CHECK (owner_kind <> 'project' OR (project_id IS NOT NULL AND project_id = owner_id)),
      exclusive_bot_id TEXT REFERENCES exodus_bots(bot_id),
      schedule_json TEXT CHECK (schedule_json IS NULL OR json_valid(schedule_json)),
      next_due_at TEXT,
      status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'revoked', 'deleted')),
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX exodus_observation_subscriptions_due_idx
    ON exodus_observation_subscriptions (next_due_at, subscription_id)
    WHERE status = 'active' AND next_due_at IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX exodus_observation_subscriptions_shared_idx
    ON exodus_observation_subscriptions (source_kind, target_key, credential_scope_key, filter_digest)
    WHERE status = 'active'
  `;
  yield* sql`
    CREATE INDEX exodus_observation_subscriptions_bot_idx
    ON exodus_observation_subscriptions (exclusive_bot_id, status) WHERE exclusive_bot_id IS NOT NULL
  `;
  yield* sql`
    CREATE TABLE exodus_observation_cursors (
      subscription_id TEXT PRIMARY KEY REFERENCES exodus_observation_subscriptions(subscription_id),
      cursor_value TEXT,
      coverage_mode TEXT NOT NULL CHECK (coverage_mode IN ('full_catchup', 'latest_snapshot', 'history_gap')),
      covered_from_at TEXT,
      covered_through_at TEXT,
      gap_reason TEXT,
      last_sync_at TEXT NOT NULL,
      version INTEGER NOT NULL CHECK (version >= 1),
      CHECK (
        (coverage_mode = 'history_gap' AND gap_reason IS NOT NULL
          AND length(trim(gap_reason, char(9, 10, 11, 12, 13, 32))) > 0)
        OR (coverage_mode <> 'history_gap' AND gap_reason IS NULL)
      )
    ) STRICT
  `;
  yield* sql`
    CREATE TABLE exodus_observation_events (
      event_id TEXT PRIMARY KEY,
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      dedupe_key TEXT NOT NULL,
      source_id TEXT NOT NULL UNIQUE REFERENCES exodus_source_refs(source_id),
      source_revision INTEGER NOT NULL CHECK (source_revision >= 1),
      occurred_at TEXT NOT NULL,
      received_at TEXT NOT NULL,
      relay_received_at TEXT,
      summary_title TEXT NOT NULL CHECK (length(trim(summary_title)) > 0 AND length(summary_title) <= 256),
      payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
      created_at TEXT NOT NULL,
      UNIQUE (subscription_id, dedupe_key)
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX exodus_observation_events_occurred_idx
    ON exodus_observation_events (subscription_id, occurred_at DESC, event_id DESC)
  `;
  yield* sql`
    CREATE TABLE exodus_observation_correlations (
      correlation_id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES exodus_observation_events(event_id),
      target_kind TEXT NOT NULL CHECK (target_kind IN ('conversation', 'room', 'work_item', 'project', 'pull_request', 'issue')),
      target_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (event_id, target_kind, target_id)
    ) STRICT
  `;
  yield* sql`
    CREATE TABLE exodus_observation_rules (
      rule_id TEXT PRIMARY KEY,
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      executor_kind TEXT NOT NULL CHECK (executor_kind IN ('deterministic_workflow', 'bot_conversation', 'bot_worker')),
      responsible_bot_id TEXT REFERENCES exodus_bots(bot_id),
      target_conversation_id TEXT REFERENCES exodus_conversations(conversation_id),
      target_project_id TEXT,
      workflow_name TEXT,
      coalesce_window_ms INTEGER NOT NULL DEFAULT 0 CHECK (coalesce_window_ms >= 0),
      offline_catchup_enabled INTEGER NOT NULL DEFAULT 0 CHECK (offline_catchup_enabled IN (0, 1)),
      max_wakes_per_window INTEGER NOT NULL DEFAULT 10 CHECK (max_wakes_per_window >= 1),
      quota_window_ms INTEGER NOT NULL DEFAULT 3600000 CHECK (quota_window_ms >= 1000),
      status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'revoked', 'unbound')),
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK ((executor_kind = 'deterministic_workflow') = (responsible_bot_id IS NULL)),
      CHECK (
        (executor_kind = 'deterministic_workflow' AND workflow_name IS NOT NULL
          AND length(trim(workflow_name, char(9, 10, 11, 12, 13, 32))) > 0)
        OR (executor_kind <> 'deterministic_workflow' AND workflow_name IS NULL)
      ),
      UNIQUE (subscription_id, rule_id)
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX exodus_observation_rules_bot_idx
    ON exodus_observation_rules (responsible_bot_id, status) WHERE responsible_bot_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX exodus_observation_rules_subscription_idx
    ON exodus_observation_rules (subscription_id, status)
  `;
  yield* sql`
    CREATE TABLE exodus_observation_deliveries (
      delivery_id TEXT PRIMARY KEY,
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      rule_id TEXT REFERENCES exodus_observation_rules(rule_id),
      channel TEXT NOT NULL CHECK (channel IN ('notification_view', 'deterministic_execution', 'bot_wake')),
      coalesce_key TEXT NOT NULL,
      event_ids_json TEXT NOT NULL CHECK (json_valid(event_ids_json) AND json_type(event_ids_json) = 'array'),
      source_refs_json TEXT NOT NULL CHECK (json_valid(source_refs_json) AND json_type(source_refs_json) = 'array'),
      status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'admitted', 'suppressed_quota', 'suppressed_offline', 'denied_auth', 'failed', 'unknown')),
      execution_ref TEXT,
      reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (subscription_id, channel, coalesce_key),
      FOREIGN KEY (subscription_id, rule_id) REFERENCES exodus_observation_rules(subscription_id, rule_id)
    ) STRICT
  `;

  // The baseline used this name for an index without the task tie-breaker or run-state filter.
  yield* sql`DROP INDEX IF EXISTS idx_scheduled_tasks_due`;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_due ON scheduled_tasks (next_run_at, task_id)
    WHERE enabled = 1 AND next_run_at IS NOT NULL AND last_run_status <> 'running'
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_project_updated
    ON scheduled_tasks (project_id, updated_at DESC, task_id DESC)
  `;
  yield* sql`
    CREATE INDEX idx_scheduled_tasks_list ON scheduled_tasks (created_at DESC, task_id ASC)
  `;
});
