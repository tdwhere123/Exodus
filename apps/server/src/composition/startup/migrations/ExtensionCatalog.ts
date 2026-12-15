import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Publisher identity includes the pinned signing key. Package bytes and withdrawals
  // continue to belong to the existing document registry.
  yield* sql`CREATE TABLE exodus_extension_catalog_heads (
    origin TEXT PRIMARY KEY,
    sequence INTEGER NOT NULL CHECK(sequence >= 0),
    digest TEXT NOT NULL
  ) STRICT`;
});
