import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const rebuildWorkItems = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TEMP TABLE exodus_work_items_backup AS
    SELECT work_item_id, title, goal, completion_condition,
           origin_conversation_id, origin_binding_id, origin_message_id,
           origin_initiator_kind, origin_initiator_bot_id, origin_delivery_id,
           workflow_run_id, workflow_step_name, origin_audience_json,
           responsible_bot_id, project_id, status, waiting_reason,
           current_attempt_id, result_source_id, result_source_revision,
           artifacts_json, version, created_at, updated_at
    FROM exodus_work_items
  `;

  yield* sql`
    UPDATE exodus_work_attempts
    SET phase = 'result_committed', terminal_outcome = 'cancelled',
        failure_reason = 'Retired user-initiated Worker cancelled during migration',
        version = version + 1
    WHERE phase <> 'result_committed' AND work_item_id IN (
      SELECT work_item_id FROM exodus_work_items_backup WHERE origin_initiator_kind = 'user'
    )
  `;
  yield* sql`
    UPDATE exodus_work_items_backup
    SET status = 'cancelled', waiting_reason = NULL, version = version + 1
    WHERE origin_initiator_kind = 'user' AND status IN ('open', 'running', 'waiting')
  `;
  yield* sql`DROP TABLE exodus_work_items`;

  yield* sql`
    CREATE TABLE "exodus_work_items" (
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
      status TEXT NOT NULL CHECK (
        status IN ('open', 'running', 'completed', 'cancelled', 'waiting', 'rejected')
      ),
      waiting_reason TEXT CHECK (
        waiting_reason IS NULL
        OR waiting_reason IN ('failed', 'user_decision', 'unknown_outcome', 'project_grant_approval')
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
      responsible_bot_id, project_id, status, waiting_reason,
      rejection_reason, causal_root_id, causal_depth,
      current_attempt_id, result_source_id, result_source_revision,
      artifacts_json, version, created_at, updated_at
    )
    SELECT work_item_id, title, goal, completion_condition,
           origin_conversation_id, origin_binding_id, origin_message_id,
           CASE WHEN origin_initiator_kind = 'user' THEN 'bot' ELSE origin_initiator_kind END,
           CASE WHEN origin_initiator_kind = 'user' THEN responsible_bot_id ELSE origin_initiator_bot_id END,
           origin_delivery_id, workflow_run_id, workflow_step_name, origin_audience_json,
           responsible_bot_id, project_id, status, waiting_reason,
           NULL, NULL, 0,
           current_attempt_id, result_source_id, result_source_revision,
           artifacts_json, version, created_at, updated_at
    FROM exodus_work_items_backup
  `;

  yield* sql`DROP TABLE exodus_work_items_backup`;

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

const rebuildSourceRefs = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(exodus_source_refs)`;
  if (!columns.some(({ name }) => name === "metadata_json")) {
    yield* sql`ALTER TABLE exodus_source_refs ADD COLUMN metadata_json TEXT`;
  }

  yield* sql`
    CREATE TEMP TABLE exodus_source_refs_backup AS
    SELECT source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
           author_kind, author_bot_id, revision, digest, publication_status, created_at,
           deleted_at, metadata_json
    FROM exodus_source_refs
  `;

  yield* sql`DROP TABLE exodus_source_refs`;

  yield* sql`
    CREATE TABLE "exodus_source_refs" (
      source_id TEXT PRIMARY KEY,
      owner_kind TEXT NOT NULL CHECK (owner_kind IN ('bot_private', 'room', 'project', 'restricted_work', 'user_private')),
      owner_id TEXT NOT NULL CHECK (owner_kind <> 'user_private' OR owner_id = 'user'),
      native_kind TEXT NOT NULL CHECK (
        native_kind IN ('thread_message', 'room_message', 'project_file', 'work_artifact', 'environment_event', 'automation_report')
      ),
      native_scope_id TEXT NOT NULL,
      native_id TEXT NOT NULL,
      owner_bot_id TEXT GENERATED ALWAYS AS (CASE WHEN owner_kind = 'bot_private' THEN owner_id END)
        VIRTUAL REFERENCES exodus_bots(bot_id),
      author_kind TEXT NOT NULL CHECK (author_kind IN ('bot', 'user', 'system')),
      author_bot_id TEXT REFERENCES exodus_bots(bot_id),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      digest TEXT NOT NULL,
      publication_status TEXT NOT NULL CHECK (publication_status IN ('committed', 'interrupted')),
      created_at TEXT NOT NULL,
      deleted_at TEXT,
      metadata_json TEXT CHECK (
        metadata_json IS NULL OR CASE
          WHEN length(metadata_json) <= 4096 AND instr(metadata_json, char(0)) = 0
            AND json_valid(metadata_json)
          THEN json_type(metadata_json) = 'object'
          ELSE 0
        END
      ),
      CHECK ((author_bot_id IS NOT NULL) = (author_kind = 'bot')),
      CHECK (native_kind <> 'room_message' OR (owner_kind = 'room' AND owner_id = native_scope_id)),
      UNIQUE (native_kind, native_scope_id, native_id)
    ) STRICT, WITHOUT ROWID
  `;

  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at,
      deleted_at, metadata_json
    )
    SELECT source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
           author_kind, author_bot_id, revision, digest, publication_status, created_at,
           deleted_at, metadata_json
    FROM exodus_source_refs_backup
  `;

  yield* sql`DROP TABLE exodus_source_refs_backup`;

  yield* sql`CREATE INDEX exodus_source_refs_owner_idx ON exodus_source_refs(owner_kind, owner_id)`;
  yield* sql`CREATE INDEX exodus_source_refs_author_idx ON exodus_source_refs(author_bot_id)`;
  yield* sql`
    CREATE TRIGGER exodus_source_refs_preserve_identity
    BEFORE UPDATE ON exodus_source_refs
    WHEN NEW.source_id <> OLD.source_id
      OR NEW.owner_kind <> OLD.owner_kind OR NEW.owner_id <> OLD.owner_id
      OR NEW.native_kind <> OLD.native_kind OR NEW.native_scope_id <> OLD.native_scope_id
      OR NEW.native_id <> OLD.native_id OR NEW.author_kind <> OLD.author_kind
      OR NEW.author_bot_id IS NOT OLD.author_bot_id OR NEW.created_at <> OLD.created_at
      OR NEW.revision < OLD.revision
      OR (NEW.revision = OLD.revision AND (
        NEW.digest <> OLD.digest OR NEW.publication_status <> OLD.publication_status
        OR NEW.metadata_json IS NOT OLD.metadata_json
      ))
      OR (OLD.deleted_at IS NOT NULL AND (
        NEW.deleted_at IS NOT OLD.deleted_at OR NEW.revision <> OLD.revision
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Source identity and tombstones are immutable, and body changes require a new revision');
    END
  `;
  yield* sql`
    CREATE TRIGGER exodus_source_refs_preserve_rows
    BEFORE DELETE ON exodus_source_refs
    BEGIN
      SELECT RAISE(ABORT, 'Source rows must be retained');
    END
  `;
  yield* sql`
    CREATE TRIGGER exodus_source_refs_disallow_replacement
    BEFORE INSERT ON exodus_source_refs
    WHEN EXISTS (SELECT 1 FROM exodus_source_refs WHERE source_id = NEW.source_id)
      OR EXISTS (
        SELECT 1 FROM exodus_source_refs
        WHERE native_kind = NEW.native_kind AND native_scope_id = NEW.native_scope_id
          AND native_id = NEW.native_id
      )
    BEGIN
      SELECT RAISE(ABORT, 'Source rows must be retained');
    END
  `;
});

const createProjectGrantRequests = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE exodus_project_grant_requests (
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
  `;

  yield* sql`
    CREATE UNIQUE INDEX exodus_project_grant_requests_pending_work_idx
    ON exodus_project_grant_requests (work_item_id)
    WHERE status = 'pending' AND work_item_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX exodus_project_grant_requests_status_idx
    ON exodus_project_grant_requests (status, updated_at)
  `;
  yield* sql`
    CREATE INDEX exodus_project_grant_requests_scope_idx
    ON exodus_project_grant_requests (bot_id, project_id, status)
  `;

  yield* sql`
    CREATE TRIGGER exodus_project_grant_requests_preserve_invariants
    BEFORE UPDATE ON exodus_project_grant_requests
    WHEN NEW.request_id <> OLD.request_id
      OR NEW.target_kind <> OLD.target_kind
      OR NEW.bot_id <> OLD.bot_id
      OR NEW.project_id <> OLD.project_id
      OR NEW.conversation_id IS NOT OLD.conversation_id
      OR NEW.work_item_id IS NOT OLD.work_item_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.version <= OLD.version
      OR (OLD.status <> 'pending' AND (
        NEW.status <> OLD.status OR NEW.decided_at IS NOT OLD.decided_at
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Project grant request identity, version monotonicity, and terminal decision are immutable');
    END
  `;
});

const createAutomationReports = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    ALTER TABLE exodus_observation_rules
    ADD COLUMN report_target_conversation_id TEXT REFERENCES exodus_conversations(conversation_id)
  `;

  yield* sql`
    CREATE TABLE exodus_automation_reports (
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
  `;

  yield* sql`
    CREATE UNIQUE INDEX exodus_automation_reports_delivery_target_idx
    ON exodus_automation_reports (delivery_id, target_conversation_id)
  `;
  yield* sql`
    CREATE INDEX exodus_automation_reports_target_idx
    ON exodus_automation_reports (target_conversation_id, created_at, report_id)
  `;

  yield* sql`
    CREATE TRIGGER exodus_automation_reports_preserve_invariants
    BEFORE UPDATE ON exodus_automation_reports
    WHEN NEW.report_id <> OLD.report_id
      OR NEW.rule_id <> OLD.rule_id
      OR NEW.delivery_id <> OLD.delivery_id
      OR NEW.work_item_id IS NOT OLD.work_item_id
      OR NEW.target_conversation_id <> OLD.target_conversation_id
      OR NEW.responsible_bot_id IS NOT OLD.responsible_bot_id
      OR NEW.author_label <> OLD.author_label
      OR NEW.source_id <> OLD.source_id
      OR NEW.source_revision < OLD.source_revision
      OR NEW.created_at <> OLD.created_at
      OR NEW.version < OLD.version
    BEGIN
      SELECT RAISE(ABORT, 'Automation report identity, source binding, and monotonic versioning are immutable');
    END
  `;
});

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA defer_foreign_keys = ON`;
  yield* rebuildSourceRefs;
  yield* rebuildWorkItems;
  yield* createProjectGrantRequests;
  yield* createAutomationReports;
});
