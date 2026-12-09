import {
  ObservationFeedCursor,
  type ObservationConsumerScope,
} from "@exodus/observation-core/feed";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { parseOffset, scopeKey } from "../truth/observationLedgerCodec.ts";

export const readConsumerCursorInTx = Effect.fn("ObservationConsumerCursor.read")(function* (
  scope: ObservationConsumerScope,
) {
  const sql = yield* SqlClient.SqlClient;
  const key = scopeKey(scope);
  const [row] = yield* sql<{ sequence: number }>`
    SELECT sequence FROM exodus_observation_consumer_cursors
    WHERE consumer_kind = ${scope.consumer} AND consumer_id = ${scope.consumerId}
      AND scope_key = ${key}
  `;
  return row === undefined
    ? null
    : ObservationFeedCursor.make({
        consumer: scope.consumer,
        token: `${key}:${row.sequence}`,
      });
});

export const advanceConsumerCursorInTx = Effect.fn("ObservationConsumerCursor.advance")(function* (
  scope: ObservationConsumerScope,
  cursor: ObservationFeedCursor,
) {
  const sql = yield* SqlClient.SqlClient;
  const key = scopeKey(scope);
  if (cursor.consumer !== scope.consumer) {
    return yield* Effect.fail({ _tag: "invalid_cursor", reason: "consumer_mismatch" } as const);
  }
  const sequence = yield* parseOffset(cursor.token, key);
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    INSERT INTO exodus_observation_consumer_cursors (consumer_kind, consumer_id, scope_key, sequence, updated_at)
    VALUES (${scope.consumer}, ${scope.consumerId}, ${key}, ${sequence}, ${now})
    ON CONFLICT (consumer_kind, consumer_id, scope_key)
    DO UPDATE SET sequence = excluded.sequence, updated_at = excluded.updated_at
    WHERE excluded.sequence > exodus_observation_consumer_cursors.sequence
  `;
});
