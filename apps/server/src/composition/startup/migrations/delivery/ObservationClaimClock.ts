import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Existing claims remain explicitly undated. updated_at is not the claim instant.
  yield* sql`ALTER TABLE exodus_observation_deliveries ADD COLUMN claimed_at TEXT
    CHECK (claimed_at IS NULL OR (claim_generation IS NOT NULL AND unixepoch(claimed_at) IS NOT NULL))`;
  yield* sql`CREATE TRIGGER exodus_observation_claim_clock_immutable
    BEFORE UPDATE ON exodus_observation_deliveries
    WHEN (OLD.claim_generation IS NOT NULL AND NEW.claimed_at IS NOT OLD.claimed_at)
      OR (OLD.claim_generation IS NULL AND NEW.claim_generation IS NOT NULL AND NEW.claimed_at IS NULL)
    BEGIN
      SELECT RAISE(ABORT, 'Observation claim time is required at admission and immutable thereafter');
    END`;
});
