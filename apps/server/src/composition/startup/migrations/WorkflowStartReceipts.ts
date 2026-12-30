import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE workflow_start_receipts (
    workflow TEXT NOT NULL,
    request_key TEXT NOT NULL,
    action_digest TEXT NOT NULL,
    run_id TEXT NOT NULL REFERENCES workflow_runs(run_id) ON DELETE CASCADE,
    PRIMARY KEY (workflow, request_key)
  ) STRICT, WITHOUT ROWID`;
  yield* sql`CREATE INDEX workflow_start_action ON workflow_start_receipts(workflow, action_digest)`;
});
