import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE exodus_workbench_revision_intents (
    document_id TEXT PRIMARY KEY REFERENCES exodus_workbench_documents(document_id) ON DELETE CASCADE,
    intent_id TEXT NOT NULL,
    before_digest TEXT NOT NULL,
    after_digest TEXT NOT NULL,
    reply_run_id TEXT,
    conflicts_json TEXT,
    completed_mtime_ns TEXT
  )`;
});
