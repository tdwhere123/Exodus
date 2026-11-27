import { PositiveInt, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { ScheduledTaskWebhookDeliveryId, type ScheduledTask } from "@exodus/contracts/legacy-ade";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import { BUILTIN_OBSERVATION_SOURCE_KINDS, ObservationSourceKind } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { resolveWebhookDedupeKeys } from "@exodus/connector-webhook/dedupe";
import { WebhookSubscriptionConfig, webhookSourceDefinition } from "@exodus/connector-webhook/definition";
import { buildWebhookObservationBatch, evaluateWebhookDelivery } from "@exodus/connector-webhook/ingress";
import type { WebhookDeliveryRequest } from "@exodus/connector-webhook/redaction";
import type { scheduledOccurrenceCoverage } from "../../host/perception/scheduleClockPrimitives.ts";
import { drainAutomationFeed } from "./automationFeedConsumer.ts";
import { recordObservationThroughSinkInTx } from "../../observation/fact-sink/observationCommit.ts";
import { sourceOwnerInput } from "../../observation/truth/observationLedgerCodec.ts";
import { canonicalObservationSourceKind, sourceKindAliases } from "../../observation/subscription/sourceKindSupport.ts";
import { ObservationSubscriptionOwner } from "@exodus/observation-core/collector";
import {
  createSubscriptionInTx,
  readSubscriptionInTx,
} from "../../observation/truth/observationStore.ts";

export const scheduledTaskSubscriptionId = (task: Pick<ScheduledTask, "id" | "createdAt">) =>
  ObservationSubscriptionId.make(JSON.stringify(["scheduled-task", task.id, task.createdAt]));

const decodeOwner = Schema.decodeUnknownEffect(ObservationSubscriptionOwner);
const decodeSourceKind = Schema.decodeUnknownEffect(ObservationSourceKind);
const decodeWebhookConfig = Schema.decodeUnknownOption(Schema.fromJsonString(WebhookSubscriptionConfig));
const webhookKind = BUILTIN_OBSERVATION_SOURCE_KINDS.webhook;
const webhookKinds = sourceKindAliases(webhookKind);

export const webhookCredentialScopeKey = Effect.fn("WebhookObservation.credentialScopeKey")(
  function* (token: string) {
    const digest = yield* Digest.Digest;
    const bytes = yield* digest.digest(Digest.sha256, new TextEncoder().encode(token));
    return `webhook:sha256:${Hex.encode(bytes)}`;
  },
);

export const drainCommittedWebhookObservations = drainAutomationFeed().pipe(
  Effect.catchCause((cause) => Effect.logWarning("Automation feed consumption failed", { cause })),
);

const webhookHistoryGap = (now: string) => ({
  reason: "Webhook delivery does not establish continuous history",
  gapFromAt: null,
  gapThroughAt: null,
  detectedAt: now,
});

type WebhookObservationOutcome =
  | "not_found"
  | "rate_limited"
  | "accepted"
  | "duplicate"
  | "rejected_signature"
  | "expired"
  | "filtered";

const rejectedWebhookResults = {
  not_found: { _tag: "not_found" },
  rate_limited: { _tag: "rate_limited", outcome: "rate_limited" },
  rejected_signature: { _tag: "rejected_signature" },
  expired: { _tag: "expired" },
} as const;

export const recordWebhookObservation = Effect.fn("WebhookObservation.admit")(function* (input: {
  readonly hookId: string;
  readonly token: string;
  readonly deliveryId: string;
  readonly request: WebhookDeliveryRequest;
  readonly rawBody: Uint8Array;
  readonly now: string;
  readonly relayReceivedAt: string | null;
  readonly offlineBatch?: string | undefined;
  readonly admit?: Effect.Effect<boolean>;
}) {
  const { hookId, token, now } = input;
  if (token.length < 32) return "not_found" as const;
  const credentialScopeKey = yield* webhookCredentialScopeKey(token);
  const normalizedTarget = webhookSourceDefinition.normalizeTarget({ hookId });
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(Effect.gen(function* () {
    const matches = yield* sql<{ subscriptionId: ObservationSubscriptionId }>`
      SELECT subscription_id AS subscriptionId FROM exodus_observation_subscriptions
      WHERE status = 'active' AND source_kind IN ${sql.in(webhookKinds)}
        AND credential_scope_key = ${credentialScopeKey}
        AND (target_key = ${normalizedTarget} OR
          CASE WHEN json_valid(target_key) THEN json_extract(target_key, '$.hookId') = ${hookId} END)
      ORDER BY subscription_id
    `;
    let outcome: WebhookObservationOutcome = "not_found";
    let admitted = false;
    for (const { subscriptionId } of matches) {
      const subscription = yield* readSubscriptionInTx(subscriptionId);
      if (subscription === undefined) continue;
      const config: WebhookSubscriptionConfig | null = subscription.targetKey === normalizedTarget
        ? { hookId }
        : Option.getOrNull(decodeWebhookConfig(subscription.targetKey));
      if (config === null || webhookSourceDefinition.normalizeFilter(config) !== subscription.filterDigest)
        continue;
      const owner = yield* decodeOwner(sourceOwnerInput(subscription.ownerKind, subscription.ownerId));
      const evaluation = evaluateWebhookDelivery({
        subscription: {
          subscriptionId,
          sourceKind: webhookKind,
          config,
          configVersion: webhookSourceDefinition.configVersion,
          trustTier: webhookSourceDefinition.trustTier,
          audience: owner,
          cursor: null,
          hostScope: {
            owner, credentialScopeKey,
            projectId: subscription.projectId, exclusiveBotId: subscription.exclusiveBotId,
          },
          normalizedTarget,
          normalizedFilter: subscription.filterDigest,
          version: subscription.version,
        },
        deliveryId: input.deliveryId,
        request: input.request,
        rawBody: input.rawBody,
        secret: token,
        receivedAt: now,
        relayReceivedAt: input.relayReceivedAt,
        historyGap: webhookHistoryGap(now),
      });
      if (evaluation.outcome !== "accepted") {
        if (outcome === "not_found") {
          switch (evaluation.outcome) {
            case "rejected_signature": outcome = "rejected_signature"; break;
            case "expired_delivery": outcome = "expired"; break;
            case "filtered_out": outcome = "filtered"; break;
          }
        }
        continue;
      }
      if (!admitted) {
        if (input.admit !== undefined && !(yield* input.admit)) return "rate_limited" as const;
        admitted = true;
      }
      const fact = yield* recordObservationThroughSinkInTx({
        subscription,
        sourceKind: webhookKind,
        fact: evaluation.fact,
        now,
        cursorValue: evaluation.batch.nextCursor.cursorToken,
        coverage: evaluation.batch.coverageInterval,
        timing: {
          group: evaluation.dedupe.coalesceKey ?? "",
          offlineBatch: input.offlineBatch,
          expiresAt: config.maxDeliveryAgeMinutes == null
            ? undefined
            : DateTime.toEpochMillis(DateTime.makeUnsafe(evaluation.fact.relayReceivedAt ?? now)) +
              config.maxDeliveryAgeMinutes * 60_000,
          defaultWindowMs: evaluation.dedupe.coalesceWindowMs,
        },
        notificationView: true,
      });
      if (fact.kind === "recorded") outcome = "accepted";
      else if (outcome !== "accepted") outcome = "duplicate";
    }
    if (outcome === "accepted") yield* sql.afterCommit(drainCommittedWebhookObservations);
    return outcome;
  })).pipe(Effect.map((outcome): WebhookObservationOutcome => outcome));
});

export const ingestFirstClassWebhook = Effect.fn("WebhookObservation.ingest")(function* (
  request: WebhookDeliveryRequest & {
    readonly hookId: string;
    readonly token: string;
    readonly body: Uint8Array;
    readonly relayDeliveryId?: string;
    readonly receivedAt?: string;
  },
  startupAt: DateTime.DateTime,
  admit: (nowMs: number) => Effect.Effect<boolean>,
) {
  const now = yield* DateTime.now;
  const receivedAt = request.receivedAt === undefined
    ? undefined
    : DateTime.min(Option.getOrElse(DateTime.make(request.receivedAt), () => now), now);
  const random = yield* SecureRandom.SecureRandom;
  const deliveryId = ScheduledTaskWebhookDeliveryId.make(
    request.relayDeliveryId === undefined
      ? `delivery:${yield* random.uuidV4()}`
      : `delivery:relay:${request.relayDeliveryId}`,
  );
  const outcome = yield* recordWebhookObservation({
    hookId: request.hookId,
    token: request.token,
    request,
    rawBody: request.body,
    deliveryId,
    admit: admit(DateTime.toEpochMillis(now)),
    now: DateTime.formatIso(now),
    relayReceivedAt: receivedAt === undefined ? null : DateTime.formatIso(DateTime.toUtc(receivedAt)),
    offlineBatch: receivedAt !== undefined &&
        DateTime.toEpochMillis(receivedAt) < DateTime.toEpochMillis(startupAt)
      ? `offline:${DateTime.formatIso(DateTime.toUtc(startupAt))}`
      : undefined,
  });
  const result = outcome === "accepted" || outcome === "duplicate" || outcome === "filtered"
    ? { _tag: "accepted" as const, deliveryId, outcome }
    : rejectedWebhookResults[outcome];
  return { result, outcome, receivedAt, now };
});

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
    historyGap: webhookHistoryGap(now),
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
    if (fact.kind === "recorded") {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.afterCommit(drainCommittedWebhookObservations);
    }
    return fact;
  },
);
