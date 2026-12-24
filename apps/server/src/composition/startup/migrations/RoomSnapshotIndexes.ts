import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Indexes for bounded global Room snapshot pruning (exodus_recipient_deliveries pending lookup
// and exodus_room_messages in-flight publishing lookup) without full-table correlated scans.
const roomSnapshotIndexDdl = [
  `CREATE INDEX exodus_recipient_deliveries_status_idx
    ON exodus_recipient_deliveries (status, native_run_id, delivery_id, message_id)`,
  `CREATE INDEX exodus_room_messages_publishing_idx
    ON exodus_room_messages (message_id)
    WHERE publication_status = 'publishing'`,
] as const;

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const ddl of roomSnapshotIndexDdl) yield* sql.unsafe(ddl);
});
