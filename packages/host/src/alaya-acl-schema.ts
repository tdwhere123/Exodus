export const ALAYA_ACL_MIGRATION_SQL = `
  CREATE TABLE alaya_authority (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    grant_version INTEGER NOT NULL
  );
  INSERT INTO alaya_authority VALUES (1, 0);

  CREATE TABLE alaya_sources (
    source_ref TEXT NOT NULL,
    source_version INTEGER NOT NULL,
    content_digest TEXT NOT NULL,
    channel TEXT NOT NULL CHECK (channel IN ('main', 'room', 'fork', 'import')),
    container_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    author_json TEXT NOT NULL,
    author_bot_id TEXT,
    audience_scope TEXT NOT NULL CHECK (audience_scope IN ('agent_private', 'room_shared', 'user_imported')),
    owner_bot_id TEXT,
    room_id TEXT,
    workspace_id TEXT NOT NULL,
    alaya_source_id TEXT,
    alaya_root_id TEXT,
    occurrence_id TEXT NOT NULL,
    excerpt_text TEXT NOT NULL,
    privacy_state TEXT NOT NULL DEFAULT 'active' CHECK (privacy_state IN ('active', 'archived', 'erased')),
    PRIMARY KEY (source_ref, source_version),
    UNIQUE (channel, container_id, message_id, source_version)
  );
  CREATE INDEX alaya_sources_owner ON alaya_sources (owner_bot_id, audience_scope);
  CREATE INDEX alaya_sources_room_author ON alaya_sources (room_id, author_bot_id);

  CREATE TABLE alaya_source_grants (
    source_ref TEXT NOT NULL,
    grantee_kind TEXT NOT NULL CHECK (grantee_kind IN ('bot', 'room')),
    grantee_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('active', 'suspended', 'revoked')),
    grant_version INTEGER NOT NULL,
    reason TEXT,
    PRIMARY KEY (source_ref, grantee_kind, grantee_id)
  );
  CREATE INDEX alaya_grants_grantee ON alaya_source_grants (grantee_kind, grantee_id, state);
  CREATE TABLE alaya_grant_revocations (
    source_ref TEXT NOT NULL,
    grantee_kind TEXT NOT NULL,
    grantee_id TEXT NOT NULL,
    grant_version INTEGER NOT NULL,
    PRIMARY KEY (source_ref, grantee_kind, grantee_id)
  );

  CREATE TABLE alaya_source_observers (
    source_ref TEXT NOT NULL,
    source_version INTEGER NOT NULL,
    bot_id TEXT NOT NULL,
    PRIMARY KEY (source_ref, source_version, bot_id),
    FOREIGN KEY (source_ref, source_version) REFERENCES alaya_sources (source_ref, source_version)
  );

  CREATE TABLE alaya_memory_index (
    workspace_id TEXT NOT NULL,
    memory_ref TEXT NOT NULL,
    scope_kind TEXT NOT NULL CHECK (scope_kind IN ('bot', 'room_shared')),
    scope_id TEXT NOT NULL,
    source_versions_json TEXT NOT NULL,
    PRIMARY KEY (workspace_id, memory_ref)
  );

  CREATE TABLE alaya_work_delegations (
    delegation_id TEXT PRIMARY KEY,
    payload_digest TEXT NOT NULL,
    work_item_id TEXT NOT NULL,
    caller_bot_id TEXT NOT NULL,
    target_bot_id TEXT NOT NULL,
    target_binding_id TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    source_version INTEGER NOT NULL,
    excerpt_text TEXT NOT NULL,
    room_id TEXT,
    retired INTEGER NOT NULL DEFAULT 0 CHECK (retired IN (0, 1))
  );
  CREATE INDEX alaya_delegation_target ON alaya_work_delegations (target_binding_id, work_item_id);

  CREATE TABLE alaya_context_snapshots (
    snapshot_id TEXT PRIMARY KEY,
    binding_id TEXT NOT NULL,
    dsh_session_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    native_request_id TEXT NOT NULL,
    turn INTEGER NOT NULL,
    step INTEGER NOT NULL,
    committed_at INTEGER NOT NULL,
    evidence_json TEXT NOT NULL,
    entries_json TEXT NOT NULL,
    UNIQUE (dsh_session_id, native_request_id, turn, step)
  );
  CREATE INDEX alaya_context_by_binding ON alaya_context_snapshots (binding_id, turn DESC, step DESC);
  CREATE TABLE alaya_private_purges (
    bot_id TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK (state IN ('pending', 'unknown_pending_reconcile', 'completed')),
    detail TEXT
  );

  CREATE TABLE alaya_room_replay_fences (
    room_id TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    grant_version INTEGER NOT NULL,
    PRIMARY KEY (room_id, source_ref)
  );
  CREATE TABLE alaya_room_clean_sessions (
    binding_id TEXT PRIMARY KEY REFERENCES session_bindings (binding_id)
  );

  ALTER TABLE room_replay_dependencies ADD COLUMN grant_version INTEGER NOT NULL DEFAULT 0;

  CREATE TRIGGER alaya_room_member_removed AFTER UPDATE OF status ON room_members
  WHEN OLD.status = 'active' AND NEW.status <> 'active'
  BEGIN
    UPDATE alaya_authority SET grant_version = grant_version + 1 WHERE id = 1;
    INSERT INTO alaya_room_replay_fences
      SELECT NEW.room_id, 'room:' || room_id || ':msg:' || room_message_id,
        (SELECT grant_version FROM alaya_authority WHERE id = 1)
      FROM room_messages WHERE room_id = NEW.room_id AND author_kind = 'bot' AND author_id = NEW.bot_id
      ON CONFLICT (room_id, source_ref) DO UPDATE SET grant_version = excluded.grant_version;
    INSERT INTO alaya_grant_revocations
      SELECT source_ref, 'bot', NEW.bot_id, (SELECT grant_version FROM alaya_authority WHERE id = 1)
      FROM alaya_sources WHERE room_id = NEW.room_id
      ON CONFLICT DO UPDATE SET grant_version = excluded.grant_version;
    UPDATE alaya_work_delegations SET retired = 1, excerpt_text = ''
      WHERE (caller_bot_id = NEW.bot_id OR target_bot_id = NEW.bot_id) AND (
        work_item_id IN (SELECT work_item_id FROM work_items WHERE json_extract(audience_scope_json, '$.roomId') = NEW.room_id)
        OR source_ref IN (SELECT source_ref FROM alaya_sources WHERE room_id = NEW.room_id)
      );
  END;

  CREATE TRIGGER alaya_room_author_tombstoned AFTER UPDATE OF author_kind ON room_messages
  WHEN OLD.author_kind <> 'deleted_bot_tombstone' AND NEW.author_kind = 'deleted_bot_tombstone'
  BEGIN
    UPDATE alaya_authority SET grant_version = grant_version + 1 WHERE id = 1;
    INSERT INTO alaya_room_replay_fences VALUES (NEW.room_id, 'room:' || NEW.room_id || ':msg:' || NEW.room_message_id,
      (SELECT grant_version FROM alaya_authority WHERE id = 1))
      ON CONFLICT (room_id, source_ref) DO UPDATE SET grant_version = excluded.grant_version;
  END;

  CREATE TRIGGER alaya_room_archived AFTER UPDATE OF lifecycle_state ON rooms
  WHEN OLD.lifecycle_state = 'active' AND NEW.lifecycle_state <> 'active'
  BEGIN
    UPDATE alaya_authority SET grant_version = grant_version + 1 WHERE id = 1;
    INSERT INTO alaya_grant_revocations
      SELECT source_ref, 'room', NEW.room_id, (SELECT grant_version FROM alaya_authority WHERE id = 1)
      FROM alaya_sources WHERE room_id = NEW.room_id
      ON CONFLICT DO UPDATE SET grant_version = excluded.grant_version;
  END;

  CREATE TRIGGER alaya_room_summary_invalidated AFTER UPDATE OF invalidated ON room_bounded_summaries
  WHEN OLD.invalidated = 0 AND NEW.invalidated = 1
  BEGIN
    UPDATE alaya_authority SET grant_version = grant_version + 1 WHERE id = 1;
  END;

  CREATE TRIGGER alaya_import_source_withdrawn AFTER UPDATE OF withdrawn_at ON import_ledger_sources
  WHEN OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL
  BEGIN
    UPDATE alaya_authority SET grant_version = grant_version + 1 WHERE id = 1;
    UPDATE alaya_work_delegations SET retired = 1, excerpt_text = ''
      WHERE source_ref IN (SELECT source_ref FROM alaya_sources WHERE channel = 'import'
        AND (source_ref = NEW.source_ref OR container_id IN (NEW.session_key, NEW.source_ref)));
  END;

  CREATE TRIGGER alaya_import_tool_revoked AFTER UPDATE OF authorization, root_path ON import_tool_grants
  WHEN OLD.authorization = 'granted' AND (NEW.authorization <> 'granted' OR NEW.root_path IS NOT OLD.root_path)
  BEGIN
    UPDATE alaya_authority SET grant_version = grant_version + 1 WHERE id = 1;
    UPDATE alaya_source_grants SET state = 'revoked', reason = 'import authorization changed',
      grant_version = (SELECT grant_version FROM alaya_authority WHERE id = 1)
      WHERE state <> 'revoked' AND source_ref IN (
        SELECT s.source_ref FROM alaya_sources s JOIN import_ledger_sources l
          ON l.source_ref = s.source_ref OR s.container_id IN (l.session_key, l.source_ref)
        WHERE l.tool = NEW.tool AND s.channel = 'import');
    INSERT INTO alaya_grant_revocations
      SELECT g.source_ref, g.grantee_kind, g.grantee_id, g.grant_version
      FROM alaya_source_grants g JOIN alaya_authority a ON a.grant_version = g.grant_version
      WHERE a.id = 1 AND g.state = 'revoked'
      ON CONFLICT DO UPDATE SET grant_version = excluded.grant_version;
    UPDATE alaya_work_delegations SET retired = 1, excerpt_text = ''
      WHERE source_ref IN (SELECT g.source_ref FROM alaya_source_grants g JOIN alaya_authority a ON a.grant_version = g.grant_version
        WHERE a.id = 1 AND g.state = 'revoked');
  END;
`
