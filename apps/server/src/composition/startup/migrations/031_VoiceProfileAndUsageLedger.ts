import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE exodus_bots ADD COLUMN voice_profile_json TEXT`;
  // One row per run. Unknown cost stays NULL and never a forged 0.
  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_usage_cost_ledger (
      run_id TEXT PRIMARY KEY,
      attempt_id TEXT NOT NULL DEFAULT '',
      bot_id TEXT NOT NULL,
      provider_instance_id TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      input_tokens INTEGER,
      output_tokens INTEGER,
      cost_units REAL,
      cost_state TEXT NOT NULL CHECK (cost_state IN ('known', 'unknown')),
      token_state TEXT NOT NULL CHECK (token_state IN ('known', 'partial', 'unknown')),
      CHECK ((cost_state = 'known') = (cost_units IS NOT NULL)),
      CHECK (cost_units IS NULL OR cost_units >= 0),
      CHECK (token_state <> 'unknown' OR (input_tokens IS NULL AND output_tokens IS NULL)),
      CHECK (token_state <> 'known' OR (input_tokens IS NOT NULL AND output_tokens IS NOT NULL))
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_usage_cost_ledger_bot_time
    ON exodus_usage_cost_ledger (bot_id, occurred_at)
  `;
});
