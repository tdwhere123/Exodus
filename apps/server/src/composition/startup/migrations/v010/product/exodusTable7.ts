// Folded from release migrations 2–27 into the 0.1.0 baseline.
export const exodusTable7Ddl = [
  `CREATE TABLE exodus_external_collection_health (
    subscription_id TEXT PRIMARY KEY REFERENCES exodus_observation_subscriptions(subscription_id) ON DELETE CASCADE,
    collection_generation INTEGER NOT NULL CHECK (collection_generation >= 1),
    account_generation INTEGER NOT NULL CHECK (account_generation >= 1),
    last_success_at TEXT,
    last_failure_at TEXT,
    failure TEXT CHECK (failure IN ('auth_failed','rate_limited','unavailable')), last_complete_at TEXT,
    CHECK (last_success_at IS NOT NULL OR (failure IS NOT NULL AND last_failure_at IS NOT NULL)),
    CHECK (failure IS NULL OR last_failure_at IS NOT NULL)
  ) STRICT`,
  `CREATE TABLE exodus_external_mcp_servers (
    server_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    credential_ref_json TEXT CHECK (credential_ref_json IS NULL OR json_valid(credential_ref_json)),
    version INTEGER NOT NULL CHECK (version >= 1),
    state TEXT NOT NULL CHECK (state IN ('unchecked','available','authorization_required','unavailable','disconnected')),
    checked_at TEXT,
    valid_until TEXT,
    tools_json TEXT NOT NULL CHECK (json_valid(tools_json)), oauth_json TEXT CHECK (oauth_json IS NULL OR json_valid(oauth_json)), local_project_id TEXT, local_root TEXT,
    CHECK ((state = 'available') = (valid_until IS NOT NULL)),
    CHECK (state = 'available' OR tools_json = '[]'),
    CHECK (state <> 'disconnected' OR credential_ref_json IS NULL)
  ) STRICT`,
  `CREATE TABLE exodus_external_mcp_grants (
    server_id TEXT NOT NULL REFERENCES exodus_external_mcp_servers(server_id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id) ON DELETE CASCADE,
    tool_name TEXT NOT NULL,
    signature TEXT NOT NULL, delegated_workers INTEGER NOT NULL DEFAULT 0 CHECK (delegated_workers IN (0,1)), automation INTEGER NOT NULL DEFAULT 0 CHECK (automation IN (0,1)), ask_every_time INTEGER NOT NULL DEFAULT 0 CHECK (ask_every_time IN (0,1)),
    PRIMARY KEY (server_id, bot_id, tool_name)
  ) STRICT`,
  `CREATE TABLE exodus_managed_skills (
    skill_id TEXT PRIMARY KEY CHECK (skill_id GLOB 'managed:*'),
    name TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 64),
    description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 512),
    release TEXT NOT NULL CHECK (length(release) BETWEEN 1 AND 64),
    digest TEXT NOT NULL CHECK (length(digest) = 64),
    document TEXT NOT NULL CHECK (length(CAST(document AS BLOB)) BETWEEN 1 AND 32768),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    version INTEGER NOT NULL CHECK (version >= 1),
    updated_at TEXT NOT NULL CHECK (length(updated_at) > 0)
  , files_json TEXT
    CHECK (files_json IS NULL OR (json_valid(files_json) AND json_array_length(files_json) BETWEEN 1 AND 32)), native_package TEXT CHECK (native_package IS NULL OR json_valid(native_package))) STRICT`,
  `CREATE TABLE exodus_inbox_notification_archive (
    owner_scope TEXT NOT NULL CHECK (owner_scope = 'local-desktop-owner'),
    delivery_id TEXT NOT NULL REFERENCES exodus_observation_deliveries(delivery_id) ON DELETE CASCADE,
    event_id TEXT NOT NULL REFERENCES exodus_observation_events(event_id) ON DELETE CASCADE,
    source_id TEXT NOT NULL REFERENCES exodus_source_refs(source_id) ON DELETE CASCADE,
    source_revision INTEGER NOT NULL CHECK (source_revision >= 1),
    collection_generation INTEGER NOT NULL CHECK (collection_generation >= 1),
    revision INTEGER NOT NULL CHECK (revision >= 1),
    archived_at TEXT,
    PRIMARY KEY (owner_scope, delivery_id)
  ) STRICT`,
  `CREATE TABLE exodus_document_extensions (
    extension_id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL CHECK (revision > 0),
    installed_digest TEXT,
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)), origin TEXT,
    CHECK (enabled = 0 OR installed_digest IS NOT NULL),
    FOREIGN KEY (extension_id, installed_digest)
      REFERENCES exodus_document_packages(extension_id, digest)
  ) STRICT`,
  `CREATE TABLE exodus_document_packages (
    digest TEXT PRIMARY KEY CHECK (length(digest) = 64),
    extension_id TEXT NOT NULL REFERENCES exodus_document_extensions(extension_id),
    version TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('local', 'personal')),
    document TEXT NOT NULL CHECK (length(CAST(document AS BLOB)) BETWEEN 1 AND 65536),
    withdrawn INTEGER NOT NULL DEFAULT 0 CHECK (withdrawn IN (0, 1)),
    UNIQUE (extension_id, version),
    UNIQUE (extension_id, digest)
  ) STRICT`,
  `CREATE TABLE exodus_document_grants (
    extension_id TEXT NOT NULL REFERENCES exodus_document_extensions(extension_id),
    bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id) ON DELETE CASCADE, valid_from INTEGER NOT NULL DEFAULT 1 CHECK(valid_from > 0),
    PRIMARY KEY (extension_id, bot_id)
  ) STRICT`,
  `CREATE TABLE exodus_workbench_documents (
    document_id TEXT PRIMARY KEY,
    owner_bot_id TEXT NOT NULL,
    title TEXT NOT NULL,
    project_id TEXT,
    project_root TEXT,
    pending_digest TEXT,
    updated_at TEXT NOT NULL, folder TEXT, trash_token TEXT, trash_identity TEXT,
    CHECK ((project_id IS NULL) = (project_root IS NULL))
  )`,
  `CREATE TABLE exodus_workbench_shares (
    document_id TEXT NOT NULL REFERENCES exodus_workbench_documents(document_id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL,
    project_revision INTEGER,
    PRIMARY KEY (document_id,bot_id)
  )`,
  `CREATE TABLE exodus_matters (
    matter_id TEXT PRIMARY KEY,
    version INTEGER NOT NULL CHECK(version>0),
    status TEXT NOT NULL CHECK(status IN ('active','paused','ongoing','completed')),
    draft_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE exodus_matter_shares (
    matter_id TEXT NOT NULL REFERENCES exodus_matters(matter_id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
    text_json TEXT NOT NULL,
    document_ids_json TEXT NOT NULL, snapshot_id TEXT, suggestion_json TEXT,
    PRIMARY KEY(matter_id,bot_id)
  )`,
  `CREATE TABLE exodus_extension_requests (
    request_id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected')),
    UNIQUE(run_id,digest)
  )`,
  `CREATE TABLE exodus_extension_catalog_heads (
    origin TEXT PRIMARY KEY,
    sequence INTEGER NOT NULL CHECK(sequence >= 0),
    digest TEXT NOT NULL
  ) STRICT`,
  `CREATE TABLE exodus_workbench_origins (
    document_id TEXT NOT NULL REFERENCES exodus_workbench_documents(document_id) ON DELETE CASCADE,
    source_id TEXT NOT NULL, revision INTEGER NOT NULL, digest TEXT NOT NULL,
    UNIQUE(source_id,revision)
  )`,
  `CREATE TABLE exodus_workbench_versions (
    document_id TEXT NOT NULL REFERENCES exodus_workbench_documents(document_id) ON DELETE CASCADE,
    digest TEXT NOT NULL, contents TEXT NOT NULL, captured_at TEXT NOT NULL,
    PRIMARY KEY(document_id,digest)
  )`,
  `CREATE TABLE exodus_document_reply_edits (
  run_id TEXT PRIMARY KEY, document_id TEXT NOT NULL,
  before_digest TEXT NOT NULL, after_digest TEXT NOT NULL,
  FOREIGN KEY(document_id,before_digest) REFERENCES exodus_workbench_versions(document_id,digest),
  FOREIGN KEY(document_id,after_digest) REFERENCES exodus_workbench_versions(document_id,digest)
 )`,
  `CREATE TABLE exodus_local_subject (
    owner TEXT PRIMARY KEY CHECK(owner='user'),
    subject_id TEXT NOT NULL CHECK(length(subject_id)=32)
  ) WITHOUT ROWID`,
  `CREATE TABLE exodus_matter_receipts (
    matter_id TEXT NOT NULL REFERENCES exodus_matters(matter_id) ON DELETE CASCADE,
    source_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    version INTEGER NOT NULL,
    title TEXT NOT NULL,
    goal TEXT NOT NULL,
    next TEXT NOT NULL,
    PRIMARY KEY(matter_id, version)
  ) STRICT`,
  `CREATE TABLE exodus_workbench_revision_intents (
    document_id TEXT PRIMARY KEY REFERENCES exodus_workbench_documents(document_id) ON DELETE CASCADE,
    intent_id TEXT NOT NULL,
    before_digest TEXT NOT NULL,
    after_digest TEXT NOT NULL,
    reply_run_id TEXT,
    conflicts_json TEXT,
    completed_mtime_ns TEXT
  )`,
  `CREATE TABLE exodus_observation_collector_backoff (
      subscription_id TEXT PRIMARY KEY REFERENCES exodus_observation_subscriptions(subscription_id) ON DELETE CASCADE,
      subscription_version INTEGER NOT NULL,
      account_generation INTEGER,
      not_before_ms INTEGER NOT NULL
    ) STRICT`,
] as const;

export const exodusIndex2Ddl = [
  `CREATE INDEX exodus_matter_receipt_source ON exodus_matter_receipts(source_id,revision)`,
  `CREATE UNIQUE INDEX exodus_matter_snapshot ON exodus_matter_shares(snapshot_id)`,
  `CREATE INDEX extension_requests_conversation ON exodus_extension_requests(conversation_id)`,
  `CREATE INDEX idx_exodus_inbox_notification_archived
    ON exodus_inbox_notification_archive (owner_scope, archived_at DESC, delivery_id DESC)
    WHERE archived_at IS NOT NULL`,
  `CREATE UNIQUE INDEX workbench_personal_path ON exodus_workbench_documents(owner_bot_id,title) WHERE project_id IS NULL`,
  `CREATE UNIQUE INDEX workbench_project_path ON exodus_workbench_documents(project_root,title) WHERE project_id IS NOT NULL`,
] as const;
