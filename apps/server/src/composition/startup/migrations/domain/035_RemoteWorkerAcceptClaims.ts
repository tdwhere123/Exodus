import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Do not expose the original dispatched instructions on WorkItem projections.
  yield* sql`ALTER TABLE exodus_work_attempts ADD COLUMN remote_dispatch_prompt TEXT`;
  // Keep receipt provenance even after grants are revoked; absence of a rejection is not success.
  yield* sql`
    CREATE TABLE remote_worker_accept_claims (
      receipt_key TEXT PRIMARY KEY NOT NULL,
      peer_client_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      project_root TEXT NOT NULL,
      payload_digest TEXT NOT NULL,
      rejection TEXT CHECK (rejection IN ('denied', 'unavailable'))
    ) STRICT
  `;
});
