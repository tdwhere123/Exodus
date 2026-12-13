import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Existing rows have no verified mailbox. Never infer it from their user-editable labels.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE exodus_external_accounts ADD COLUMN gmail_identity_hash TEXT
    CHECK (gmail_identity_hash IS NULL OR
      (connector_kind = 'google-gmail' AND length(gmail_identity_hash) = 96
        AND gmail_identity_hash NOT GLOB '*[^a-f0-9]*'))`;
});
