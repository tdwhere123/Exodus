import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../render";
import { OnboardingFlow } from "~/domains/relations/onboarding/OnboardingFlow";
import type { OnboardingModelOption } from "~/domains/relations/onboarding/onboardingTypes";
import "~/ui/tokens.css";
import { ProviderInlineSetupTray } from "~/domains/settings/providers/ProviderInlineSetupTray";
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

function deviceTray(code: string, open = true, flowId = "fixture-flow") {
  const provider = directory.find((entry) => entry.id === "openai")!;
  const auth = authActions({
    activeFlow: {
      ...browserFlow,
      methodId: "oauth:openai-codex:device",
      flowId,
      interaction: {
        type: "deviceCode",
        id: "fixture-challenge",
        url: authorizationUrl,
        userCode: code,
      },
    },
  });
  return localized(<ProviderInlineSetupTray provider={provider} auth={auth} open={open} />);
}

describe("provider authentication in Settings", () => {
  it.each(["directory", "compact"] as const)(
    "keeps provider matches collapsible and restores the previous %s layout",
    async (mode) => {
      const provider = {
        ...directory.find((item) => item.id === "anthropic")!,
        status: "connected",
        connected: true,
        modelCount: 1,
        models: [{ id: "sonnet", name: "Sonnet", visible: true }],
      } as const;
      const { id, name, status, modelCount, models } = provider;
      await using screen = await render(
        localized(
          <ProvidersModelsSection
            models={{ ...emptyModels, providers: [{ id, name, status, modelCount, models }] }}
            providerDirectory={mode === "directory" ? [provider] : undefined}
            initialExpandedProviderId={provider.id}
          />,
        ),
        { router: false },
      );
      const row = screen.getByRole("button", { name: /Anthropic/ });
      await expect.element(row).toHaveAttribute("aria-expanded", "true");
      await screen.getByRole("button", { name: "Filter models" }).click();
      const search = screen.getByRole("searchbox", { name: "Filter models" });
      await search.fill("son");
      await row.click();
      await expect.element(row).toHaveAttribute("aria-expanded", "false");
      await search.fill("sonnet Anthropic");
      await expect.element(row).toHaveAttribute("aria-expanded", "true");
      await row.click();
      await expect.element(row).toHaveAttribute("aria-expanded", "false");
      await search.fill("");
      await expect.element(row).toHaveAttribute("aria-expanded", "true");
    },
  );

  it("keeps connected providers in view and finds new ones without opening the directory", async () => {
    const items = directory.map((item) =>
      item.id === "anthropic" ? { ...item, connected: true, status: "connected" as const } : item,
    );
    await using screen = await render(settings(authActions(), items), { router: false });
    const add = screen.getByRole("button", { name: "Add provider" });
    const openai = screen.getByTestId("provider-row-openai");
    await expect.element(screen.getByTestId("provider-row-anthropic")).toBeVisible();
    await expect.element(add).toHaveAttribute("aria-expanded", "false");
    await screen.getByRole("button", { name: "Filter models" }).click();
    const search = screen.getByRole("searchbox", { name: "Filter models" });
    await search.fill("openai");
    await expect.element(openai).toBeVisible();
    await search.fill("");
    await expect.element(add).toHaveAttribute("aria-expanded", "false");
    await add.click();
    await expect.element(openai).toBeVisible();
    await expect.element(screen.getByTestId("provider-row-custom-endpoint")).toBeVisible();
    expect(
      screen.container
        .querySelector('[data-slot="provider-directory-more-list"]')
        ?.lastElementChild?.getAttribute("data-testid"),
    ).toBe("provider-row-custom-endpoint");
  });

  it("keeps a pending sign-in and its cancel action visible during an unrelated model search", async () => {
    const auth = authActions({ activeFlow: browserFlow });
    await using screen = await render(settings(auth), { router: false });
    await screen.getByRole("button", { name: "Filter models" }).click();
    await screen.getByRole("searchbox", { name: "Filter models" }).fill("unrelated model");
    const row = screen.getByTestId("provider-row-openai");
    await expect.element(row.getByRole("button", { name: /OpenAI \/ Codex/ })).toBeDisabled();
    await row.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(auth.onCancelFlow).toHaveBeenCalledExactlyOnceWith("openai", "browser-flow");
  });

  it("opens ready models first and only mounts account controls on demand", async () => {
    const provider = {
      ...directory.find((item) => item.id === "anthropic")!,
      status: "connected",
      connected: true,
      modelCount: 1,
      models: [{ id: "sonnet", name: "Sonnet", visible: true }],
    } as const;
    await using screen = await render(settings(authActions(), [provider]), { router: false });
    const row = screen.getByTestId("provider-row-anthropic");
    await row.getByRole("button", { name: /Anthropic/ }).click();
    await expect.element(row.getByText("Sonnet", { exact: true })).toBeVisible();
    const tray = row.getByTestId("provider-inline-tray-anthropic");
    await expect.element(tray).not.toBeInTheDocument();
    const toggle = row.getByRole("button", { name: "Connection settings" });
    await toggle.click();
    await expect.element(tray).toBeVisible();
    await toggle.click();
    await expect.element(tray).not.toBeInTheDocument();
  });

  it("shows a stored account without ready models and keeps its management actions", async () => {
    const auth = authActions();
    const items = buildUpstreamProviderAuthItems({
      serverProvider: {
        instanceId: ProviderInstanceId.make("pi"),
        auth: { status: "authenticated" },
        status: "ready",
        models: [],
        subProviders: [
          { name: "anthropic", unavailableKind: "no_models" },
          { name: "deepseek", unavailableKind: "credentials_missing" },
        ],
      },
      authState: {
        phase: "idle",
        methods: [
          {
            id: "api-key:anthropic",
            name: "Anthropic",
            description: null,
            type: "credentials",
            canRemove: true,
          },
        ],
      },
    });
    await using screen = await render(settings(auth, items), { router: false });
    const anthropic = screen.getByTestId("provider-row-anthropic");
    await expect.element(anthropic.getByText("No ready models", { exact: true })).toBeVisible();
    await expect
      .element(
        screen.getByTestId("provider-row-deepseek").getByText("Needs sign-in", { exact: true }),
      )
      .toBeVisible();
    await anthropic.getByRole("button", { name: /Anthropic/ }).click();
    await expect
      .element(anthropic.getByRole("button", { name: "Disconnect", exact: true }))
      .toBeVisible();
  });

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

  it("confirms device code copies only on success and keeps focus for a retry", async () => {
    const result = Promise.withResolvers<void>();
    using write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockReturnValueOnce(result.promise)
      .mockResolvedValueOnce(undefined);
    await using screen = await render(deviceTray("QA-ONE"), { router: false });
    const copy = screen.getByRole("button", { name: "Copy", exact: true });
    try {
      await copy.click();
      await expect.element(copy).toHaveAttribute("aria-busy", "true");
      await copy.click();
      expect(write).toHaveBeenCalledExactlyOnceWith("QA-ONE");
    } finally {
      await act(() => result.reject(new Error("simulated denial")));
    }
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Failed to copy text to the clipboard.");
    await expect.element(copy).toHaveFocus();
    await copy.click();
    await expect.element(screen.getByRole("button", { name: "Copied", exact: true })).toHaveFocus();
    await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
  });

  it("serializes writes across code rotation and tray dismissal without stale feedback", async () => {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    using write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(undefined)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValueOnce(undefined);
    await using screen = await render(deviceTray("QA-OLD"), { router: false });
    const copy = screen.getByRole("button", { name: "Copy", exact: true });
    const copied = screen.getByRole("button", { name: "Copied", exact: true });
    try {
      await copy.click();
      await screen.rerender(deviceTray("QA-NEW"));
      await expect.element(copy).toHaveFocus();
      await copy.click();
      expect(write.mock.calls).toEqual([["QA-OLD"]]);
      await expect.element(copy).toHaveAttribute("aria-busy", "true");
      await screen.rerender(deviceTray("QA-OLD"));
      await act(() => first.resolve());
      await expect.element(copy).not.toHaveAttribute("aria-busy");
      await expect.element(copied).not.toBeInTheDocument();
      expect(write.mock.calls).toEqual([["QA-OLD"]]);

      await screen.rerender(deviceTray("QA-NEW"));
      await copy.click();
      await expect.element(copied).toHaveFocus();
      await screen.rerender(deviceTray("QA-NEW", false));
      await screen.rerender(deviceTray("QA-NEW"));
      await expect.element(copy).toHaveFocus();
      await screen.rerender(deviceTray("QA-NEW", true, "new-flow"));
      await expect.element(copy).toHaveFocus();
      await copy.click();

      // The disclosure may completely unmount before reopening.
      await screen.rerender(null);
      await screen.rerender(deviceTray("QA-REOPENED"));
      await copy.click();
      expect(write.mock.calls).toEqual([["QA-OLD"], ["QA-NEW"], ["QA-NEW"]]);
      await expect.element(copy).toHaveAttribute("aria-busy", "true");
      await act(() => second.reject(new Error("late denial")));
      await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
      await expect.element(copy).not.toHaveAttribute("aria-busy");
      await copy.click();
      await expect.element(copied).toHaveFocus();
      expect(write.mock.calls).toEqual([["QA-OLD"], ["QA-NEW"], ["QA-NEW"], ["QA-REOPENED"]]);
    } finally {
      await act(() => {
        first.resolve();
        second.resolve();
      });
    }
  });

  it("uses the write-only fallback and leaves the code visible if it fails", async () => {
    using _clipboard = vi.spyOn(navigator, "clipboard", "get").mockReturnValue(undefined!);
    using exec = vi
      .spyOn(document, "execCommand")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    await using screen = await render(deviceTray("QA-MANUAL"), { router: false });
    const copy = screen.getByRole("button", { name: "Copy", exact: true });
    await copy.click();
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Failed to copy text to the clipboard.");
    await expect.element(screen.getByText("QA-MANUAL")).toBeVisible();
    await expect.element(copy).toHaveFocus();
    await copy.click();
    await expect.element(screen.getByRole("button", { name: "Copied", exact: true })).toHaveFocus();
    expect(exec.mock.calls).toEqual([["copy"], ["copy"]]);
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
      async (_id: string, _methodId: string, _values: Readonly<Record<string, string>>) => ({
        ok: true as const,
      }),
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
        defaultStep="model"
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
