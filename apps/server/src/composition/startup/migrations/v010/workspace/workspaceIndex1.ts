// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const workspaceIndex1Ddl = [
  `CREATE INDEX idx_task_folders_real_root ON task_folders (real_root)`,
  `CREATE INDEX idx_auth_pairing_links_active ON auth_pairing_links(revoked_at, consumed_at, expires_at)`,
  `CREATE INDEX idx_auth_sessions_active ON auth_sessions(revoked_at, expires_at, issued_at)`,
  `CREATE INDEX idx_scheduled_tasks_due ON scheduled_tasks (next_run_at, task_id)
    WHERE enabled = 1 AND next_run_at IS NOT NULL AND last_run_status <> 'running'
  `,
  `CREATE INDEX idx_scheduled_tasks_project_updated
    ON scheduled_tasks (project_id, updated_at DESC, task_id DESC)
  `,
  `CREATE INDEX idx_scheduled_tasks_list ON scheduled_tasks (created_at DESC, task_id ASC)
  `,
  `CREATE INDEX idx_scheduled_task_webhook_deliveries_task ON scheduled_task_webhook_deliveries(task_id, received_at)`,
  `CREATE INDEX idx_scheduled_task_webhook_relay_deliveries_seen ON scheduled_task_webhook_relay_deliveries(seen_at)`,
  `CREATE INDEX idx_webhook_replay_expiry ON scheduled_task_webhook_replay_keys(expires_at)`,
  `CREATE INDEX idx_webhook_replay_delivery ON scheduled_task_webhook_replay_keys(delivery_id)`,
  `CREATE INDEX idx_webhook_pending_due ON scheduled_task_webhook_pending(state, due_at)`,
  `CREATE UNIQUE INDEX idx_webhook_pending_key ON scheduled_task_webhook_pending(task_id, coalesce_key) WHERE state = 'pending'`,
  `CREATE INDEX workflow_runs_status ON workflow_runs (status, updated_at)`,
  `CREATE INDEX workflow_runs_parent ON workflow_runs (parent_run_id)`,
  `CREATE UNIQUE INDEX workflow_runs_key ON workflow_runs (workflow, idempotency_key)`,
  `CREATE INDEX workflow_runs_unpruned ON workflow_runs (ended_at)
    WHERE ended_at IS NOT NULL AND engine_pruned_at IS NULL
  `,
  `CREATE INDEX workflow_waits_key ON workflow_waits (workflow, key)`,
  `CREATE INDEX workflow_mail_address ON workflow_mail (address)`,
];
