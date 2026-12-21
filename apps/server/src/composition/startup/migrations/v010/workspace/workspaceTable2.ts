// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const workspaceTable2Ddl = [
  `CREATE TABLE workflow_run_references (
      run_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      key TEXT NOT NULL,
      address_json TEXT NOT NULL,
      title TEXT NOT NULL,
      url TEXT,
      state TEXT,
      steps_json TEXT NOT NULL,
      origin TEXT NOT NULL,
      noted_at TEXT NOT NULL,
      PRIMARY KEY (run_id, kind, key)
    )`,
  `CREATE TABLE remote_worker_accept_claims (
      receipt_key TEXT PRIMARY KEY NOT NULL,
      peer_client_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      project_root TEXT NOT NULL,
      payload_digest TEXT NOT NULL,
      rejection TEXT CHECK (rejection IN ('denied', 'unavailable'))
    ) STRICT
  `,
  `CREATE TABLE inbound_peer_worker_grants (
      grant_id TEXT PRIMARY KEY NOT NULL,
      peer_session_id TEXT NOT NULL,
      delegated_alias TEXT NOT NULL CHECK (length(delegated_alias) BETWEEN 1 AND 256),
      project_id TEXT NOT NULL CHECK (length(project_id) > 0),
      project_root TEXT NOT NULL CHECK (length(project_root) > 0),
      profile_json TEXT NOT NULL CHECK (json_valid(profile_json)),
      status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      approved_by_session_id TEXT NOT NULL,
      revoked_by_session_id TEXT,
      revoked_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (peer_session_id, delegated_alias, project_id),
      CHECK (
        (status = 'active' AND revoked_by_session_id IS NULL AND revoked_at IS NULL)
        OR (status = 'revoked' AND revoked_by_session_id IS NOT NULL AND revoked_at IS NOT NULL)
      )
    ) STRICT
  `,
  `CREATE TABLE inbound_peer_worker_runs (
      run_id TEXT PRIMARY KEY NOT NULL,
      binding_id TEXT NOT NULL UNIQUE,
      thread_id TEXT NOT NULL UNIQUE,
      receipt_key TEXT NOT NULL UNIQUE,
      provider_instance_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('starting', 'running', 'waiting', 'completed', 'failed', 'cancelled')),
      snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
      receipt_json TEXT NOT NULL CHECK (json_valid(receipt_json)),
      created_at TEXT NOT NULL,
      completed_at TEXT
    ) STRICT
  `,
];
