import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE exodus_document_reply_edits (
  run_id TEXT PRIMARY KEY, document_id TEXT NOT NULL,
  before_digest TEXT NOT NULL, after_digest TEXT NOT NULL,
  FOREIGN KEY(document_id,before_digest) REFERENCES exodus_workbench_versions(document_id,digest),
  FOREIGN KEY(document_id,after_digest) REFERENCES exodus_workbench_versions(document_id,digest)
 )`;
});
