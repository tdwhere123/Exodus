import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { pairingCredentialDigest } from "../../../../access/session/crypto/pairingCredentialDigest.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The old column contains the canonical code used by the existing one-time
  // exchange. Preserve the expiry, status, purpose, proof and unique lookup.
  yield* sql`ALTER TABLE auth_pairing_links RENAME COLUMN credential TO credential_digest`;
  const rows = yield* sql<{ id: string; credential_digest: string }>`
    SELECT id,credential_digest FROM auth_pairing_links`;
  for (const row of rows) {
    yield* sql`UPDATE auth_pairing_links SET credential_digest=${pairingCredentialDigest(row.credential_digest)} WHERE id=${row.id}`;
  }
});
