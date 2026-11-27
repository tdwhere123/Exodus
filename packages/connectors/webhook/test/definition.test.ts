import { assert, describe, it } from "@effect/vitest";
import {
  ObservationCollectBudget,
  ScopedObservationSubscription,
  makeSubscriptionConfigDecoder,
} from "@exodus/observation-core/collector";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  EnvironmentSourceRegistry,
  layerFromDefinitions,
  makeEnvironmentSourceRegistry,
} from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  WebhookSubscriptionConfig,
  normalizeWebhookFilterDigest,
  webhookSourceDefinition,
} from "../src/definition.ts";

const decodeConfig = Schema.decodeUnknownSync(WebhookSubscriptionConfig, {
  onExcessProperty: "error",
});
const decodeSubscription = Schema.decodeUnknownSync(ScopedObservationSubscription, {
  onExcessProperty: "error",
});
const decodeBudget = Schema.decodeUnknownSync(ObservationCollectBudget, {
  onExcessProperty: "error",
});

const baseSubscription = {
  hostScope: {
    owner: { kind: "project", projectId: "proj-webhook" },
    credentialScopeKey: "webhook:hook-github-ci",
    projectId: "proj-webhook",
    exclusiveBotId: null,
  },
  subscriptionId: "sub-webhook-1",
  sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.webhook,
  trustTier: "external_untrusted",
  configVersion: 1,
  config: {
    hookId: "hook-github-ci",
    label: "GitHub CI Events",
    signature: {
      header: "X-Hub-Signature-256",
      encoding: "hex",
      prefix: "sha256=",
    },
    maxDeliveryAgeMinutes: 60,
    dedupe: {
      replayKey: "{{headers.x-github-delivery}}",
      coalesceKey: "{{body.repository.full_name}}",
      coalesceWindowSeconds: 180,
    },
    filters: [{ path: "body.action", op: "equals", value: "completed" }],
  },
  normalizedTarget: "webhook:hook-github-ci",
  normalizedFilter: "webhook:v1:placeholder",
  audience: { kind: "project", projectId: "proj-webhook" },
  cursor: null,
  version: 1,
} as const;

describe("webhookSourceDefinition", () => {
  it("declares external_untrusted builtin.webhook push_stream metadata and registers cleanly", () => {
    assert.strictEqual(webhookSourceDefinition.kind, "builtin.webhook");
    assert.strictEqual(webhookSourceDefinition.trustTier, "external_untrusted");
    assert.strictEqual(webhookSourceDefinition.configVersion, 1);
    assert.deepEqual(webhookSourceDefinition.supportedCoverageModes, ["push_stream"]);

    const registry = makeEnvironmentSourceRegistry([webhookSourceDefinition]);
    const found = registry.lookup(BUILTIN_OBSERVATION_SOURCE_KINDS.webhook);
    assert.strictEqual(found.kind, "found");
    if (found.kind === "found") {
      assert.strictEqual(found.definition, webhookSourceDefinition);
    }
  });

  it.effect("resolves from EnvironmentSourceRegistry and decodes valid subscription configs", () =>
    Effect.gen(function* () {
      const registry = yield* EnvironmentSourceRegistry;
      const definition = yield* registry.requireForExecution(
        BUILTIN_OBSERVATION_SOURCE_KINDS.webhook,
      );
      assert.strictEqual(definition.trustTier, "external_untrusted");

      const decodeSubConfig = makeSubscriptionConfigDecoder(webhookSourceDefinition);
      const subscription = decodeSubscription(baseSubscription);
      const parsed = yield* decodeSubConfig(subscription);
      assert.strictEqual(parsed.hookId, "hook-github-ci");
      assert.strictEqual(webhookSourceDefinition.normalizeTarget(parsed), "webhook:hook-github-ci");
      assert.strictEqual(webhookSourceDefinition.describeSource?.(parsed), "GitHub CI Events");

      const budget = decodeBudget({ maxFacts: 1, timeoutMs: 5_000 });
      assert.strictEqual(budget.maxFacts, 1);
    }).pipe(Effect.provide(layerFromDefinitions([webhookSourceDefinition]))),
  );

  it("canonicalizes filter digests across header casing and omitted defaults", () => {
    const first = decodeConfig({
      hookId: "hook-1",
      label: "First label",
      signature: { header: "X-Hub-Signature-256", encoding: "hex", prefix: "sha256=" },
      filters: [],
    });
    const second = decodeConfig({
      hookId: "hook-1",
      label: "Different label",
      signature: { header: "x-hub-signature-256", encoding: "hex", prefix: "sha256=" },
    });
    const changed = decodeConfig({
      hookId: "hook-1",
      signature: { header: "x-hub-signature-256", encoding: "hex", prefix: "sha256=" },
      filters: [{ path: "body.action", op: "equals", value: "opened" }],
    });

    const digestFirst = normalizeWebhookFilterDigest(first);
    const digestSecond = normalizeWebhookFilterDigest(second);
    const digestChanged = normalizeWebhookFilterDigest(changed);

    assert.strictEqual(digestFirst, digestSecond);
    assert.notStrictEqual(digestFirst, digestChanged);
    assert.isBelow(digestFirst.length, 1024);
  });

  it("rejects excess secret fields, invalid dedupe templates, oversized filter lists, and bad age bounds", () => {
    assert.throws(() =>
      decodeConfig({
        hookId: "hook-1",
        signature: {
          header: "x-hub-signature-256",
          encoding: "hex",
          prefix: "sha256=",
          secret: "must-not-embed-secret-in-config",
        },
      }),
    );

    assert.throws(() =>
      decodeConfig({
        hookId: "hook-1",
        dedupe: { replayKey: "literal-without-placeholders" },
      }),
    );

    assert.throws(() =>
      decodeConfig({
        hookId: "hook-1",
        maxDeliveryAgeMinutes: 0,
      }),
    );

    assert.throws(() =>
      decodeConfig({
        hookId: "hook-1",
        maxDeliveryAgeMinutes: 1441,
      }),
    );

    const seventeenFilters = Array.from({ length: 17 }, (_, index) => ({
      path: `body.field_${index}`,
      op: "exists" as const,
    }));
    assert.throws(() =>
      decodeConfig({
        hookId: "hook-1",
        filters: seventeenFilters,
      }),
    );
  });
});
