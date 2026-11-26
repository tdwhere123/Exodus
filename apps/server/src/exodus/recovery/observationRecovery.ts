import { RequestId } from "@exodus/contracts/exodus";
import type { ObservationSubscriptionId } from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { authorizeObservationRuleTarget } from "../observation/observationExecution.ts";
import {
  listObservationRulesInTx,
  nextBotlessScheduleDueAt,
  readSubscriptionInTx,
} from "../observation/observationStore.ts";
import { makeScheduledObservation } from "../observation/scheduledObservation.ts";
import { readReceipt } from "../persistence/CommandReceipts.ts";

const encodeBuckets = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

const reconcileExternalCursors = Effect.fn("ObservationRecovery.reconcileExternalCursors")(
  function* (startedAt: string) {
    const sql = yield* SqlClient.SqlClient;
    // A persisted snapshot proves the state only at its original checkpoint. For
    // push sources we cannot establish continuity during the offline interval.
    yield* sql`
      INSERT INTO exodus_observation_cursors (
        subscription_id, cursor_value, coverage_mode, covered_from_at, covered_through_at,
        gap_reason, last_sync_at, version
      )
      SELECT subscription_id, NULL, 'history_gap', NULL, NULL,
        'Source continuity across process loss is unverified.', ${startedAt}, 1
      FROM exodus_observation_subscriptions
      WHERE status = 'active' AND source_kind <> 'schedule' AND created_at < ${startedAt}
      ON CONFLICT(subscription_id) DO UPDATE SET
        coverage_mode = 'history_gap',
        gap_reason = COALESCE(gap_reason, excluded.gap_reason),
        last_sync_at = excluded.last_sync_at, version = version + 1
      WHERE last_sync_at < excluded.last_sync_at AND EXISTS (
        SELECT 1 FROM exodus_observation_subscriptions subscription
        WHERE subscription.subscription_id = excluded.subscription_id
          AND (subscription.source_kind NOT IN ('pull_request', 'issue')
            OR exodus_observation_cursors.coverage_mode <> 'latest_snapshot')
      )
    `;
  },
);

type PendingWake = {
  readonly status: "pending" | "unknown";
  readonly deliveryId: string;
  readonly subscriptionId: ObservationSubscriptionId;
  readonly ruleId: string | null;
  readonly version: number | null;
  readonly expiresAt: number | null;
  readonly dueAt: number | null;
  readonly eventIds: string;
  readonly sourceRefs: string;
};

const recoverPendingWakes = Effect.fn("ObservationRecovery.recoverPendingWakes")(function* (
  startedAt: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const nowMs = DateTime.toEpochMillis(DateTime.makeUnsafe(startedAt));
  const offlineGroup = `offline:${startedAt}`;
  const wakes = yield* sql<PendingWake>`
    SELECT status, delivery_id AS deliveryId, subscription_id AS subscriptionId, rule_id AS ruleId,
        json_extract(coalesce_key, '$.version') AS version,
        json_extract(coalesce_key, '$.expiresAt') AS expiresAt,
        json_extract(coalesce_key, '$.dueAt') AS dueAt,
        event_ids_json AS eventIds, source_refs_json AS sourceRefs
    FROM exodus_observation_deliveries
    WHERE status IN ('pending', 'unknown') AND channel = 'bot_wake'
      AND (
        status = 'unknown'
        OR (
          json_valid(coalesce_key)
          AND (created_at < ${startedAt}
            OR json_extract(coalesce_key, '$.group') = ${offlineGroup})
        )
      )
    ORDER BY (json_extract(coalesce_key, '$.group') IS ${offlineGroup}) DESC,
      created_at, delivery_id
  `;
  const eligible = new Map<string, PendingWake[]>();
  let suppressedOffline = 0;
  let deniedAuth = 0;
  let settledReceipts = 0;
  const settle = (deliveryId: string, status: string, reason: string) => sql`
    UPDATE exodus_observation_deliveries SET status = ${status}, reason = ${reason},
      updated_at = ${startedAt}
    WHERE delivery_id = ${deliveryId} AND status IN ('pending', 'unknown')
  `;
  for (const wake of wakes) {
    const receipt = yield* readReceipt(sql, RequestId.make(`observation:${wake.deliveryId}`));
    if (receipt !== undefined) {
      // Admission is durable evidence even if authorization changed after submission.
      yield* settle(
        wake.deliveryId,
        receipt.outcome.kind === "success" ? "admitted" : "denied_auth",
        "Observation admission already has a durable receipt",
      );
      settledReceipts++;
      continue;
    }
    if (wake.status === "unknown" || wake.ruleId === null) continue;

    const subscription = yield* readSubscriptionInTx(wake.subscriptionId);
    const rule = (yield* listObservationRulesInTx(wake.subscriptionId)).find(
      ({ ruleId }) => ruleId === wake.ruleId,
    );
    if (
      subscription?.status !== "active" ||
      rule?.status !== "active" ||
      rule.version !== wake.version ||
      (yield* authorizeObservationRuleTarget(subscription, rule)) === undefined
    ) {
      yield* settle(
        wake.deliveryId,
        "denied_auth",
        "Observation execution is no longer authorized",
      );
      deniedAuth++;
      continue;
    }
    if (
      !rule.offlineCatchupEnabled ||
      wake.expiresAt === null ||
      wake.expiresAt <= nowMs ||
      wake.dueAt === null
    ) {
      yield* settle(
        wake.deliveryId,
        "suppressed_offline",
        rule.offlineCatchupEnabled
          ? "Offline wake expired before startup"
          : "Offline catch-up is disabled",
      );
      suppressedOffline++;
      continue;
    }
    const group = eligible.get(wake.ruleId);
    if (group === undefined) eligible.set(wake.ruleId, [wake]);
    else group.push(wake);
  }
  for (const [wake, ...collapsed] of eligible.values()) {
    if (wake === undefined) continue;
    suppressedOffline += yield* collapseEligibleWakeGroup(sql, settle, wake, collapsed);
  }
  return { suppressedOffline, deniedAuth, settledReceipts, eligibleWakes: eligible.size };
});

const collapseEligibleWakeGroup = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  settle: (
    deliveryId: ObservationDeliveryId,
    status: "dispatched" | "suppressed_offline" | "denied_auth",
    reason: string | null,
    executionRef?: string | null,
  ) => Effect.Effect<void, SqlError>,
  wake: {
    readonly deliveryId: ObservationDeliveryId;
    readonly eventIds: string;
    readonly sourceRefs: string;
    readonly expiresAt: number | null;
    readonly dueAt: number | null;
  },
  collapsed: ReadonlyArray<{
    readonly deliveryId: ObservationDeliveryId;
    readonly eventIds: string;
    readonly sourceRefs: string;
    readonly expiresAt: number | null;
    readonly dueAt: number | null;
  }>,
) {
  const group = [wake, ...collapsed];
  const eventBuckets = yield* encodeBuckets(group.map(({ eventIds }) => eventIds));
  const sourceBuckets = yield* encodeBuckets(group.map(({ sourceRefs }) => sourceRefs));
  let expiresAt = wake.expiresAt!;
  let dueAt = wake.dueAt!;
  for (const item of collapsed) {
    expiresAt = Math.min(expiresAt, item.expiresAt!);
    dueAt = Math.max(dueAt, item.dueAt!);
  }
  yield* sql`
    UPDATE exodus_observation_deliveries
    SET event_ids_json = (
      SELECT json_group_array(value) FROM (
        SELECT DISTINCT item.value FROM json_each(${eventBuckets}) bucket
        JOIN json_each(bucket.value) item
        JOIN exodus_observation_events event ON event.event_id = item.value
        ORDER BY event.occurred_at, event.event_id
      )
    ), source_refs_json = (
      SELECT json_group_array(json(value)) FROM (
        SELECT DISTINCT item.value FROM json_each(${sourceBuckets}) bucket, json_each(bucket.value) item
        ORDER BY bucket.key, item.key
      )
    ), coalesce_key = json_set(coalesce_key, '$.offline', 1, '$.expiresAt', ${expiresAt}, '$.dueAt', ${dueAt})
    WHERE delivery_id = ${wake.deliveryId}
  `;
  for (const duplicate of collapsed) {
    yield* settle(duplicate.deliveryId, "suppressed_offline", "Collapsed into the startup wake");
  }
  return collapsed.length;
});

export const reconcileObservationSubscriptionsOnStartup = Effect.fn(
  "ObservationRecovery.reconcile",
)(function* (startedAt: string) {
  const sql = yield* SqlClient.SqlClient;
  // Reuse the scheduler's bounded occurrence planner and transactional fact/cursor writer.
  const scheduled = makeScheduledObservation({ startupAt: startedAt });
  yield* scheduled.runDueWork();
  const wakes = yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* reconcileExternalCursors(startedAt);
      return yield* recoverPendingWakes(startedAt);
    }),
  );
  const cursorCounts = yield* sql<{
    coverageMode: "full_catchup" | "latest_snapshot" | "history_gap";
    count: number;
  }>`
      SELECT coverage_mode AS coverageMode, count(*) AS count FROM exodus_observation_cursors
      JOIN exodus_observation_subscriptions USING (subscription_id) WHERE status = 'active'
      GROUP BY coverage_mode ORDER BY coverage_mode
    `;
  return { ...wakes, cursorCounts, nextDueAt: yield* nextBotlessScheduleDueAt() };
});
