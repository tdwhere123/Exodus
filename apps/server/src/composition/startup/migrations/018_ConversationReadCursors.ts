import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE exodus_conversation_read_cursors (
      conversation_id TEXT PRIMARY KEY REFERENCES exodus_conversations(conversation_id),
      conversation_kind TEXT NOT NULL CHECK (conversation_kind IN ('main', 'room', 'fork')),
      anchor_binding_id TEXT REFERENCES exodus_execution_bindings(binding_id),
      anchor_turn_item_id TEXT CHECK (
        anchor_turn_item_id IS NULL OR length(trim(anchor_turn_item_id)) > 0
      ),
      anchor_message_id TEXT CHECK (
        anchor_message_id IS NULL OR length(trim(anchor_message_id)) > 0
      ),
      anchor_effective_time_ms INTEGER CHECK (
        anchor_effective_time_ms IS NULL OR anchor_effective_time_ms >= 0
      ),
      read_ahead_anchors_json TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(read_ahead_anchors_json) AND json_type(read_ahead_anchors_json) = 'array'
      ),
      room_id TEXT REFERENCES exodus_rooms(room_id),
      room_committed_seq INTEGER CHECK (room_committed_seq IS NULL OR room_committed_seq >= 0),
      room_message_id TEXT,
      room_read_ahead_seqs_json TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(room_read_ahead_seqs_json) AND json_type(room_read_ahead_seqs_json) = 'array'
      ),
      last_device_source TEXT CHECK (
        last_device_source IS NULL OR length(trim(last_device_source)) > 0
      ),
      cursor_version INTEGER NOT NULL CHECK (cursor_version >= 1),
      marked_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (conversation_id, conversation_kind)
        REFERENCES exodus_conversations(conversation_id, kind),
      FOREIGN KEY (room_id, room_message_id)
        REFERENCES exodus_room_messages(room_id, message_id),
      CHECK (
        (
          conversation_kind = 'room'
          AND room_id IS NOT NULL
          AND room_committed_seq IS NOT NULL
          AND (room_committed_seq > 0 OR room_message_id IS NULL)
          AND anchor_binding_id IS NULL
          AND anchor_turn_item_id IS NULL
          AND anchor_message_id IS NULL
          AND anchor_effective_time_ms IS NULL
          AND read_ahead_anchors_json = '[]'
        )
        OR (
          conversation_kind IN ('main', 'fork')
          AND room_id IS NULL
          AND room_committed_seq IS NULL
          AND room_message_id IS NULL
          AND room_read_ahead_seqs_json = '[]'
          AND (
            (
              anchor_binding_id IS NULL
              AND anchor_turn_item_id IS NULL
              AND anchor_message_id IS NULL
              AND anchor_effective_time_ms IS NULL
            )
            OR (
              anchor_binding_id IS NOT NULL
              AND anchor_turn_item_id IS NOT NULL
              AND anchor_effective_time_ms IS NOT NULL
            )
          )
        )
      )
    ) STRICT
  `;

  yield* sql`
    CREATE INDEX exodus_conversation_read_cursors_room_idx
    ON exodus_conversation_read_cursors (room_id)
    WHERE room_id IS NOT NULL
  `;

  yield* sql`
    CREATE TRIGGER exodus_conversation_read_cursors_verify_targets_insert
    BEFORE INSERT ON exodus_conversation_read_cursors
    WHEN (
      NEW.conversation_kind = 'room'
      AND NOT EXISTS (
        SELECT 1 FROM exodus_rooms
        WHERE room_id = NEW.room_id
          AND conversation_id = NEW.conversation_id
      )
    ) OR (
      NEW.conversation_kind IN ('main', 'fork')
      AND NEW.anchor_binding_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM exodus_execution_bindings
        WHERE binding_id = NEW.anchor_binding_id
          AND conversation_id = NEW.conversation_id
      )
    )
    BEGIN
      SELECT RAISE(ABORT, 'Conversation read cursor target must belong to the conversation');
    END
  `;

  yield* sql`
    CREATE TRIGGER exodus_conversation_read_cursors_preserve_invariants
    BEFORE UPDATE ON exodus_conversation_read_cursors
    WHEN NEW.conversation_id <> OLD.conversation_id
      OR NEW.conversation_kind <> OLD.conversation_kind
      OR NEW.room_id IS NOT OLD.room_id
      OR NEW.cursor_version <= OLD.cursor_version
      OR (
        OLD.conversation_kind = 'room'
        AND NEW.room_committed_seq < OLD.room_committed_seq
      )
      OR (
        NEW.conversation_kind IN ('main', 'fork')
        AND NEW.anchor_binding_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM exodus_execution_bindings
          WHERE binding_id = NEW.anchor_binding_id
            AND conversation_id = NEW.conversation_id
        )
      )
    BEGIN
      SELECT RAISE(
        ABORT,
        'Conversation read cursor identity is immutable and cursor state must advance monotonically'
      );
    END
  `;
});
