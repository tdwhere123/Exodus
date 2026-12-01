import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const createRoomSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_rooms (
      room_id TEXT PRIMARY KEY CHECK (length(trim(room_id)) > 0),
      conversation_id TEXT NOT NULL UNIQUE REFERENCES exodus_conversations(conversation_id),
      name TEXT NOT NULL CHECK (length(trim(name)) > 0),
      coordinator_bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      project_id TEXT CHECK (project_id IS NULL OR length(trim(project_id)) > 0),
      next_seq INTEGER NOT NULL DEFAULT 1 CHECK (next_seq >= 1),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      conversation_kind TEXT GENERATED ALWAYS AS ('room') VIRTUAL,
      FOREIGN KEY (conversation_id, conversation_kind)
        REFERENCES exodus_conversations(conversation_id, kind)
    ) STRICT
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_rooms_verify_conversation
    BEFORE INSERT ON exodus_rooms
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_conversations
      WHERE conversation_id = NEW.conversation_id
        AND kind = 'room'
        AND room_id = NEW.room_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'Room must bind to a room conversation with matching room_id');
    END
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_rooms_preserve_invariants
    BEFORE UPDATE ON exodus_rooms
    WHEN NEW.room_id <> OLD.room_id
      OR NEW.conversation_id <> OLD.conversation_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.next_seq < OLD.next_seq
      OR NEW.revision < OLD.revision
      OR (NEW.coordinator_bot_id <> OLD.coordinator_bot_id AND NOT EXISTS (
        SELECT 1 FROM exodus_room_members
        WHERE room_id = NEW.room_id
          AND bot_id = NEW.coordinator_bot_id
          AND status = 'active'
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Room identity is immutable and coordinator must remain an active member');
    END
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_room_members (
      room_id TEXT NOT NULL REFERENCES exodus_rooms(room_id),
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      status TEXT NOT NULL CHECK (status IN ('active', 'removed')),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      joined_at TEXT NOT NULL,
      removed_at TEXT CHECK (removed_at IS NULL OR length(trim(removed_at)) > 0),
      updated_at TEXT NOT NULL,
      CHECK ((removed_at IS NOT NULL) = (status = 'removed')),
      PRIMARY KEY (room_id, bot_id)
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_room_members_bot_idx
    ON exodus_room_members (bot_id, status, room_id)
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_room_members_preserve_invariants
    BEFORE UPDATE ON exodus_room_members
    WHEN NEW.room_id <> OLD.room_id
      OR NEW.bot_id <> OLD.bot_id
      OR NEW.joined_at <> OLD.joined_at
      OR NEW.revision < OLD.revision
      OR (NEW.status = 'removed' AND EXISTS (
        SELECT 1 FROM exodus_rooms
        WHERE room_id = NEW.room_id AND coordinator_bot_id = NEW.bot_id
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Room member identity is immutable and active coordinator cannot be removed without a successor');
    END
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_room_messages (
      message_id TEXT PRIMARY KEY CHECK (length(trim(message_id)) > 0),
      room_id TEXT NOT NULL REFERENCES exodus_rooms(room_id),
      seq INTEGER NOT NULL CHECK (seq >= 1),
      author_kind TEXT NOT NULL CHECK (author_kind IN ('user', 'bot', 'system')),
      author_bot_id TEXT REFERENCES exodus_bots(bot_id),
      source_id TEXT NOT NULL UNIQUE REFERENCES exodus_source_refs(source_id),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      publication_status TEXT NOT NULL CHECK (
        publication_status IN ('publishing', 'committed', 'interrupted', 'deleted')
      ),
      reply_to_message_id TEXT REFERENCES exodus_room_messages(message_id),
      mentions_json TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(mentions_json) AND json_type(mentions_json) = 'array'
      ),
      body_text TEXT NOT NULL,
      native_thread_id TEXT CHECK (native_thread_id IS NULL OR length(trim(native_thread_id)) > 0),
      native_run_id TEXT CHECK (native_run_id IS NULL OR length(trim(native_run_id)) > 0),
      native_message_id TEXT CHECK (native_message_id IS NULL OR length(trim(native_message_id)) > 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK ((author_bot_id IS NOT NULL) = (author_kind = 'bot')),
      CHECK (native_run_id IS NULL OR native_thread_id IS NOT NULL),
      UNIQUE (room_id, seq),
      UNIQUE (room_id, message_id),
      FOREIGN KEY (room_id, reply_to_message_id)
        REFERENCES exodus_room_messages(room_id, message_id)
    ) STRICT
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_room_messages_verify_source
    BEFORE INSERT ON exodus_room_messages
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_source_refs
      WHERE source_id = NEW.source_id
        AND owner_kind = 'room'
        AND owner_id = NEW.room_id
        AND native_kind = 'room_message'
        AND native_scope_id = NEW.room_id
        AND native_id = NEW.message_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'Room message source_id must reference a room_message SourceRef owned by the same Room and message');
    END
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_room_messages_preserve_invariants
    BEFORE UPDATE ON exodus_room_messages
    WHEN NEW.message_id <> OLD.message_id
      OR NEW.room_id <> OLD.room_id
      OR NEW.seq <> OLD.seq
      OR NEW.source_id <> OLD.source_id
      OR NEW.author_kind <> OLD.author_kind
      OR NEW.author_bot_id IS NOT OLD.author_bot_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.revision < OLD.revision
      OR (OLD.publication_status = 'deleted' AND NEW.publication_status <> 'deleted')
      OR (OLD.publication_status = 'interrupted' AND NEW.publication_status IN ('publishing', 'committed'))
    BEGIN
      SELECT RAISE(ABORT, 'Room message identity, seq, source, author, and terminal statuses are immutable');
    END
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_recipient_deliveries (
      delivery_id TEXT PRIMARY KEY CHECK (length(trim(delivery_id)) > 0),
      room_id TEXT NOT NULL REFERENCES exodus_rooms(room_id),
      message_id TEXT NOT NULL REFERENCES exodus_room_messages(message_id),
      message_revision INTEGER NOT NULL CHECK (message_revision >= 1),
      recipient_bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      binding_generation INTEGER NOT NULL CHECK (binding_generation >= 1),
      command_id TEXT NOT NULL UNIQUE CHECK (length(trim(command_id)) > 0),
      status TEXT NOT NULL CHECK (
        status IN ('accepted', 'dispatching', 'native_accepted', 'rejected', 'unknown', 'cancelled')
      ),
      frozen_input_json TEXT NOT NULL CHECK (
        json_valid(frozen_input_json) AND json_type(frozen_input_json) = 'object'
      ),
      native_thread_id TEXT CHECK (native_thread_id IS NULL OR length(trim(native_thread_id)) > 0),
      native_run_id TEXT CHECK (native_run_id IS NULL OR length(trim(native_run_id)) > 0),
      error_code TEXT CHECK (error_code IS NULL OR length(trim(error_code)) > 0),
      error_message TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (status <> 'native_accepted' OR native_thread_id IS NOT NULL),
      CHECK (native_run_id IS NULL OR native_thread_id IS NOT NULL),
      UNIQUE (message_id, recipient_bot_id),
      FOREIGN KEY (room_id, message_id)
        REFERENCES exodus_room_messages(room_id, message_id)
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_recipient_deliveries_room_message_idx
    ON exodus_recipient_deliveries (room_id, message_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_recipient_deliveries_binding_status_idx
    ON exodus_recipient_deliveries (binding_id, status)
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_recipient_deliveries_preserve_invariants
    BEFORE UPDATE ON exodus_recipient_deliveries
    WHEN NEW.delivery_id <> OLD.delivery_id
      OR NEW.room_id <> OLD.room_id
      OR NEW.message_id <> OLD.message_id
      OR NEW.recipient_bot_id <> OLD.recipient_bot_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.version < OLD.version
      OR NEW.retry_count < OLD.retry_count
    BEGIN
      SELECT RAISE(ABORT, 'Recipient delivery identity, target, and monotonic counters are immutable');
    END
  `;
});
