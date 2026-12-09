// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node crypto computes reference HMAC signatures for delivery fixtures.
import * as NodeCrypto from "node:crypto";
import { assert, describe, it } from "@effect/vitest";
import {
  EntityVersion,
  ObservationEventId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import {
  ObservationFactBatch,
  ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import { ObservationCommitReceipt, ObservationFactSink } from "@exodus/observation-core/sink";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { normalizeWebhookFilterDigest, type WebhookSubscriptionConfig } from "../src/definition.ts";
import { evaluateWebhookDelivery, makeWebhookIngressCollector } from "../src/ingress.ts";
import type { WebhookDeliveryRequest } from "../src/redaction.ts";

const decodeSubscription = Schema.decodeUnknownSync(ScopedObservationSubscription, {
  onExcessProperty: "error",
});
const decodeFactBatch = Schema.decodeUnknownSync(ObservationFactBatch, {
  onExcessProperty: "error",
});
const decodeCommitReceipt = Schema.decodeUnknownSync(ObservationCommitReceipt, {
  onExcessProperty: "error",
});

const T_BEFORE = ObservationInstant.make("2026-11-26T00:00:00.000Z");
const T_NOW = ObservationInstant.make("2026-11-26T00:10:00.000Z");
const T_BOUNDARY = ObservationInstant.make("2026-11-25T23:40:00.000Z");
const T_EXPIRED = ObservationInstant.make("2026-11-25T22:00:00.000Z");
const T_FUTURE = ObservationInstant.make("2026-11-26T00:15:00.000Z");

const SECRET = "webhook-hmac-secret";

function signHex(secret: string, bodyText: string): string {
  const digest = NodeCrypto.createHmac("sha256", secret).update(bodyText, "utf8").digest("hex");
  return `sha256=${digest}`;
}

function makeSubscription(
  overrides?: Partial<{
    readonly sourceKind: string;
    readonly trustTier: "external_untrusted" | "host_local";
    readonly configVersion: number;
    readonly config: Record<string, unknown>;
  }>,
): ScopedObservationSubscription {
  const config: WebhookSubscriptionConfig = {
    hookId: "hook-gh-pr",
    label: "GitHub PR Hook",
    signature: {
      header: "x-hub-signature-256",
      encoding: "hex",
      prefix: "sha256=",
    },
    maxDeliveryAgeMinutes: 30,
    dedupe: {
      replayKey: "{{headers.x-github-delivery}}",
      coalesceKey: "{{body.repository.full_name}}",
      coalesceWindowSeconds: 60,
    },
    filters: [{ path: "body.action", op: "equals", value: "opened" }],
  };
  const resolvedConfig = (overrides?.config ?? config) as WebhookSubscriptionConfig;

  return decodeSubscription({
    hostScope: {
      owner: { kind: "project", projectId: "proj-1" },
      credentialScopeKey: "webhook:hook-gh-pr",
      projectId: "proj-1",
      exclusiveBotId: null,
    },
    subscriptionId: "sub-webhook-gh",
    sourceKind: overrides?.sourceKind ?? BUILTIN_OBSERVATION_SOURCE_KINDS.webhook,
    trustTier: overrides?.trustTier ?? "external_untrusted",
    configVersion: overrides?.configVersion ?? 1,
    config: resolvedConfig as unknown as Record<string, Schema.Json>,
    normalizedTarget: "webhook:hook-gh-pr",
    normalizedFilter:
      overrides?.config === undefined
        ? normalizeWebhookFilterDigest(config)
        : "webhook:v1:override",
    audience: { kind: "project", projectId: "proj-1" },
    cursor: null,
    version: 1,
  });
}

function makeRequest(bodyText: string, signatureHeader?: string): WebhookDeliveryRequest {
  return {
    method: "POST",
    path: "/api/hooks/hook-gh-pr",
    query: "source=github&token=secret-query-token",
    headers: {
      "content-type": "application/json",
      "x-github-delivery": "gh-delivery-100",
      "x-github-event": "pull_request",
      authorization: "Bearer secret-header-token",
      ...(signatureHeader === undefined ? {} : { "x-hub-signature-256": signatureHeader }),
    },
    bodyText,
  };
}

describe("evaluateWebhookDelivery and WebhookIngressCollector", () => {
  it("produces a redacted, untrusted, non-authorizing ObservationFactBatch for accepted deliveries", () => {
    const subscription = makeSubscription();
    const bodyText = JSON.stringify({
      action: "opened",
      repository: { full_name: "acme/exodus" },
      pull_request: { number: 42 },
    });
    const request = makeRequest(bodyText, signHex(SECRET, bodyText));

    const result = evaluateWebhookDelivery({
      subscription,
      deliveryId: "delivery:1",
      request,
      secret: SECRET,
      receivedAt: T_NOW,
      relayReceivedAt: T_BEFORE,
      correlationHints: [
        { targetKind: "pull_request", targetId: "acme/exodus#42", hintReason: "PR webhook" },
      ],
    });

    assert.strictEqual(result.outcome, "accepted");
    if (result.outcome !== "accepted") return;

    assert.isTrue(result.signatureVerified);
    const decodedBatch = decodeFactBatch(result.batch);
    assert.strictEqual(decodedBatch.subscriptionId, subscription.subscriptionId);
    assert.strictEqual(decodedBatch.sourceKind, BUILTIN_OBSERVATION_SOURCE_KINDS.webhook);
    assert.strictEqual(decodedBatch.nextCursor.coverageMode, "push_stream");
    assert.strictEqual(decodedBatch.nextCursor.coveredFromAt, T_BEFORE);
    assert.strictEqual(decodedBatch.nextCursor.coveredThroughAt, T_NOW);
    assert.strictEqual(decodedBatch.nextCursor.version, 1);
    assert.strictEqual(decodedBatch.coverageInterval.cursorVersion, 1);

    const fact = decodedBatch.facts[0]!;
    assert.strictEqual(fact.occurredAt, T_BEFORE);
    assert.strictEqual(fact.receivedAt, T_NOW);
    assert.strictEqual(fact.relayReceivedAt, T_BEFORE);
    assert.isTrue(fact.dedupeKey.startsWith("replay:"));
    assert.isTrue((fact.correlationHints ?? []).every((hint) => hint.authorizing === false));
    assert.isTrue(
      (fact.correlationHints ?? []).some(
        (hint) => hint.targetKind === "project" && hint.targetId === "proj-1",
      ),
    );
    assert.isTrue(
      (fact.correlationHints ?? []).some(
        (hint) => hint.targetKind === "pull_request" && hint.targetId === "acme/exodus#42",
      ),
    );

    const serializedPayload = JSON.stringify(fact.payload);
    assert.notInclude(serializedPayload, "secret-header-token");
    assert.notInclude(serializedPayload, "secret-query-token");
    assert.include(serializedPayload, '"trustTier":"external_untrusted"');
    assert.include(serializedPayload, '"signatureVerified":true');
  });

  it("clamps future relay timestamps to receivedAt and increments cursor version from priorCursor", () => {
    const subscription = makeSubscription();
    const bodyText = JSON.stringify({
      action: "opened",
      repository: { full_name: "acme/exodus" },
    });
    const result = evaluateWebhookDelivery({
      subscription,
      deliveryId: "delivery:2",
      request: makeRequest(bodyText, signHex(SECRET, bodyText)),
      secret: SECRET,
      receivedAt: T_NOW,
      relayReceivedAt: T_FUTURE,
      priorCursor: {
        subscriptionId: subscription.subscriptionId,
        cursorToken: "delivery:1",
        coverageMode: "push_stream",
        coveredFromAt: T_BEFORE,
        coveredThroughAt: T_BEFORE,
        historyGap: null,
        syncedAt: T_BEFORE,
        version: EntityVersion.make(4),
      },
    });

    assert.strictEqual(result.outcome, "accepted");
    if (result.outcome !== "accepted") return;

    assert.strictEqual(result.fact.occurredAt, T_NOW);
    assert.strictEqual(result.fact.relayReceivedAt, T_NOW);
    assert.strictEqual(result.batch.nextCursor.version, 5);
    assert.strictEqual(result.batch.coverageInterval.cursorVersion, 5);
  });

  it("rejects bad or missing signatures before evaluating expiry or filters", () => {
    const subscription = makeSubscription();
    const bodyText = JSON.stringify({ action: "closed" });

    const missingSecret = evaluateWebhookDelivery({
      subscription,
      deliveryId: "delivery:bad-secret",
      request: makeRequest(bodyText, signHex(SECRET, bodyText)),
      secret: null,
      receivedAt: T_NOW,
      relayReceivedAt: T_EXPIRED,
    });
    assert.deepEqual(missingSecret, { outcome: "rejected_signature", reason: "missing_secret" });

    const invalidSig = evaluateWebhookDelivery({
      subscription,
      deliveryId: "delivery:bad-sig",
      request: makeRequest(bodyText, signHex("wrong-secret", bodyText)),
      secret: SECRET,
      receivedAt: T_NOW,
      relayReceivedAt: T_EXPIRED,
    });
    assert.deepEqual(invalidSig, { outcome: "rejected_signature", reason: "invalid_signature" });
  });

  it("returns expired_delivery when relay receive time exceeds maxDeliveryAgeMinutes", () => {
    const subscription = makeSubscription();
    const bodyText = JSON.stringify({ action: "opened" });

    const expired = evaluateWebhookDelivery({
      subscription,
      deliveryId: "delivery:expired",
      request: makeRequest(bodyText, signHex(SECRET, bodyText)),
      secret: SECRET,
      receivedAt: T_NOW,
      relayReceivedAt: T_EXPIRED,
    });

    assert.strictEqual(expired.outcome, "expired_delivery");
    if (expired.outcome === "expired_delivery") {
      assert.strictEqual(expired.maxAgeMinutes, 30);
      assert.isTrue(expired.signatureVerified);
      assert.isAbove(expired.ageMs, 30 * 60_000);
    }

    const atBoundary = evaluateWebhookDelivery({
      subscription,
      deliveryId: "delivery:boundary",
      request: makeRequest(bodyText, signHex(SECRET, bodyText)),
      secret: SECRET,
      receivedAt: T_NOW,
      relayReceivedAt: T_BOUNDARY,
      historyGap: {
        reason: "Relay offline gap",
        gapFromAt: T_EXPIRED,
        gapThroughAt: T_BOUNDARY,
        detectedAt: T_NOW,
      },
    });
    assert.strictEqual(atBoundary.outcome, "accepted");
    if (atBoundary.outcome === "accepted") {
      assert.strictEqual(atBoundary.batch.historyGap?.reason, "Relay offline gap");
      assert.strictEqual(atBoundary.batch.nextCursor.historyGap?.reason, "Relay offline gap");
    }
  });

  it("returns filtered_out when a delivery fails configured filters", () => {
    const subscription = makeSubscription();
    const bodyText = JSON.stringify({ action: "closed" });

    const filtered = evaluateWebhookDelivery({
      subscription,
      deliveryId: "delivery:filtered",
      request: makeRequest(bodyText, signHex(SECRET, bodyText)),
      secret: SECRET,
      receivedAt: T_NOW,
    });

    assert.strictEqual(filtered.outcome, "filtered_out");
    if (filtered.outcome === "filtered_out") {
      assert.deepEqual(filtered.failedFilter, { index: 0, path: "body.action" });
      assert.isTrue(filtered.signatureVerified);
    }
  });

  it("returns invalid_config for mismatched source kind, trust tier, version, cursor, or config", () => {
    const bodyText = JSON.stringify({ action: "opened" });
    const request = makeRequest(bodyText);

    const wrongKind = evaluateWebhookDelivery({
      subscription: makeSubscription({ sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.schedule }),
      deliveryId: "delivery:1",
      request,
      receivedAt: T_NOW,
    });
    assert.strictEqual(wrongKind.outcome, "invalid_config");

    const wrongTrustTier = evaluateWebhookDelivery({
      subscription: makeSubscription({ trustTier: "host_local" }),
      deliveryId: "delivery:1",
      request,
      receivedAt: T_NOW,
    });
    assert.strictEqual(wrongTrustTier.outcome, "invalid_config");

    const invalidInnerConfig = evaluateWebhookDelivery({
      subscription: makeSubscription({
        config: { hookId: "hook-1", unexpectedSecret: "raw-secret" },
      }),
      deliveryId: "delivery:1",
      request,
      receivedAt: T_NOW,
    });
    assert.strictEqual(invalidInnerConfig.outcome, "invalid_config");

    const blankDeliveryId = evaluateWebhookDelivery({
      subscription: makeSubscription(),
      deliveryId: "   ",
      request,
      receivedAt: T_NOW,
    });
    assert.strictEqual(blankDeliveryId.outcome, "invalid_config");
  });

  it.effect(
    "commits accepted deliveries through ObservationFactSink and skips sink on rejections",
    () =>
      Effect.gen(function* () {
        const committedBatches: Array<ObservationFactBatch> = [];
        const sinkLayer = Layer.succeed(
          ObservationFactSink,
          ObservationFactSink.of({
            commit: (batch) => {
              committedBatches.push(batch);
              return Effect.succeed(
                decodeCommitReceipt({
                  subscriptionId: batch.subscriptionId,
                  sourceKind: batch.sourceKind,
                  cursor: batch.nextCursor,
                  recordedCount: batch.facts.length,
                  duplicateCount: 0,
                  recordedFacts: batch.facts.map((fact, idx) => ({
                    dedupeKey: fact.dedupeKey,
                    eventId: ObservationEventId.make(`ev-${idx + 1}`),
                    sourceRef: {
                      sourceId: SourceId.make(`src-${idx + 1}`),
                      revision: Revision.make(1),
                    },
                    status: "recorded",
                  })),
                  committedAt: T_NOW,
                  baselineUpdated: false,
                }),
              );
            },
          }),
        );

        const collector = makeWebhookIngressCollector();
        const subscription = makeSubscription();
        const validBody = JSON.stringify({
          action: "opened",
          repository: { full_name: "acme/exodus" },
        });

        const acceptedCommit = yield* collector
          .commitDelivery({
            subscription,
            deliveryId: "delivery:commit-1",
            request: makeRequest(validBody, signHex(SECRET, validBody)),
            secret: SECRET,
            receivedAt: T_NOW,
          })
          .pipe(Effect.provide(sinkLayer));

        assert.strictEqual(acceptedCommit.outcome, "accepted");
        if (acceptedCommit.outcome === "accepted") {
          assert.strictEqual(acceptedCommit.receipt.recordedCount, 1);
        }
        assert.strictEqual(committedBatches.length, 1);

        const rejectedCommit = yield* collector
          .commitDelivery({
            subscription,
            deliveryId: "delivery:commit-2",
            request: makeRequest(validBody, signHex("wrong", validBody)),
            secret: SECRET,
            receivedAt: T_NOW,
          })
          .pipe(Effect.provide(sinkLayer));
        assert.strictEqual(rejectedCommit.outcome, "rejected_signature");
        assert.strictEqual(committedBatches.length, 1);
      }),
  );

  it("redacts custom signature headers without credential keywords from emitted observation facts", () => {
    const customConfig: WebhookSubscriptionConfig = {
      hookId: "hook-custom-header",
      signature: {
        header: "X-Custom-Verify",
        encoding: "hex",
        prefix: "",
      },
    };
    const bodyText = JSON.stringify({ action: "opened" });
    const rawDigest = NodeCrypto.createHmac("sha256", SECRET)
      .update(bodyText, "utf8")
      .digest("hex");
    const result = evaluateWebhookDelivery({
      subscription: makeSubscription({
        config: customConfig as unknown as Record<string, unknown>,
      }),
      deliveryId: "delivery:custom-sig",
      request: {
        method: "POST",
        path: "/api/hooks/hook-custom-header",
        query: "",
        headers: {
          "content-type": "application/json",
          "x-custom-verify": rawDigest,
        },
        bodyText,
      },
      secret: SECRET,
      receivedAt: T_NOW,
    });

    assert.strictEqual(result.outcome, "accepted");
    if (result.outcome !== "accepted") return;

    const payload = result.fact.payload as {
      readonly request: { readonly headers: Readonly<Record<string, string>> };
    };
    assert.strictEqual(payload.request.headers["x-custom-verify"], "[redacted]");
    assert.notInclude(JSON.stringify(result.fact.payload), rawDigest);
  });
});
