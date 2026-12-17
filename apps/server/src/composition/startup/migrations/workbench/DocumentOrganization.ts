import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Logical folders and trash preserve ordinary paths and stable references.
  yield* sql`ALTER TABLE exodus_workbench_documents ADD COLUMN folder TEXT`;
  yield* sql`ALTER TABLE exodus_workbench_documents ADD COLUMN trash_token TEXT`;
  yield* sql`ALTER TABLE exodus_workbench_documents ADD COLUMN trash_identity TEXT`;
});
