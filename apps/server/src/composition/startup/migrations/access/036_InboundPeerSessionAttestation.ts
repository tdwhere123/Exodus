import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Old rows lack server-persisted link proof. Labels and device types are not proof.
  yield* sql`
    ALTER TABLE auth_sessions ADD COLUMN peer_link_attested INTEGER NOT NULL DEFAULT 0
      CHECK (
        peer_link_attested IN (0, 1)
        AND (peer_link_attested = 0 OR (subject = 'mcp-client' AND method = 'bearer-access-token'))
      )
  `;
});
