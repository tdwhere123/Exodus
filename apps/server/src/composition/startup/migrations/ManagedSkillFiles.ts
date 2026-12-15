import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE exodus_managed_skills ADD COLUMN files_json TEXT
    CHECK (files_json IS NULL OR (json_valid(files_json) AND json_array_length(files_json) BETWEEN 1 AND 32))`;
  yield* sql`ALTER TABLE exodus_bot_skill_configs ADD COLUMN delegated_workers INTEGER NOT NULL
    DEFAULT 0 CHECK(delegated_workers IN (0,1))`;
  yield* sql`ALTER TABLE exodus_bot_skill_configs ADD COLUMN automation INTEGER NOT NULL
    DEFAULT 0 CHECK(automation IN (0,1))`;
});
