import { RegistryContext } from "@effect/atom-react";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { PI_DRIVER_KIND, type ProviderAuthState } from "@exodus/contracts/execution";
import { DEFAULT_CLIENT_SETTINGS, type ServerProvider } from "@exodus/contracts/host";
import { EnvironmentId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { GTProvider } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../render";
import { ConnectedOnboardingFlow } from "~/domains/relations/onboarding/ConnectedOnboardingFlow";
import {
  readBrowserClientSettings,
  writeBrowserClientSettings,
} from "~/host/clientPersistenceStorage";
import { I18nProvider } from "~/i18n/I18nProvider";
import { startI18n, whenLocaleReady } from "~/i18n/runtime";
import { serverEnvironment } from "~/state/server";
import { ensureClientSettingsHydrated } from "~/state/settings/clientSettings";
import "~/ui/tokens.css";

const mocked = vi.hoisted(() => ({
  projectionStatus: "ready" as "ready" | "loading" | "error",
  startAuth: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("~/state/exodus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/exodus")>()),
  useExodusDomainProjection: () => ({
    status: mocked.projectionStatus,
    state: emptyDomainProjectionState,
    error: null,
  }),
}));

vi.mock("~/state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => null,
}));

vi.mock("~/state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/server")>();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: () => providersAtom,
      providerAuthState: () => authAtom,
    },
  };
});

vi.mock("~/state/use-atom-command", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/use-atom-command")>()),
  useAtomCommand: (command: unknown) => {
    if (command === serverEnvironment.refreshProviders) return mocked.refresh;
    if (command === serverEnvironment.startProviderAuth) return mocked.startAuth;
    return vi.fn();
  },
}));

const environmentId = EnvironmentId.make("onboarding-host");
const instanceId = ProviderInstanceId.make("work-pi");
const pi: ServerProvider = {
  instanceId,
  driver: PI_DRIVER_KIND,
  enabled: true,
  installed: true,
  version: "1.8.0",
  status: "warning",
  auth: { status: "unauthenticated" },
  checkedAt: "2026-12-04T00:00:00Z",
  models: [],
  slashCommands: [],
  skills: [],
  setup: { canAuthenticate: true, canInstall: false },
};
const providersAtom = Atom.make<ReadonlyArray<ServerProvider>>([pi]);
const authAtom = Atom.make<AsyncResult.AsyncResult<ProviderAuthState, never>>(
  AsyncResult.initial(),
);
const waiting: ProviderAuthState = {
  instanceId,
  phase: "waiting",
  flowId: "device-flow",
  authorizationUrl: "https://example.test/device",
  expiresAt: null,
  message: null,
  interaction: {
    type: "deviceCode",
    id: "device-prompt",
    url: "https://example.test/device",
    userCode: "TEST-CODE",
  },
};
const signedIn: ProviderAuthState = {
  instanceId,
  phase: "succeeded",
  flowId: null,
  authorizationUrl: null,
  expiresAt: null,
  message: null,
  methods: [{ id: "oauth:xai", name: "xAI", description: null, type: "agent", canRemove: true }],
};
const skipModelLabel = "Create Bot without model (configure later)";

function onboarding(registry: AtomRegistry.AtomRegistry) {
  return (
    <RegistryContext.Provider value={registry}>
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedOnboardingFlow environmentId={environmentId} />
      </GTProvider>
    </RegistryContext.Provider>
  );
}

function onboardingRegistry() {
  mocked.projectionStatus = "ready";
  mocked.startAuth.mockReset();
  mocked.refresh.mockReset();
  return AtomRegistry.make();
}

describe("connected onboarding", () => {
  it("refreshes after the first OAuth success push arrives during the start command", async () => {
    const registry = onboardingRegistry();
    const receipt = Promise.withResolvers<AsyncResult.Success<ProviderAuthState, never>>();
    const discovery = Promise.withResolvers<AsyncResult.Success<{ providers: [] }, never>>();
    mocked.startAuth.mockReturnValue(receipt.promise);
    mocked.refresh.mockReturnValue(discovery.promise);
    using openExternal = vi.spyOn(window, "open").mockReturnValue(null);
    await using screen = await render(onboarding(registry), { router: false });

    const xai = screen.getByTestId("provider-row-xai");
    const skip = screen.getByRole("button", { name: skipModelLabel });
    await expect.element(screen.getByRole("tab", { name: "中文" })).toBeVisible();
    await expect.element(skip).toHaveAttribute("data-variant", "default");
    expect(
      skip.element().compareDocumentPosition(xai.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await xai.getByRole("button", { name: /xAI/ }).click();
    await xai.getByTestId("provider-method-xai-oauth-device").click();
    await xai.getByRole("button", { name: "Get device code" }).click();
    expect(mocked.startAuth).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { instanceId, methodId: "oauth:xai" },
    });

    await act(() => registry.set(authAtom, AsyncResult.success(signedIn)));
    await act(() => registry.set(authAtom, AsyncResult.success({ ...signedIn, phase: "idle" })));
    expect(mocked.refresh).not.toHaveBeenCalled();
    await act(() => receipt.resolve(AsyncResult.success(waiting)));
    expect(openExternal).toHaveBeenCalledWith(
      waiting.authorizationUrl,
      "_blank",
      "noopener,noreferrer",
    );
    expect(mocked.refresh).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { instanceId, refreshModels: true },
    });
    await expect.element(screen.getByText("Discovering models…")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Recheck providers" })).toBeDisabled();

    await act(() => {
      registry.set(providersAtom, [
        {
          ...pi,
          status: "ready",
          auth: { status: "authenticated" },
          models: [
            {
              slug: "xai/grok",
              name: "Grok",
              subProvider: "xai",
              isCustom: false,
              capabilities: null,
            },
          ],
        },
      ]);
    });
    await expect
      .element(screen.getByRole("combobox", { name: "Default model" }))
      .toHaveTextContent("Grok · Pi");
    await act(() => discovery.resolve(AsyncResult.success({ providers: [] })));
    await expect.element(screen.getByText("Discovering models…")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Continue", exact: true }).click();
    await expect
      .element(screen.getByRole("heading", { name: "Create your first Bot" }))
      .toBeVisible();
  });

  it("refreshes a direct success and its subscription push only once, then offers a retry or skip", async () => {
    const registry = onboardingRegistry();
    const receipt = Promise.withResolvers<AsyncResult.Success<ProviderAuthState, never>>();
    mocked.startAuth.mockReturnValue(receipt.promise);
    mocked.refresh
      .mockResolvedValueOnce(AsyncResult.success({ providers: [] }))
      .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("fixture probe failure"))));
    await using screen = await render(onboarding(registry), { router: false });
    const xai = screen.getByTestId("provider-row-xai");
    await xai.getByRole("button", { name: /xAI/ }).click();
    await xai.getByTestId("provider-method-xai-oauth-device").click();
    await xai.getByRole("button", { name: "Get device code" }).click();
    await act(() => registry.set(authAtom, AsyncResult.success(waiting)));
    await act(() => registry.set(authAtom, AsyncResult.success(signedIn)));
    await act(() => receipt.resolve(AsyncResult.success(signedIn)));
    expect(mocked.refresh).toHaveBeenCalledOnce();
    await expect
      .element(screen.getByText("You’re signed in, but no models were discovered."))
      .toBeVisible();

    const recheck = screen.getByRole("button", { name: "Recheck providers" });
    await recheck.click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Could not recheck providers. Try refreshing again.");
    await expect.element(recheck).toBeEnabled();
    await screen.getByRole("button", { name: skipModelLabel }).click();
    await expect
      .element(screen.getByRole("heading", { name: "Create your first Bot" }))
      .toBeVisible();
  });

  it("switches and persists the UI language from the onboarding header during startup", async () => {
    const registry = onboardingRegistry();
    writeBrowserClientSettings({ ...DEFAULT_CLIENT_SETTINGS, language: "en" });
    await ensureClientSettingsHydrated();
    startI18n();
    await whenLocaleReady();
    mocked.projectionStatus = "loading";
    const ui = (
      <RegistryContext.Provider value={registry}>
        <I18nProvider>
          <ConnectedOnboardingFlow environmentId={environmentId} />
        </I18nProvider>
      </RegistryContext.Provider>
    );
    await using screen = await render(ui, { router: false });
    await screen.getByRole("tab", { name: "中文" }).click();
    await expect.element(screen.getByText("正在准备你的书房…")).toBeVisible();
    expect(readBrowserClientSettings()?.language).toBe("zh");

    mocked.projectionStatus = "error";
    await screen.rerender(
      <RegistryContext.Provider value={registry}>
        <I18nProvider>
          <ConnectedOnboardingFlow environmentId={environmentId} />
        </I18nProvider>
      </RegistryContext.Provider>,
    );
    await screen.getByRole("tab", { name: "English" }).click();
    await expect
      .element(screen.getByRole("alert").getByText("Unable to connect to the local environment."))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Retry" })).toBeVisible();
    expect(readBrowserClientSettings()?.language).toBe("en");
  });
});
