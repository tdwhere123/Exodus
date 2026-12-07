import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../render";
import { OnboardingFlow } from "~/domains/relations/onboarding/OnboardingFlow";
import type { OnboardingModelOption } from "~/domains/relations/onboarding/onboardingTypes";
import "~/ui/tokens.css";
import { ProvidersModelsSection } from "~/domains/settings/ProvidersModelsSection";
import type { ModelsSettingsData } from "~/domains/settings/settingsTypes";
import {
  buildUpstreamProviderAuthItems,
  type ProviderAuthActions,
  type ProviderAuthActiveFlow,
} from "~/domains/settings/providers/providerAuthModel";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const directory = buildUpstreamProviderAuthItems();
const emptyModels: ModelsSettingsData = {
  runtime: { version: "Pi", status: "healthy" },
  providers: [],
  availableModels: [],
  defaultModelId: "",
  reasoningEffort: "medium",
};
const authorizationUrl = "https://example.test/authorize";
const callbackUrl = "http://localhost:54545/callback?code=fixture";

function authActions(overrides: Partial<ProviderAuthActions> = {}): ProviderAuthActions {
  return {
    onStartOAuth: vi.fn(),
    onCompleteOAuthCallback: vi.fn(),
    onCancelFlow: vi.fn(),
    onSaveApiKey: vi.fn(),
    onSaveCustomEndpoint: vi.fn(),
    onRemoveAuth: vi.fn(),
    ...overrides,
  };
}

function localized(ui: ReactNode) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      {ui}
    </GTProvider>
  );
}

function settings(auth: ProviderAuthActions, items = directory) {
  return localized(
    <ProvidersModelsSection models={emptyModels} providerDirectory={items} providerAuth={auth} />,
  );
}

const browserFlow: ProviderAuthActiveFlow = {
  providerId: "openai",
  methodId: "oauth:openai-codex",
  flowId: "browser-flow",
  phase: "waiting",
  authorizationUrl,
  expiresAt: null,
  message: null,
  interaction: {
    type: "browser",
    id: "browser-interaction",
    url: authorizationUrl,
    requiresConsent: false,
  },
};

describe("provider authentication in Settings", () => {
  it("shows a catalog error, disables credential forms, and recovers to valid empty", async () => {
    const unavailable = buildUpstreamProviderAuthItems({
      authState: { phase: "idle", catalogStatus: "unavailable" },
    });
    await using screen = await render(
      settings(authActions({ catalogUnavailable: true }), unavailable),
      { router: false },
    );
    const alert = screen.getByRole("alert");
    const anthropic = screen.getByTestId("provider-row-anthropic");
    await expect
      .element(alert)
      .toHaveTextContent("Could not read provider authentication settings.");
    await anthropic.getByRole("button", { name: /Anthropic/ }).click();
    const apiKeyMethod = anthropic.getByTestId("provider-method-anthropic-api-key");
    await expect.element(apiKeyMethod).not.toBeInTheDocument();

    await screen.rerender(settings(authActions()));
    await expect.element(alert).not.toBeInTheDocument();
    await expect.element(apiKeyMethod).toBeVisible();
  });
  it("submits an Anthropic API key and clears the input while the host is still saving", async () => {
    const receipt = Promise.withResolvers<{ ok: true }>();
    const onSaveApiKey = vi.fn(() => receipt.promise);
    await using screen = await render(settings(authActions({ onSaveApiKey })), { router: false });
    const anthropic = screen.getByTestId("provider-row-anthropic");
    await anthropic.getByRole("button", { name: /Anthropic/ }).click();
    await anthropic.getByTestId("provider-method-anthropic-api-key").click();
    const apiKey = anthropic.getByLabelText("Anthropic API key", { exact: true });
    await apiKey.fill("fixture-api-key");
    await anthropic.getByRole("button", { name: "Save", exact: true }).click();

    try {
      expect(onSaveApiKey).toHaveBeenCalledExactlyOnceWith("anthropic", "api-key:anthropic", {
        apiKey: "fixture-api-key",
      });
      await expect.element(apiKey).toHaveValue("");
    } finally {
      receipt.resolve({ ok: true });
    }
    await expect.element(anthropic.getByRole("status")).toHaveTextContent("Saved");
  });

  it("starts, reopens, cancels, and completes an OpenAI browser sign-in", async () => {
    const receipt = Promise.withResolvers<void>();
    const onStartOAuth = vi.fn();
    const onOpenExternalUrl = vi.fn();
    const onCancelFlow = vi.fn();
    const onCompleteOAuthCallback = vi.fn(() => receipt.promise);
    const auth = authActions({
      onStartOAuth,
      onOpenExternalUrl,
      onCancelFlow,
      onCompleteOAuthCallback,
    });
    await using screen = await render(settings(auth), { router: false });

    const openai = screen.getByTestId("provider-row-openai");
    await openai.getByRole("button", { name: /OpenAI \/ Codex/ }).click();
    await openai.getByTestId("provider-start-oauth-openai").click();
    expect(onStartOAuth).toHaveBeenCalledExactlyOnceWith("openai", "oauth:openai-codex");
    await screen.rerender(settings({ ...auth, activeFlow: browserFlow }));

    const waiting = openai.getByTestId("provider-oauth-waiting-openai");
    await expect.element(waiting).toBeVisible();
    expect(waiting.element().querySelector("svg.animate-spin")).not.toBeNull();
    await waiting.getByRole("button", { name: "Open authorization page" }).click();
    expect(onOpenExternalUrl).toHaveBeenCalledExactlyOnceWith(authorizationUrl);
    await waiting.getByRole("button", { name: "Cancel" }).click();
    expect(onCancelFlow).toHaveBeenCalledExactlyOnceWith("openai", "browser-flow");
    await screen.rerender(settings(auth));

    await openai.getByTestId("provider-start-oauth-openai").click();
    await screen.rerender(
      settings({ ...auth, activeFlow: { ...browserFlow, flowId: "retry-flow" } }),
    );
    await waiting.getByRole("button", { name: "Paste callback URL or code" }).click();
    const callback = waiting.getByLabelText("OAuth callback URL or code");
    await callback.fill(callbackUrl);
    const callbackInput = callback.element() as HTMLInputElement;
    await waiting.getByRole("button", { name: "Submit", exact: true }).click();

    try {
      expect(onCompleteOAuthCallback).toHaveBeenCalledExactlyOnceWith(
        "openai",
        "retry-flow",
        callbackUrl,
      );
      expect(!callbackInput.isConnected || callbackInput.value === "").toBe(true);
    } finally {
      receipt.resolve();
    }
  });

  it("shows, copies, and cancels an OpenAI device code", async () => {
    const onStartOAuth = vi.fn();
    const onCancelFlow = vi.fn();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    try {
      const auth = authActions({ onStartOAuth, onCancelFlow });
      await using screen = await render(settings(auth), { router: false });
      const openai = screen.getByTestId("provider-row-openai");
      await openai.getByRole("button", { name: /OpenAI \/ Codex/ }).click();
      await openai.getByTestId("provider-method-openai-oauth-device").click();
      await openai.getByRole("button", { name: "Get device code" }).click();
      expect(onStartOAuth).toHaveBeenCalledExactlyOnceWith("openai", "oauth:openai-codex:device");

      await screen.rerender(
        settings({
          ...auth,
          activeFlow: {
            ...browserFlow,
            methodId: "oauth:openai-codex:device",
            flowId: "device-flow",
            interaction: {
              type: "deviceCode",
              id: "device-interaction",
              url: authorizationUrl,
              userCode: "CODE-42",
            },
          },
        }),
      );
      const device = openai.getByTestId("provider-device-card-openai");
      const code = device.getByText("CODE-42");
      await expect.element(code).toBeVisible();
      expect(getComputedStyle(code.element()).fontFamily).toMatch(/monospace/i);
      await device.getByRole("button", { name: "Copy", exact: true }).click();
      expect(writeText).toHaveBeenCalledExactlyOnceWith("CODE-42");
      await expect.element(device.getByRole("button", { name: "Copied" })).toBeVisible();
      await device.getByRole("button", { name: "Cancel" }).click();
      expect(onCancelFlow).toHaveBeenCalledExactlyOnceWith("openai", "device-flow");
    } finally {
      writeText.mockRestore();
    }
  });

  it("submits the Ollama endpoint fields and clears the optional key before the receipt", async () => {
    const receipt = Promise.withResolvers<{ ok: true }>();
    const onSaveCustomEndpoint = vi.fn(() => receipt.promise);
    await using screen = await render(settings(authActions({ onSaveCustomEndpoint })), {
      router: false,
    });
    const endpoint = screen.getByTestId("provider-row-custom-endpoint");
    await endpoint.getByRole("button", { name: /Custom OpenAI-compatible endpoint/i }).click();
    await endpoint.getByTestId("endpoint-preset-vllm").click();
    await endpoint.getByTestId("endpoint-preset-ollama").click();
    const apiKey = endpoint.getByPlaceholder("Optional for local endpoints");
    await apiKey.fill("fixture-endpoint-key");
    await endpoint.getByTestId("save-custom-endpoint-button").click();

    try {
      expect(onSaveCustomEndpoint).toHaveBeenCalledExactlyOnceWith(
        "custom-endpoint",
        "custom-endpoint",
        {
          providerId: "ollama",
          baseUrl: "http://127.0.0.1:11434/v1",
          apiKey: "fixture-endpoint-key",
          modelId: "qwen2.5-coder:14b",
          modelName: "Qwen2.5 Coder 14B",
          contextWindow: "32768",
          maxTokens: "8192",
          reasoning: "false",
        },
      );
      await expect.element(apiKey).toHaveValue("");
    } finally {
      receipt.resolve({ ok: true });
    }
  });

  it("does not save the preset label for a different model ID", async () => {
    const onSaveCustomEndpoint = vi.fn(
      async (_id: string, _methodId: string, _values: Readonly<Record<string, string>>) =>
        ({ ok: true as const }),
    );
    await using screen = await render(settings(authActions({ onSaveCustomEndpoint })), {
      router: false,
    });
    const endpoint = screen.getByTestId("provider-row-custom-endpoint");
    await endpoint.getByRole("button", { name: /Custom OpenAI-compatible endpoint/i }).click();
    await endpoint.getByRole("textbox", { name: "Model ID", exact: true }).fill("another-model");
    await endpoint.getByTestId("save-custom-endpoint-button").click();
    expect(onSaveCustomEndpoint).toHaveBeenCalledOnce();
    const payload = onSaveCustomEndpoint.mock.calls[0]![2];
    expect(payload.modelId).toBe("another-model");
    expect(payload).not.toHaveProperty("modelName");
  });

  it("clears an unsaved key when the tray collapses and opens again", async () => {
    const onSaveApiKey = vi.fn();
    await using screen = await render(settings(authActions({ onSaveApiKey })), { router: false });
    const anthropic = screen.getByTestId("provider-row-anthropic");
    const trigger = anthropic.getByRole("button", { name: /Anthropic.*(?:Connect|Close)/ });
    await trigger.click();
    await anthropic.getByTestId("provider-method-anthropic-api-key").click();
    const apiKey = anthropic.getByLabelText("Anthropic API key", { exact: true });
    await apiKey.fill("unsaved-fixture-key");
    const apiKeyInput = apiKey.element() as HTMLInputElement;
    await trigger.click();
    expect(!apiKeyInput.isConnected || apiKeyInput.value === "").toBe(true);
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");

    await trigger.click();
    await anthropic.getByTestId("provider-method-anthropic-api-key").click();
    await expect.element(apiKey).toHaveValue("");
    expect(onSaveApiKey).not.toHaveBeenCalled();
  });
});

it("uses the provider directory in place until Onboarding receives a ready model", async () => {
  const onSaveApiKey = vi.fn(async () => ({ ok: true }));
  const auth = authActions({ onSaveApiKey });
  const onRefreshProviders = vi.fn();
  const readyModel: OnboardingModelOption = {
    id: "pi:anthropic/claude-sonnet",
    label: "Claude Sonnet",
    selection: {
      instanceId: ProviderInstanceId.make("pi"),
      model: "anthropic/claude-sonnet",
      effort: null,
    },
  };
  const onboarding = (models: ReadonlyArray<OnboardingModelOption>) =>
    localized(
      <OnboardingFlow
        showWordmark={false}
        models={models}
        providerDirectory={directory}
        providerAuth={auth}
        onRefreshProviders={onRefreshProviders}
      />,
    );
  await using screen = await render(onboarding([]), { router: false });
  const anthropic = screen.getByTestId("provider-row-anthropic");
  await expect.element(anthropic).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Create Bot without model (configure later)" }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Recheck providers" }).click();
  expect(onRefreshProviders).toHaveBeenCalledOnce();
  await anthropic.getByRole("button", { name: /Anthropic/ }).click();
  await anthropic.getByTestId("provider-method-anthropic-api-key").click();
  await anthropic
    .getByLabelText("Anthropic API key", { exact: true })
    .fill("onboarding-fixture-key");
  await anthropic.getByRole("button", { name: "Save", exact: true }).click();
  expect(onSaveApiKey).toHaveBeenCalledExactlyOnceWith("anthropic", "api-key:anthropic", {
    apiKey: "onboarding-fixture-key",
  });

  await screen.rerender(onboarding([readyModel]));
  await expect
    .element(screen.getByRole("combobox", { name: "Default model" }))
    .toHaveTextContent("Claude Sonnet");
  await expect.element(screen.getByRole("button", { name: "Continue", exact: true })).toBeVisible();
  await expect.element(anthropic).not.toBeInTheDocument();
  const manage = screen.getByRole("button", { name: "Manage or add another provider" });
  await manage.click();
  await expect.element(anthropic).toBeVisible();
  await manage.click();
  await expect.element(anthropic).not.toBeInTheDocument();
});
