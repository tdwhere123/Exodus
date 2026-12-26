import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// title stays the unique physical basename used by the backup cut. Existing
// in-place trash keeps its original path until restored, purged or relocated.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE exodus_workbench_documents ADD COLUMN trash_title TEXT`;
  yield* sql`ALTER TABLE exodus_workbench_documents ADD COLUMN move_to TEXT`;
  yield* sql`ALTER TABLE exodus_workbench_documents ADD COLUMN move_identity TEXT`;
  yield* sql`ALTER TABLE exodus_workbench_documents ADD COLUMN move_kind TEXT`;
});
