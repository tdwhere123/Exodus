import { makeGmailObservationCollector } from "@exodus/connector-mail/collector";
import { MAIL_SOURCE_KIND } from "@exodus/connector-mail/definition";
import type { GmailExchange } from "@exodus/connector-mail/gmail-sync";
import type { ObservationFactBatch } from "@exodus/observation-core/collector";
import type { ObservationCommitReceipt } from "@exodus/observation-core/sink";
import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as SqlClient from "effect/sql/SqlClient";

import { recordNotificationViewInTx } from "../../observation/truth/observationStore.ts";
import { makeGmailObservationExchange } from "./gmailObservationExchange.ts";

const readProjectedMembership = Effect.fn("GmailObservation.projectedMembership")(function* (
  subscriptionId: ObservationSubscriptionId,
  keys: readonly string[],
) {
  if (keys.length === 0) return new Set<string>();
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly key: string }>`
    SELECT e.entity_key AS key FROM exodus_observation_entities e
    JOIN exodus_observation_subscriptions s ON s.subscription_id = e.subscription_id
    JOIN exodus_source_refs r ON r.source_id = e.source_id
    WHERE e.subscription_id = ${subscriptionId} AND e.entity_key IN ${sql.in(keys)}
      AND s.status = 'active' AND s.owner_kind = 'user_private'
      AND s.project_id IS NULL AND s.exclusive_bot_id IS NULL
      AND r.deleted_at IS NULL AND json_extract(e.state_json, '$.status') = 'present'
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.mapError(() => ({
      _tag: "transient_unavailable" as const,
      sourceKind: MAIL_SOURCE_KIND,
    })),
  );
  return new Set(rows.map((row) => row.key));
});

export const gmailObservationCollector = (
  exchange: GmailExchange = makeGmailObservationExchange(),
) => makeGmailObservationCollector(exchange, readProjectedMembership);

/** Inject a transport for local Host fixtures, retaining the real driver and commit path. */
export class GmailObservationTransport extends Context.Reference<GmailExchange>(
  "@exodus/server/composition/GmailObservationTransport",
  { defaultValue: makeGmailObservationExchange },
) {}

/** Only committed, matching additions get an owner notification. No execution or Bot grant. */
export const recordGmailNoticesInTx = Effect.fn("GmailObservation.recordNotices")(function* (
  batch: ObservationFactBatch,
  receipt: ObservationCommitReceipt,
) {
  if (receipt.baselineUpdated || receipt.recordedCount === 0) return;
  const incoming = new Set<string>();
  for (const { dedupeKey, payload } of batch.facts) {
    if (
      payload &&
      typeof payload === "object" &&
      "messageAdded" in payload &&
      payload.messageAdded === true
    )
      incoming.add(dedupeKey);
  }
  for (const fact of receipt.recordedFacts) {
    if (fact.status !== "recorded" || !incoming.has(fact.dedupeKey)) continue;
    yield* recordNotificationViewInTx({
      subscriptionId: receipt.subscriptionId,
      eventId: fact.eventId,
      sourceRef: fact.sourceRef,
      createdAt: receipt.committedAt,
    });
  }
});
