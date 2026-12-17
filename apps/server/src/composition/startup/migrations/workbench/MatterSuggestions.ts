import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE exodus_matter_shares ADD COLUMN snapshot_id TEXT`;
  yield* sql`UPDATE exodus_matter_shares SET snapshot_id=lower(hex(randomblob(16)))`;
  yield* sql`CREATE UNIQUE INDEX exodus_matter_snapshot ON exodus_matter_shares(snapshot_id)`;
  yield* sql`ALTER TABLE exodus_matter_shares ADD COLUMN suggestion_json TEXT`;
});
