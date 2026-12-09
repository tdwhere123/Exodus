import {
  ObservationDeliveryId,
  RequestId,
  type EntityVersion,
  type ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import { StartWorkerResult } from "@exodus/contracts/work";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import type { CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS as builtins,
  EnvironmentSourceRegistry,
  type AnyEnvironmentSourceDefinition,
} from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import { builtinObservationSourceDefinitions } from "../../observation/subscription/builtinSourceCatalog.ts";
import {
  canonicalObservationSourceKind,
  isSupportedObservationSourceKind,
  unsupportedSourceKindReason,
} from "../../observation/subscription/sourceKindSupport.ts";
import {
  excludesExternalRestartGap,
  latestSnapshotSurvivesRestart,
  lookupSourceDefinition,
} from "../../observation/truth/sourceRestartPolicy.ts";
import { authorizeObservationRuleTarget } from "./observationClaim.ts";
import {
  appendObservationDeliveryInTx,
  listObservationRulesInTx,
  nextBotlessScheduleDueAt,
  notifyObservationCommitted,
  readSubscriptionInTx,
  upsertCursorInTx,
} from "../../observation/truth/observationStore.ts";
import { ObservationExecutionDueHint } from "../../platform/clock/SchedulerDueHints.ts";
import { makeScheduledObservation } from "./scheduledObservation.ts";
import {
  readInternalReceipt,
  type InternalCommandReceipt,
} from "../../protocol/command/CommandReceipts.ts";

const BucketJson = Schema.fromJsonString(
  Schema.Struct({
    id: ObservationDeliveryId,
    group: Schema.String,
    offline: Schema.Boolean,
    expiries: Schema.Record(Schema.String, Schema.NullOr(Schema.Finite)),
  }),
);
type ObservationBucket = typeof BucketJson.Type;

const decodeBucket = Schema.decodeUnknownOption(BucketJson);
const encodeBucket = Schema.encodeEffect(BucketJson);
const decodeEventIds = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const decodeWorkerStart = Schema.decodeUnknownOption(StartWorkerResult);
const encodeStringArray = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

const RESTART_GAP_REASON = "Source continuity across process loss is unverified.";

const reconcileExternalCursors = Effect.fn("ObservationRecovery.reconcileExternalCursors")(
  function* (
    startedAt: string,
    preExistingExternalSubscriptionIds: ReadonlySet<string>,
    definitions: ReadonlyArray<AnyEnvironmentSourceDefinition>,
  ) {
    if (preExistingExternalSubscriptionIds.size === 0) return false;
    const sql = yield* SqlClient.SqlClient;
    const preExistingJson = yield* encodeStringArray([...preExistingExternalSubscriptionIds]);
    // A persisted snapshot proves state only at its original checkpoint. For
    // push sources we cannot establish continuity across an unverified restart gap.
    const candidates = yield* sql<{
      readonly subscriptionId: ObservationSubscriptionId;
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
      SELECT
        subscription.subscription_id AS subscriptionId,
        subscription.source_kind AS sourceKind,
        subscription.version AS subscriptionVersion,
        cursor.version AS cursorVersion,
        cursor.cursor_value AS cursorValue,
        cursor.coverage_mode AS coverageMode,
        cursor.covered_from_at AS coveredFromAt,
        cursor.covered_through_at AS coveredThroughAt,
        cursor.gap_reason AS gapReason,
        cursor.last_sync_at AS lastSyncAt
      FROM exodus_observation_subscriptions AS subscription
      JOIN json_each(${preExistingJson}) AS cohort
        ON cohort.value = subscription.subscription_id
      LEFT JOIN exodus_observation_cursors AS cursor
        ON cursor.subscription_id = subscription.subscription_id
      WHERE subscription.status = 'active'
      ORDER BY subscription.subscription_id
    `;
    let changed = false;
    for (const candidate of candidates) {
      const definition = lookupSourceDefinition(candidate.sourceKind, definitions);
      if (definition !== undefined && excludesExternalRestartGap(definition)) continue;
      const missing = candidate.cursorVersion === null;
      const stale = candidate.lastSyncAt !== null && candidate.lastSyncAt < startedAt;
      if (!missing && !stale) continue;
      if (
        definition !== undefined &&
        !missing &&
        latestSnapshotSurvivesRestart(definition) &&
        candidate.coverageMode === "latest_snapshot"
      ) {
        continue;
      }
      yield* upsertCursorInTx({
        subscriptionId: candidate.subscriptionId,
        cursorValue: candidate.cursorValue,
        coverageMode: "history_gap",
        coveredFromAt: candidate.coveredFromAt as never,
        coveredThroughAt: candidate.coveredThroughAt as never,
        gapReason: candidate.gapReason ?? RESTART_GAP_REASON,
        lastSyncAt: startedAt as never,
        expectedVersion: candidate.cursorVersion,
        expectedSubscriptionVersion: candidate.subscriptionVersion,
      });
      changed = true;
    }
    return changed;
  },
);

type PendingWakeRow = {
  readonly status: "pending" | "unknown";
  readonly deliveryId: string;
  readonly subscriptionId: ObservationSubscriptionId;
  readonly ruleId: string | null;
  readonly ruleVersion: number | null;
  readonly grantId: string | null;
  readonly grantRevision: number | null;
  readonly channel: "worker_execution" | "deterministic_execution";
  readonly coalesceKey: string;
  readonly claimGeneration: string | null;
  readonly executionRef: string | null;
  readonly eventIds: string;
  readonly sourceRefs: string;
  readonly createdAt: string;
};

type ClassifiedOutcome = {
  readonly status: "admitted" | "denied_auth" | "failed" | "unknown";
  readonly reason: string;
  readonly executionRef: string | null;
};

function classifyReceiptOutcome(
  receipt: InternalCommandReceipt | CommandReceipt,
  currentExecutionRef: string | null,
): ClassifiedOutcome {
  if (receipt.outcome.kind === "success") {
    const value = receipt.outcome.value;
    if (
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      "kind" in value &&
      value.kind === "project_grant_required"
    ) {
      return {
        status: "denied_auth",
        reason: "The Worker project grant is unavailable",
        executionRef: null,
      };
    }
    const started = decodeWorkerStart(value);
    return {
      status: "admitted",
      reason: "Observation admission already has a durable receipt",
      executionRef: Option.isSome(started) ? started.value.attempt.attemptId : currentExecutionRef,
    };
  }
  switch (receipt.outcome.error._tag) {
    case "permission_denied":
    case "target_invalidated":
    case "version_conflict":
      return {
        status: "denied_auth",
        reason: "Worker authorization changed before admission",
        executionRef: null,
      };
    case "internal_fault":
    case "unknown_outcome":
      return {
        status: "unknown",
        reason: "Worker admission outcome is unsettled",
        executionRef: currentExecutionRef,
      };
    default:
      return {
        status: "failed",
        reason: `Worker admission failed (${receipt.outcome.error._tag})`,
        executionRef: currentExecutionRef,
      };
  }
}

const restoreDurableExecutionRefInTx = Effect.fn("ObservationRecovery.restoreDurableExecutionRef")(
  function* (wake: PendingWakeRow) {
    const sql = yield* SqlClient.SqlClient;
    if (wake.channel === "worker_execution") {
      const [row] = yield* sql<{ executionRef: string }>`
        SELECT attempt.attempt_id AS executionRef
        FROM exodus_work_items AS work
        JOIN exodus_work_attempts AS attempt ON attempt.work_item_id = work.work_item_id
        WHERE work.origin_delivery_id = ${wake.deliveryId}
           OR (${wake.executionRef} IS NOT NULL AND attempt.attempt_id = ${wake.executionRef})
        ORDER BY attempt.attempt_ordinal DESC
        LIMIT 1
      `;
      return row?.executionRef ?? null;
    }
    const idempotencyKey = `observation:${wake.deliveryId}`;
    const [row] = yield* sql<{ executionRef: string }>`
      SELECT run_id AS executionRef
      FROM workflow_runs
      WHERE idempotency_key = ${idempotencyKey}
         OR (${wake.executionRef} IS NOT NULL AND run_id = ${wake.executionRef})
      ORDER BY started_at DESC
      LIMIT 1
    `;
    return row?.executionRef ?? null;
  },
);

const loadPendingWakeCohort = Effect.fn("ObservationRecovery.loadPendingWakeCohort")(function* (
  offlineGroup: string,
  preExistingDeliveryIds: ReadonlySet<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  const allRows = yield* sql<PendingWakeRow>`
      SELECT status, delivery_id AS deliveryId, subscription_id AS subscriptionId, rule_id AS ruleId,
        rule_version AS ruleVersion, grant_id AS grantId, grant_revision AS grantRevision,
        channel, coalesce_key AS coalesceKey, claim_generation AS claimGeneration,
        execution_ref AS executionRef, event_ids_json AS eventIds, source_refs_json AS sourceRefs,
        created_at AS createdAt
      FROM exodus_observation_deliveries
      WHERE status IN ('pending', 'unknown')
        AND channel IN ('worker_execution', 'deterministic_execution')
      ORDER BY created_at, delivery_id
    `;
  return allRows
    .map((row) => ({ row, bucket: decodeBucket(row.coalesceKey) }))
    .filter(
      ({ row, bucket }) =>
        row.status === "unknown" ||
        preExistingDeliveryIds.has(row.deliveryId) ||
        (Option.isSome(bucket) && bucket.value.group === offlineGroup),
    )
    .sort((left, right) => {
      const leftOffline = Option.isSome(left.bucket) && left.bucket.value.group === offlineGroup;
      const rightOffline = Option.isSome(right.bucket) && right.bucket.value.group === offlineGroup;
      if (leftOffline !== rightOffline) return leftOffline ? -1 : 1;
      if (left.row.createdAt !== right.row.createdAt) {
        return left.row.createdAt < right.row.createdAt ? -1 : 1;
      }
      return left.row.deliveryId < right.row.deliveryId
        ? -1
        : left.row.deliveryId > right.row.deliveryId
          ? 1
          : 0;
    });
});

const settlePendingWakeRow = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  startedAt: string,
  deliveryId: string,
  status: string,
  reason: string,
  executionRef: string | null = null,
) {
  const updated = yield* sql`
    UPDATE exodus_observation_deliveries
    SET status = ${status},
        reason = ${reason},
        execution_ref = COALESCE(${executionRef}, execution_ref),
        updated_at = ${startedAt}
    WHERE delivery_id = ${deliveryId} AND status IN ('pending', 'unknown')
    RETURNING delivery_id
  `;
  if (updated.length > 0) {
    yield* appendObservationDeliveryInTx(deliveryId);
    return true;
  }
  return false;
});

const trySettleWakeReceiptOrUnknown = Effect.fn("ObservationRecovery.settleWakeReceiptOrUnknown")(
  function* (startedAt: string, wake: PendingWakeRow) {
    const sql = yield* SqlClient.SqlClient;
    const stored = yield* readInternalReceipt(
      sql,
      RequestId.make(`observation:${wake.deliveryId}`),
    );
    if (stored !== undefined) {
      const classified = classifyReceiptOutcome(stored.receipt, wake.executionRef);
      if (classified.status === "unknown") {
        const restoredRef = yield* restoreDurableExecutionRefInTx(wake);
        if (restoredRef !== null) {
          const changed = yield* settlePendingWakeRow(
            sql,
            startedAt,
            wake.deliveryId,
            "admitted",
            "Restored from durable execution record",
            restoredRef,
          );
          return { handled: true, settledReceipts: 0, restoredExecutions: 1, changed };
        }
        const changed =
          wake.status === "pending"
            ? yield* settlePendingWakeRow(
                sql,
                startedAt,
                wake.deliveryId,
                "unknown",
                classified.reason,
                classified.executionRef,
              )
            : false;
        return { handled: true, settledReceipts: 0, restoredExecutions: 0, changed };
      }
      const boundedStatus =
        wake.claimGeneration !== null && classified.status === "denied_auth"
          ? "failed"
          : classified.status;
      const changed = yield* settlePendingWakeRow(
        sql,
        startedAt,
        wake.deliveryId,
        boundedStatus,
        classified.reason,
        classified.executionRef,
      );
      return { handled: true, settledReceipts: 1, restoredExecutions: 0, changed };
    }
    if (wake.status === "unknown") {
      const restoredRef = yield* restoreDurableExecutionRefInTx(wake);
      if (restoredRef !== null) {
        const changed = yield* settlePendingWakeRow(
          sql,
          startedAt,
          wake.deliveryId,
          "admitted",
          "Restored from durable execution record",
          restoredRef,
        );
        return { handled: true, settledReceipts: 0, restoredExecutions: 1, changed };
      }
      return { handled: true, settledReceipts: 0, restoredExecutions: 0, changed: false };
    }
    return { handled: false, settledReceipts: 0, restoredExecutions: 0, changed: false };
  },
);

// Upgraded databases may retain scheduled-task subscriptions. Deny pending wakes
// unless the matching enabled scheduled_tasks row remains; other readers and webhook FKs still need the table.
const leftoverScheduledTaskEnabled = Effect.fn("ObservationRecovery.leftoverScheduledTaskEnabled")(
  function* (subscription: ObservationSubscription | undefined) {
    if (
      subscription === undefined ||
      subscription.credentialScopeKey !== subscription.subscriptionId ||
      !subscription.subscriptionId.startsWith('["scheduled-task",')
    ) {
      return true;
    }
    const sql = yield* SqlClient.SqlClient;
    const [activeTask] = yield* sql`
      SELECT 1 FROM scheduled_tasks
      WHERE task_id = ${subscription.targetKey} AND project_id IS ${subscription.projectId}
        AND json_array('scheduled-task', task_id, created_at) = ${subscription.subscriptionId}
        AND enabled = 1
    `;
    return activeTask !== undefined;
  },
);

const evaluateOfflinePendingWake = Effect.fn("ObservationRecovery.evaluateOfflinePendingWake")(
  function* (
    startedAt: string,
    nowMs: number,
    wake: PendingWakeRow,
    bucket: Option.Option<ObservationBucket>,
  ) {
    const sql = yield* SqlClient.SqlClient;
    if (wake.ruleId === null) return { outcome: "skip" as const, changed: false };
    const subscription = yield* readSubscriptionInTx(wake.subscriptionId);
    const registry = Option.getOrUndefined(yield* Effect.serviceOption(EnvironmentSourceRegistry));
    if (
      subscription !== undefined &&
      !isSupportedObservationSourceKind(subscription.sourceKind, registry)
    ) {
      const changed = yield* settlePendingWakeRow(
        sql,
        startedAt,
        wake.deliveryId,
        "unsupported_source",
        unsupportedSourceKindReason(subscription.sourceKind),
      );
      return { outcome: "unsupported_source" as const, changed };
    }
    if (Option.isNone(bucket)) {
      const changed = yield* settlePendingWakeRow(
        sql,
        startedAt,
        wake.deliveryId,
        "suppressed_offline",
        "Pre-existing delivery has no structured timing provenance",
      );
      return { outcome: "suppressed_offline" as const, changed };
    }
    const rule = (yield* listObservationRulesInTx(wake.subscriptionId)).find(
      ({ ruleId }) => ruleId === wake.ruleId,
    );
    const matchesVersions =
      rule !== undefined &&
      rule.version === wake.ruleVersion &&
      rule.grantId === wake.grantId &&
      rule.grantRevision === wake.grantRevision;

    if (subscription?.status === "active" && matchesVersions && rule.status === "paused") {
      const changed = yield* settlePendingWakeRow(
        sql,
        startedAt,
        wake.deliveryId,
        "withheld_rule_paused",
        "The Automation rule is paused",
      );
      return { outcome: "withheld_rule_paused" as const, changed };
    }

    const scheduledTaskActive = yield* leftoverScheduledTaskEnabled(subscription);

    if (
      subscription?.status !== "active" ||
      !matchesVersions ||
      rule.status !== "active" ||
      !scheduledTaskActive ||
      canonicalObservationSourceKind(subscription.sourceKind) === builtins.workflow ||
      (yield* authorizeObservationRuleTarget(subscription, rule)) === undefined
    ) {
      const changed = yield* settlePendingWakeRow(
        sql,
        startedAt,
        wake.deliveryId,
        "denied_auth",
        "Observation execution is no longer authorized",
      );
      return { outcome: "denied_auth" as const, changed };
    }
    if (!rule.offlineCatchupEnabled) {
      const changed = yield* settlePendingWakeRow(
        sql,
        startedAt,
        wake.deliveryId,
        "suppressed_offline",
        "Offline catch-up is disabled",
      );
      return { outcome: "suppressed_offline" as const, changed };
    }

    const memberIds = decodeEventIds(wake.eventIds);
    const eventList = Option.isSome(memberIds) ? memberIds.value : [];
    const liveEventIds = eventList.filter((eventId) => {
      if (!Object.hasOwn(bucket.value.expiries, eventId)) return false;
      const expiry = bucket.value.expiries[eventId];
      return expiry === null || (expiry !== undefined && expiry > nowMs);
    });
    if (liveEventIds.length === 0) {
      const changed = yield* settlePendingWakeRow(
        sql,
        startedAt,
        wake.deliveryId,
        "expired",
        "Offline wake expired before startup",
      );
      return { outcome: "suppressed_offline" as const, changed };
    }
    return { outcome: "eligible" as const, bucket: bucket.value, liveEventIds };
  },
);

const recoverPendingWakes = Effect.fn("ObservationRecovery.recoverPendingWakes")(function* (
  startedAt: string,
  preExistingDeliveryIds: ReadonlySet<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  const nowMs = DateTime.toEpochMillis(DateTime.makeUnsafe(startedAt));
  const offlineGroup = `offline:${startedAt}`;
  const recoveryGeneration = `recovery:${startedAt}:${uuidV4Unsafe()}`;
  const cohort = yield* loadPendingWakeCohort(offlineGroup, preExistingDeliveryIds);

  const eligible = new Map<
    string,
    Array<{
      readonly wake: PendingWakeRow;
      readonly bucket: ObservationBucket;
      readonly liveEventIds: ReadonlyArray<string>;
    }>
  >();
  let suppressedOffline = 0;
  let deniedAuth = 0;
  let withheldPaused = 0;
  let settledReceipts = 0;
  let restoredExecutions = 0;
  let changedDeliveries = false;

  const settle = (
    deliveryId: string,
    status: string,
    reason: string,
    executionRef: string | null = null,
  ) =>
    settlePendingWakeRow(sql, startedAt, deliveryId, status, reason, executionRef).pipe(
      Effect.tap((updated) =>
        Effect.sync(() => {
          if (updated) changedDeliveries = true;
        }),
      ),
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.asVoid,
    );

  for (const { row: wake, bucket } of cohort) {
    const receiptPhase = yield* trySettleWakeReceiptOrUnknown(startedAt, wake);
    if (receiptPhase.changed) changedDeliveries = true;
    settledReceipts += receiptPhase.settledReceipts;
    restoredExecutions += receiptPhase.restoredExecutions;
    if (receiptPhase.handled) continue;

    const evaluated = yield* evaluateOfflinePendingWake(startedAt, nowMs, wake, bucket);
    if (evaluated.outcome === "eligible") {
      if (wake.ruleId === null) continue;
      const group = eligible.get(wake.ruleId);
      const entry = { wake, bucket: evaluated.bucket, liveEventIds: evaluated.liveEventIds };
      if (group === undefined) eligible.set(wake.ruleId, [entry]);
      else group.push(entry);
      continue;
    }
    if (evaluated.changed) changedDeliveries = true;
    if (evaluated.outcome === "suppressed_offline") suppressedOffline++;
    else if (evaluated.outcome === "denied_auth") deniedAuth++;
    else if (evaluated.outcome === "withheld_rule_paused") withheldPaused++;
  }

  for (const entries of eligible.values()) {
    const [survivor, ...duplicates] = entries;
    if (survivor === undefined) continue;
    const result = yield* collapseEligibleWakeGroup(
      sql,
      settle,
      startedAt,
      recoveryGeneration,
      survivor,
      duplicates,
    );
    suppressedOffline += result.collapsedCount;
    if (result.updated) changedDeliveries = true;
  }

  return {
    suppressedOffline,
    deniedAuth,
    withheldPaused,
    settledReceipts,
    restoredExecutions,
    eligibleWakes: eligible.size,
    changedDeliveries,
  };
});

const collapseEligibleWakeGroup = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  settle: (
    deliveryId: string,
    status: string,
    reason: string,
    executionRef?: string | null,
  ) => Effect.Effect<void, SqlError | Schema.SchemaError>,
  startedAt: string,
  recoveryGeneration: string,
  survivor: {
    readonly wake: PendingWakeRow;
    readonly bucket: ObservationBucket;
    readonly liveEventIds: ReadonlyArray<string>;
  },
  duplicates: ReadonlyArray<{
    readonly wake: PendingWakeRow;
    readonly bucket: ObservationBucket;
    readonly liveEventIds: ReadonlyArray<string>;
  }>,
) {
  const group = [survivor, ...duplicates];
  const mergedExpiries: Record<string, number | null> = {};
  const liveIds: string[] = [];
  for (const item of group) {
    for (const eventId of item.liveEventIds) {
      liveIds.push(eventId);
      const candidate = item.bucket.expiries[eventId] ?? null;
      const current = mergedExpiries[eventId];
      if (current === undefined) mergedExpiries[eventId] = candidate;
      else if (current !== null && candidate !== null) {
        mergedExpiries[eventId] = Math.min(current, candidate);
      } else {
        mergedExpiries[eventId] = current ?? candidate;
      }
    }
  }
  const liveIdsJson = yield* encodeStringArray(liveIds);
  const nextCoalesceKey = yield* encodeBucket({
    id: ObservationDeliveryId.make(survivor.wake.deliveryId),
    group: survivor.bucket.group,
    offline: true,
    expiries: mergedExpiries,
  });
  const [updated] = yield* sql`
    UPDATE exodus_observation_deliveries
    SET event_ids_json = COALESCE(
          (
            SELECT json_group_array(event_id) FROM (
              SELECT DISTINCT event.event_id
              FROM json_each(${liveIdsJson}) AS member
              JOIN exodus_observation_events AS event ON event.event_id = member.value
              WHERE event.subscription_id = ${survivor.wake.subscriptionId}
              ORDER BY event.occurred_at, event.event_id
            )
          ),
          event_ids_json
        ),
        source_refs_json = COALESCE(
          (
            SELECT json_group_array(json_object('sourceId', source_id, 'revision', source_revision)) FROM (
              SELECT DISTINCT event.event_id, event.occurred_at, event.source_id, event.source_revision
              FROM json_each(${liveIdsJson}) AS member
              JOIN exodus_observation_events AS event ON event.event_id = member.value
              WHERE event.subscription_id = ${survivor.wake.subscriptionId}
              ORDER BY event.occurred_at, event.event_id
            )
          ),
          source_refs_json
        ),
        coalesce_key = ${nextCoalesceKey},
        timing_generation = ${recoveryGeneration},
        due_mono_ms = 0,
        updated_at = ${startedAt}
    WHERE delivery_id = ${survivor.wake.deliveryId} AND status = 'pending'
    RETURNING delivery_id
  `;
  if (updated !== undefined) {
    yield* appendObservationDeliveryInTx(survivor.wake.deliveryId);
    const hint = yield* ObservationExecutionDueHint;
    if (hint !== undefined) yield* sql.afterCommit(hint.invalidate);
  }
  for (const duplicate of duplicates) {
    yield* settle(
      duplicate.wake.deliveryId,
      "suppressed_offline",
      "Collapsed into the startup wake",
    );
  }
  return { collapsedCount: duplicates.length, updated: updated !== undefined };
});

export const reconcileObservationSubscriptionsOnStartup = Effect.fn(
  "ObservationRecovery.reconcile",
)(function* (startedAt: string) {
  const sql = yield* SqlClient.SqlClient;
  const registry = Option.getOrUndefined(yield* Effect.serviceOption(EnvironmentSourceRegistry));
  const definitions = registry?.definitions ?? builtinObservationSourceDefinitions;
  // Snapshot the pre-existing cohort before running the scheduler so recovery
  // never relies on startedAt wall-clock ordering.
  const active = yield* sql<{ subscriptionId: string; sourceKind: string }>`
    SELECT subscription_id AS subscriptionId, source_kind AS sourceKind
    FROM exodus_observation_subscriptions
    WHERE status = 'active'
  `;
  const preExistingExternalSubscriptionIds = new Set(
    active.flatMap(({ subscriptionId, sourceKind }) => {
      const definition = lookupSourceDefinition(sourceKind, definitions);
      // A missing definition is unverified. It still enters recovery so the cursor becomes history_gap.
      if (definition !== undefined && excludesExternalRestartGap(definition)) return [];
      return [subscriptionId];
    }),
  );
  const preExistingDeliveryIds = new Set(
    (yield* sql<{ deliveryId: string }>`
        SELECT delivery_id AS deliveryId
        FROM exodus_observation_deliveries
        WHERE status IN ('pending', 'unknown')
          AND channel IN ('worker_execution', 'deterministic_execution')
      `).map(({ deliveryId }) => deliveryId),
  );

  // Reuse the scheduler's bounded occurrence planner and transactional fact/cursor writer.
  const scheduled = makeScheduledObservation({ startupAt: startedAt });
  yield* scheduled.runDueWork();
  const wakes = yield* sql.withTransaction(
    Effect.gen(function* () {
      const changedCursors = yield* reconcileExternalCursors(
        startedAt,
        preExistingExternalSubscriptionIds,
        definitions,
      );
      const wakeResult = yield* recoverPendingWakes(startedAt, preExistingDeliveryIds);
      return { ...wakeResult, changedCursors };
    }),
  );
  if (wakes.changedDeliveries || wakes.changedCursors) yield* notifyObservationCommitted;
  const cursorCounts = yield* sql<{
    coverageMode: "full_catchup" | "latest_snapshot" | "history_gap";
    count: number;
  }>`
      SELECT coverage_mode AS coverageMode, count(*) AS count FROM exodus_observation_cursors
      JOIN exodus_observation_subscriptions USING (subscription_id) WHERE status = 'active'
      GROUP BY coverage_mode ORDER BY coverage_mode
    `;
  const { changedDeliveries: _changed, changedCursors: _changedCursors, ...summary } = wakes;
  return { ...summary, cursorCounts, nextDueAt: yield* nextBotlessScheduleDueAt() };
});
