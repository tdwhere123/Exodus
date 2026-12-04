import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE exodus_external_accounts (
      account_id TEXT PRIMARY KEY CHECK (length(trim(account_id)) > 0),
      connector_kind TEXT NOT NULL CHECK (length(trim(connector_kind)) > 0 AND length(connector_kind) <= 64),
      subject TEXT NOT NULL CHECK (length(trim(subject)) > 0),
      scopes_json TEXT NOT NULL CHECK (json_valid(scopes_json) AND json_type(scopes_json) = 'array'),
      credential_scope_key TEXT NOT NULL UNIQUE CHECK (length(credential_scope_key) = 64),
      status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'revoked')),
      secret_generation INTEGER NOT NULL CHECK (secret_generation >= 1),
      probe_url TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revoked_at TEXT,
      CHECK (status <> 'revoked' OR revoked_at IS NOT NULL)
    ) STRICT
  `;
});