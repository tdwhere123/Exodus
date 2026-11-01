-- Exodus business store (independent of Pi durable SQLite).
-- Product facts live here; Pi holds execution only.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS biz_documents (
  doc_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  body_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS biz_messages (
  message_id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (doc_id) REFERENCES biz_documents(doc_id)
);

-- logical target session -> Pi conversation mapping
CREATE TABLE IF NOT EXISTS session_map (
  logical_session_id TEXT PRIMARY KEY,
  pi_conversation_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('active', 'blocked', 'retired')),
  note TEXT,
  updated_at TEXT NOT NULL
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
  created_at TEXT NOT NULL,
  FOREIGN KEY (message_id) REFERENCES biz_messages(message_id)
);

CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox(status);
CREATE INDEX IF NOT EXISTS idx_outbox_session ON outbox(logical_session_id);
