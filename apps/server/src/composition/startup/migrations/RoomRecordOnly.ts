import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Earlier messages do not have a durable routing intent. Missing deliveries are not proof.
  yield* sql`ALTER TABLE exodus_room_messages ADD COLUMN record_only INTEGER
    CHECK (record_only IN (0, 1))`;
});
