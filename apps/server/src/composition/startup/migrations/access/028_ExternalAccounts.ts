import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { publishLegacyExternalAccountCredentials } from "../../../../access/secrets/legacyExternalAccountCredentials.ts";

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
      published_generation INTEGER CHECK (published_generation IS NULL OR published_generation >= 1),
      authorize_url TEXT NOT NULL CHECK (length(trim(authorize_url)) > 0),
      token_url TEXT NOT NULL CHECK (length(trim(token_url)) > 0),
      probe_url TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revoked_at TEXT,
      CHECK (status <> 'revoked' OR revoked_at IS NOT NULL)
    ) STRICT
  `;
});

/** True when migration 28 was recorded before provider URL columns existed. */
export const hasMissingExternalAccountProviderColumns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'exodus_external_accounts'
  `;
  if (tables.length === 0) return false;
  const columns = yield* sql<{
    readonly name: string;
  }>`PRAGMA table_info(exodus_external_accounts)`;
  const names = new Set(columns.map((column) => column.name));
  return (
    !names.has("authorize_url") || !names.has("token_url") || !names.has("published_generation")
  );
});

/** Columns added after the first 28 definition. A database that already recorded 28 still gains them. */
export const ensureExternalAccountProviderColumns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'exodus_external_accounts'
  `;
  if (tables.length === 0) return;
  const columns = yield* sql<{
    readonly name: string;
  }>`PRAGMA table_info(exodus_external_accounts)`;
  const names = new Set(columns.map((column) => column.name));
  if (!names.has("authorize_url")) {
    yield* sql`ALTER TABLE exodus_external_accounts ADD COLUMN authorize_url TEXT`;
  }
  if (!names.has("token_url")) {
    yield* sql`ALTER TABLE exodus_external_accounts ADD COLUMN token_url TEXT`;
  }
  if (!names.has("published_generation")) {
    yield* sql`ALTER TABLE exodus_external_accounts ADD COLUMN published_generation INTEGER`;
  }
  yield* publishLegacyExternalAccountCredentials;
});
