import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Existing grants were issued to the Bot alone. New grants set the delegation default explicitly.
  yield* sql`ALTER TABLE exodus_external_mcp_grants
    ADD COLUMN delegated_workers INTEGER NOT NULL DEFAULT 0 CHECK (delegated_workers IN (0,1))`;
  yield* sql`ALTER TABLE exodus_external_mcp_grants
    ADD COLUMN automation INTEGER NOT NULL DEFAULT 0 CHECK (automation IN (0,1))`;
  yield* sql`ALTER TABLE exodus_external_mcp_grants
    ADD COLUMN ask_every_time INTEGER NOT NULL DEFAULT 0 CHECK (ask_every_time IN (0,1))`;
});
