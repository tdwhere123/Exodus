export const IMPORT_MIGRATION_SQL = `
  CREATE TABLE import_tool_grants (
    tool TEXT PRIMARY KEY NOT NULL,
    authorization TEXT NOT NULL,
    root_path TEXT,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE import_scans (
    scan_id TEXT PRIMARY KEY NOT NULL,
    request_id TEXT NOT NULL UNIQUE,
    payload_digest TEXT NOT NULL,
    tool TEXT NOT NULL,
    state TEXT NOT NULL,
    root_path TEXT,
    reason TEXT,
    started_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE import_scan_candidates (
    scan_id TEXT NOT NULL REFERENCES import_scans (scan_id),
    ord INTEGER NOT NULL,
    session_key TEXT NOT NULL,
    tool TEXT NOT NULL,
    project_label TEXT NOT NULL,
    title TEXT NOT NULL,
    preview_json TEXT NOT NULL,
    status TEXT NOT NULL,
    message_count INTEGER,
    started_at INTEGER,
    ended_at INTEGER,
    source_path TEXT,
    file_inode TEXT,
    file_size INTEGER,
    prefix_sha256 TEXT,
    line_count INTEGER,
    redaction_count INTEGER NOT NULL DEFAULT 0,
    redaction_version INTEGER NOT NULL DEFAULT 1,
    record_digest TEXT,
    PRIMARY KEY (scan_id, session_key)
  );

  CREATE INDEX import_scan_candidates_ord ON import_scan_candidates (scan_id, ord);

  CREATE TABLE import_ledger_sources (
    session_key TEXT PRIMARY KEY NOT NULL,
    tool TEXT NOT NULL,
    source_ref TEXT NOT NULL UNIQUE,
    source_path TEXT,
    file_inode TEXT,
    last_byte_offset INTEGER NOT NULL DEFAULT 0,
    last_prefix_sha256 TEXT,
    last_line_count INTEGER NOT NULL DEFAULT 0,
    last_record_digest TEXT NOT NULL,
    redaction_version INTEGER NOT NULL DEFAULT 1,
    withdrawn_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE import_batches (
    batch_id TEXT PRIMARY KEY NOT NULL,
    request_id TEXT NOT NULL UNIQUE,
    payload_digest TEXT NOT NULL,
    scan_id TEXT NOT NULL REFERENCES import_scans (scan_id),
    authorized_bot_id TEXT NOT NULL,
    parsed_sessions INTEGER,
    submitted_sources INTEGER,
    formed_memories INTEGER,
    processing_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE import_batch_items (
    batch_id TEXT NOT NULL REFERENCES import_batches (batch_id),
    ord INTEGER NOT NULL,
    session_key TEXT NOT NULL,
    state TEXT NOT NULL,
    processing_json TEXT NOT NULL,
    source_ref TEXT,
    reason TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (batch_id, session_key)
  );

  CREATE INDEX import_batch_items_ord ON import_batch_items (batch_id, ord);

  CREATE TABLE import_cancel_requests (
    request_id TEXT PRIMARY KEY NOT NULL,
    batch_id TEXT NOT NULL REFERENCES import_batches (batch_id),
    created_at INTEGER NOT NULL
  );
`
