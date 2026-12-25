import type { EntityVersion, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { Identifier } from "effect/sql/Statement";

const PAGE_SIZE = 64;

// One statement freezes both sets before the scheduler can add live work. The writer
// owns these temporary tables across transactions, including the scheduler's commits.
export const freezeObservationCohort = Effect.fn("ObservationRecovery.freezeCohort")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const cohort = sql(`observation_recovery_${uuidV4Unsafe()}`);
  yield* Effect.acquireRelease(
    sql`CREATE TEMP TABLE ${cohort} (
      kind TEXT NOT NULL, id TEXT NOT NULL, source_kind TEXT, PRIMARY KEY(kind, id)
    ) WITHOUT ROWID`,
    () => sql`DROP TABLE temp.${cohort}`.pipe(Effect.orDie),
  );
  yield* sql`
    INSERT INTO temp.${cohort}
    SELECT 'subscription', subscription_id, source_kind
    FROM exodus_observation_subscriptions WHERE status = 'active'
    UNION ALL
    SELECT 'delivery', delivery_id, NULL FROM exodus_observation_deliveries
    WHERE status IN ('pending', 'unknown')
      AND channel IN ('worker_execution', 'deterministic_execution')
  `;
  return cohort;
});

export const readCursorPage = Effect.fn("ObservationRecovery.readCursorPage")(function* (
  cohort: Identifier,
  after: string | undefined,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    readonly subscriptionId: ObservationSubscriptionId;
    readonly originalKind: string;
    readonly sourceKind: string;
    readonly subscriptionVersion: EntityVersion;
    readonly cursorVersion: EntityVersion | null;
    readonly cursorValue: string | null;
    readonly coverageMode:
      | "full_catchup"
      | "latest_snapshot"
      | "history_gap"
      | "push_stream"
      | null;
    readonly coveredFromAt: string | null;
    readonly coveredThroughAt: string | null;
    readonly gapReason: string | null;
    readonly lastSyncAt: string | null;
  }>`
    SELECT cohort.id AS subscriptionId, cohort.source_kind AS originalKind,
      subscription.source_kind AS sourceKind, subscription.version AS subscriptionVersion,
      cursor.version AS cursorVersion, cursor.cursor_value AS cursorValue,
      cursor.coverage_mode AS coverageMode, cursor.covered_from_at AS coveredFromAt,
      cursor.covered_through_at AS coveredThroughAt, cursor.gap_reason AS gapReason,
      cursor.last_sync_at AS lastSyncAt
    FROM temp.${cohort} AS cohort
    JOIN exodus_observation_subscriptions AS subscription ON subscription.subscription_id = cohort.id
    LEFT JOIN exodus_observation_cursors AS cursor ON cursor.subscription_id = cohort.id
    WHERE cohort.kind = 'subscription' AND subscription.status = 'active'
      ${after === undefined ? sql`` : sql`AND cohort.id > ${after}`}
    ORDER BY cohort.id LIMIT ${PAGE_SIZE}
  `;
});

export type PendingWakeRow = {
  readonly status: "pending" | "unknown";
  readonly deliveryId: string;
  readonly subscriptionId: ObservationSubscriptionId;
  readonly ruleId: string;
  readonly ruleVersion: number;
  readonly grantId: string | null;
  readonly grantRevision: number | null;
  readonly channel: "worker_execution" | "deterministic_execution";
  readonly coalesceKey: string;
  readonly claimGeneration: string | null;
  readonly executionRef: string | null;
  readonly eventIds: string;
};

// Freeze the post-scheduler ordering once. One rule is contiguous across pages and its
// startup bucket wins over older pending deliveries, even when their timestamps tie.
export const freezeWakeOrder = Effect.fn("ObservationRecovery.freezeWakeOrder")(function* (
  cohort: Identifier,
  offlineGroup: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const ordered = sql(`observation_wakes_${uuidV4Unsafe()}`);
  yield* Effect.acquireRelease(
    sql`
      CREATE TEMP TABLE ${ordered} AS
      SELECT wake.delivery_id, cohort.id IS NOT NULL AS preexisting
      FROM exodus_observation_deliveries AS wake
      LEFT JOIN temp.${cohort} AS cohort ON cohort.kind = 'delivery' AND cohort.id = wake.delivery_id
      WHERE wake.status IN ('pending', 'unknown')
        AND wake.channel IN ('worker_execution', 'deterministic_execution')
      ORDER BY wake.rule_id,
        CASE WHEN json_valid(wake.coalesce_key)
          THEN json_extract(wake.coalesce_key, '$.group') IS ${offlineGroup} ELSE 0 END DESC,
        wake.created_at, wake.delivery_id
    `,
    () => sql`DROP TABLE temp.${ordered}`.pipe(Effect.orDie),
  );
  return ordered;
});

export const readWakePage = Effect.fn("ObservationRecovery.readWakePage")(function* (
  ordered: Identifier,
  after: number,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<PendingWakeRow & { position: number; preexisting: number }>`
    SELECT ordered.rowid AS position, ordered.preexisting, status, wake.delivery_id AS deliveryId,
      subscription_id AS subscriptionId, rule_id AS ruleId, rule_version AS ruleVersion,
      grant_id AS grantId, grant_revision AS grantRevision, channel, coalesce_key AS coalesceKey,
      claim_generation AS claimGeneration, execution_ref AS executionRef, event_ids_json AS eventIds
    FROM temp.${ordered} AS ordered
    JOIN exodus_observation_deliveries AS wake ON wake.delivery_id = ordered.delivery_id
    WHERE ordered.rowid > ${after} ORDER BY ordered.rowid LIMIT ${PAGE_SIZE}
  `;
});
