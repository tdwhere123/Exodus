import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { reconstructCollectionGenerations } from "./015_ObservationTruthLedger.ts";

const normalizeNotificationKeys = Effect.fn("ObservationLedgerHardening.normalizeNotificationKeys")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TEMP TABLE observation_notification_keys AS
      SELECT delivery_id, json_extract(event_ids_json, '$[0]') AS event_id
      FROM exodus_observation_deliveries
      WHERE channel = 'notification_view' AND rule_id IS NULL AND json_array_length(event_ids_json) = 1
        AND coalesce_key <> json_extract(event_ids_json, '$[0]')
    `;
    // A raw dedupe key can equal another event's ID. Move through keys above both ranges.
    const [range] = yield* sql<{ prefix: string | null }>`
      SELECT max(max(event_id), (SELECT max(coalesce_key) FROM exodus_observation_deliveries)) || ':'
        AS prefix FROM observation_notification_keys
    `;
    if (range?.prefix != null) {
      yield* sql`
        UPDATE exodus_observation_deliveries AS d SET coalesce_key = ${range.prefix} || d.delivery_id
        FROM observation_notification_keys k WHERE d.delivery_id = k.delivery_id
      `;
      yield* sql`
        UPDATE exodus_observation_deliveries AS d SET coalesce_key = k.event_id
        FROM observation_notification_keys k WHERE d.delivery_id = k.delivery_id
      `;
    }
    yield* sql`DROP TABLE observation_notification_keys`;
  },
);

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(exodus_observation_events)`;
  if (!columns.some(({ name }) => name === "producer_generation")) {
    yield* sql`ALTER TABLE exodus_observation_events ADD COLUMN producer_generation TEXT`;
  }
  yield* normalizeNotificationKeys();
  yield* reconstructCollectionGenerations();
});
