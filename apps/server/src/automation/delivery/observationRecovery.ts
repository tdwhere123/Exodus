import { ObservationDeliveryId, RequestId } from "@exodus/contracts/protocol/identity";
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
import type { Identifier } from "effect/sql/Statement";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import {
  freezeObservationCohort,
  freezeWakeOrder,
  readCursorPage,
  readWakePage,
  type PendingWakeRow,
} from "./observationRecoveryPages.ts";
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
import {
  authorizeObservationRuleTarget,
  decodeBucket,
  encodeBucket,
  type ObservationBucket,
} from "./observationClaim.ts";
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
} from "../../protocol/command/UnifiedCommandReceiptStore.ts";

const decodeEventIds = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const decodeWorkerStart = Schema.decodeUnknownOption(StartWorkerResult);
const encodeStringArray = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

const RESTART_GAP_REASON = "Source continuity across process loss is unverified.";

const reconcileExternalCursors = Effect.fn("ObservationRecovery.reconcileExternalCursors")(
  function* (
    startedAt: string,
    cohort: Identifier,
    definitions: ReadonlyArray<AnyEnvironmentSourceDefinition>,
  ) {
    const sql = yield* SqlClient.SqlClient;
    let after: string | undefined;
    // A persisted snapshot proves state only at its original checkpoint. For
    // push sources we cannot establish continuity across an unverified restart gap.
    let changed = false;
    while (true) {
      const candidates = yield* readCursorPage(cohort, after);
      if (candidates.length === 0) break;
      for (const candidate of candidates) {
        after = candidate.subscriptionId;
        if (candidate.originalKind !== candidate.sourceKind) {
          const original = lookupSourceDefinition(candidate.originalKind, definitions);
          if (original !== undefined && excludesExternalRestartGap(original)) continue;
        }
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
        const cursor = yield* upsertCursorInTx({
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
        // A restart gap changes coverage only. Never promote a checkpoint that
        // did not belong to the cursor we just advanced in this transaction.
        if (candidate.cursorVersion !== null && candidate.cursorValue !== null) {
          yield* sql`
            UPDATE exodus_calendar_checkpoints SET cursor_version = ${cursor.version}
            WHERE subscription_id = ${candidate.subscriptionId}
              AND cursor_version = ${candidate.cursorVersion}
          `;
        }
        changed = true;
      }
    }
    return changed;
  },
);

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

// Called for each wake inside the traced startup transaction.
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

// Upgraded databases may retain retired native scheduled-task subscriptions.
// Since scheduled_tasks is retired from the schema, reject any leftover wakes.
const isRetiredScheduledTaskSubscription = (subscription: ObservationSubscription | undefined) =>
  subscription !== undefined &&
  subscription.credentialScopeKey === subscription.subscriptionId &&
  subscription.subscriptionId.startsWith('["scheduled-task",');

const evaluateOfflinePendingWake = Effect.fn("ObservationRecovery.evaluateOfflinePendingWake")(
  function* (
    startedAt: string,
    nowMs: number,
    wake: PendingWakeRow,
    bucket: Option.Option<ObservationBucket>,
  ) {
    const sql = yield* SqlClient.SqlClient;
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

    const retiredScheduledTask = isRetiredScheduledTaskSubscription(subscription);

    if (
      subscription?.status !== "active" ||
      !matchesVersions ||
      rule.status !== "active" ||
      retiredScheduledTask ||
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

type WakeGroup = {
  readonly wake: PendingWakeRow;
  readonly group: string;
  readonly expiries: Map<string, number | null>;
};

const recoverPendingWakes = Effect.fn("ObservationRecovery.recoverPendingWakes")(function* (
  startedAt: string,
  cohort: Identifier,
) {
  const sql = yield* SqlClient.SqlClient;
  const nowMs = DateTime.toEpochMillis(DateTime.makeUnsafe(startedAt));
  const offlineGroup = `offline:${startedAt}`;
  const recoveryGeneration = `recovery:${startedAt}:${uuidV4Unsafe()}`;
  const ordered = yield* freezeWakeOrder(cohort, offlineGroup);
  let after = 0;
  let survivor: WakeGroup | undefined;
  let eligibleWakes = 0;
  let suppressedOffline = 0;
  let deniedAuth = 0;
  let withheldPaused = 0;
  let settledReceipts = 0;
  let restoredExecutions = 0;
  let changedDeliveries = false;

  while (true) {
    const page = yield* readWakePage(ordered, after);
    if (page.length === 0) break;
    for (const wake of page) {
      after = wake.position;
      const bucket = decodeBucket(wake.coalesceKey);
      if (
        wake.status !== "unknown" &&
        !wake.preexisting &&
        !(Option.isSome(bucket) && bucket.value.group === offlineGroup)
      )
        continue;
      const receiptPhase = yield* trySettleWakeReceiptOrUnknown(startedAt, wake);
      if (receiptPhase.changed) changedDeliveries = true;
      settledReceipts += receiptPhase.settledReceipts;
      restoredExecutions += receiptPhase.restoredExecutions;
      if (receiptPhase.handled) continue;

      const evaluated = yield* evaluateOfflinePendingWake(startedAt, nowMs, wake, bucket);
      if (evaluated.outcome === "eligible") {
        // Keep an incomplete window separate from startup's immediately due wake.
        if (evaluated.bucket.awaitingCoverage) continue;
        if (survivor?.wake.ruleId !== wake.ruleId) {
          if (survivor !== undefined) {
            yield* persistWakeGroup(sql, startedAt, recoveryGeneration, survivor);
          }
          survivor = { wake, group: evaluated.bucket.group, expiries: new Map() };
          eligibleWakes++;
          changedDeliveries = true;
        } else {
          yield* settlePendingWakeRow(
            sql,
            startedAt,
            wake.deliveryId,
            "suppressed_offline",
            "Collapsed into the startup wake",
          );
          suppressedOffline++;
        }
        // Keep only the combined payload needed by the surviving delivery across pages.
        for (const id of evaluated.liveEventIds) {
          const expiry = evaluated.bucket.expiries[id] ?? null;
          const current = survivor.expiries.get(id);
          survivor.expiries.set(
            id,
            current == null || expiry === null ? (current ?? expiry) : Math.min(current, expiry),
          );
        }
        continue;
      }
      if (evaluated.changed) changedDeliveries = true;
      if (evaluated.outcome === "suppressed_offline") suppressedOffline++;
      else if (evaluated.outcome === "denied_auth") deniedAuth++;
      else if (evaluated.outcome === "withheld_rule_paused") withheldPaused++;
    }
  }
  if (survivor !== undefined) yield* persistWakeGroup(sql, startedAt, recoveryGeneration, survivor);

  return {
    suppressedOffline,
    deniedAuth,
    withheldPaused,
    settledReceipts,
    restoredExecutions,
    eligibleWakes,
    changedDeliveries,
  };
}, Effect.scoped);

const persistWakeGroup = Effect.fn("ObservationRecovery.persistWakeGroup")(function* (
  sql: SqlClient.SqlClient,
  startedAt: string,
  recoveryGeneration: string,
  survivor: WakeGroup,
) {
  const liveIdsJson = yield* encodeStringArray([...survivor.expiries.keys()]);
  const nextCoalesceKey = yield* encodeBucket({
    id: ObservationDeliveryId.make(survivor.wake.deliveryId),
    group: survivor.group,
    offline: true,
    expiries: Object.fromEntries(survivor.expiries),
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
});

export const reconcileObservationSubscriptionsOnStartup = Effect.fn(
  "ObservationRecovery.reconcile",
)(function* (startedAt: string) {
  const sql = yield* SqlClient.SqlClient;
  const registry = Option.getOrUndefined(yield* Effect.serviceOption(EnvironmentSourceRegistry));
  const definitions = registry?.definitions ?? builtinObservationSourceDefinitions;
  // Snapshot the pre-existing cohort before running the scheduler so recovery
  // never relies on startedAt wall-clock ordering.
  const cohort = yield* freezeObservationCohort();

  // Reuse the scheduler's bounded occurrence planner and transactional fact/cursor writer.
  const scheduled = makeScheduledObservation({ startupAt: startedAt });
  yield* scheduled.runDueWork();
  const wakes = yield* sql.withTransaction(
    Effect.gen(function* () {
      const changedCursors = yield* reconcileExternalCursors(startedAt, cohort, definitions);
      const wakeResult = yield* recoverPendingWakes(startedAt, cohort);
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
}, Effect.scoped);
