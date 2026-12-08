import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Attempts reference work items. Defer those checks across the rebuild.
  yield* sql`PRAGMA defer_foreign_keys = ON`;

  yield* sql`
    CREATE TEMP TABLE exodus_work_items_placement_backup AS
    SELECT work_item_id, title, goal, completion_condition,
           origin_conversation_id, origin_binding_id, origin_message_id,
           origin_initiator_kind, origin_initiator_bot_id, origin_delivery_id,
           workflow_run_id, workflow_step_name, origin_audience_json,
           responsible_bot_id, project_id, status, waiting_reason, rejection_reason,
           causal_root_id, causal_depth, current_attempt_id, result_source_id,
           result_source_revision, artifacts_json, version, created_at, updated_at
    FROM exodus_work_items
  `;
  yield* sql`DROP TABLE exodus_work_items`;
  yield* sql`
    CREATE TABLE exodus_work_items (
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
  `;
  yield* sql`
    INSERT INTO exodus_work_items (
      work_item_id, title, goal, completion_condition,
      origin_conversation_id, origin_binding_id, origin_message_id,
      origin_initiator_kind, origin_initiator_bot_id, origin_delivery_id,
      workflow_run_id, workflow_step_name, origin_audience_json,
      responsible_bot_id, project_id, target_environment_id, remote_project_id,
      workspace_strategy, status, waiting_reason, rejection_reason,
      causal_root_id, causal_depth, current_attempt_id, result_source_id,
      result_source_revision, artifacts_json, version, created_at, updated_at
    )
    SELECT work_item_id, title, goal, completion_condition,
           origin_conversation_id, origin_binding_id, origin_message_id,
           origin_initiator_kind, origin_initiator_bot_id, origin_delivery_id,
           workflow_run_id, workflow_step_name, origin_audience_json,
           responsible_bot_id, project_id, 'local', NULL, 'project_root',
           status, waiting_reason, rejection_reason, causal_root_id, causal_depth,
           current_attempt_id, result_source_id, result_source_revision,
           artifacts_json, version, created_at, updated_at
    FROM exodus_work_items_placement_backup
  `;
  yield* sql`DROP TABLE exodus_work_items_placement_backup`;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_work_items_origin_idx
    ON exodus_work_items (origin_conversation_id, created_at, work_item_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_work_items_responsible_bot_idx
    ON exodus_work_items (responsible_bot_id, status, updated_at)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_work_items_current_attempt_idx
    ON exodus_work_items (current_attempt_id) WHERE current_attempt_id IS NOT NULL
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS exodus_work_items_delivery_idx
    ON exodus_work_items (origin_delivery_id) WHERE origin_delivery_id IS NOT NULL
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS exodus_work_items_workflow_step_idx
    ON exodus_work_items (workflow_run_id, workflow_step_name)
    WHERE workflow_run_id IS NOT NULL AND workflow_step_name IS NOT NULL
  `;
  yield* sql`DROP TRIGGER IF EXISTS exodus_work_items_preserve_invariants`;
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
      OR NEW.causal_depth <> OLD.causal_depth
      OR (OLD.causal_root_id IS NOT NULL AND NEW.causal_root_id IS NOT OLD.causal_root_id)
      OR NEW.target_environment_id <> OLD.target_environment_id
      OR NEW.remote_project_id IS NOT OLD.remote_project_id
      OR NEW.workspace_strategy <> OLD.workspace_strategy
      OR NEW.created_at <> OLD.created_at
      OR NEW.version < OLD.version
      OR (OLD.status IN ('cancelled', 'rejected') AND NEW.status <> OLD.status)
    BEGIN
      SELECT RAISE(ABORT, 'WorkItem origin, placement, causal lineage, and terminal states are immutable');
    END
  `;

  yield* sql`
    ALTER TABLE exodus_work_attempts
    ADD COLUMN target_environment_id TEXT NOT NULL DEFAULT 'local'
  `;
  yield* sql`ALTER TABLE exodus_work_attempts ADD COLUMN remote_project_id TEXT`;
  yield* sql`
    ALTER TABLE exodus_work_attempts
    ADD COLUMN workspace_strategy TEXT NOT NULL DEFAULT 'project_root'
  `;
  yield* sql`ALTER TABLE exodus_work_attempts ADD COLUMN dispatch_receipt_key TEXT`;
  yield* sql`ALTER TABLE exodus_work_attempts ADD COLUMN remote_run_json TEXT`;
  yield* sql`
    ALTER TABLE exodus_work_attempts
    ADD COLUMN completion_wake TEXT NOT NULL DEFAULT 'origin'
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS exodus_work_attempts_dispatch_receipt_idx
    ON exodus_work_attempts (dispatch_receipt_key)
    WHERE dispatch_receipt_key IS NOT NULL
  `;

  yield* sql`
    CREATE TABLE exodus_host_grant_requests (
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
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_host_grant_requests_work_idx
    ON exodus_host_grant_requests (work_item_id, status)
  `;

  yield* sql`
    CREATE TABLE exodus_fork_remote_focus (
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
  `;

  yield* sql`
    CREATE TABLE exodus_remote_worker_leases (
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
  `;

  yield* sql`
    CREATE TABLE exodus_remote_worker_returns (
      return_id TEXT PRIMARY KEY CHECK (length(trim(return_id)) > 0),
      attempt_id TEXT NOT NULL REFERENCES exodus_work_attempts(attempt_id),
      kind TEXT NOT NULL CHECK (kind IN ('approval', 'question')),
      audience TEXT NOT NULL CHECK (audience IN ('user', 'bot')),
      prompt TEXT NOT NULL CHECK (length(trim(prompt)) > 0),
      created_at TEXT NOT NULL
    ) STRICT
  `;
});
