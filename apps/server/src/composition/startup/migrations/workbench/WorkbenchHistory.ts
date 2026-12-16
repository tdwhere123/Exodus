import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE exodus_workbench_origins (
    document_id TEXT NOT NULL REFERENCES exodus_workbench_documents(document_id) ON DELETE CASCADE,
    source_id TEXT NOT NULL, revision INTEGER NOT NULL, digest TEXT NOT NULL,
    UNIQUE(source_id,revision)
  )`;
  yield* sql`CREATE TABLE exodus_workbench_versions (
    document_id TEXT NOT NULL REFERENCES exodus_workbench_documents(document_id) ON DELETE CASCADE,
    digest TEXT NOT NULL, contents TEXT NOT NULL, captured_at TEXT NOT NULL,
    PRIMARY KEY(document_id,digest)
  )`;
});
