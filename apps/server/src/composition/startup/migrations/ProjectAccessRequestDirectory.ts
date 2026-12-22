import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const projectAccessRequestDirectoryDdl = [
  `DROP TRIGGER IF EXISTS exodus_project_grant_requests_preserve_invariants`,
  `CREATE TABLE exodus_project_grant_requests_next (
      request_id TEXT PRIMARY KEY CHECK (length(trim(request_id)) > 0),
      target_kind TEXT NOT NULL CHECK (target_kind IN ('worker_dispatch', 'main_project_switch', 'project_access')),
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      project_id TEXT CHECK (project_id IS NULL OR length(trim(project_id)) > 0),
      requested_workspace_root TEXT CHECK (requested_workspace_root IS NULL OR length(trim(requested_workspace_root)) > 0),
      requested_access TEXT CHECK (requested_access IS NULL OR requested_access IN ('read', 'work')),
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
      CHECK ((status = 'pending') = (decided_at IS NULL)),
      CHECK (project_id IS NOT NULL OR (target_kind = 'project_access' AND requested_workspace_root IS NOT NULL)),
      CHECK (target_kind <> 'project_access' OR (conversation_id IS NOT NULL AND requested_workspace_root IS NOT NULL))
    ) STRICT`,
  `INSERT INTO exodus_project_grant_requests_next (
      request_id, target_kind, bot_id, project_id, requested_workspace_root, requested_access,
      conversation_id, work_item_id, status, pending_payload_json, reason, decided_at,
      version, created_at, updated_at
    )
    SELECT
      request_id, target_kind, bot_id, project_id, NULL, NULL,
      conversation_id, work_item_id, status, pending_payload_json, reason, decided_at,
      version, created_at, updated_at
    FROM exodus_project_grant_requests`,
  `DROP TABLE exodus_project_grant_requests`,
  `ALTER TABLE exodus_project_grant_requests_next RENAME TO exodus_project_grant_requests`,
  `CREATE UNIQUE INDEX exodus_project_grant_requests_pending_work_idx
    ON exodus_project_grant_requests (work_item_id)
    WHERE status = 'pending' AND work_item_id IS NOT NULL`,
  `CREATE INDEX exodus_project_grant_requests_status_idx
    ON exodus_project_grant_requests (status, updated_at)`,
  `CREATE INDEX exodus_project_grant_requests_scope_idx
    ON exodus_project_grant_requests (bot_id, project_id, status)`,
  `CREATE INDEX exodus_project_grant_requests_directory_idx
    ON exodus_project_grant_requests (bot_id, conversation_id, requested_workspace_root, status)
    WHERE target_kind = 'project_access'`,
  `CREATE TRIGGER exodus_project_grant_requests_preserve_invariants
    BEFORE UPDATE ON exodus_project_grant_requests
    WHEN NEW.request_id <> OLD.request_id
      OR NEW.target_kind <> OLD.target_kind
      OR NEW.bot_id <> OLD.bot_id
      OR (
        NEW.project_id IS NOT OLD.project_id AND NOT (
          OLD.target_kind = 'project_access'
          AND OLD.project_id IS NULL
          AND OLD.status = 'pending'
          AND NEW.status = 'approved'
          AND NEW.project_id IS NOT NULL
        )
      )
      OR NEW.requested_workspace_root IS NOT OLD.requested_workspace_root
      OR NEW.requested_access IS NOT OLD.requested_access
      OR NEW.conversation_id IS NOT OLD.conversation_id
      OR NEW.work_item_id IS NOT OLD.work_item_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.version <= OLD.version
      OR (OLD.status <> 'pending' AND (
        NEW.status <> OLD.status OR NEW.decided_at IS NOT OLD.decided_at
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Project grant request identity, version monotonicity, and terminal decision are immutable');
    END`,
] as const;

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const ddl of projectAccessRequestDirectoryDdl) yield* sql.unsafe(ddl);
});
