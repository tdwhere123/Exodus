import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Survives deletion of the owed confirmation so a later poll or restart does not send it again.
  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_work_origin_notice_receipts (
      attempt_id TEXT PRIMARY KEY REFERENCES exodus_work_attempts(attempt_id) ON DELETE CASCADE,
      delivered_at TEXT NOT NULL
    ) STRICT, WITHOUT ROWID
  `;
});
