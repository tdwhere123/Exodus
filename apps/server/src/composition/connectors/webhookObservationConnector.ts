import {
  resolveWebhookDedupeKeys,
} from "@exodus/connector-webhook/dedupe";
import {
  WebhookSubscriptionConfig,
  webhookSourceDefinition,
} from "@exodus/connector-webhook/definition";
import {
  buildWebhookObservationBatch,
  evaluateWebhookDelivery,
} from "@exodus/connector-webhook/ingress";
import type { ObservationSubscriptionOwner } from "@exodus/observation-core/collector";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import { PositiveInt } from "@exodus/contracts/protocol/identity";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  WebhookObservationConnector,
  type WebhookObservationConnectorContract,
} from "../../automation/delivery/webhookObservation.ts";

const decodeWebhookConfig = Schema.decodeUnknownOption(
  Schema.fromJsonString(WebhookSubscriptionConfig),
);
const webhookKind = BUILTIN_OBSERVATION_SOURCE_KINDS.webhook;

export const webhookObservationConnector: WebhookObservationConnectorContract = {
  normalizeWebhookTarget: (hookId) => webhookSourceDefinition.normalizeTarget({ hookId }),
  evaluateSubscriptionDelivery: ({
    subscription,
    hookId,
    normalizedTarget,
    owner,
    credentialScopeKey,
    deliveryId,
    request,
    rawBody,
    token,
    now,
    relayReceivedAt,
    historyGap,
  }) => {
    const config: WebhookSubscriptionConfig | null =
      subscription.targetKey === normalizedTarget
        ? { hookId }
        : Option.getOrNull(decodeWebhookConfig(subscription.targetKey));
    if (
      config === null ||
      webhookSourceDefinition.normalizeFilter(config) !== subscription.filterDigest
    ) {
      return { outcome: "config_mismatch" } as const;
    }
    const evaluation = evaluateWebhookDelivery({
      subscription: {
        subscriptionId: subscription.subscriptionId,
        sourceKind: webhookKind,
        config,
        configVersion: webhookSourceDefinition.configVersion,
        trustTier: webhookSourceDefinition.trustTier,
        audience: owner as ObservationSubscriptionOwner,
        cursor: null,
        hostScope: {
          owner: owner as ObservationSubscriptionOwner,
          credentialScopeKey,
          projectId: subscription.projectId,
          exclusiveBotId: subscription.exclusiveBotId,
        },
        normalizedTarget,
        normalizedFilter: subscription.filterDigest,
        version: subscription.version,
      },
      deliveryId,
      request,
      rawBody,
      secret: token,
      receivedAt: now,
      relayReceivedAt,
      historyGap,
    });
    if (evaluation.outcome !== "accepted") {
      return { outcome: evaluation.outcome } as const;
    }
    return {
      outcome: "accepted" as const,
      fact: evaluation.fact,
      nextCursorToken: evaluation.batch.nextCursor.cursorToken,
      coverageInterval: evaluation.batch.coverageInterval,
      coalesceKey: evaluation.dedupe.coalesceKey ?? "",
      coalesceWindowMs: evaluation.dedupe.coalesceWindowMs,
      maxDeliveryAgeMinutes: config.maxDeliveryAgeMinutes ?? null,
    };
  },
  buildScheduledWebhookObservation: ({
    subscription,
    owner,
    taskId,
    dedupe,
    deliveryId,
    request,
    now,
    relayReceivedAt,
    signatureVerified,
    historyGap,
  }) => {
    const resolvedDedupe = resolveWebhookDedupeKeys({
      dedupe: {
        ...(dedupe?.replayKey === undefined ? {} : { replayKey: dedupe.replayKey }),
        ...(dedupe?.coalesceKey === undefined ? {} : { coalesceKey: dedupe.coalesceKey }),
        ...(dedupe?.coalesceWindowSeconds === undefined
          ? {}
          : { coalesceWindowSeconds: dedupe.coalesceWindowSeconds }),
      },
      request,
      fallbackDeliveryId: deliveryId,
    });
    const config = { hookId: taskId };
    const batch = buildWebhookObservationBatch({
      subscription: {
        subscriptionId: subscription.subscriptionId,
        sourceKind: webhookKind,
        config,
        configVersion: PositiveInt.make(1),
        trustTier: "external_untrusted",
        audience: owner as ObservationSubscriptionOwner,
        cursor: null,
        hostScope: {
          owner: owner as ObservationSubscriptionOwner,
          credentialScopeKey: subscription.credentialScopeKey,
          projectId: subscription.projectId,
          exclusiveBotId: subscription.exclusiveBotId,
        },
        normalizedTarget: subscription.targetKey,
        normalizedFilter: subscription.filterDigest,
        version: subscription.version,
      },
      config,
      deliveryId,
      request,
      occurredAt: now,
      receivedAt: now,
      relayReceivedAt,
      dedupe: resolvedDedupe,
      signatureVerified,
      historyGap,
    });
    const [fact] = batch.facts;
    if (fact === undefined) return null;
    return {
      fact,
      nextCursorToken: batch.nextCursor.cursorToken,
      coverageInterval: batch.coverageInterval,
      coalesceKey: resolvedDedupe.coalesceKey ?? "",
      coalesceWindowMs: resolvedDedupe.coalesceWindowMs,
    };
  },
};

export const layerWebhookObservationConnector = Layer.succeed(
  WebhookObservationConnector,
  webhookObservationConnector,
);
