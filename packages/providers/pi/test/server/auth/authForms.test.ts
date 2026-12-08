import { assert, describe, it } from "@effect/vitest";
import { ProviderSetupError } from "@exodus/contracts/execution";
import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";

import {
  parseApiKeyCredentials,
  parseCustomEndpointCredentials,
  parseRemovalTarget,
} from "../../../src/server/auth/authForms.ts";

const instanceId = ProviderInstanceId.make("pi-test");
const isProviderSetupError = Schema.is(ProviderSetupError);

describe("authForms", () => {
  it("validates API key and custom endpoint submissions", () => {
    const badProvider = parseApiKeyCredentials(instanceId, null, {
      providerId: "default",
      apiKey: "sk-123",
    });
    assert.instanceOf(badProvider, ProviderSetupError);

    const badEndpoint = parseCustomEndpointCredentials(instanceId, null, {
      providerId: "ollama",
      baseUrl: "file:///etc/passwd",
      modelId: "qwen2.5",
    });
    assert.instanceOf(badEndpoint, ProviderSetupError);

    const badWindow = parseCustomEndpointCredentials(instanceId, null, {
      providerId: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      modelId: "qwen2.5",
      contextWindow: "-5",
    });
    assert.instanceOf(badWindow, ProviderSetupError);

    const parsed = parseCustomEndpointCredentials(instanceId, null, {
      providerId: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "local-secret",
      modelId: "qwen2.5",
      modelName: "Qwen 2.5",
      contextWindow: "65536",
      maxTokens: "8192",
      reasoning: "true",
      supportsImages: "true",
    });
    assert.notInstanceOf(parsed, ProviderSetupError);
    if (!isProviderSetupError(parsed)) {
      assert.strictEqual(parsed.providerId, "ollama");
      assert.strictEqual(parsed.model.reasoning, true);
      assert.strictEqual(parsed.model.supportsImages, true);
      assert.strictEqual(parsed.model.contextWindow, 65536);
      assert.strictEqual(parsed.model.maxTokens, 8192);
    }
  });
  it("parses custom-endpoint removal targets", () => {
    assert.deepStrictEqual(parseRemovalTarget("custom-endpoint:ollama"), {
      kind: "custom_endpoint",
      providerId: "ollama",
    });
  });
  it("rejects custom endpoint credentials with userinfo in the base URL", () => {
    const userInfoEndpoint = parseCustomEndpointCredentials(instanceId, null, {
      providerId: "ollama",
      baseUrl: "http://user:pass@127.0.0.1:11434/v1",
      modelId: "qwen2.5",
    });
    assert.isTrue(isProviderSetupError(userInfoEndpoint));
  });
});
