import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE exodus_matter_receipts (
    matter_id TEXT NOT NULL REFERENCES exodus_matters(matter_id) ON DELETE CASCADE,
    source_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    version INTEGER NOT NULL,
    title TEXT NOT NULL,
    goal TEXT NOT NULL,
    next TEXT NOT NULL,
    PRIMARY KEY(matter_id, version)
  ) STRICT`;
  yield* sql`CREATE INDEX exodus_matter_receipt_source ON exodus_matter_receipts(source_id,revision)`;
});
