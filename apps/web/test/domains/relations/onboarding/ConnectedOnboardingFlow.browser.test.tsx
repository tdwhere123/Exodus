import { RegistryContext } from "@effect/atom-react";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { PI_DRIVER_KIND, type ProviderAuthState } from "@exodus/contracts/execution";
import { DEFAULT_CLIENT_SETTINGS, type ServerProvider } from "@exodus/contracts/host";
import { EnvironmentId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { GTProvider } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";

import { NEIGHBOR_AVATARS } from "~/assets/avatars/avatarCatalog";
import { act, render } from "../../../render";
import { ConnectedOnboardingFlow } from "~/domains/relations/onboarding/ConnectedOnboardingFlow";
import {
  readBrowserClientSettings,
  writeBrowserClientSettings,
} from "~/host/clientPersistenceStorage";
import { I18nProvider } from "~/i18n/I18nProvider";
import { startI18n, whenLocaleReady } from "~/i18n/runtime";
import { serverEnvironment } from "~/environments/server";
import { ensureClientSettingsHydrated } from "~/environments/settings/clientSettings";
import "~/ui/tokens.css";
import { userEvent } from "vite-plus/test/browser";

const mocked = vi.hoisted(() => ({
  projectionStatus: "ready" as "ready" | "loading" | "error",
  startAuth: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("~/environments/exodus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/exodus")>()),
  useExodusDomainProjection: () => ({
    status: mocked.projectionStatus,
    state: emptyDomainProjectionState,
    error: null,
  }),
}));

vi.mock("~/environments/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: () => null,
}));

vi.mock("~/environments/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/server")>();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configProjection: () =>
        configProjectionAtom as unknown as ReturnType<
          typeof actual.serverEnvironment.configProjection
        >,
      providersValueAtom: () => providersAtom,
      providerAuthState: () => authAtom,
    },
  };
});

vi.mock("~/rpc/atomHooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: (command: unknown) => {
    if (command === serverEnvironment.refreshProviders) return mocked.refresh;
    if (command === serverEnvironment.startProviderAuth) return mocked.startAuth;
    return vi.fn(() => Promise.resolve(AsyncResult.initial()));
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
const providersAtom = Atom.make<ReadonlyArray<ServerProvider> | null>([pi]);
const configProjectionAtom = Atom.make<AsyncResult.AsyncResult<unknown, unknown>>(
  AsyncResult.initial(),
);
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
        <ConnectedOnboardingFlow environmentId={environmentId} defaultStep="model" />
      </GTProvider>
    </RegistryContext.Provider>
  );
}

function onboardingRegistry() {
  mocked.projectionStatus = "ready";
  mocked.startAuth.mockReset();
  mocked.refresh.mockReset();
  const registry = AtomRegistry.make();
  registry.set(providersAtom, [pi]);
  registry.set(configProjectionAtom, AsyncResult.initial());
  registry.set(authAtom, AsyncResult.initial());
  return registry;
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

    await screen.getByRole("button", { name: /More providers/ }).click();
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
    await screen.getByRole("button", { name: /More providers/ }).click();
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

  it("shows checking during a delayed initial provider probe without flashing empty, then becomes ready", async () => {
    const registry = onboardingRegistry();
    registry.set(providersAtom, null);
    registry.set(configProjectionAtom, AsyncResult.initial());
    await using screen = await render(onboarding(registry), { router: false });

    await expect.element(screen.getByText("Checking model availability…")).toBeVisible();
    await expect
      .element(screen.getByText("Connect a provider to choose a model for your Bot."))
      .not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Recheck providers" })).toBeDisabled();
    await expect.element(screen.getByRole("button", { name: skipModelLabel })).toBeEnabled();

    // Server sends initial boot placeholder while Pi CLI check is still running.
    await act(() => {
      registry.set(providersAtom, [
        {
          ...pi,
          version: null,
          status: "warning",
          auth: { status: "unknown" },
          models: [],
          message: "Checking Pi CLI availability...",
        },
      ]);
    });
    await expect.element(screen.getByText("Checking model availability…")).toBeVisible();
    await expect
      .element(screen.getByText("Connect a provider to choose a model for your Bot."))
      .not.toBeInTheDocument();

    // Delayed first check finishes with a ready model.
    await act(() => {
      registry.set(providersAtom, [
        {
          ...pi,
          status: "ready",
          auth: { status: "authenticated" },
          models: [
            {
              slug: "local/fixture-model",
              name: "Fixture Model",
              isCustom: false,
              isDefault: true,
              capabilities: null,
            },
          ],
        },
      ]);
    });
    await expect.element(screen.getByText("Checking model availability…")).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("combobox", { name: "Default model" }))
      .toHaveTextContent("Fixture Model · Pi");
    await expect
      .element(screen.getByRole("button", { name: "Continue", exact: true }))
      .toBeVisible();
  });

  it("shows failure distinct from empty when initial model inspection fails, while keeping recheck and skip", async () => {
    const registry = onboardingRegistry();
    registry.set(providersAtom, null);
    registry.set(
      configProjectionAtom,
      AsyncResult.failure(Cause.fail(new Error("Initial model catalog check failed."))),
    );
    mocked.refresh.mockResolvedValueOnce(AsyncResult.success({ providers: [] }));
    await using screen = await render(onboarding(registry), { router: false });

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Initial model catalog check failed.");
    await expect
      .element(screen.getByText("Connect a provider to choose a model for your Bot."))
      .not.toBeInTheDocument();
    const recheck = screen.getByRole("button", { name: "Recheck providers" });
    await expect.element(recheck).toBeEnabled();
    await recheck.click();
    expect(mocked.refresh).toHaveBeenCalledOnce();

    // Skipping without a model remains available after initial check failure.
    await screen.getByRole("button", { name: skipModelLabel }).click();
    await expect
      .element(screen.getByRole("heading", { name: "Create your first Bot" }))
      .toBeVisible();
  });
});

function onboardingTheme(theme: string) {
  document.body.setAttribute("data-exodus-shell", "");
  document.body.setAttribute("data-exodus-theme", theme);
  return {
    [Symbol.dispose]() {
      document.body.removeAttribute("data-exodus-shell");
      document.body.removeAttribute("data-exodus-theme");
    },
  };
}

it.each(["ember", "dark"])(
  "keeps the %s onboarding model list opaque over its underlying actions",
  async (theme) => {
    using _resetTheme = onboardingTheme(theme);
    const registry = onboardingRegistry();
    registry.set(providersAtom, [
      {
        ...pi,
        status: "ready",
        auth: { status: "authenticated" },
        models: ["Flash", "Pro"].map((name) => ({
          slug: `deepseek/${name.toLowerCase()}`,
          name,
          subProvider: "deepseek",
          isCustom: false,
          capabilities: null,
        })),
      },
    ]);
    await using screen = await render(onboarding(registry), { router: false });
    const trigger = screen.getByRole("combobox", { name: "Default model" });
    await trigger.click();
    const popup = screen.getByRole("listbox");
    await expect.element(popup.getByRole("option", { name: "Pro · Pi" })).toBeVisible();
    const surface = popup.element().closest('[data-slot="select-popup"]');
    if (!surface) throw new Error("Expected a portaled select surface");
    const style = getComputedStyle(surface);
    const context = document.createElement("canvas").getContext("2d")!;
    context.fillStyle = style.backgroundColor;
    context.fillRect(0, 0, 1, 1);
    expect(context.getImageData(0, 0, 1, 1).data[3]).toBe(255);
    expect(style.backdropFilter).toBe("none");
    await popup.getByRole("option", { name: "Pro · Pi" }).click();
    await expect.element(trigger).toHaveTextContent("Pro · Pi");
    await expect.element(popup).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Continue", exact: true }))
      .toBeEnabled();
  },
);

it.each(["ember", "dark"])(
  "uses the %s production field material for wardrobe choices",
  async (theme) => {
    using _resetTheme = onboardingTheme(theme);
    await using screen = await render(onboarding(onboardingRegistry()), { router: false });
    await screen.getByRole("button", { name: skipModelLabel }).click();
    await screen.getByRole("button", { name: "Mira portrait" }).click();
    const region = screen.getByRole("region", { name: "Appearance" }).element();
    const cards = Array.from(
      region.querySelectorAll<HTMLButtonElement>(
        '[data-kind="geometry"] [data-slot="wardrobe-option"]',
      ),
    );
    expect(cards.length).toBeGreaterThan(1);
    const reference = document.createElement("span");
    reference.style.backgroundColor = "var(--ex-field-bg)";
    reference.style.borderRadius = "var(--ex-radius-row)";
    region.append(reference);
    try {
      const expected = getComputedStyle(reference);
      for (const card of cards) {
        reference.style.backgroundColor =
          card.getAttribute("aria-pressed") === "true"
            ? "var(--ex-selected-fill)"
            : "var(--ex-field-bg)";
        expect(getComputedStyle(card).backgroundColor).toBe(expected.backgroundColor);
        expect(getComputedStyle(card).borderRadius).toBe(expected.borderRadius);
      }
      expect(
        getComputedStyle(cards.find((card) => card.getAttribute("aria-pressed") === "true")!)
          .boxShadow,
      ).not.toBe("none");
      expect(
        getComputedStyle(region.querySelector('[data-slot="look-preview"]')!).backgroundImage,
      ).toBe("none");
    } finally {
      reference.remove();
    }
  },
);

it("uses named portrait cards and keeps the selected highlight and keyboard focus visible", async () => {
  using _resetTheme = onboardingTheme("ember");
  const registry = onboardingRegistry();
  await using screen = await render(onboarding(registry), { router: false });
  await screen.getByRole("button", { name: skipModelLabel }).click();

  const choices = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-relation="portrait-options"] button'),
  );
  const second = choices[1];
  const label = second?.getAttribute("aria-label");
  expect(label).toBeTruthy();
  if (!second || !label) throw new Error("Expected a second portrait choice");
  await screen.getByRole("button", { name: label, exact: true }).click();

  expect(second.getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelectorAll('[data-relation="portrait-selected"]')).toHaveLength(1);
  expect(second.querySelector('[data-relation="portrait-selected"]')).not.toBeNull();
  expect(getComputedStyle(second).boxShadow).not.toBe("none");
  expect(choices).toHaveLength(10);
  expect(choices.map((choice) => choice.querySelector("img")?.getAttribute("src"))).toEqual(
    NEIGHBOR_AVATARS.map(({ headshot }) => headshot.src),
  );
  for (const choice of choices) {
    const portrait = choice.querySelector('[data-slot="portrait-stage"]')!;
    expect(getComputedStyle(portrait).boxShadow).toBe("none");
    if (choice === second) {
      expect(getComputedStyle(choice).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    } else {
      expect(getComputedStyle(choice).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    }
    expect(choice.querySelector('[data-slot="wardrobe-character-name"]')?.textContent).toBeTruthy();
    expect(portrait.getBoundingClientRect().width).toBe(44);
    expect(getComputedStyle(portrait).borderRadius).toBe("0px");
  }

  await userEvent.keyboard("{Tab}");
  const next = choices[2]!;
  expect(document.activeElement).toBe(next);
  expect(getComputedStyle(next).outlineStyle).toBe("solid");
  await userEvent.keyboard("{Enter}");
  expect(next.getAttribute("aria-pressed")).toBe("true");
  expect(second.getAttribute("aria-pressed")).toBe("false");
});

it("keeps the active outfit in the grid, round preview and both onboarding steps", async () => {
  using _resetTheme = onboardingTheme("grove");
  await using screen = await render(onboarding(onboardingRegistry()), { router: false });
  const flow = document.querySelector('[data-slot="onboarding-flow"]')!;
  const checkBackground = () => {
    for (const element of [flow, flow.querySelector('[data-slot="onboarding-center"]')!]) {
      const style = getComputedStyle(element);
      expect(style.backgroundColor).toBe("rgba(0, 0, 0, 0)");
      expect(style.backgroundImage).toBe("none");
      expect(style.boxShadow).toBe("none");
    }
  };
  checkBackground();
  const mira = NEIGHBOR_AVATARS.find(({ id }) => id === "mira")!;
  expect(flow.querySelector('[data-slot="onboarding-stage"] img')?.getAttribute("src")).toBe(
    mira.halfBody.src,
  );
  const next = () => screen.getByRole("button", { name: skipModelLabel }).click();
  await next();
  checkBackground();
  await expect
    .element(screen.getByRole("button", { name: "Mira portrait" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(
    flow
      .querySelector('[data-slot="look-preview"] [data-variant="headshot"] img')
      ?.getAttribute("src"),
  ).toBe(mira.headshot.src);
  await screen.getByRole("button", { name: "Theo portrait" }).click();
  await screen
    .getByRole("group", { name: "Clothing", exact: true })
    .getByRole("button", { name: "Linen shirt", exact: true })
    .click();
  const tile = (parent: string) =>
    flow.querySelector<HTMLElement>(parent + ' [data-slot="painted-portrait-tile"]')?.style
      .backgroundPosition;
  const head = tile('[data-slot="look-preview"] [data-variant="headshot"]');
  const body = tile('[data-slot="look-preview"] [data-variant="half-body"]');
  expect(head).toBe("25% 0%");
  expect(body).toBe(head);
  expect(tile('[data-relation="portrait-options"] [aria-pressed="true"]')).toBe(head);
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  expect(tile('[data-slot="onboarding-stage"]')).toBe(body);
  await next();
  expect(tile('[data-slot="look-preview"] [data-variant="half-body"]')).toBe(body);
});

it("keeps first Bot keyboard selection and pigment inside the actual creation form", async () => {
  const registry = onboardingRegistry();
  await using screen = await render(onboarding(registry), { router: false });
  await screen.getByRole("button", { name: skipModelLabel }).click();
  await expect
    .element(screen.getByRole("heading", { name: "Create your first Bot" }))
    .toBeVisible();
  const first = screen.getByRole("button", {
    name: `${NEIGHBOR_AVATARS[0]!.displayName} portrait`,
  });
  await first.click();
  const form = first.element().closest<HTMLElement>('[data-slot="onboarding-form"]')!;
  const pigment = form.style.getPropertyValue("--ex-neighbor-tone");
  expect(pigment).toBeTruthy();
  expect(getComputedStyle(form).backgroundImage).toContain("radial-gradient");
  (first.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{ArrowRight}");
  const next = screen.getByRole("button", { name: `${NEIGHBOR_AVATARS[1]!.displayName} portrait` });
  await expect.element(next).toHaveAttribute("aria-pressed", "true");
  expect(document.activeElement).toBe(next.element());
  const preview = screen.getByRole("region", { name: "Appearance" }).element() as HTMLElement;
  expect(form.style.getPropertyValue("--ex-neighbor-tone")).not.toBe(pigment);
  expect(form.style.getPropertyValue("--ex-neighbor-tone")).toBe(
    preview.style.getPropertyValue("--ex-neighbor-tone"),
  );
  expect(document.documentElement.style.getPropertyValue("--ex-neighbor-tone")).toBe("");
  const html = document.documentElement;
  const oldPalette = html.getAttribute("data-desk-palette");
  const oldReduced = html.getAttribute("data-ex-reduced-motion");
  try {
    html.setAttribute("data-desk-palette", "custom-portrait-test");
    expect(getComputedStyle(form).backgroundImage).toBe("none");
    expect(
      getComputedStyle(preview.querySelector('[data-slot="look-portraits"]')!).backgroundImage,
    ).toBe("none");
    expect(getComputedStyle(next.element()).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    html.setAttribute("data-ex-reduced-motion", "true");
    expect(getComputedStyle(form).transitionProperty).toBe("none");
    expect(getComputedStyle(preview).transitionProperty).toBe("none");
  } finally {
    if (oldPalette === null) html.removeAttribute("data-desk-palette");
    else html.setAttribute("data-desk-palette", oldPalette);
    if (oldReduced === null) html.removeAttribute("data-ex-reduced-motion");
    else html.setAttribute("data-ex-reduced-motion", oldReduced);
  }
});
