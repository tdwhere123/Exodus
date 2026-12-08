import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_calendar_checkpoints (
      subscription_id TEXT PRIMARY KEY
        REFERENCES exodus_observation_cursors(subscription_id) ON DELETE CASCADE,
      cursor_version INTEGER NOT NULL CHECK (cursor_version >= 1),
      state_json TEXT NOT NULL CHECK (json_valid(state_json))
    ) STRICT
  `;
});
