import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // One row means the initiating Bot is still owed an origin-thread delivery for that attempt.
  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_work_origin_confirmations (
      attempt_id TEXT PRIMARY KEY REFERENCES exodus_work_attempts(attempt_id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('unconfirmed', 'confirmed')),
      owed_at TEXT NOT NULL
    ) STRICT, WITHOUT ROWID
  `;
});
