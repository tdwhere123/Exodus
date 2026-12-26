import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE exodus_room_invitation_grants (
    room_id TEXT NOT NULL REFERENCES exodus_rooms(room_id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL,
    grant_id TEXT NOT NULL,
    remaining INTEGER NOT NULL CHECK (remaining >= 0),
    PRIMARY KEY (room_id, bot_id),
    FOREIGN KEY (room_id, bot_id) REFERENCES exodus_room_members(room_id, bot_id)
  ) STRICT`;
  yield* sql`CREATE TABLE exodus_room_invitations (
    room_id TEXT NOT NULL REFERENCES exodus_rooms(room_id) ON DELETE CASCADE,
    message_id TEXT PRIMARY KEY,
    recipient_bot_id TEXT NOT NULL,
    question TEXT NOT NULL,
    witness_json TEXT NOT NULL CHECK (json_valid(witness_json)),
    decision_json TEXT CHECK (decision_json IS NULL OR json_valid(decision_json)),
    FOREIGN KEY (room_id, message_id) REFERENCES exodus_room_messages(room_id, message_id) ON DELETE CASCADE,
    FOREIGN KEY (room_id, recipient_bot_id) REFERENCES exodus_room_members(room_id, bot_id)
  ) STRICT`;
  yield* sql`CREATE INDEX exodus_room_invitations_pending ON exodus_room_invitations(room_id)
    WHERE decision_json IS NULL`;
});
