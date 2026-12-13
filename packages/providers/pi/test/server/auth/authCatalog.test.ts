import { assert, describe, it } from "@effect/vitest";

import {
  buildPiAuthMethods,
  buildPiSubProviders,
  isValidPiProviderId,
  resolvePiAuthMethodSpec,
  sanitizeAuthErrorDetail,
  sanitizeEndpointBaseUrl,
  sanitizeEndpointOrigin,
  sanitizeWebUrl,
} from "../../../src/server/auth/authCatalog.ts";

describe("authCatalog", () => {
  it("caps auth methods at 32 while keeping custom endpoints and fallback methods", () => {
    const customProviders = Array.from({ length: 24 }, (_, idx) => ({
      providerId: `custom-${idx}`,
      baseUrl: `http://127.0.0.1:${8000 + idx}/v1`,
      api: "openai-completions",
      hasInlineApiKey: false,
      models: [{ id: `model-${idx}` }],
    }));
    const storedCredentials = Array.from({ length: 12 }, (_, idx) => ({
      providerId: `extra-${idx}`,
      type: "api_key" as const,
    }));

    const methods = buildPiAuthMethods(storedCredentials, customProviders);
    assert.isAtMost(methods.length, 32);
    assert.isTrue(methods.some((entry) => entry.id === "custom-endpoint"));
    assert.isTrue(methods.some((entry) => entry.id === "api-key:other"));
    assert.isTrue(
      methods.some((entry) => entry.id === "custom-endpoint:custom-0" && entry.canRemove),
    );
  });
  it("resolves curated and dynamic method IDs safely and sanitizes URLs and secrets", () => {
    assert.deepStrictEqual(resolvePiAuthMethodSpec("oauth:anthropic", "client"), {
      kind: "oauth",
      methodId: "oauth:anthropic",
      providerId: "anthropic",
      variant: "copy_code",
      displayName: "Anthropic (Claude Pro/Max)",
    });
    assert.deepStrictEqual(resolvePiAuthMethodSpec("oauth:openai-codex", "client"), {
      kind: "oauth",
      methodId: "oauth:openai-codex",
      providerId: "openai-codex",
      variant: "device_code",
      displayName: "OpenAI Codex (ChatGPT)",
    });
    assert.deepStrictEqual(resolvePiAuthMethodSpec("custom-endpoint:ollama"), {
      kind: "custom_endpoint",
      methodId: "custom-endpoint:ollama",
      providerId: "ollama",
      displayName: "Custom: ollama",
    });
    assert.isNull(resolvePiAuthMethodSpec("oauth:bad/id"));

    assert.isUndefined(sanitizeWebUrl("javascript:alert(1)"));
    assert.isUndefined(sanitizeWebUrl("ftp://example.com"));
    assert.strictEqual(
      sanitizeEndpointOrigin("https://api.example.com/v1/chat"),
      "https://api.example.com",
    );

    const redacted = sanitizeAuthErrorDetail(
      new Error(
        "Failed with Bearer abc.def.ghi and https://x.test?code=secret123 sk-testsecret999\ncustom",
      ),
      ["my-raw-api-key"],
    );
    assert.notInclude(redacted, "abc.def.ghi");
    assert.notInclude(redacted, "secret123");
    assert.notInclude(redacted, "sk-testsecret999");

    const withExtraSecret = sanitizeAuthErrorDetail("Rejected key my-raw-api-key now", [
      "my-raw-api-key",
    ]);
    assert.notInclude(withExtraSecret, "my-raw-api-key");
  });
  it("builds Pi subProviders from discovered models, stored credentials, and custom endpoints", () => {
    const subProviders = buildPiSubProviders({
      discovered: [
        { name: "openai" },
        { name: "xai", unavailableKind: "no_models", unavailableReason: "No available models." },
        {
          name: "anthropic",
          unavailableKind: "credentials_missing",
          unavailableReason: "Credentials missing.",
        },
      ],
      storedCredentials: [
        { providerId: "openai", type: "api_key" },
        { providerId: "anthropic", type: "oauth" },
      ],
      customProviders: [
        {
          providerId: "ollama",
          baseUrl: "http://127.0.0.1:11434/v1",
          api: "openai-completions",
          hasInlineApiKey: false,
          models: [{ id: "qwen2.5" }],
        },
        {
          providerId: "custom",
          baseUrl: "http://127.0.0.1:11435/v1",
          api: "openai-completions",
          hasInlineApiKey: true,
          models: [],
        },
      ],
    });
    assert.deepStrictEqual(subProviders, [
      { name: "openai" },
      {
        name: "ollama",
        unavailableKind: "credentials_missing",
        unavailableReason: "Credentials missing.",
      },
      { name: "custom", unavailableKind: "no_models", unavailableReason: "No available models." },
      {
        name: "anthropic",
        unavailableKind: "no_models",
        unavailableReason: "No available models.",
      },
      { name: "xai", unavailableKind: "no_models", unavailableReason: "No available models." },
    ]);
  });
  it("redacts JSON secret fields, JWTs, start-of-string query tokens, and rejects unsafe URLs or prototype keys", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMTIzIn0.signatureToken999";
    const detail = sanitizeAuthErrorDetail(
      `code=topsecret&state=st1 {"access_token":"tok123","refresh_token":"ref456","client_secret":"sec789"} ${jwt}`,
    );
    assert.notInclude(detail, "topsecret");
    assert.notInclude(detail, "st1");
    assert.notInclude(detail, "tok123");
    assert.notInclude(detail, "ref456");
    assert.notInclude(detail, "sec789");
    assert.notInclude(detail, "eyJhbGciOiJIUzI1NiJ9");

    assert.isUndefined(sanitizeWebUrl("https://user:pass@example.com/auth"));
    assert.isUndefined(sanitizeEndpointBaseUrl("http://user:pass@127.0.0.1:11434/v1"));
    assert.isUndefined(sanitizeEndpointBaseUrl("http://127.0.0.1:11434/v1?api_key=leak"));
    assert.isUndefined(sanitizeEndpointBaseUrl("http://127.0.0.1:11434/v1#frag"));
    assert.isDefined(sanitizeEndpointBaseUrl("http://127.0.0.1:11434/v1"));

    for (const badId of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "valueOf",
      "a".repeat(65),
    ]) {
      assert.isFalse(isValidPiProviderId(badId));
    }
  });
});
