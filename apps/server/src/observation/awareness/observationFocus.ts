import type { ResourceRefOf, ResourceRefRoute } from "@exodus/contracts/protocol/resource-ref";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { PRIVATE_SUMMARY_TITLE } from "./observationProjectionRows.ts";

type ObservationSummary = NonNullable<ResourceRefRoute["observationEvent"]>;

/** Read after the formal source/actor check, in the same transaction. Never select payload. */
export const readExactObservationSummary = Effect.fn("ObservationQuery.readExactSummary")(
  function* (sql: SqlClient.SqlClient, target: ResourceRefOf<"observation">) {
    const { subscriptionId, eventId, sourceId, sourceRevision } = target;
    if (eventId === undefined || sourceId === undefined || sourceRevision === undefined)
      return undefined;
    const [event] = yield* sql<ObservationSummary>`
      SELECT e.event_id AS eventId, e.occurred_at AS occurredAt, s.version AS subscriptionVersion,
             CASE WHEN s.owner_kind = 'user_private' THEN ${PRIVATE_SUMMARY_TITLE}
                  ELSE e.summary_title END AS summaryTitle
      FROM exodus_observation_events e
      JOIN exodus_observation_subscriptions s ON s.subscription_id = e.subscription_id
      WHERE e.event_id = ${eventId} AND e.subscription_id = ${subscriptionId}
        AND e.source_id = ${sourceId} AND e.source_revision = ${sourceRevision}
        AND s.status NOT IN ('revoked', 'deleted')
        AND (s.source_kind <> 'external.news' OR s.collection_generation = e.collection_generation)
    `;
    return event;
  },
);
