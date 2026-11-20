const consumptionTable = (rangeKey: string) => `
  CREATE TABLE room_consumption_ledger (
    consumption_id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    binding_id TEXT NOT NULL,
    context_snapshot_id TEXT NOT NULL,
    native_request_id TEXT NOT NULL,
    turn INTEGER NOT NULL,
    step INTEGER NOT NULL,
    room_message_id TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    content_version INTEGER NOT NULL,
    fragment_ref TEXT NOT NULL,
    source_range_json TEXT NOT NULL,
    seq INTEGER NOT NULL,
    evidence_status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (binding_id, context_snapshot_id, native_request_id, step, source_ref, content_version, fragment_ref${rangeKey})
  );
`

export const ROOM_MIGRATION_SQL = `
  CREATE TABLE rooms (
    room_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    payload_digest TEXT NOT NULL,
    name TEXT NOT NULL,
    coordinator_bot_id TEXT,
    coordinator_role_version INTEGER NOT NULL,
    lifecycle_state TEXT NOT NULL,
    version INTEGER NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE room_members (
    room_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    status TEXT NOT NULL,
    role_version INTEGER NOT NULL,
    joined_at INTEGER NOT NULL,
    removed_at INTEGER,
    PRIMARY KEY (room_id, bot_id)
  );

  CREATE TABLE room_messages (
    room_message_id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    author_kind TEXT NOT NULL,
    author_id TEXT NOT NULL,
    reply_to_message_id TEXT,
    body TEXT NOT NULL,
    rich_anchors_json TEXT NOT NULL,
    content_version INTEGER NOT NULL,
    finality_state TEXT NOT NULL,
    binding_id TEXT,
    dsh_session_id TEXT,
    native_turn INTEGER,
    native_step INTEGER,
    native_attempt_id TEXT,
    native_message_id TEXT,
    dsh_source_ref TEXT,
    last_applied_native_seq INTEGER,
    last_applied_stream_cursor TEXT,
    delegation_chain_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (room_id, seq)
  );

  CREATE UNIQUE INDEX room_messages_binding_turn_step
    ON room_messages (room_id, binding_id, native_turn, native_step)
    WHERE binding_id IS NOT NULL AND native_turn IS NOT NULL AND native_step IS NOT NULL;

  CREATE UNIQUE INDEX room_messages_native_message
    ON room_messages (dsh_session_id, native_message_id)
    WHERE dsh_session_id IS NOT NULL AND native_message_id IS NOT NULL;

  CREATE TABLE room_send_requests (
    request_id TEXT PRIMARY KEY,
    payload_digest TEXT NOT NULL,
    room_id TEXT NOT NULL,
    room_message_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE room_deliveries (
    delivery_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL,
    room_id TEXT NOT NULL,
    room_message_id TEXT NOT NULL,
    recipient_bot_id TEXT NOT NULL,
    binding_id TEXT NOT NULL,
    dsh_session_id TEXT NOT NULL,
    native_request_id TEXT NOT NULL UNIQUE,
    payload_digest TEXT NOT NULL,
    coordinator_role_version INTEGER,
    snapshot_json TEXT NOT NULL,
    delivery_state TEXT NOT NULL,
    receipt_ref TEXT,
    retry_count INTEGER NOT NULL,
    lease_version INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (room_id, room_message_id, recipient_bot_id)
  );

  CREATE INDEX room_deliveries_request ON room_deliveries (request_id);

  CREATE TABLE room_message_read_state (
    room_id TEXT NOT NULL,
    room_message_id TEXT NOT NULL,
    seen_content_version INTEGER NOT NULL,
    seen_is_final INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (room_id, room_message_id)
  );

  CREATE TABLE room_bounded_summaries (
    summary_id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    from_seq INTEGER NOT NULL,
    to_seq INTEGER NOT NULL,
    source_message_ids_json TEXT NOT NULL,
    source_versions_json TEXT NOT NULL,
    correction_message_ids_json TEXT NOT NULL,
    authority_version INTEGER NOT NULL,
    generator_bot_id TEXT NOT NULL,
    model_contract_json TEXT NOT NULL,
    summary_text TEXT NOT NULL,
    invalidated INTEGER NOT NULL,
    invalidation_reason TEXT,
    created_at INTEGER NOT NULL
  );

  ${consumptionTable('')}

  CREATE TABLE room_delegation_chains (
    chain_id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    root_user_request_id TEXT NOT NULL,
    root_room_message_id TEXT NOT NULL,
    parent_chain_id TEXT,
    depth INTEGER NOT NULL,
    total_dispatches INTEGER NOT NULL,
    max_depth INTEGER NOT NULL,
    max_total_dispatches INTEGER NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
`

export const ROOM_AUTHORITY_MIGRATION_SQL = `
  ALTER TABLE room_consumption_ledger RENAME TO previous_room_consumption_ledger;
  ${consumptionTable(', source_range_json')}
  INSERT INTO room_consumption_ledger SELECT * FROM previous_room_consumption_ledger;
  DROP TABLE previous_room_consumption_ledger;

  ALTER TABLE outbox ADD COLUMN room_cancel_requested INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE room_publication_cutoffs (binding_id TEXT PRIMARY KEY, native_turn INTEGER NOT NULL);
  CREATE TABLE room_session_intents (
    session_id TEXT PRIMARY KEY, room_id TEXT NOT NULL, bot_id TEXT NOT NULL,
    room_version INTEGER NOT NULL, member_role_version INTEGER NOT NULL
  );

  CREATE TABLE room_replay_dependencies (
    binding_id TEXT NOT NULL, source_ref TEXT NOT NULL, content_version INTEGER NOT NULL, fragment_ref TEXT NOT NULL,
    PRIMARY KEY (binding_id, source_ref, content_version, fragment_ref)
  );

  UPDATE rooms SET coordinator_bot_id = NULL, coordinator_role_version = coordinator_role_version + 1,
    version = version + 1
  WHERE coordinator_bot_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM room_members m WHERE m.room_id = rooms.room_id AND m.bot_id = rooms.coordinator_bot_id AND m.status = 'active'
  );

  ${['INSERT', 'UPDATE OF coordinator_bot_id, room_id'].map((operation, index) => `
    CREATE TRIGGER room_coordinator_active_${index} BEFORE ${operation} ON rooms
    WHEN NEW.coordinator_bot_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM room_members WHERE room_id = NEW.room_id AND bot_id = NEW.coordinator_bot_id AND status = 'active'
    ) BEGIN SELECT RAISE(ABORT, 'room coordinator must be an active member'); END;
  `).join('')}

  CREATE TRIGGER room_coordinator_member_update BEFORE UPDATE OF status, room_id, bot_id ON room_members
  WHEN (NEW.status <> 'active' OR NEW.room_id <> OLD.room_id OR NEW.bot_id <> OLD.bot_id)
    AND EXISTS (SELECT 1 FROM rooms WHERE room_id = OLD.room_id AND coordinator_bot_id = OLD.bot_id)
  BEGIN SELECT RAISE(ABORT, 'handoff room coordinator before removing member'); END;

  CREATE TRIGGER room_coordinator_member_insert BEFORE INSERT ON room_members
  WHEN NEW.status <> 'active' AND EXISTS (SELECT 1 FROM rooms WHERE room_id = NEW.room_id AND coordinator_bot_id = NEW.bot_id)
  BEGIN SELECT RAISE(ABORT, 'room coordinator must be an active member'); END;

  CREATE TRIGGER room_coordinator_member_delete BEFORE DELETE ON room_members
  WHEN EXISTS (SELECT 1 FROM rooms WHERE room_id = OLD.room_id AND coordinator_bot_id = OLD.bot_id)
  BEGIN SELECT RAISE(ABORT, 'handoff room coordinator before removing member'); END;

  CREATE UNIQUE INDEX room_delegation_root ON room_delegation_chains (room_id, root_room_message_id)
    WHERE parent_chain_id IS NULL AND depth = 0;
`
