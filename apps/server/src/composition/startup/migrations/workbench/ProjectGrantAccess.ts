import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE exodus_bot_project_grants ADD COLUMN access TEXT NOT NULL
    DEFAULT 'read' CHECK(access IN ('read', 'work'))`;
  // Existing active grants already permitted edits and commands under the tool ceiling.
  yield* sql`UPDATE exodus_bot_project_grants SET access = 'work' WHERE status = 'active'`;
});
