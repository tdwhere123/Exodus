import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE inbound_peer_worker_grants (
      grant_id TEXT PRIMARY KEY NOT NULL,
      peer_session_id TEXT NOT NULL,
      delegated_alias TEXT NOT NULL CHECK (length(delegated_alias) BETWEEN 1 AND 256),
      project_id TEXT NOT NULL CHECK (length(project_id) > 0),
      project_root TEXT NOT NULL CHECK (length(project_root) > 0),
      profile_json TEXT NOT NULL CHECK (json_valid(profile_json)),
      status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      approved_by_session_id TEXT NOT NULL,
      revoked_by_session_id TEXT,
      revoked_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (peer_session_id, delegated_alias, project_id),
      CHECK (
        (status = 'active' AND revoked_by_session_id IS NULL AND revoked_at IS NULL)
        OR (status = 'revoked' AND revoked_by_session_id IS NOT NULL AND revoked_at IS NOT NULL)
      )
    ) STRICT
  `;
});
