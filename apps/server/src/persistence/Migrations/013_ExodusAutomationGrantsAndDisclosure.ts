import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

const UTC_INSTANT_GLOB =
  "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE exodus_automation_grants (
      grant_id TEXT PRIMARY KEY CHECK (length(trim(grant_id)) > 0),
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      project_id TEXT CHECK (project_id IS NULL OR length(trim(project_id)) > 0),
      ceiling_json TEXT NOT NULL CHECK (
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
      ),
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
    CREATE TABLE exodus_observation_rules_new (
      rule_id TEXT PRIMARY KEY CHECK (length(trim(rule_id)) > 0),
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      executor_kind TEXT NOT NULL CHECK (executor_kind IN ('bot_worker', 'deterministic_workflow')),
      responsible_bot_id TEXT REFERENCES exodus_bots(bot_id),
      target_project_id TEXT CHECK (target_project_id IS NULL OR length(trim(target_project_id)) > 0),
      workflow_name TEXT,
      creator_kind TEXT NOT NULL CHECK (creator_kind IN ('user', 'bot')),
      grant_id TEXT,
      grant_revision INTEGER CHECK (grant_revision IS NULL OR grant_revision >= 1),
      action_json TEXT NOT NULL CHECK (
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
      ),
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
        )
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
  // Never translate legacy auto-conversation rules into Main targets or active ungranted automation.
  yield* sql`
    INSERT INTO exodus_observation_rules_new (
      rule_id, subscription_id, executor_kind, responsible_bot_id, target_project_id,
      workflow_name, creator_kind, grant_id, grant_revision, action_json, pending_proposal_json,
      resume_after_sequence, coalesce_window_ms, offline_catchup_enabled, max_wakes_per_window,
      quota_window_ms, status, version, created_at, updated_at
    )
    SELECT
      rule_id,
      subscription_id,
      CASE
        WHEN executor_kind = 'deterministic_workflow' THEN 'deterministic_workflow'
        ELSE 'bot_worker'
      END,
      responsible_bot_id,
      target_project_id,
      workflow_name,
      'user',
      NULL,
      NULL,
      json_object(
        'schemaVersion', 1,
        'executorKind', CASE WHEN executor_kind = 'deterministic_workflow' THEN 'deterministic_workflow' ELSE 'bot_worker' END,
        'subject', COALESCE(workflow_name, rule_id),
        'params', CASE
          WHEN executor_kind = 'deterministic_workflow' THEN json_object('workflowName', workflow_name, 'targetProjectId', target_project_id)
          ELSE json_object('targetProjectId', target_project_id, 'legacyConversationRetired', CASE WHEN executor_kind = 'bot_worker' THEN json('false') ELSE json('true') END)
        END,
        'toolIds', json_array(),
        'audience', json_object('kind', 'user_private')
      ),
      NULL,
      NULL,
      coalesce_window_ms,
      offline_catchup_enabled,
      max_wakes_per_window,
      quota_window_ms,
      CASE
        WHEN executor_kind NOT IN ('deterministic_workflow', 'bot_worker') AND status IN ('active', 'paused')
          THEN 'revoked'
        ELSE status
      END,
      version,
      created_at,
      updated_at
    FROM exodus_observation_rules
  `;
  yield* sql`DROP TABLE exodus_observation_rules`;
  yield* sql`ALTER TABLE exodus_observation_rules_new RENAME TO exodus_observation_rules`;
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
    CREATE TABLE exodus_observation_deliveries_new (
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
        )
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
    INSERT INTO exodus_observation_deliveries_new (
      delivery_id, subscription_id, rule_id, rule_version, channel, grant_id, grant_revision,
      coalesce_key, event_ids_json, source_refs_json, sealed_action_json, timing_generation,
      due_mono_ms, claim_generation, claimed_mono_ms, status, execution_ref, reason,
      created_at, updated_at
    )
    SELECT
      d.delivery_id,
      d.subscription_id,
      CASE WHEN d.channel = 'notification_view' OR d.rule_id IS NULL THEN NULL ELSE d.rule_id END,
      CASE
        WHEN d.channel <> 'notification_view' AND d.rule_id IS NOT NULL THEN COALESCE(r.version, 1)
        ELSE NULL
      END,
      CASE
        WHEN d.channel = 'notification_view' OR d.rule_id IS NULL THEN 'notification_view'
        WHEN d.channel = 'deterministic_execution' THEN 'deterministic_execution'
        ELSE 'worker_execution'
      END,
      NULL,
      NULL,
      d.coalesce_key,
      d.event_ids_json,
      d.source_refs_json,
      NULL,
      NULL,
      NULL,
      NULL,
      NULL,
      CASE
        WHEN d.channel = 'notification_view' OR d.rule_id IS NULL THEN
          CASE WHEN d.status IN ('pending', 'delivered', 'failed', 'unknown') THEN d.status ELSE 'failed' END
        WHEN d.status = 'delivered' THEN 'admitted'
        ELSE d.status
      END,
      d.execution_ref,
      d.reason,
      d.created_at,
      d.updated_at
    FROM exodus_observation_deliveries AS d
    LEFT JOIN exodus_observation_rules AS r ON r.rule_id = d.rule_id
  `;
  yield* sql`DROP TABLE exodus_observation_deliveries`;
  yield* sql`ALTER TABLE exodus_observation_deliveries_new RENAME TO exodus_observation_deliveries`;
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
        covered_from_at IS NULL OR covered_from_at GLOB ${UTC_INSTANT_GLOB}
      ),
      covered_through_at TEXT CHECK (
        covered_through_at IS NULL OR covered_through_at GLOB ${UTC_INSTANT_GLOB}
      ),
      gap_reason TEXT,
      created_at TEXT NOT NULL CHECK (created_at GLOB ${UTC_INSTANT_GLOB}),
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
    INSERT INTO exodus_observation_coverage_intervals (
      subscription_id, cursor_version, interval_ordinal, coverage_mode,
      covered_from_at, covered_through_at, gap_reason, created_at
    )
    SELECT
      subscription_id, version, 0, coverage_mode,
      covered_from_at, covered_through_at, gap_reason, last_sync_at
    FROM exodus_observation_cursors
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
    CREATE TABLE exodus_execution_bindings_new (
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
      ) VIRTUAL,
      CHECK (kind = 'ephemeral_worker' OR conversation_id IS NOT NULL),
      CHECK ((invalidation_reason IS NOT NULL) = (status = 'invalidated')),
      FOREIGN KEY (conversation_id, conversation_kind) REFERENCES exodus_conversations(conversation_id, kind),
      FOREIGN KEY (conversation_id, conversation_bot_id) REFERENCES exodus_conversations(conversation_id, bot_id),
      UNIQUE (binding_id, conversation_id, bot_id, kind, scope_project_key)
    ) STRICT
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings_new (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      provider_thread_id, provider_session_id, status, invalidation_reason, version,
      created_at, updated_at
    )
    SELECT
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      provider_thread_id, provider_session_id, status, invalidation_reason, version,
      created_at, updated_at
    FROM exodus_execution_bindings
  `;
  yield* sql`DROP TABLE exodus_execution_bindings`;
  yield* sql`ALTER TABLE exodus_execution_bindings_new RENAME TO exodus_execution_bindings`;
  yield* sql`
    CREATE UNIQUE INDEX exodus_execution_bindings_generation_idx
    ON exodus_execution_bindings (conversation_id, bot_id, kind, generation)
    WHERE kind <> 'ephemeral_worker'
  `;
  yield* sql`
    CREATE INDEX exodus_execution_bindings_bot_project_idx
    ON exodus_execution_bindings (bot_id, project_id, status)
  `;
  yield* sql`
    CREATE INDEX exodus_execution_bindings_conversation_idx
    ON exodus_execution_bindings(conversation_id)
  `;

  yield* sql`
    CREATE TABLE exodus_work_items_new (
      work_item_id TEXT PRIMARY KEY CHECK (length(trim(work_item_id)) > 0),
      title TEXT CHECK (title IS NULL OR length(trim(title)) > 0),
      goal TEXT NOT NULL CHECK (length(trim(goal)) > 0),
      completion_condition TEXT NOT NULL CHECK (length(trim(completion_condition)) > 0),
      origin_conversation_id TEXT REFERENCES exodus_conversations(conversation_id),
      origin_binding_id TEXT REFERENCES exodus_execution_bindings(binding_id),
      origin_message_id TEXT CHECK (origin_message_id IS NULL OR length(trim(origin_message_id)) > 0),
      origin_initiator_kind TEXT NOT NULL CHECK (
        origin_initiator_kind IN ('user', 'bot', 'automation', 'workflow_step')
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
      status TEXT NOT NULL CHECK (
        status IN ('open', 'running', 'completed', 'cancelled', 'waiting')
      ),
      waiting_reason TEXT CHECK (
        waiting_reason IS NULL
        OR waiting_reason IN ('failed', 'user_decision', 'unknown_outcome')
      ),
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
          origin_initiator_kind IN ('user', 'bot')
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
      CHECK ((result_source_id IS NOT NULL) = (result_source_revision IS NOT NULL)),
      UNIQUE (work_item_id, origin_conversation_id, origin_binding_id),
      FOREIGN KEY (work_item_id, current_attempt_id)
        REFERENCES exodus_work_attempts(work_item_id, attempt_id) DEFERRABLE INITIALLY DEFERRED,
      FOREIGN KEY (workflow_run_id, workflow_step_name)
        REFERENCES workflow_steps(run_id, name)
    ) STRICT
  `;
  yield* sql`
    INSERT INTO exodus_work_items_new (
      work_item_id, title, goal, completion_condition, origin_conversation_id, origin_binding_id,
      origin_message_id, origin_initiator_kind, origin_initiator_bot_id, origin_delivery_id,
      workflow_run_id, workflow_step_name, origin_audience_json, responsible_bot_id, project_id,
      status, waiting_reason, current_attempt_id, result_source_id, result_source_revision,
      artifacts_json, version, created_at, updated_at
    )
    SELECT
      work_item_id, title, goal, completion_condition, origin_conversation_id, origin_binding_id,
      origin_message_id, origin_initiator_kind, origin_initiator_bot_id, NULL,
      NULL, NULL, origin_audience_json, responsible_bot_id, project_id,
      status, waiting_reason, current_attempt_id, result_source_id, result_source_revision,
      artifacts_json, version, created_at, updated_at
    FROM exodus_work_items
  `;
  yield* sql`DROP TABLE exodus_work_items`;
  yield* sql`ALTER TABLE exodus_work_items_new RENAME TO exodus_work_items`;
  yield* sql`
    CREATE INDEX exodus_work_items_origin_idx
    ON exodus_work_items (origin_conversation_id, created_at, work_item_id)
  `;
  yield* sql`
    CREATE INDEX exodus_work_items_responsible_bot_idx
    ON exodus_work_items (responsible_bot_id, status, updated_at)
  `;
  yield* sql`
    CREATE INDEX exodus_work_items_current_attempt_idx
    ON exodus_work_items (current_attempt_id) WHERE current_attempt_id IS NOT NULL
  `;
  yield* sql`
    CREATE UNIQUE INDEX exodus_work_items_delivery_idx
    ON exodus_work_items (origin_delivery_id) WHERE origin_delivery_id IS NOT NULL
  `;
  yield* sql`
    CREATE UNIQUE INDEX exodus_work_items_workflow_step_idx
    ON exodus_work_items (workflow_run_id, workflow_step_name)
    WHERE workflow_run_id IS NOT NULL AND workflow_step_name IS NOT NULL
  `;
  yield* sql`
    CREATE TRIGGER exodus_work_items_preserve_invariants
    BEFORE UPDATE ON exodus_work_items
    WHEN NEW.work_item_id <> OLD.work_item_id
      OR NEW.origin_conversation_id IS NOT OLD.origin_conversation_id
      OR NEW.origin_binding_id IS NOT OLD.origin_binding_id
      OR NEW.origin_message_id IS NOT OLD.origin_message_id
      OR NEW.origin_initiator_kind <> OLD.origin_initiator_kind
      OR NEW.origin_initiator_bot_id IS NOT OLD.origin_initiator_bot_id
      OR NEW.origin_delivery_id IS NOT OLD.origin_delivery_id
      OR NEW.workflow_run_id IS NOT OLD.workflow_run_id
      OR NEW.workflow_step_name IS NOT OLD.workflow_step_name
      OR NEW.origin_audience_json <> OLD.origin_audience_json
      OR NEW.created_at <> OLD.created_at
      OR NEW.version < OLD.version
      OR (OLD.status = 'cancelled' AND NEW.status <> 'cancelled')
    BEGIN
      SELECT RAISE(ABORT, 'WorkItem origin and cancelled terminal state are immutable');
    END
  `;

  yield* sql`
    CREATE TABLE exodus_work_deliveries_new (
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
  `;
  yield* sql`
    INSERT INTO exodus_work_deliveries_new (
      delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id,
      kind, result_source_id, result_source_revision, published_at, ui_delivered_at,
      user_viewed_at, observed_by_run_id, observed_at, version
    )
    SELECT
      delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id,
      kind, result_source_id, result_source_revision, published_at, ui_delivered_at,
      user_viewed_at, observed_by_run_id, observed_at, version
    FROM exodus_work_deliveries
  `;
  yield* sql`DROP TABLE exodus_work_deliveries`;
  yield* sql`ALTER TABLE exodus_work_deliveries_new RENAME TO exodus_work_deliveries`;
  yield* sql`
    CREATE INDEX exodus_work_deliveries_work_item_idx
    ON exodus_work_deliveries (work_item_id, published_at, delivery_id)
  `;
  yield* sql`
    CREATE INDEX exodus_work_deliveries_target_idx
    ON exodus_work_deliveries (target_conversation_id, published_at, delivery_id)
  `;
  // SQLite skips composite FK verification whenever any target column is NULL.
  yield* sql`
    CREATE TRIGGER exodus_work_deliveries_verify_target
    BEFORE INSERT ON exodus_work_deliveries
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_work_items AS wi
      WHERE wi.work_item_id = NEW.work_item_id
        AND (
          (
            wi.origin_conversation_id IS NOT NULL
            AND wi.origin_binding_id IS NOT NULL
            AND NEW.target_conversation_id = wi.origin_conversation_id
            AND NEW.target_binding_id = wi.origin_binding_id
          )
          OR (
            wi.origin_conversation_id IS NULL
            AND wi.origin_binding_id IS NULL
            AND NEW.target_conversation_id IS NULL
            AND NEW.target_binding_id IS NULL
          )
        )
    )
    BEGIN
      SELECT RAISE(ABORT, 'WorkDelivery target must match conversational origin or stay null when detached');
    END
  `;
  yield* sql`
    CREATE TRIGGER exodus_work_deliveries_preserve_invariants
    BEFORE UPDATE ON exodus_work_deliveries
    WHEN NEW.delivery_id <> OLD.delivery_id
      OR NEW.work_item_id <> OLD.work_item_id
      OR NEW.attempt_id <> OLD.attempt_id
      OR NEW.target_conversation_id IS NOT OLD.target_conversation_id
      OR NEW.target_binding_id IS NOT OLD.target_binding_id
      OR NEW.kind <> OLD.kind
      OR NEW.result_source_id IS NOT OLD.result_source_id
      OR NEW.result_source_revision IS NOT OLD.result_source_revision
      OR NEW.published_at <> OLD.published_at
      OR NEW.version < OLD.version
      OR (OLD.ui_delivered_at IS NOT NULL AND NEW.ui_delivered_at IS NULL)
      OR (OLD.user_viewed_at IS NOT NULL AND NEW.user_viewed_at IS NULL)
      OR (OLD.observed_by_run_id IS NOT NULL AND (
        NEW.observed_by_run_id IS NULL OR NEW.observed_at IS NULL
      ))
    BEGIN
      SELECT RAISE(
        ABORT,
        'WorkDelivery identity, publication target, and monotonic receipts are immutable'
      );
    END
  `;

  const violations = yield* sql`PRAGMA foreign_key_check`;
  if (violations.length > 0) {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: `Exodus grant and disclosure schema migration detected ${violations.length} foreign key violation(s)`,
    });
  }
});
