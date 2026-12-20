import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Pi never applied these notifications. The timeline event owns the title and its receipt.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM exodus_effect_outbox WHERE effect_type = 'provider-session.apply-thread-title'`;
});
