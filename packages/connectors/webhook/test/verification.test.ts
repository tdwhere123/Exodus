// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node crypto acts as an independent reference oracle for HMAC verification tests.
import * as NodeCrypto from "node:crypto";
import { assert, describe, it } from "@effect/vitest";

import { constantTimeEquals, verifyWebhookSignature } from "../src/verification.ts";

const body = new TextEncoder().encode('{"action":"opened"}');
const secret = "shared-webhook-secret";
const computeHmac = (signingSecret = secret, payload = body) =>
  NodeCrypto.createHmac("sha256", signingSecret).update(payload);

describe("verifyWebhookSignature", () => {
  const githubSignature = {
    header: "x-hub-signature-256",
    encoding: "hex",
    prefix: "sha256=",
  } as const;

  it("accepts valid hex signatures with prefix and case-insensitive header/hex casing", () => {
    const digestHex = computeHmac().digest("hex");
    assert.isTrue(
      verifyWebhookSignature({
        signature: githubSignature,
        secret,
        headers: { "X-Hub-Signature-256": `  SHA256=${digestHex.toUpperCase()}  ` },
        body,
      }),
    );
  });

  it("accepts valid base64 signatures with or without prefix", () => {
    const digestBase64 = computeHmac().digest("base64");
    assert.isTrue(
      verifyWebhookSignature({
        signature: { header: "X-Signature", encoding: "base64", prefix: "" },
        secret,
        headers: { "x-signature": digestBase64 },
        body,
      }),
    );
    assert.isTrue(
      verifyWebhookSignature({
        signature: { header: "X-Signature", encoding: "base64", prefix: "v1=" },
        secret,
        headers: { "X-Signature": `v1=${digestBase64}` },
        body,
      }),
    );
  });

  it("rejects tampered body, wrong secret, empty secret, missing header, and missing prefix", () => {
    const valid = `sha256=${computeHmac().digest("hex")}`;
    const tampered = new TextEncoder().encode('{"action":"closed"}');

    assert.isFalse(
      verifyWebhookSignature({
        signature: githubSignature,
        secret,
        headers: { "x-hub-signature-256": valid },
        body: tampered,
      }),
    );
    assert.isFalse(
      verifyWebhookSignature({
        signature: githubSignature,
        secret: "wrong-secret",
        headers: { "x-hub-signature-256": valid },
        body,
      }),
    );
    assert.isFalse(
      verifyWebhookSignature({
        signature: githubSignature,
        secret: "",
        headers: { "x-hub-signature-256": valid },
        body,
      }),
    );
    assert.isFalse(
      verifyWebhookSignature({
        signature: githubSignature,
        secret,
        headers: {},
        body,
      }),
    );
    assert.isFalse(
      verifyWebhookSignature({
        signature: githubSignature,
        secret,
        headers: { "x-hub-signature-256": computeHmac().digest("hex") },
        body,
      }),
    );
  });

  it("rejects malformed encodings, truncated tags, and newline injection", () => {
    const validBase64 = computeHmac().digest("base64");

    assert.isFalse(
      verifyWebhookSignature({
        signature: githubSignature,
        secret,
        headers: { "x-hub-signature-256": "sha256=zzzz" },
        body,
      }),
    );
    assert.isFalse(
      verifyWebhookSignature({
        signature: githubSignature,
        secret,
        headers: { "x-hub-signature-256": "sha256=deadbeef" },
        body,
      }),
    );
    assert.isFalse(
      verifyWebhookSignature({
        signature: { header: "x-sig", encoding: "base64", prefix: "" },
        secret,
        headers: { "x-sig": `${validBase64.slice(0, 12)}\n${validBase64.slice(12)}` },
        body,
      }),
    );
  });
});

describe("constantTimeEquals", () => {
  it("matches equal strings and rejects different contents or lengths", () => {
    assert.isTrue(constantTimeEquals("tok-abc-123", "tok-abc-123"));
    assert.isTrue(constantTimeEquals("", ""));
    assert.isFalse(constantTimeEquals("tok-abc-123", "tok-abc-124"));
    assert.isFalse(constantTimeEquals("tok-abc-123", "tok-abc-1234"));
    assert.isFalse(constantTimeEquals("short", "much-longer-secret-value"));
  });
});
