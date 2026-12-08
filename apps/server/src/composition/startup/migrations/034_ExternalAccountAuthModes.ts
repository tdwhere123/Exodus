import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Keep account and published-generation identity intact while allowing non-OAuth credentials. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE exodus_external_accounts_auth_modes (
      account_id TEXT PRIMARY KEY CHECK (length(trim(account_id)) > 0),
      connector_kind TEXT NOT NULL CHECK (length(trim(connector_kind)) > 0 AND length(connector_kind) <= 64),
      subject TEXT NOT NULL CHECK (length(trim(subject)) > 0),
      scopes_json TEXT NOT NULL CHECK (json_valid(scopes_json) AND json_type(scopes_json) = 'array'),
      credential_scope_key TEXT NOT NULL UNIQUE CHECK (length(credential_scope_key) = 64),
      status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'revoked')),
      secret_generation INTEGER NOT NULL CHECK (secret_generation >= 1),
      published_generation INTEGER CHECK (published_generation IS NULL OR published_generation >= 1),
      authorize_url TEXT,
      token_url TEXT,
      probe_url TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revoked_at TEXT,
      CHECK (status <> 'revoked' OR revoked_at IS NOT NULL),
      CHECK (connector_kind <> 'standard-imap' OR (authorize_url IS NULL AND token_url IS NULL AND probe_url IS NULL))
    ) STRICT
  `;
  // Older installations can contain OAuth rows with NULL URLs pending user repair; preserve them.
  yield* sql`
    INSERT INTO exodus_external_accounts_auth_modes (
      account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
      secret_generation, published_generation, authorize_url, token_url, probe_url, created_at, updated_at, revoked_at
    )
    SELECT account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
      secret_generation, published_generation, authorize_url, token_url, probe_url, created_at, updated_at, revoked_at
    FROM exodus_external_accounts
  `;
  yield* sql`DROP TABLE exodus_external_accounts`;
  yield* sql`ALTER TABLE exodus_external_accounts_auth_modes RENAME TO exodus_external_accounts`;
});
