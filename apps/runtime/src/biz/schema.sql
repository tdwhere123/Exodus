-- Exodus business store (independent of Pi durable SQLite).
-- Product facts live here; Pi holds execution only.
-- Schema version is tracked in meta_schema (see migrate.ts).

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta_schema (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  version INTEGER NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rooms (
  room_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('dm', 'group', 'peer')),
  title TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'archived')) DEFAULT 'active',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS work_items (
  work_item_id TEXT PRIMARY KEY,
  room_id TEXT,
  title TEXT NOT NULL,
  goal_json TEXT NOT NULL,
  acceptance_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN (
    'draft', 'ready', 'running', 'waiting', 'review', 'succeeded', 'failed', 'cancelled'
  )),
  assignee_agent_id TEXT,
  assignment_epoch INTEGER NOT NULL DEFAULT 0,
  waiting_reason TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (room_id) REFERENCES rooms(room_id)
);

CREATE TABLE IF NOT EXISTS attempts (
  attempt_id TEXT PRIMARY KEY,
  work_item_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  config_revision TEXT NOT NULL,
  assignment_epoch INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN (
    'pending', 'running', 'waiting', 'succeeded', 'failed', 'cancelled', 'unknown'
  )),
  waiting_reason TEXT,
  pi_conversation_id TEXT,
  started_at TEXT,
  ended_at TEXT,
  summary TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (work_item_id) REFERENCES work_items(work_item_id)
);

CREATE TABLE IF NOT EXISTS approvals (
  approval_id TEXT PRIMARY KEY,
  work_item_id TEXT,
  attempt_id TEXT,
  action_kind TEXT NOT NULL,
  target_summary TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'pending', 'approved', 'rejected', 'expired', 'revoked'
  )),
  decision_note TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (work_item_id) REFERENCES work_items(work_item_id),
  FOREIGN KEY (attempt_id) REFERENCES attempts(attempt_id)
);

CREATE TABLE IF NOT EXISTS biz_messages (
  message_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  author_kind TEXT NOT NULL,
  author_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  work_item_id TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (room_id) REFERENCES rooms(room_id),
  FOREIGN KEY (work_item_id) REFERENCES work_items(work_item_id)
);

-- logical session (typically room delivery target) -> Pi conversation
CREATE TABLE IF NOT EXISTS session_map (
  logical_session_id TEXT PRIMARY KEY,
  pi_conversation_id TEXT NOT NULL UNIQUE,
  room_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'blocked', 'retired')),
  note TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (room_id) REFERENCES rooms(room_id)
);

-- WorkItem / Attempt -> Pi task (and optional conversation)
CREATE TABLE IF NOT EXISTS task_map (
  work_item_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  pi_task_id TEXT NOT NULL UNIQUE,
  pi_conversation_id TEXT,
  config_revision TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'blocked', 'retired')),
  note TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (work_item_id, attempt_id),
  FOREIGN KEY (work_item_id) REFERENCES work_items(work_item_id),
  FOREIGN KEY (attempt_id) REFERENCES attempts(attempt_id)
);

-- Outbox: delivery_id is the stable Pi requestId.
CREATE TABLE IF NOT EXISTS outbox (
  delivery_id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  logical_session_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'failed', 'blocked')),
  pi_submission_id TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (message_id, logical_session_id),
  FOREIGN KEY (message_id) REFERENCES biz_messages(message_id),
  FOREIGN KEY (logical_session_id) REFERENCES session_map(logical_session_id)
);

CREATE TABLE IF NOT EXISTS dedupe_registry (
  dedupe_key TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  content_fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (message_id) REFERENCES biz_messages(message_id)
);

CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox(status);
CREATE INDEX IF NOT EXISTS idx_outbox_session ON outbox(logical_session_id);
CREATE INDEX IF NOT EXISTS idx_messages_room_created ON biz_messages(room_id, created_at, message_id);
CREATE INDEX IF NOT EXISTS idx_work_items_status ON work_items(status);
CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status);
CREATE INDEX IF NOT EXISTS idx_attempts_work_item ON attempts(work_item_id);

-- Persistent agents (identity) and immutable config revisions (EX domain: agent-registry).
-- agent_id is stable across model changes; config lives only in revisions.
CREATE TABLE IF NOT EXISTS agents (
  agent_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'archived')) DEFAULT 'active',
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  current_config_revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_config_revisions (
  agent_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  model_ref TEXT NOT NULL,
  thinking_profile TEXT NOT NULL,
  instructions TEXT NOT NULL,
  enabled_skill_ids TEXT NOT NULL,
  tool_policy_ref TEXT,
  resource_profile_ref TEXT,
  default_workspace_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, revision),
  FOREIGN KEY (agent_id) REFERENCES agents(agent_id)
);

CREATE INDEX IF NOT EXISTS idx_agents_status ON agents(status);
CREATE INDEX IF NOT EXISTS idx_agents_default ON agents(is_default) WHERE is_default = 1;
CREATE INDEX IF NOT EXISTS idx_agent_revisions_agent ON agent_config_revisions(agent_id);
