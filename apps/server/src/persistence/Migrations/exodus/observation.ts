import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const createObservationSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE exodus_observation_subscriptions (
      subscription_id TEXT PRIMARY KEY,
      source_kind TEXT NOT NULL CHECK (length(trim(source_kind, char(9, 10, 11, 12, 13, 32))) > 0),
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
      coverage_details_json TEXT CHECK (coverage_details_json IS NULL OR json_valid(coverage_details_json)),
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
      is_baseline INTEGER NOT NULL DEFAULT 0 CHECK (is_baseline IN (0, 1)),
      fact_details_json TEXT CHECK (fact_details_json IS NULL OR json_valid(fact_details_json)),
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

  // Missing JSON keys evaluate to NULL, which SQLite CHECK accepts without an explicit truth test.
  yield* sql`
    CREATE TABLE exodus_automation_grants (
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
  `;
  yield* sql`
    CREATE INDEX exodus_automation_grants_bot_scope_idx
    ON exodus_automation_grants (bot_id, project_id)
    WHERE revoked_at IS NULL
  `;
  yield* sql`
    CREATE TRIGGER exodus_automation_grants_preserve_invariants
    BEFORE UPDATE ON exodus_automation_grants
    WHEN NEW.grant_id <> OLD.grant_id
      OR NEW.bot_id <> OLD.bot_id
      OR NEW.project_id IS NOT OLD.project_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.revision < OLD.revision
      OR (OLD.revoked_at IS NOT NULL AND (
        NEW.revoked_at IS NOT OLD.revoked_at OR NEW.ceiling_json IS NOT OLD.ceiling_json
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Automation grant identity, scope, and terminal revocation are immutable');
    END
  `;

  yield* sql`
    CREATE TABLE "exodus_observation_rules" (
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
      updated_at TEXT NOT NULL,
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
  `;

  yield* sql`
    CREATE INDEX exodus_observation_rules_bot_idx
    ON exodus_observation_rules (responsible_bot_id, status)
    WHERE responsible_bot_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX exodus_observation_rules_subscription_idx
    ON exodus_observation_rules (subscription_id, status)
  `;
  yield* sql`
    CREATE TRIGGER exodus_observation_rules_preserve_invariants
    BEFORE UPDATE ON exodus_observation_rules
    WHEN NEW.rule_id <> OLD.rule_id
      OR NEW.subscription_id <> OLD.subscription_id
      OR NEW.creator_kind <> OLD.creator_kind
      OR NEW.created_at <> OLD.created_at
      OR NEW.version < OLD.version
      OR (OLD.grant_id IS NOT NULL AND NEW.grant_id = OLD.grant_id AND NEW.grant_revision < OLD.grant_revision)
      OR (OLD.status = 'revoked' AND NEW.status <> 'revoked')
    BEGIN
      SELECT RAISE(ABORT, 'Observation rule identity, creator kind, and terminal revocation are immutable');
    END
  `;

  yield* sql`
    CREATE TABLE exodus_source_disclosure_grants (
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
  `;
  yield* sql`
    CREATE INDEX exodus_disclosure_source_idx
    ON exodus_source_disclosure_grants (target_bot_id, source_id, source_revision)
    WHERE revoked_at IS NULL AND source_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX exodus_disclosure_subscription_idx
    ON exodus_source_disclosure_grants (target_bot_id, subscription_id)
    WHERE revoked_at IS NULL AND subscription_id IS NOT NULL
  `;
  yield* sql`
    CREATE TRIGGER exodus_source_disclosure_grants_preserve_invariants
    BEFORE UPDATE ON exodus_source_disclosure_grants
    WHEN NEW.disclosure_id <> OLD.disclosure_id
      OR NEW.target_bot_id <> OLD.target_bot_id
      OR NEW.rule_id IS NOT OLD.rule_id
      OR NEW.source_id IS NOT OLD.source_id
      OR NEW.source_revision IS NOT OLD.source_revision
      OR NEW.subscription_id IS NOT OLD.subscription_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.revision < OLD.revision
      OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NOT OLD.revoked_at)
    BEGIN
      SELECT RAISE(ABORT, 'Source disclosure selector and terminal revocation are immutable');
    END
  `;

  yield* sql`
    CREATE TABLE "exodus_observation_deliveries" (
      delivery_id TEXT PRIMARY KEY CHECK (length(trim(delivery_id)) > 0),
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      rule_id TEXT REFERENCES exodus_observation_rules(rule_id),
      rule_version INTEGER CHECK (rule_version IS NULL OR rule_version >= 1),
      channel TEXT NOT NULL CHECK (
        channel IN ('notification_view', 'worker_execution', 'deterministic_execution')
      ),
      grant_id TEXT REFERENCES exodus_automation_grants(grant_id),
      grant_revision INTEGER CHECK (grant_revision IS NULL OR grant_revision >= 1),
      coalesce_key TEXT NOT NULL CHECK (length(trim(coalesce_key)) > 0),
      event_ids_json TEXT NOT NULL CHECK (
        json_valid(event_ids_json) AND json_type(event_ids_json) = 'array'
      ),
      source_refs_json TEXT NOT NULL CHECK (
        json_valid(source_refs_json) AND json_type(source_refs_json) = 'array'
      ),
      sealed_action_json TEXT CHECK (
        sealed_action_json IS NULL OR (
          json_valid(sealed_action_json)
          AND json_type(sealed_action_json) = 'object'
          AND json_type(sealed_action_json, '$.schemaVersion') = 'integer'
          AND sealed_action_json ->> '$.schemaVersion' = 1
          AND json_type(sealed_action_json, '$.targetKind') = 'text'
          AND json_type(sealed_action_json, '$.causalRootId') = 'text'
          AND json_type(sealed_action_json, '$.causalParentId') IN ('null', 'text')
          AND json_type(sealed_action_json, '$.causalDepth') = 'integer'
          AND (sealed_action_json ->> '$.causalDepth') >= 0
          AND json_type(sealed_action_json, '$.disclosures') = 'array'
        ) IS TRUE
      ),
      timing_generation TEXT CHECK (timing_generation IS NULL OR length(trim(timing_generation)) > 0),
      due_mono_ms INTEGER CHECK (due_mono_ms IS NULL OR due_mono_ms >= 0),
      claim_generation TEXT CHECK (claim_generation IS NULL OR length(trim(claim_generation)) > 0),
      claimed_mono_ms INTEGER CHECK (claimed_mono_ms IS NULL OR claimed_mono_ms >= 0),
      status TEXT NOT NULL CHECK (
        status IN (
          'pending', 'delivered', 'admitted', 'withheld_rule_paused',
          'suppressed_quota', 'suppressed_offline', 'denied_auth', 'failed', 'unknown', 'expired'
        )
      ),
      execution_ref TEXT CHECK (execution_ref IS NULL OR length(trim(execution_ref)) > 0),
      reason TEXT CHECK (reason IS NULL OR length(trim(reason)) > 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK ((grant_id IS NULL) = (grant_revision IS NULL)),
      CHECK ((timing_generation IS NULL) = (due_mono_ms IS NULL)),
      CHECK ((claim_generation IS NULL) = (claimed_mono_ms IS NULL)),
      CHECK (
        (
          channel = 'notification_view'
          AND rule_id IS NULL
          AND rule_version IS NULL
          AND grant_id IS NULL
          AND sealed_action_json IS NULL
          AND timing_generation IS NULL
          AND claim_generation IS NULL
          AND status IN ('pending', 'delivered', 'failed', 'unknown')
        )
        OR (
          channel IN ('worker_execution', 'deterministic_execution')
          AND rule_id IS NOT NULL
          AND rule_version IS NOT NULL
          AND status IN (
            'pending', 'admitted', 'withheld_rule_paused', 'suppressed_quota',
            'suppressed_offline', 'denied_auth', 'failed', 'unknown', 'expired'
          )
        )
      ),
      CHECK (
        claim_generation IS NULL
        OR (sealed_action_json IS NOT NULL AND status IN ('admitted', 'failed', 'unknown'))
      ),
      UNIQUE (subscription_id, channel, coalesce_key),
      FOREIGN KEY (subscription_id, rule_id)
        REFERENCES exodus_observation_rules(subscription_id, rule_id)
    ) STRICT
  `;

  yield* sql`
    CREATE INDEX exodus_delivery_grant_claim_idx
    ON exodus_observation_deliveries (grant_id, claim_generation, claimed_mono_ms)
    WHERE grant_id IS NOT NULL AND claimed_mono_ms IS NOT NULL
  `;
  yield* sql`
    CREATE TRIGGER exodus_observation_deliveries_preserve_invariants
    BEFORE UPDATE ON exodus_observation_deliveries
    WHEN NEW.delivery_id <> OLD.delivery_id
      OR NEW.subscription_id <> OLD.subscription_id
      OR NEW.rule_id IS NOT OLD.rule_id
      OR NEW.rule_version IS NOT OLD.rule_version
      OR NEW.channel <> OLD.channel
      OR NEW.grant_id IS NOT OLD.grant_id
      OR NEW.grant_revision IS NOT OLD.grant_revision
      OR NEW.created_at <> OLD.created_at
      OR (OLD.claim_generation IS NOT NULL AND (
        NEW.claim_generation IS NOT OLD.claim_generation
        OR NEW.claimed_mono_ms IS NOT OLD.claimed_mono_ms
        OR NEW.sealed_action_json IS NOT OLD.sealed_action_json
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Observation delivery identity and claimed action are immutable');
    END
  `;

  yield* sql`
    CREATE TABLE exodus_observation_coverage_intervals (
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
      created_at TEXT NOT NULL CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
      coverage_details_json TEXT CHECK (coverage_details_json IS NULL OR json_valid(coverage_details_json)),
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
  `;

  yield* sql`
    CREATE TRIGGER exodus_observation_coverage_intervals_immutable_update
    BEFORE UPDATE ON exodus_observation_coverage_intervals
    BEGIN
      SELECT RAISE(ABORT, 'Observation coverage intervals are append-only');
    END
  `;
  yield* sql`
    CREATE TRIGGER exodus_observation_coverage_intervals_immutable_delete
    BEFORE DELETE ON exodus_observation_coverage_intervals
    BEGIN
      SELECT RAISE(ABORT, 'Observation coverage intervals cannot be deleted');
    END
  `;

  yield* sql`
    CREATE TABLE exodus_observation_entities (
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      entity_key TEXT NOT NULL CHECK (length(trim(entity_key)) > 0),
      state_json TEXT NOT NULL CHECK (json_valid(state_json)),
      source_id TEXT NOT NULL REFERENCES exodus_source_refs(source_id),
      source_revision INTEGER NOT NULL CHECK (source_revision >= 1),
      observed_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (subscription_id, entity_key)
    ) STRICT
  `;

  // Consumer ordering survives projection-log retention and includes coverage-only commits.
  yield* sql`
    CREATE TABLE exodus_observation_changes (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      event_id TEXT UNIQUE REFERENCES exodus_observation_events(event_id),
      cursor_version INTEGER,
      interval_ordinal INTEGER,
      UNIQUE (subscription_id, cursor_version, interval_ordinal),
      FOREIGN KEY (subscription_id, cursor_version, interval_ordinal)
        REFERENCES exodus_observation_coverage_intervals(subscription_id, cursor_version, interval_ordinal),
      CHECK (
        (event_id IS NOT NULL AND cursor_version IS NULL AND interval_ordinal IS NULL)
        OR (event_id IS NULL AND cursor_version IS NOT NULL AND interval_ordinal IS NOT NULL)
      )
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX exodus_observation_changes_subscription_idx
    ON exodus_observation_changes (subscription_id, sequence)
  `;
  yield* sql`
    CREATE TRIGGER exodus_observation_events_append_change
    AFTER INSERT ON exodus_observation_events
    BEGIN
      INSERT INTO exodus_observation_changes (subscription_id, event_id)
      VALUES (NEW.subscription_id, NEW.event_id);
    END
  `;
  yield* sql`
    CREATE TRIGGER exodus_observation_coverage_append_change
    AFTER INSERT ON exodus_observation_coverage_intervals
    BEGIN
      INSERT INTO exodus_observation_changes (subscription_id, cursor_version, interval_ordinal)
      VALUES (NEW.subscription_id, NEW.cursor_version, NEW.interval_ordinal);
    END
  `;
});
