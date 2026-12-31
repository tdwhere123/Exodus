import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { OrchestrationEventStore } from "../../../platform/sqlite/OrchestrationEventStore.ts";

// Work reads may share a snapshot boundary while Work metadata and visibility stay
// unchanged. Unrelated thread events do not invalidate a multi-page or multi-batch read.
const historyChangedAfter = Effect.fn("WorkHistory.changedAfter")(function* (
  sql: SqlClient.SqlClient,
  after: number,
  head: number,
) {
  if (after === head) return false;
  const [change] = yield* sql`SELECT 1 FROM exodus_domain_events
    WHERE aggregate_kind = 'exodus' AND sequence > ${after} AND sequence <= ${head}
      AND (
        COALESCE(json_extract(payload_json,'$.entity.entity'),json_extract(payload_json,'$.key.entity'))
          IN ('work_item','work_attempt','work_delivery','binding','grant','bot','conversation','project_grant_request')
        OR (json_extract(payload_json,'$.kind') = 'invalidate' AND json_extract(payload_json,'$.scope') = 'work')
      )
    LIMIT 1`;
  return change !== undefined;
});

/** Call only inside the same read transaction as the returned Work rows. */
export const readWorkHistoryBoundaryInTx = Effect.fn("WorkHistory.boundary")(function* (
  sql: SqlClient.SqlClient,
  after: number | undefined,
) {
  const events = yield* OrchestrationEventStore;
  const watermark = yield* events.prunedThroughSequence;
  const head = Math.max(watermark, yield* events.latestExodusSequence);
  const stale =
    after !== undefined &&
    (after < watermark || after > head || (yield* historyChangedAfter(sql, after, head)));
  return { head, stale };
});
