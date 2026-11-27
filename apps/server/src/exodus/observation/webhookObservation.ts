import { PositiveInt, type ScheduledTask } from "@exodus/contracts";
import { ObservationSubscriptionId, type ObservationSubscription } from "@exodus/contracts/exodus";
import { BUILTIN_OBSERVATION_SOURCE_KINDS, ObservationSourceKind } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { resolveWebhookDedupeKeys } from "@exodus/connector-webhook/dedupe";
import { buildWebhookObservationBatch } from "@exodus/connector-webhook/ingress";
import type { WebhookDeliveryRequest } from "@exodus/connector-webhook/redaction";
import type { scheduledOccurrenceCoverage } from "../../host/perception/scheduleClockPrimitives.ts";
import { drainAutomationFeed } from "./core/automationFeedConsumer.ts";
import { recordObservationThroughSinkInTx } from "./core/observationCommit.ts";
import { sourceOwnerInput } from "./core/observationLedgerCodec.ts";
import { canonicalObservationSourceKind } from "./crud/sourceKindSupport.ts";
import { ObservationSubscriptionOwner } from "@exodus/observation-core/collector";
import {
  createSubscriptionInTx,
  readSubscriptionInTx,
} from "./observationStore.ts";

export const scheduledTaskSubscriptionId = (task: Pick<ScheduledTask, "id" | "createdAt">) =>
  ObservationSubscriptionId.make(JSON.stringify(["scheduled-task", task.id, task.createdAt]));

const decodeOwner = Schema.decodeUnknownEffect(ObservationSubscriptionOwner);
const decodeSourceKind = Schema.decodeUnknownEffect(ObservationSourceKind);

export const recordScheduledWebhookInTx = Effect.fn("WebhookObservation.record")(function* (input: {
  readonly task: ScheduledTask & {
    readonly schedule: Extract<ScheduledTask["schedule"], { type: "webhook" }>;
  };
  readonly request: WebhookDeliveryRequest;
  readonly deliveryId: string;
  readonly now: string;
  readonly relayReceivedAt: string | null;
  readonly offlineBatch?: string | undefined;
  readonly expiresAt?: number | undefined;
}) {
  const { task, request, now, offlineBatch } = input;
  const subscriptionId = scheduledTaskSubscriptionId(task);
  const sql = yield* SqlClient.SqlClient;
  // Assert the credential-bearing task incarnation still exists in the acceptance transaction.
  const [active] = yield* sql`
    SELECT 1 FROM scheduled_tasks
    WHERE task_id = ${task.id} AND created_at = ${task.createdAt}
      AND updated_at = ${task.updatedAt} AND enabled = 1
  `;
  if (active === undefined) return { kind: "disabled" } as const;
  const subscription =
    (yield* readSubscriptionInTx(subscriptionId)) ??
    (yield* createSubscriptionInTx({
      subscriptionId,
      sourceKind: "webhook",
      targetKey: task.id,
      credentialScopeKey: subscriptionId,
      filterDigest: "scheduled-webhook",
      ownerKind: "user_private",
      ownerId: "user",
      projectId: null,
      exclusiveBotId: null,
      schedule: null,
      nextDueAt: null,
      status: "active",
      createdAt: now,
      updatedAt: now,
    }));
  if (
    subscription.status !== "active" ||
    canonicalObservationSourceKind(subscription.sourceKind) !== BUILTIN_OBSERVATION_SOURCE_KINDS.webhook ||
    (subscription.projectId !== null && subscription.projectId !== task.projectId)
  ) {
    return { kind: "disabled" } as const;
  }
  const { replayKey, coalesceKey, coalesceWindowSeconds } = task.schedule.dedupe ?? {};
  const dedupe = resolveWebhookDedupeKeys({
    dedupe: {
      ...(replayKey === undefined ? {} : { replayKey }),
      ...(coalesceKey === undefined ? {} : { coalesceKey }),
      ...(coalesceWindowSeconds === undefined ? {} : { coalesceWindowSeconds }),
    },
    request,
    fallbackDeliveryId: input.deliveryId,
  });
  const sourceKind = BUILTIN_OBSERVATION_SOURCE_KINDS.webhook;
  const config = { hookId: task.id };
  const owner = yield* decodeOwner(sourceOwnerInput(subscription.ownerKind, subscription.ownerId));
  const batch = buildWebhookObservationBatch({
    subscription: {
      subscriptionId, sourceKind, config, configVersion: PositiveInt.make(1),
      trustTier: "external_untrusted", audience: owner, cursor: null,
      hostScope: {
        owner, credentialScopeKey: subscription.credentialScopeKey,
        projectId: subscription.projectId, exclusiveBotId: subscription.exclusiveBotId,
      },
      normalizedTarget: subscription.targetKey, normalizedFilter: subscription.filterDigest,
      version: subscription.version,
    },
    config,
    deliveryId: input.deliveryId,
    request,
    occurredAt: now,
    receivedAt: now,
    relayReceivedAt: input.relayReceivedAt,
    dedupe,
    signatureVerified: task.schedule.signature != null,
    historyGap: {
      reason: "Webhook delivery does not establish continuous history",
      gapFromAt: null, gapThroughAt: null, detectedAt: now,
    },
  });
  const [fact] = batch.facts;
  if (fact === undefined) return yield* Effect.die("Accepted webhook has no observation fact");
  return yield* recordObservationThroughSinkInTx({
    subscription,
    sourceKind,
    fact,
    now,
    cursorValue: batch.nextCursor.cursorToken,
    coverage: batch.coverageInterval,
    timing: {
      group: dedupe.coalesceKey ?? "",
      offlineBatch,
      expiresAt: input.expiresAt,
      defaultWindowMs: dedupe.coalesceWindowMs,
    },
    notificationView: true,
  });
});

export const recordScheduledObservationInTx = Effect.fn("ScheduledObservation.record")(
  function* (input: {
    readonly subscription: ObservationSubscription;
    readonly dedupeKey: string;
    readonly now: string;
    readonly occurredAt: string;
    readonly relayReceivedAt: string | null;
    readonly summaryTitle: string;
    readonly payload: Schema.Json;
    readonly group: string;
    readonly offlineBatch?: string | undefined;
    readonly expiresAt?: number | undefined;
    readonly defaultWindowMs?: number | undefined;
    readonly coverage?: ReturnType<typeof scheduledOccurrenceCoverage> | undefined;
  }) {
    const { subscription, now } = input;
    const coverage = input.coverage;
    const gapReason =
      coverage?.gapReason ??
      (subscription.sourceKind === "webhook"
        ? "Webhook delivery does not establish continuous history"
        : null);
    const fact = yield* recordObservationThroughSinkInTx({
      subscription,
      sourceKind: yield* decodeSourceKind(
        canonicalObservationSourceKind(subscription.sourceKind),
      ),
      fact: {
        dedupeKey: input.dedupeKey,
        occurredAt: input.occurredAt,
        receivedAt: now,
        relayReceivedAt: input.relayReceivedAt,
        summary: input.summaryTitle,
        payload: input.payload,
      },
      now,
      cursorValue: coverage?.cursorValue ?? null,
      coverage: {
        coverageMode:
          coverage?.coverageMode === "full_catchup" ? "full_catchup" : "latest_snapshot",
        coveredFromAt: coverage?.coveredFromAt ?? null,
        coveredThroughAt: coverage?.coveredThroughAt ?? null,
        historyGap: gapReason === null ? null : {
          reason: gapReason, gapFromAt: null, gapThroughAt: null, detectedAt: now,
        },
      },
      timing: {
        group: input.group,
        offlineBatch: input.offlineBatch,
        expiresAt: input.expiresAt,
        defaultWindowMs: input.defaultWindowMs,
      },
      notificationView: true,
    });
    // Scheduled Tasks reads delivery IDs before its acceptance transaction returns.
    if (fact.kind === "recorded") yield* drainAutomationFeed();
    return fact;
  },
);
