import { EntityVersion, Revision } from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import {
  NormalizedObservationFactInput,
  ObservationCorrelationHint,
  ObservationFactBatch,
  type ObservationCorrelationTargetKind,
  type ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import {
  ObservationFactSink,
  type ObservationCommitReceipt,
  type ObservationSinkError,
} from "@exodus/observation-core/sink";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  type ObservationCursor,
  type ObservationHistoryGap,
} from "@exodus/observation-core/source";
import { truncate } from "@exodus/shared/String";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { resolveWebhookDedupeKeys, type WebhookResolvedDedupe } from "./dedupe.ts";
import {
  decodeWebhookSubscriptionConfigOption,
  webhookSourceDefinition,
  type WebhookSignatureConfig,
  type WebhookSubscriptionConfig,
} from "./definition.ts";
import {
  describeFailedWebhookFilter,
  findFailedWebhookFilter,
  type FailedWebhookFilter,
} from "./filter.ts";
import {
  redactWebhookHeaders,
  redactWebhookQuery,
  type WebhookDeliveryRequest,
} from "./redaction.ts";
import { verifyWebhookSignature } from "./verification.ts";

const decodeInstantOption = Schema.decodeUnknownOption(ObservationInstant);
const decodeObservationFactBatch = Schema.decodeUnknownSync(ObservationFactBatch, {
  onExcessProperty: "error",
});
const decodeCorrelationHintOption = Schema.decodeUnknownOption(ObservationCorrelationHint, {
  onExcessProperty: "error",
});

const MAX_DELIVERY_ID_LENGTH = 512;
const MAX_SUMMARY_TEXT_LENGTH = 240;

export interface WebhookCorrelationCandidate {
  readonly targetKind: ObservationCorrelationTargetKind;
  readonly targetId: string;
  readonly hintReason?: string;
}

export interface WebhookDeliveryEvaluationInput {
  readonly subscription: ScopedObservationSubscription;
  readonly deliveryId: string;
  readonly request: WebhookDeliveryRequest;
  readonly rawBody?: Uint8Array;
  readonly secret?: string | null;
  readonly receivedAt: ObservationInstant;
  readonly relayReceivedAt?: string | null;
  readonly priorCursor?: ObservationCursor | null;
  readonly correlationHints?: ReadonlyArray<WebhookCorrelationCandidate>;
  readonly historyGap?: ObservationHistoryGap | null;
}

export interface WebhookObservationBatchInput {
  readonly subscription: ScopedObservationSubscription;
  readonly config: WebhookSubscriptionConfig;
  readonly deliveryId: string;
  readonly request: WebhookDeliveryRequest;
  readonly occurredAt: ObservationInstant;
  readonly receivedAt: ObservationInstant;
  readonly relayReceivedAt: ObservationInstant | null;
  readonly dedupe: WebhookResolvedDedupe;
  readonly signatureVerified: boolean;
  readonly priorCursor?: ObservationCursor | null;
  readonly correlationHints?: ReadonlyArray<WebhookCorrelationCandidate>;
  readonly historyGap?: ObservationHistoryGap | null;
}

export type WebhookDeliveryEvaluationResult =
  | {
      readonly outcome: "accepted";
      readonly batch: ObservationFactBatch;
      readonly fact: NormalizedObservationFactInput;
      readonly dedupe: WebhookResolvedDedupe;
      readonly signatureVerified: boolean;
    }
  | {
      readonly outcome: "rejected_signature";
      readonly reason: "missing_secret" | "invalid_signature";
    }
  | {
      readonly outcome: "expired_delivery";
      readonly ageMs: number;
      readonly maxAgeMinutes: number;
      readonly signatureVerified: boolean;
    }
  | {
      readonly outcome: "filtered_out";
      readonly failedFilter: FailedWebhookFilter;
      readonly reason: string;
      readonly signatureVerified: boolean;
    }
  | {
      readonly outcome: "invalid_config";
      readonly field: string;
      readonly reason: string;
    };

export type WebhookDeliveryCommitResult =
  | Exclude<WebhookDeliveryEvaluationResult, { readonly outcome: "accepted" }>
  | {
      readonly outcome: "accepted";
      readonly evaluation: Extract<
        WebhookDeliveryEvaluationResult,
        { readonly outcome: "accepted" }
      >;
      readonly receipt: ObservationCommitReceipt;
    };

function buildWebhookFactSummary(request: WebhookDeliveryRequest): string {
  const method = request.method.trim().toUpperCase();
  const path = request.path.trim();
  const raw = method !== "" && path !== "" ? `Webhook ${method} ${path}` : "Webhook received";
  return truncate(raw, MAX_SUMMARY_TEXT_LENGTH);
}

function deriveScopeHint(
  subscription: ScopedObservationSubscription,
): WebhookCorrelationCandidate | null {
  const { owner, projectId } = subscription.hostScope;
  if (owner.kind === "project") {
    return {
      targetKind: "project",
      targetId: owner.projectId,
      hintReason: "Subscription project scope",
    };
  }
  if (owner.kind === "room") {
    return { targetKind: "room", targetId: owner.roomId, hintReason: "Subscription room scope" };
  }
  if (projectId !== null) {
    return { targetKind: "project", targetId: projectId, hintReason: "Subscription project scope" };
  }
  return null;
}

function resolveNonAuthorizingHints(
  subscription: ScopedObservationSubscription,
  candidates: ReadonlyArray<WebhookCorrelationCandidate> | undefined,
): ReadonlyArray<ObservationCorrelationHint> {
  const scopeHint = deriveScopeHint(subscription);
  const all = scopeHint === null ? (candidates ?? []) : [scopeHint, ...(candidates ?? [])];
  const seen = new Set<string>();
  const hints: Array<ObservationCorrelationHint> = [];

  for (const candidate of all) {
    const key = `${candidate.targetKind}\0${candidate.targetId.trim()}`;
    if (seen.has(key)) continue;
    const decoded = decodeCorrelationHintOption({
      targetKind: candidate.targetKind,
      targetId: candidate.targetId,
      authorizing: false,
      ...(candidate.hintReason === undefined ? {} : { hintReason: candidate.hintReason }),
    });
    if (Option.isSome(decoded)) {
      seen.add(key);
      hints.push(decoded.value);
    }
  }
  return hints;
}

export function buildWebhookObservationBatch(
  input: WebhookObservationBatchInput,
): ObservationFactBatch {
  const nextVersionNumber = (input.priorCursor?.version ?? 0) + 1;
  const coveredFromAt = input.occurredAt <= input.receivedAt ? input.occurredAt : input.receivedAt;
  const historyGap = input.historyGap ?? null;

  const fact: NormalizedObservationFactInput = {
    dedupeKey: input.dedupe.dedupeKey,
    occurredAt: input.occurredAt,
    receivedAt: input.receivedAt,
    relayReceivedAt: input.relayReceivedAt,
    summary: buildWebhookFactSummary(input.request),
    payload: {
      provenance: {
        trustTier: "external_untrusted",
        sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.webhook,
        deliveryId: input.deliveryId,
        hookId: input.config.hookId,
        signatureVerified: input.signatureVerified,
      },
      request: {
        method: input.request.method,
        path: input.request.path,
        query: redactWebhookQuery(input.request.query),
        headers: redactWebhookHeaders(
          input.request.headers,
          input.config.signature == null ? undefined : [input.config.signature.header],
        ),
        body: input.request.bodyText,
      },
      dedupe: {
        replayKey: input.dedupe.replayDigest,
        coalesceKey: input.dedupe.coalesceKey,
        coalesceWindowMs: input.dedupe.coalesceWindowMs,
      },
    },
    correlationHints: resolveNonAuthorizingHints(input.subscription, input.correlationHints),
  };

  return decodeObservationFactBatch({
    subscriptionId: input.subscription.subscriptionId,
    sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.webhook,
    facts: [fact],
    nextCursor: {
      subscriptionId: input.subscription.subscriptionId,
      cursorToken: input.deliveryId,
      coverageMode: "push_stream",
      coveredFromAt,
      coveredThroughAt: input.receivedAt,
      historyGap,
      syncedAt: input.receivedAt,
      version: EntityVersion.make(nextVersionNumber),
    },
    coverageInterval: {
      subscriptionId: input.subscription.subscriptionId,
      cursorVersion: Revision.make(nextVersionNumber),
      intervalOrdinal: 0,
      coverageMode: "push_stream",
      coveredFromAt,
      coveredThroughAt: input.receivedAt,
      historyGap,
      recordedAt: input.receivedAt,
    },
    ...(historyGap === null ? {} : { historyGap }),
  });
}

function resolveDeliveryTimestamps(
  receivedAt: ObservationInstant,
  relayReceivedAt: string | null | undefined,
) {
  if (Option.isNone(decodeInstantOption(receivedAt))) return null;
  const parsedNow = DateTime.make(receivedAt);
  if (Option.isNone(parsedNow)) return null;
  const now = DateTime.toUtc(parsedNow.value);
  const direct = {
    now,
    effective: now,
    occurredAt: receivedAt,
    normalizedRelayReceivedAt: null as ObservationInstant | null,
  };

  if (relayReceivedAt == null) return direct;
  const parsedRelay = DateTime.make(relayReceivedAt);
  if (Option.isNone(parsedRelay)) return direct;

  // Direct callers can forge relay headers, so effective receive time is bounded by host receipt time.
  const effective = DateTime.toUtc(DateTime.min(DateTime.toUtc(parsedRelay.value), now));
  const checked = decodeInstantOption(DateTime.formatIso(effective));
  return Option.isSome(checked)
    ? { now, effective, occurredAt: checked.value, normalizedRelayReceivedAt: checked.value }
    : direct;
}

function validateEvaluationInputs(
  input: WebhookDeliveryEvaluationInput,
):
  | { readonly ok: true; readonly config: WebhookSubscriptionConfig; readonly deliveryId: string }
  | { readonly ok: false; readonly failure: WebhookDeliveryEvaluationResult } {
  const fail = (field: string, reason: string): WebhookDeliveryEvaluationResult => ({
    outcome: "invalid_config",
    field,
    reason,
  });
  const { subscription } = input;
  if (subscription.sourceKind !== webhookSourceDefinition.kind) {
    return { ok: false, failure: fail("sourceKind", `Expected ${webhookSourceDefinition.kind}.`) };
  }
  if (subscription.trustTier !== webhookSourceDefinition.trustTier) {
    return {
      ok: false,
      failure: fail("trustTier", `Expected ${webhookSourceDefinition.trustTier}.`),
    };
  }
  if (subscription.configVersion !== webhookSourceDefinition.configVersion) {
    return {
      ok: false,
      failure: fail(
        "configVersion",
        `Expected config version ${webhookSourceDefinition.configVersion}.`,
      ),
    };
  }
  const deliveryId = input.deliveryId.trim();
  if (deliveryId === "" || deliveryId.length > MAX_DELIVERY_ID_LENGTH) {
    return {
      ok: false,
      failure: fail("deliveryId", "Delivery id must be a non-empty bounded string."),
    };
  }
  if (
    input.priorCursor != null &&
    input.priorCursor.subscriptionId !== subscription.subscriptionId
  ) {
    return {
      ok: false,
      failure: fail("priorCursor", "Prior cursor belongs to a different subscription."),
    };
  }
  const config = decodeWebhookSubscriptionConfigOption(subscription.config);
  if (Option.isNone(config)) {
    return {
      ok: false,
      failure: fail("config", "Subscription config failed webhook schema validation."),
    };
  }
  return { ok: true, config: config.value, deliveryId };
}

function verifyConfiguredSignature(
  signature: WebhookSignatureConfig | null | undefined,
  input: WebhookDeliveryEvaluationInput,
):
  | { readonly ok: true; readonly verified: boolean }
  | { readonly ok: false; readonly failure: WebhookDeliveryEvaluationResult } {
  if (signature == null) return { ok: true, verified: false };
  if (input.secret == null || input.secret === "") {
    return { ok: false, failure: { outcome: "rejected_signature", reason: "missing_secret" } };
  }
  const rawBody = input.rawBody ?? new TextEncoder().encode(input.request.bodyText);
  const valid = verifyWebhookSignature({
    signature,
    secret: input.secret,
    headers: input.request.headers,
    body: rawBody,
  });
  return valid
    ? { ok: true, verified: true }
    : { ok: false, failure: { outcome: "rejected_signature", reason: "invalid_signature" } };
}

export function evaluateWebhookDelivery(
  input: WebhookDeliveryEvaluationInput,
): WebhookDeliveryEvaluationResult {
  const validated = validateEvaluationInputs(input);
  if (!validated.ok) return validated.failure;

  const timestamps = resolveDeliveryTimestamps(input.receivedAt, input.relayReceivedAt);
  if (timestamps === null) {
    return {
      outcome: "invalid_config",
      field: "receivedAt",
      reason: "receivedAt must be a canonical UTC ObservationInstant.",
    };
  }

  const sigCheck = verifyConfiguredSignature(validated.config.signature, input);
  if (!sigCheck.ok) return sigCheck.failure;

  const maxAgeMinutes = validated.config.maxDeliveryAgeMinutes ?? null;
  if (maxAgeMinutes !== null) {
    const ageMs =
      DateTime.toEpochMillis(timestamps.now) - DateTime.toEpochMillis(timestamps.effective);
    if (ageMs > maxAgeMinutes * 60_000) {
      return {
        outcome: "expired_delivery",
        ageMs,
        maxAgeMinutes,
        signatureVerified: sigCheck.verified,
      };
    }
  }

  const failedFilter = findFailedWebhookFilter(validated.config.filters ?? [], input.request);
  if (failedFilter !== null) {
    return {
      outcome: "filtered_out",
      failedFilter,
      reason: describeFailedWebhookFilter(failedFilter),
      signatureVerified: sigCheck.verified,
    };
  }

  const dedupe = resolveWebhookDedupeKeys({
    dedupe: validated.config.dedupe,
    request: input.request,
    fallbackDeliveryId: validated.deliveryId,
  });

  const batch = buildWebhookObservationBatch({
    subscription: input.subscription,
    config: validated.config,
    deliveryId: validated.deliveryId,
    request: input.request,
    occurredAt: timestamps.occurredAt,
    receivedAt: input.receivedAt,
    relayReceivedAt: timestamps.normalizedRelayReceivedAt,
    dedupe,
    signatureVerified: sigCheck.verified,
    priorCursor: input.priorCursor ?? null,
    ...(input.correlationHints === undefined ? {} : { correlationHints: input.correlationHints }),
    ...(input.historyGap === undefined ? {} : { historyGap: input.historyGap }),
  });

  return {
    outcome: "accepted",
    batch,
    fact: batch.facts[0]!,
    dedupe,
    signatureVerified: sigCheck.verified,
  };
}

export interface WebhookIngressCollector {
  readonly definition: typeof webhookSourceDefinition;
  readonly evaluate: (input: WebhookDeliveryEvaluationInput) => WebhookDeliveryEvaluationResult;
  readonly commitDelivery: (
    input: WebhookDeliveryEvaluationInput,
  ) => Effect.Effect<WebhookDeliveryCommitResult, ObservationSinkError, ObservationFactSink>;
}

export function makeWebhookIngressCollector(): WebhookIngressCollector {
  return {
    definition: webhookSourceDefinition,
    evaluate: evaluateWebhookDelivery,
    commitDelivery: Effect.fn("WebhookIngressCollector.commitDelivery")(function* (
      input: WebhookDeliveryEvaluationInput,
    ) {
      const evaluation = evaluateWebhookDelivery(input);
      if (evaluation.outcome !== "accepted") return evaluation;
      const sink = yield* ObservationFactSink;
      const receipt = yield* sink.commit(evaluation.batch, input.priorCursor?.version ?? null);
      return { outcome: "accepted", evaluation, receipt };
    }),
  };
}
