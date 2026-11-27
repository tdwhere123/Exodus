import { assert, describe, it } from "@effect/vitest";

import { computeWebhookDedupeKey, resolveWebhookDedupeKeys } from "../src/dedupe.ts";
import type { WebhookDeliveryRequest } from "../src/redaction.ts";

const sampleRequest: WebhookDeliveryRequest = {
  method: "POST",
  path: "/api/hooks/hook-1",
  query: "",
  headers: {
    "content-type": "application/json",
    "x-github-delivery": "delivery-uuid-42",
  },
  bodyText: JSON.stringify({
    action: "opened",
    pull_request: { number: 45 },
  }),
};

describe("webhook dedupe computation", () => {
  it("computes deterministic SHA-256 digests and returns null when templates are absent or incomplete", () => {
    const first = computeWebhookDedupeKey(
      "{{headers.x-github-delivery}}:{{body.pull_request.number}}",
      sampleRequest,
    );
    const second = computeWebhookDedupeKey(
      "{{headers.x-github-delivery}}:{{body.pull_request.number}}",
      sampleRequest,
    );
    const different = computeWebhookDedupeKey("{{body.action}}", sampleRequest);

    assert.isNotNull(first);
    assert.strictEqual(first, second);
    assert.match(first!, /^[0-9a-f]{64}$/);
    assert.notStrictEqual(first, different);

    assert.isNull(computeWebhookDedupeKey(undefined, sampleRequest));
    assert.isNull(computeWebhookDedupeKey("{{body.missing_field}}", sampleRequest));
    assert.isNull(
      computeWebhookDedupeKey("{{body.empty}}", {
        ...sampleRequest,
        bodyText: JSON.stringify({ empty: "" }),
      }),
    );
  });

  it("resolves replay prefix and coalesce window with fallback to delivery id", () => {
    const withReplayAndCoalesce = resolveWebhookDedupeKeys({
      dedupe: {
        replayKey: "{{headers.x-github-delivery}}",
        coalesceKey: "{{body.pull_request.number}}",
        coalesceWindowSeconds: 300,
      },
      request: sampleRequest,
      fallbackDeliveryId: "delivery:fallback-1",
    });

    assert.isTrue(withReplayAndCoalesce.dedupeKey.startsWith("replay:"));
    assert.strictEqual(withReplayAndCoalesce.dedupeKey.length, "replay:".length + 64);
    assert.isNotNull(withReplayAndCoalesce.coalesceKey);
    assert.strictEqual(withReplayAndCoalesce.coalesceWindowMs, 300_000);

    const fallbackOnly = resolveWebhookDedupeKeys({
      dedupe: {
        replayKey: "{{headers.x-missing-id}}",
      },
      request: sampleRequest,
      fallbackDeliveryId: "delivery:fallback-1",
    });
    assert.strictEqual(fallbackOnly.dedupeKey, "delivery:fallback-1");
    assert.isNull(fallbackOnly.replayDigest);
    assert.isNull(fallbackOnly.coalesceKey);
    assert.strictEqual(fallbackOnly.coalesceWindowMs, 0);
  });
});
