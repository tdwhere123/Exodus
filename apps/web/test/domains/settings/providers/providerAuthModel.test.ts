import type { ServerProviderSubProvider } from "@exodus/contracts/host";
import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  buildApiKeyCredentialsValues,
  buildCustomEndpointCredentialsValues,
  buildUpstreamProviderAuthItems,
  createInitialCustomEndpointDraft,
  CUSTOM_ENDPOINT_PRESETS,
  resolveProviderIdForMethod,
} from "~/domains/settings/providers/providerAuthModel";

const PI_INSTANCE_ID = ProviderInstanceId.make("pi");

function makeServerProvider(overrides?: {
  models?: Array<{
    slug: string;
    name: string;
    subProvider?: string;
    isCustom?: boolean;
  }>;
  subProviders?: Array<ServerProviderSubProvider>;
}) {
  return {
    instanceId: PI_INSTANCE_ID,
    status: "ready" as const,
    auth: { status: "authenticated" as const },
    models: (overrides?.models ?? []).map((model) => ({
      slug: model.slug,
      name: model.name,
      subProvider: model.subProvider,
      isCustom: model.isCustom ?? false,
      capabilities: null,
    })),
    subProviders: overrides?.subProviders,
  };
}

describe("providerAuthModel", () => {
  it.each([
    ["anthropic", "api-key:anthropic", "anthropic"],
    ["ollama", "custom-endpoint:ollama", "custom:ollama"],
    ["moonshotai", "api-key:moonshotai", "moonshotai"],
  ] as const)("separates stored settings and model readiness for %s", (name, id, directoryId) => {
    const item = (sub: ServerProviderSubProvider) =>
      buildUpstreamProviderAuthItems({
        serverProvider: makeServerProvider({ subProviders: [sub] }),
        authState: {
          phase: "idle",
          methods: [{ id, name, description: null, type: "credentials", canRemove: true }],
        },
      }).find((provider) => provider.id === directoryId);

    expect(
      item({ name, unavailableKind: "no_models", unavailableReason: "模型列表为空" }),
    ).toMatchObject({
      status: "no_models",
      connected: true,
      modelCount: 0,
      removableMethodIds: [id],
    });
    expect(
      item({ name, unavailableKind: "credentials_missing", unavailableReason: "请补齐信息" }),
    ).toMatchObject({
      status: "needs_auth",
      connected: false,
      removableMethodIds: [id],
    });
    expect(item({ name, unavailableReason: "Missing key in catalog response" })?.status).toBe(
      "error",
    );
  });

  it("does not borrow another upstream's sign-in, or hide a usable sibling under an alias", () => {
    const items = buildUpstreamProviderAuthItems({
      serverProvider: makeServerProvider({
        models: [{ slug: "openai/ready", name: "Ready", subProvider: "openai" }],
        subProviders: [
          { name: "openai" },
          { name: "openai-codex", unavailableKind: "credentials_missing" },
          { name: "xai", unavailableKind: "no_models" },
          { name: "deepseek", unavailableReason: "Unavailable" },
        ],
      }),
    });
    expect(items.find((item) => item.id === "openai")).toMatchObject({
      status: "connected",
      modelCount: 1,
    });
    expect(items.find((item) => item.id === "xai")).toMatchObject({
      status: "no_models",
      connected: false,
    });
    expect(items.find((item) => item.id === "deepseek")).toMatchObject({
      status: "error",
      connected: false,
    });
  });

  it("keeps credential status unknown during a catalog failure and restores it on recovery", () => {
    const serverProvider = makeServerProvider({
      models: [{ slug: "anthropic/fixture", name: "Fixture", subProvider: "anthropic" }],
    });
    const methods = [
      {
        id: "api-key:anthropic",
        name: "Anthropic API key",
        description: "stale-credential-metadata",
        type: "credentials" as const,
        canRemove: true,
      },
    ];
    const projectAnthropic = (catalogStatus: "ready" | "unavailable") =>
      buildUpstreamProviderAuthItems({
        serverProvider,
        authState: { phase: "idle", catalogStatus, methods },
      }).find((provider) => provider.id === "anthropic");
    const unavailable = projectAnthropic("unavailable");
    expect(unavailable).toMatchObject({
      status: "error",
      connected: false,
      removableMethodIds: [],
      modelCount: 1,
    });
    expect(
      unavailable?.methods.find((method) => method.methodId === "api-key:anthropic")?.configured,
    ).toBeUndefined();
    expect(JSON.stringify(unavailable)).not.toContain("stale-credential-metadata");
    expect(projectAnthropic("ready")).toMatchObject({
      status: "connected",
      removableMethodIds: ["api-key:anthropic"],
    });
  });
  it("returns curated primary and more providers in zero-credential initial state", () => {
    const items = buildUpstreamProviderAuthItems({
      serverProvider: makeServerProvider({ models: [] }),
      authState: {
        phase: "idle",
        methods: [
          {
            id: "oauth:anthropic",
            name: "Anthropic (Claude Pro/Max)",
            description: null,
            type: "agent",
          },
          {
            id: "api-key:anthropic",
            name: "Anthropic API key",
            description: null,
            type: "credentials",
          },
          {
            id: "custom-endpoint",
            name: "Custom OpenAI-compatible endpoint",
            description: "Add or update an OpenAI-compatible endpoint in models.json",
            type: "credentials",
          },
        ],
      },
    });

    const primaryIds = items.filter((item) => item.tier === "primary").map((item) => item.id);
    const moreIds = items.filter((item) => item.tier === "more").map((item) => item.id);

    expect(primaryIds).toEqual([
      "anthropic",
      "openai",
      "google",
      "deepseek",
      "kimi-coding",
      "moonshotai",
      "moonshotai-cn",
      "zai",
      "zai-coding-cn",
      "opencode",
      "opencode-go",
      "minimax",
      "minimax-cn",
      "xai",
      "openrouter",
      "github-copilot",
      "custom-endpoint",
    ]);
    expect(moreIds).toContain("groq");
    expect(moreIds).toContain("mistral");
    expect(moreIds).toContain("other");

    const markById = new Map(items.map((item) => [item.id, item.markId] as const));
    expect(markById.get("deepseek")).toBe("deepseek");
    expect(markById.get("groq")).toBe("groq");
    expect(markById.get("mistral")).toBe("mistral");
    expect(markById.get("cerebras")).toBe("cerebras");
    expect(markById.get("kimi-coding")).toBe("kimi");
    expect(markById.get("zai")).toBe("zai");
    expect(markById.get("together")).toBe("together");
    expect(markById.get("fireworks")).toBe("fireworks");
    expect(markById.get("minimax")).toBe("minimax");
    expect(markById.get("custom-endpoint")).toBe("custom");
    expect(CUSTOM_ENDPOINT_PRESETS.find((preset) => preset.id === "lmstudio")?.markId).toBe(
      "lmstudio",
    );
    expect(CUSTOM_ENDPOINT_PRESETS.find((preset) => preset.id === "vllm")?.markId).toBe("vllm");
    expect(CUSTOM_ENDPOINT_PRESETS.find((preset) => preset.id === "siliconflow")?.markId).toBe(
      "siliconflow",
    );

    for (const item of items) {
      expect(item.connected).toBe(false);
      expect(item.status).toBe("disconnected");
      expect(item.removableMethodIds).toEqual([]);
      expect(item.methods.length).toBeGreaterThan(0);
    }

    // Graceful degradation when authState is null/loading
    const degraded = buildUpstreamProviderAuthItems({ serverProvider: null, authState: null });
    expect(
      degraded.find((item) => item.id === "anthropic")?.methods.map((m) => m.methodId),
    ).toEqual(["oauth:anthropic", "api-key:anthropic"]);
  });

  it("groups openai and openai-codex methods and models into one OpenAI / Codex entry", () => {
    const items = buildUpstreamProviderAuthItems({
      serverProvider: makeServerProvider({
        models: [
          { slug: "openai/gpt-5", name: "GPT-5", subProvider: "openai" },
          {
            slug: "openai-codex/gpt-5.3-codex",
            name: "GPT-5.3 Codex",
            subProvider: "openai-codex",
          },
        ],
        subProviders: [{ name: "openai" }, { name: "openai-codex" }],
      }),
      authState: {
        phase: "idle",
        methods: [
          {
            id: "oauth:openai-codex",
            name: "OpenAI Codex (ChatGPT)",
            description: "Signed in (OAuth)",
            accountEmail: "dev@example.com",
            type: "agent",
            canRemove: true,
          },
          {
            id: "oauth:openai-codex:device",
            name: "OpenAI Codex (Device code)",
            description: null,
            type: "agent",
          },
          {
            id: "api-key:openai",
            name: "OpenAI API key",
            description: "Configured (API key)",
            type: "credentials",
            canRemove: true,
          },
        ],
      },
    });

    const openaiItems = items.filter((item) => item.id.includes("openai"));
    expect(openaiItems).toHaveLength(1);
    const openai = openaiItems[0]!;
    expect(openai.id).toBe("openai");
    expect(openai.name).toBe("OpenAI / Codex");
    expect(openai.connected).toBe(true);
    expect(openai.status).toBe("connected");
    expect(openai.authKindLabel).toBe("OAuth");
    expect(openai.accountLabel).toBe("dev@example.com");
    expect(openai.modelCount).toBe(2);
    expect(openai.models.map((m) => m.id)).toEqual(["openai/gpt-5", "openai-codex/gpt-5.3-codex"]);
    expect(openai.methods.map((m) => m.methodId)).toEqual([
      "oauth:openai-codex",
      "oauth:openai-codex:device",
      "api-key:openai",
    ]);
    expect(openai.removableMethodIds).toEqual(["oauth:openai-codex", "api-key:openai"]);
  });

  it("marks API key credentials connected with removableMethodIds and API Key label", () => {
    const items = buildUpstreamProviderAuthItems({
      serverProvider: makeServerProvider({
        models: [
          {
            slug: "anthropic/claude-sonnet-4-6",
            name: "Claude Sonnet 4.6",
            subProvider: "anthropic",
          },
        ],
      }),
      authState: {
        phase: "idle",
        methods: [
          {
            id: "api-key:anthropic",
            name: "Anthropic API key",
            description: "Configured (API key)",
            type: "credentials",
            canRemove: true,
          },
        ],
      },
    });

    const anthropic = items.find((item) => item.id === "anthropic");
    expect(anthropic?.connected).toBe(true);
    expect(anthropic?.status).toBe("connected");
    expect(anthropic?.authKindLabel).toBe("API Key");
    expect(anthropic?.accountLabel).toBeUndefined();
    expect(anthropic?.removableMethodIds).toEqual(["api-key:anthropic"]);
    expect(anthropic?.methods.find((m) => m.methodId === "api-key:anthropic")?.configured).toBe(
      true,
    );
  });

  it("marks OAuth credentials connected with OAuth label and email", () => {
    const items = buildUpstreamProviderAuthItems({
      serverProvider: makeServerProvider({ models: [] }),
      authState: {
        phase: "idle",
        methods: [
          {
            id: "oauth:anthropic",
            name: "Anthropic (Claude Pro/Max)",
            description: "Signed in (OAuth)",
            accountEmail: "alice@studio.dev",
            type: "agent",
            canRemove: true,
          },
        ],
      },
    });

    const anthropic = items.find((item) => item.id === "anthropic");
    expect(anthropic?.connected).toBe(true);
    expect(anthropic?.authKindLabel).toBe("OAuth");
    expect(anthropic?.accountLabel).toBe("alice@studio.dev");
    expect(anthropic?.removableMethodIds).toEqual(["oauth:anthropic"]);
  });

  it("promotes custom-endpoint:ollama to tier custom with models and removal support", () => {
    const items = buildUpstreamProviderAuthItems({
      serverProvider: makeServerProvider({
        models: [
          {
            slug: "ollama/qwen2.5-coder:14b",
            name: "Qwen2.5 Coder 14B",
            subProvider: "ollama",
            isCustom: true,
          },
        ],
        subProviders: [{ name: "ollama" }],
      }),
      authState: {
        phase: "idle",
        methods: [
          {
            id: "custom-endpoint:ollama",
            name: "Custom: ollama",
            description: "http://127.0.0.1:11434/v1 (1 model)",
            type: "credentials",
            canRemove: true,
          },
        ],
      },
    });

    const customItem = items.find((item) => item.id === "custom:ollama");
    expect(customItem).toBeDefined();
    expect(customItem?.tier).toBe("custom");
    expect(customItem?.name).toBe("ollama");
    expect(customItem?.markId).toBe("ollama");
    expect(customItem?.customProviderId).toBe("ollama");
    expect(customItem?.connected).toBe(true);
    expect(customItem?.status).toBe("connected");
    expect(customItem?.authKindLabel).toBe("Custom");
    expect(customItem?.accountLabel).toBe("http://127.0.0.1:11434/v1");
    expect(customItem?.modelCount).toBe(1);
    expect(customItem?.removableMethodIds).toEqual(["custom-endpoint:ollama"]);
    expect(customItem?.methods[0]?.needsProviderIdInput).toBe(false);
  });

  it.each([
    ["moonshotai", "moonshotai-cn", "Kimi"],
    ["zai-coding-cn", "zai", "GLM"],
    ["opencode-go", "opencode", "OpenCode"],
    ["minimax-cn", "minimax", "MiniMax"],
  ])("keeps %s credentials and models separate from %s", (id, sibling, brand) => {
    const methodId = `api-key:${id}`;
    const items = buildUpstreamProviderAuthItems({
      serverProvider: makeServerProvider({
        models: [{ slug: `${id}/model`, name: "Model", subProvider: id }],
      }),
      authState: {
        phase: "idle",
        methods: [
          { id: methodId, name: brand, description: null, type: "credentials", canRemove: true },
        ],
      },
    });
    const matches = items.filter((item) => item.id === id);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      name: expect.stringContaining(brand),
      methods: [{ kind: "api-key", methodId }],
      removableMethodIds: [methodId],
      modelCount: 1,
    });
    expect(items.find((item) => item.id === sibling)).toMatchObject({
      connected: false,
      removableMethodIds: [],
      modelCount: 0,
    });
  });

  it("keeps the custom endpoint as the only key editor for a matching provider ID", () => {
    const items = buildUpstreamProviderAuthItems({
      authState: {
        phase: "idle",
        methods: [
          {
            id: "custom-endpoint:moonshotai",
            name: "Custom: Moonshot",
            description: null,
            type: "credentials",
            canRemove: true,
          },
          { id: "api-key:moonshotai", name: "Moonshot", description: null, type: "credentials" },
        ],
      },
    });
    expect(items.some((item) => item.id === "moonshotai")).toBe(false);
    expect(items.find((item) => item.id === "custom:moonshotai")?.removableMethodIds).toEqual([
      "custom-endpoint:moonshotai",
    ]);
  });

  it("surfaces dynamically configured non-curated providers with removal support", () => {
    const items = buildUpstreamProviderAuthItems({
      serverProvider: makeServerProvider({
        models: [
          { slug: "example-provider/kimi-k2", name: "Kimi K2", subProvider: "example-provider" },
        ],
      }),
      authState: {
        phase: "idle",
        methods: [
          {
            id: "api-key:example-provider",
            name: "example-provider API key",
            description: "Configured (API key)",
            type: "credentials",
            canRemove: true,
          },
        ],
      },
    });

    const dynamic = items.find((item) => item.id === "example-provider");
    expect(dynamic?.connected).toBe(true);
    expect(dynamic?.authKindLabel).toBe("API Key");
    expect(dynamic?.modelCount).toBe(1);
    expect(dynamic?.removableMethodIds).toEqual(["api-key:example-provider"]);
  });

  it("builds exact BE-07 authForms payloads for API key and custom endpoint credentials", () => {
    expect(buildApiKeyCredentialsValues("  sk-ant-123  ")).toEqual({
      apiKey: "sk-ant-123",
    });
    expect(buildApiKeyCredentialsValues(" sk-xyz ", " moonshotai ")).toEqual({
      apiKey: "sk-xyz",
      providerId: "moonshotai",
    });

    const ollamaPreset = CUSTOM_ENDPOINT_PRESETS.find((preset) => preset.id === "ollama")!;
    const draft = {
      ...createInitialCustomEndpointDraft(),
      providerId: ` ${ollamaPreset.providerId} `,
      baseUrl: ` ${ollamaPreset.baseUrl} `,
      apiKey: "   ",
      modelId: ` ${ollamaPreset.modelId} `,
      modelName: " Qwen Local ",
      contextWindow: " 32768 ",
      maxTokens: " 8192 ",
      reasoning: false,
    };

    expect(
      buildCustomEndpointCredentialsValues({ ...draft, supportsImages: true }).supportsImages,
    ).toBe("true");
    expect(
      buildCustomEndpointCredentialsValues({ ...draft, supportsImages: false }).supportsImages,
    ).toBe("false");
    expect(buildCustomEndpointCredentialsValues(draft)).toEqual({
      providerId: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      modelId: "qwen2.5-coder:14b",
      modelName: "Qwen Local",
      contextWindow: "32768",
      maxTokens: "8192",
      reasoning: "false",
    });

    expect(
      buildCustomEndpointCredentialsValues(
        { ...draft, apiKey: " sk-local-secret ", reasoning: true, modelName: "" },
        "ollama",
      ),
    ).toEqual({
      baseUrl: "http://127.0.0.1:11434/v1",
      modelId: "qwen2.5-coder:14b",
      apiKey: "sk-local-secret",
      contextWindow: "32768",
      maxTokens: "8192",
      reasoning: "true",
    });
  });

  it("resolves BE-07 methodIds back to canonical upstream provider IDs", () => {
    expect(resolveProviderIdForMethod("oauth:openai-codex")).toBe("openai");
    expect(resolveProviderIdForMethod("oauth:openai-codex:device")).toBe("openai");
    expect(resolveProviderIdForMethod("api-key:openai")).toBe("openai");
    expect(resolveProviderIdForMethod("oauth:anthropic")).toBe("anthropic");
    expect(resolveProviderIdForMethod("custom-endpoint")).toBe("custom-endpoint");
    expect(resolveProviderIdForMethod("custom-endpoint:ollama")).toBe("custom:ollama");
    expect(resolveProviderIdForMethod("api-key:other")).toBe("other");
    expect(resolveProviderIdForMethod("api-key:moonshotai")).toBe("moonshotai");
  });
});
