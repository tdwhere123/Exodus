import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerSecretStore } from "../../platform/secrets/ServerSecretStoreTag.ts";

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
  const markPending = Effect.fn("LegacyExternalAccountCredentials.markPending")(function* (
    accountId: string,
  ) {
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
