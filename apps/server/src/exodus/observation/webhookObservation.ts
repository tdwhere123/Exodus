import type { ScheduledTask } from "@exodus/contracts";
import { ObservationSubscriptionId, type ObservationSubscription } from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { computeWebhookDedupeKey } from "@exodus/connector-webhook/dedupe";
import {
  redactWebhookHeaders,
  redactWebhookQuery,
  type WebhookDeliveryRequest,
} from "@exodus/connector-webhook/redaction";
import type { scheduledOccurrenceCoverage } from "../../host/perception/scheduleClockPrimitives.ts";
import { queueObservationExecutionInTx } from "./observationExecution.ts";
import {
  createSubscriptionInTx,
  readCursorInTx,
  readSubscriptionInTx,
  recordObservationFactInTx,
} from "./observationStore.ts";

export const scheduledTaskSubscriptionId = (task: Pick<ScheduledTask, "id" | "createdAt">) =>
  ObservationSubscriptionId.make(JSON.stringify(["scheduled-task", task.id, task.createdAt]));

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
    subscription.sourceKind !== "webhook" ||
    (subscription.projectId !== null && subscription.projectId !== task.projectId)
  ) {
    return { kind: "disabled" } as const;
  }
  const replay = computeWebhookDedupeKey(task.schedule.dedupe?.replayKey, request);
  const dedupeKey = replay === null ? input.deliveryId : `replay:${replay}`;
  const group = computeWebhookDedupeKey(task.schedule.dedupe?.coalesceKey, request) ?? "";
  return yield* recordScheduledObservationInTx({
    subscription,
    dedupeKey,
    now,
    occurredAt: now,
    relayReceivedAt: input.relayReceivedAt,
    summaryTitle: "Scheduled webhook received",
    payload: {
      method: request.method,
      path: request.path,
      query: redactWebhookQuery(request.query),
      headers: redactWebhookHeaders(request.headers),
      body: request.bodyText,
    },
    group,
    offlineBatch,
    expiresAt: input.expiresAt,
    defaultWindowMs:
      group === "" ? 0 : (task.schedule.dedupe?.coalesceWindowSeconds ?? 120) * 1_000,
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
    readonly payload: Parameters<typeof recordObservationFactInTx>[0]["payload"];
    readonly group: string;
    readonly offlineBatch?: string | undefined;
    readonly expiresAt?: number | undefined;
    readonly defaultWindowMs?: number | undefined;
    readonly coverage?: ReturnType<typeof scheduledOccurrenceCoverage> | undefined;
  }) {
    const { subscription, now, offlineBatch } = input;
    const cursor = yield* readCursorInTx(subscription.subscriptionId);
    const coverage = input.coverage;
    const gapReason =
      coverage?.gapReason ??
      cursor?.gapReason ??
      (subscription.sourceKind === "webhook"
        ? "Webhook delivery does not establish continuous history"
        : null);
    const fact = yield* recordObservationFactInTx({
      subscriptionId: subscription.subscriptionId,
      expectedSubscriptionVersion: subscription.version,
      dedupeKey: input.dedupeKey,
      occurredAt: input.occurredAt,
      receivedAt: now,
      relayReceivedAt: input.relayReceivedAt,
      summaryTitle: input.summaryTitle,
      payload: input.payload,
      createdAt: now,
      cursor: {
        expectedVersion: cursor?.version ?? null,
        cursorValue: coverage?.cursorValue ?? cursor?.cursorValue ?? null,
        coverageMode:
          gapReason !== null
            ? "history_gap"
            : (coverage?.coverageMode ?? cursor?.coverageMode ?? "latest_snapshot"),
        coveredFromAt:
          coverage?.gapReason != null
            ? coverage.coveredFromAt
            : (cursor?.coveredFromAt ?? coverage?.coveredFromAt ?? null),
        coveredThroughAt: coverage?.coveredThroughAt ?? cursor?.coveredThroughAt ?? null,
        gapReason,
        lastSyncAt: now,
      },
      notificationView: true,
    });
    if (fact.kind === "recorded") {
      yield* queueObservationExecutionInTx(
        fact.event,
        input.group,
        offlineBatch,
        input.expiresAt,
        input.defaultWindowMs,
      );
    }
    return fact;
  },
);
