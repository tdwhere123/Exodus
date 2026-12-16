import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The existing single user owns all data. This label travels with that data, never with a device.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE exodus_local_subject (
    owner TEXT PRIMARY KEY CHECK(owner='user'),
    subject_id TEXT NOT NULL CHECK(length(subject_id)=32)
  ) WITHOUT ROWID`;
  yield* sql`INSERT INTO exodus_local_subject VALUES ('user',lower(hex(randomblob(16))))`;
});
