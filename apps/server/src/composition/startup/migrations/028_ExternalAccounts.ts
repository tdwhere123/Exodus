import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerSecretStore } from "../../../platform/secrets/ServerSecretStoreTag.ts";

const LegacyAccountCredential = Schema.Struct({
  accessToken: Schema.String,
  refreshToken: Schema.String,
  expiresAtEpochMs: Schema.Number,
  tokenType: Schema.String,
  scopes: Schema.Array(Schema.String),
  tokenUrl: Schema.String,
  clientId: Schema.String,
});
const decodeLegacyAccountCredential = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LegacyAccountCredential),
);

const legacyCredentialName = (accountId: string) => `external-account-token.${accountId}`;
const generationCredentialName = (accountId: string, generation: number) =>
  `external-account-token.${accountId}.${generation}`;

const sameBytes = (left: Uint8Array, right: Uint8Array) => {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
};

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
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(exodus_external_accounts)`;
  const names = new Set(columns.map((column) => column.name));
  return !names.has("authorize_url") || !names.has("token_url") || !names.has("published_generation");
});

/** Columns added after the first 28 definition. A database that already recorded 28 still gains them. */
export const ensureExternalAccountProviderColumns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'exodus_external_accounts'
  `;
  if (tables.length === 0) return;
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(exodus_external_accounts)`;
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

/**
 * Active rows from before published generations keep one shared secret. Copy it into the
 * generation slot, publish that generation, and only then drop the shared name. A failed
 * copy or read leaves the row pending so the registry does not keep advertising active.
 */
export const publishLegacyExternalAccountCredentials = Effect.gen(function* () {
  const store = yield* Effect.serviceOption(ServerSecretStore);
  if (Option.isNone(store)) return;
  const secrets = store.value;
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly accountId: string;
    readonly secretGeneration: number;
  }>`
    SELECT account_id AS accountId, secret_generation AS secretGeneration
    FROM exodus_external_accounts
    WHERE status = 'active' AND published_generation IS NULL
  `;
  const markPending = (accountId: string) =>
    Effect.gen(function* () {
      const updatedAt = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        UPDATE exodus_external_accounts
        SET status = 'pending', updated_at = ${updatedAt}
        WHERE account_id = ${accountId} AND status = 'active' AND published_generation IS NULL
      `;
    });
  for (const row of rows) {
    const legacy = legacyCredentialName(row.accountId);
    const slot = generationCredentialName(row.accountId, row.secretGeneration);
    const loaded = yield* Effect.exit(secrets.get(legacy));
    if (Exit.isFailure(loaded) || Option.isNone(loaded.value)) {
      yield* markPending(row.accountId);
      continue;
    }
    const bytes = loaded.value.value;
    const decoded = yield* Effect.exit(
      decodeLegacyAccountCredential(new TextDecoder().decode(bytes)),
    );
    if (Exit.isFailure(decoded)) {
      yield* markPending(row.accountId);
      continue;
    }
    const written = yield* Effect.exit(secrets.set(slot, bytes));
    if (Exit.isFailure(written)) {
      yield* markPending(row.accountId);
      continue;
    }
    const checked = yield* Effect.exit(secrets.get(slot));
    if (
      Exit.isFailure(checked) ||
      Option.isNone(checked.value) ||
      !sameBytes(checked.value.value, bytes)
    ) {
      yield* markPending(row.accountId);
      continue;
    }
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const published = yield* sql<{ readonly publishedGeneration: number | null }>`
      UPDATE exodus_external_accounts
      SET published_generation = ${row.secretGeneration}, updated_at = ${updatedAt}
      WHERE account_id = ${row.accountId}
        AND status = 'active'
        AND published_generation IS NULL
        AND secret_generation = ${row.secretGeneration}
      RETURNING published_generation AS publishedGeneration
    `;
    if (published[0]?.publishedGeneration !== row.secretGeneration) {
      yield* markPending(row.accountId);
      continue;
    }
    yield* secrets.remove(legacy).pipe(Effect.ignore);
  }
});