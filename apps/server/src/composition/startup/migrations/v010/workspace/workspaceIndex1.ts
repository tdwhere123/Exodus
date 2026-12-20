// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const workspaceIndex1Ddl = [
  `CREATE INDEX exodus_projects_workspace_root_idx ON exodus_projects(workspace_root, deleted_at)`,
  `CREATE INDEX idx_task_folders_real_root ON task_folders (real_root)`,
  `CREATE INDEX idx_auth_pairing_links_active ON auth_pairing_links(revoked_at, consumed_at, expires_at)`,
  `CREATE INDEX idx_auth_sessions_active ON auth_sessions(revoked_at, expires_at, issued_at)`,
  `CREATE INDEX workflow_runs_status ON workflow_runs (status, updated_at)`,
  `CREATE INDEX workflow_runs_parent ON workflow_runs (parent_run_id)`,
  `CREATE UNIQUE INDEX workflow_runs_key ON workflow_runs (workflow, idempotency_key)`,
  `CREATE INDEX workflow_runs_unpruned ON workflow_runs (ended_at)
    WHERE ended_at IS NOT NULL AND engine_pruned_at IS NULL
  `,
  `CREATE INDEX workflow_waits_key ON workflow_waits (workflow, key)`,
  `CREATE INDEX workflow_mail_address ON workflow_mail (address)`,
];
