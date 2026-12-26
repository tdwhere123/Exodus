import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const historicalScratchProjectIdsCte = `
  WITH scratch_pseudo_projects(project_id) AS (
    SELECT p.project_id
    FROM exodus_projects p
    WHERE p.title IN ('No project', 'Scratch')
      AND EXISTS (
          SELECT 1
          FROM exodus_threads t
          JOIN exodus_execution_bindings b ON b.thread_id = t.thread_id
          WHERE b.project_id IS NULL
            AND json_extract(t.payload_json, '$.projectId') = p.project_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM exodus_execution_bindings b WHERE b.project_id = p.project_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM exodus_threads t
        WHERE json_extract(t.payload_json, '$.projectId') = p.project_id
          AND NOT EXISTS (
            SELECT 1 FROM exodus_execution_bindings b
            WHERE b.thread_id = t.thread_id AND b.project_id IS NULL
          )
      )
  )
`;

const nativeThreadWorkspaceDdl = [
  `CREATE TABLE exodus_threads_next (
      thread_id TEXT PRIMARY KEY NOT NULL,
      payload_json TEXT NOT NULL CHECK (json_extract(payload_json, '$.id') IS thread_id),
      workspace_kind TEXT GENERATED ALWAYS AS (
        COALESCE(
          json_extract(payload_json, '$.workspace.kind'),
          CASE WHEN json_extract(payload_json, '$.projectId') IS NULL THEN 'scratch' ELSE 'project' END
        )
      ) STORED NOT NULL CHECK (workspace_kind IN ('scratch', 'project')),
      project_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.projectId')) STORED,
      title TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.title')) STORED NOT NULL,
      interaction_mode TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.interactionMode')) STORED NOT NULL,
      active_provider_thread_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.activeProviderThreadId')) STORED,
      created_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.createdAt')) STORED NOT NULL,
      updated_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.updatedAt')) STORED NOT NULL,
      archived_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.archivedAt')) STORED,
      deleted_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.deletedAt')) STORED,
      provider_instance_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.providerInstanceId')) STORED,
      CHECK (
        (workspace_kind = 'scratch' AND project_id IS NULL)
        OR (workspace_kind = 'project' AND project_id IS NOT NULL AND length(trim(project_id)) > 0)
      )
    )`,
  `${historicalScratchProjectIdsCte}
    INSERT INTO exodus_threads_next (thread_id, payload_json)
    SELECT
      t.thread_id,
      CASE
        WHEN json_extract(t.payload_json, '$.projectId') IS NULL
          OR json_extract(t.payload_json, '$.projectId') IN (SELECT project_id FROM scratch_pseudo_projects)
        THEN json_set(
          t.payload_json,
          '$.projectId',
          json('null'),
          '$.workspace',
          json_object('kind', 'scratch')
        )
        ELSE json_set(
          t.payload_json,
          '$.workspace',
          json_object('kind', 'project', 'projectId', json_extract(t.payload_json, '$.projectId'))
        )
      END
    FROM exodus_threads t`,
  `${historicalScratchProjectIdsCte}
    DELETE FROM exodus_projects
    WHERE project_id IN (SELECT project_id FROM scratch_pseudo_projects)
      AND project_id NOT IN (
        SELECT project_id FROM exodus_threads_next WHERE project_id IS NOT NULL
      )`,
  `DROP TABLE exodus_threads`,
  `ALTER TABLE exodus_threads_next RENAME TO exodus_threads`,
  `CREATE INDEX exodus_threads_project_updated_idx
    ON exodus_threads(project_id, updated_at)
    WHERE project_id IS NOT NULL`,
  `CREATE INDEX exodus_threads_workspace_kind_updated_idx
    ON exodus_threads(workspace_kind, updated_at)`,
  `CREATE INDEX exodus_threads_subagent_result_idx
    ON exodus_threads(
      thread_id, json_extract(payload_json, '$.lineage.parentThreadId')
    )
    WHERE CASE WHEN json_valid(payload_json) THEN
      json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent'
      AND json_extract(payload_json, '$.lineage.parentThreadId') IS NOT NULL
      AND json_extract(payload_json, '$.forkedFrom.type') = 'node'
      ELSE 0 END`,
  `CREATE INDEX exodus_threads_worktree_path_idx
    ON exodus_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END
    )`,
  `CREATE INDEX exodus_threads_root_thread_idx
    ON exodus_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.rootThreadId') END
    )`,
  `CREATE INDEX exodus_threads_active_shell_idx
    ON exodus_threads(
      updated_at,
      thread_id,
      project_id,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.relationshipToParent') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.parentThreadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.rootThreadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.sideChat') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledOverride') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledAt') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.pinnedAt') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.pinOrderKey') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.snoozedUntil') END,
      CASE WHEN json_valid(payload_json) THEN json_type(payload_json, '$.pullRequests[0]') END
    )
    WHERE deleted_at IS NULL AND archived_at IS NULL`,
  `CREATE INDEX exodus_threads_worktree_path_key_idx
    ON exodus_threads(
      CASE WHEN json_valid(payload_json)
        THEN lower(rtrim(replace(trim(json_extract(payload_json, '$.worktreePath')), '\\', '/'), '/'))
      END
    )`,
] as const;

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const ddl of nativeThreadWorkspaceDdl) yield* sql.unsafe(ddl);
});
