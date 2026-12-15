import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE exodus_matters (
    matter_id TEXT PRIMARY KEY,
    version INTEGER NOT NULL CHECK(version>0),
    status TEXT NOT NULL CHECK(status IN ('active','paused','ongoing','completed')),
    draft_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;
  yield* sql`CREATE TABLE exodus_matter_shares (
    matter_id TEXT NOT NULL REFERENCES exodus_matters(matter_id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
    text_json TEXT NOT NULL,
    document_ids_json TEXT NOT NULL,
    PRIMARY KEY(matter_id,bot_id)
  )`;
});
