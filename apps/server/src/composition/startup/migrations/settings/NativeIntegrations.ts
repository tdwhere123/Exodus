import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE exodus_managed_skills ADD COLUMN native_package TEXT CHECK (native_package IS NULL OR json_valid(native_package))`;
  yield* sql`ALTER TABLE exodus_external_mcp_servers ADD COLUMN oauth_json TEXT CHECK (oauth_json IS NULL OR json_valid(oauth_json))`;
  yield* sql`ALTER TABLE exodus_external_mcp_servers ADD COLUMN local_project_id TEXT`;
  yield* sql`ALTER TABLE exodus_external_mcp_servers ADD COLUMN local_root TEXT`;
});
