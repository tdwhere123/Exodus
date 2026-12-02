import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const createWorkSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS "exodus_work_items" (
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

  yield* createWorkItemIndexes;
  const [causalColumn] = yield* sql`
    SELECT 1 FROM pragma_table_info('exodus_work_items') WHERE name = 'causal_depth'
  `;
  // Legacy repair can also run after 019 rebuilt WorkItems with stronger invariants.
  yield* (causalColumn === undefined ? createLegacyWorkItemGuard : createCausalWorkItemGuard);

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_work_attempts (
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
      updated_at TEXT NOT NULL,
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
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS exodus_work_attempts_delegated_task_idx
    ON exodus_work_attempts (delegated_task_id) WHERE delegated_task_id IS NOT NULL
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS exodus_work_attempts_run_idx
    ON exodus_work_attempts (run_id) WHERE run_id IS NOT NULL
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_work_attempts_preserve_invariants
    BEFORE UPDATE ON exodus_work_attempts
    WHEN NEW.attempt_id <> OLD.attempt_id
      OR NEW.work_item_id <> OLD.work_item_id
      OR NEW.attempt_ordinal <> OLD.attempt_ordinal
      OR NEW.binding_id <> OLD.binding_id
      OR NEW.child_thread_id <> OLD.child_thread_id
      OR NEW.launch_mode <> OLD.launch_mode
      OR NEW.parent_run_id IS NOT OLD.parent_run_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.version < OLD.version
      OR (OLD.run_id IS NOT NULL AND NEW.run_id IS NOT OLD.run_id)
      OR (OLD.phase = 'result_committed' AND (
        NEW.phase <> 'result_committed'
        OR NEW.terminal_outcome IS NOT OLD.terminal_outcome
        OR NEW.is_archived_late_result <> OLD.is_archived_late_result
      ))
    BEGIN
      SELECT RAISE(
        ABORT,
        'WorkAttempt identity, confirmed RunId, and committed terminal outcome are immutable'
      );
    END
  `;

  // Publication to the frozen origin, UI delivery, user view, and parent Run observation stay separate.
  yield* sql`
    CREATE TABLE IF NOT EXISTS "exodus_work_deliveries" (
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
    CREATE INDEX IF NOT EXISTS exodus_work_deliveries_work_item_idx
    ON exodus_work_deliveries (work_item_id, published_at, delivery_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_work_deliveries_target_idx
    ON exodus_work_deliveries (target_conversation_id, published_at, delivery_id)
  `;
  // SQLite skips composite FK verification whenever any target column is NULL.
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_work_deliveries_verify_target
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
    CREATE TRIGGER IF NOT EXISTS exodus_work_deliveries_preserve_invariants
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
});

export const createWorkItemIndexes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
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
});

const createLegacyWorkItemGuard = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_work_items_preserve_invariants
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
});

export const createCausalWorkItemGuard = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_work_items_preserve_invariants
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
      OR NEW.created_at <> OLD.created_at
      OR NEW.version < OLD.version
      OR (OLD.status IN ('cancelled', 'rejected') AND NEW.status <> OLD.status)
    BEGIN
      SELECT RAISE(ABORT, 'WorkItem origin, causal lineage, and terminal states are immutable');
    END
  `;
});
