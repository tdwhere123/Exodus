import { RegistryContext } from "@effect/atom-react";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerProvider,
  type ServerSettings,
} from "@exodus/contracts/host";
import {
  BotId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ProviderDriverKind,
  type Bot,
} from "@exodus/contracts/protocol/identity";
import { applyServerSettingsPatch } from "@exodus/shared/serverSettings";
import * as Duration from "effect/Duration";
import { Atom, AtomRegistry } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useAtomCommand } from "~/rpc/atomHooks";

import { act, render, type Screen } from "../../../render";

const ada = "bot-ada";
const bob = "bot-bob";

const controls = vi.hoisted(() => ({
  patches: [] as unknown[],
  settings: new Map<string, Atom.Writable<ServerSettings | null>>(),
  bots: {} as Record<string, Bot>,
  botsAtom: null as unknown,
  projects: [] as EnvironmentProject[],
  providers: new Map<EnvironmentId, readonly ServerProvider[]>(),
  readOnlyHost: null as EnvironmentId | null,
}));

vi.mock(import("~/environments/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      settingsValueAtom: ((id: EnvironmentId) => {
        const atom = controls.settings.get(String(id));
        if (!atom) throw new Error(`missing settings atom for ${id}`);
        return atom;
      }) as never,
    },
  };
});

vi.mock(import("~/environments/access"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useEnvironmentScope: (id: EnvironmentId | null) => id !== controls.readOnlyHost,
    readEnvironmentScope: (id: EnvironmentId | null) => id !== controls.readOnlyHost,
  };
});

vi.mock(import("~/environments/environments"), async (original) => {
  const actual = await original();
  const { Atom: ReactivityAtom } = await import("effect/reactivity");
  return {
    ...actual,
    useEnvironmentProviders: () => controls.providers,
    environmentPresentations: {
      ...actual.environmentPresentations,
      providersByEnvironmentAtom: ReactivityAtom.make(() => controls.providers),
    },
  };
});

vi.mock(import("~/environments/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => controls.projects,
}));

vi.mock(import("~/environments/workspace/projects"), async (original) => {
  const actual = await original();
  const { Atom: ReactivityAtom } = await import("effect/reactivity");
  return {
    ...actual,
    environmentProjects: {
      ...actual.environmentProjects,
      projectsAtom: ReactivityAtom.make(() => controls.projects),
    },
  };
});

vi.mock(import("~/rpc/atomHooks"), { spy: true });
vi.mocked(useAtomCommand).mockImplementation(
  (command) =>
    (async (input: unknown) => {
      controls.patches.push({ label: command.label, input });
      if (command.label === "environment-data:server:update-settings") {
        return { _tag: "Success" as const, value: {} };
      }
      if (command.label === "environment-data:account:get-google-profile") {
        return {
          _tag: "Success" as const,
          value: { signedIn: false, configured: false, clientIdConfigured: false },
        };
      }
      return { _tag: "Failure" as const };
    }) as never,
);

vi.mock(import("~/environments/exodus"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { useAtomValue } = await import("@effect/atom-react");
  const botsAtom = Atom.writable(
    () => controls.bots,
    (ctx, next: Record<string, Bot>) => {
      controls.bots = next;
      ctx.setSelf(next);
    },
  );
  controls.botsAtom = botsAtom;
  return {
    ...actual,
    useExodusDomainProjection: () => ({
      status: "ready" as const,
      error: null,
      state: {
        ...emptyDomainProjectionState,
        bots: useAtomValue(botsAtom),
      },
    }),
  };
});

import { ConnectedSettingsOverlay } from "~/domains/settings/connected/ConnectedSettingsOverlay";
import { readBrowserClientSettings } from "~/host/clientPersistenceStorage";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function namedBot(id: string, name: string): Bot {
  return {
    botId: BotId.make(id),
    name,
    avatar: null,
    identityColor: "#446655",
    defaultModel: null,
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    lifecycle: "active",
    deletionBarrierAt: null,
    isMain: false,
  } as Bot;
}

function hardBudget(): ServerSettings {
  const window = (maxCostUnits: number) => ({
    day: { maxCostUnits, maxTokens: null, enforcement: "hard" as const },
    week: null,
    month: null,
  });
  return {
    ...DEFAULT_SERVER_SETTINGS,
    usagePeriodBudgets: {
      global: window(17),
      byBot: { [BotId.make(ada)]: window(9) },
    },
  };
}

function settingsWrites() {
  return controls.patches
    .filter(
      (call) => (call as { label?: string }).label === "environment-data:server:update-settings",
    )
    .map((call) => (call as { input: unknown }).input);
}

function usageBudgetPatches() {
  return controls.patches.flatMap((call) => {
    if (typeof call !== "object" || call === null) return [];
    const budgets = (call as { input?: { input?: { patch?: { usagePeriodBudgets?: unknown } } } })
      .input?.input?.patch?.usagePeriodBudgets;
    return budgets === undefined ? [] : [budgets];
  });
}

function dayCost(screen: Screen, scope: string): HTMLInputElement | null {
  const input = screen.container.querySelector(
    `[data-budget-scope="${scope}"] input[aria-label="Day cost ceiling"]`,
  );
  return input instanceof HTMLInputElement ? input : null;
}

async function fillDayCost(input: HTMLInputElement, value: string) {
  await userEvent.fill(page.elementLocator(input), value);
}

async function openSettings(
  environmentId: EnvironmentId,
  section: "usage" | "projects" | "models" | "devices" | "general",
) {
  const stack = new AsyncDisposableStack();
  const registry = stack.adopt(AtomRegistry.make(), (current) => current.dispose());
  controls.patches.length = 0;
  let screen: Screen | undefined;
  const show = async (nextEnvironmentId: EnvironmentId) => {
    const tree = (
      <RegistryContext.Provider value={registry}>
        <GTProvider locale="en" translations={{ en: {} }}>
          {/* The real workspace gives the overlay a bounded, scrollable content area. */}
          <div
            style={{
              height: "100dvh",
              width: "100%",
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
            }}
          >
            <ConnectedSettingsOverlay
              environmentId={nextEnvironmentId}
              defaultSection={section}
              onClose={() => {}}
            />
          </div>
        </GTProvider>
      </RegistryContext.Provider>
    );
    if (screen) await screen.rerender(tree);
    else screen = stack.use(await render(tree, { router: false }));
  };
  await show(environmentId);
  if (section === "usage")
    await userEvent.click(screen!.getByText("Budgets and spending limits", { exact: true }));
  return {
    registry,
    screen: screen!,
    show,
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

describe("usage budget settings readiness", () => {
  it("keeps an existing hard budget when the settings snapshot arrives late", async () => {
    const environmentId = EnvironmentId.make("budget-delayed");
    controls.bots = { [ada]: namedBot(ada, "Ada") };
    controls.settings.set(String(environmentId), Atom.make<ServerSettings | null>(null));
    await using fixture = await openSettings(environmentId, "usage");
    const { registry, screen } = fixture;

    expect(screen.container.textContent).toContain("Budget settings are not loaded");
    expect(dayCost(screen, "global")).toBeNull();
    expect(usageBudgetPatches()).toEqual([]);

    await act(() => {
      registry.set(controls.settings.get(String(environmentId))!, hardBudget());
    });

    const globalDay = dayCost(screen, "global");
    const adaDay = dayCost(screen, `bot.${ada}`);
    expect(globalDay?.value).toBe("17");
    expect(adaDay?.value).toBe("9");
    await userEvent.click(screen.getByRole("button", { name: "Save budgets" }));
    expect(usageBudgetPatches()).toEqual([]);

    await fillDayCost(globalDay!, "18");
    await userEvent.click(screen.getByRole("button", { name: "Save budgets" }));
    expect(usageBudgetPatches()).toEqual([
      {
        global: {
          day: { maxCostUnits: 18, maxTokens: null, enforcement: "hard" },
          week: null,
          month: null,
        },
        byBot: {
          [ada]: {
            day: { maxCostUnits: 9, maxTokens: null, enforcement: "hard" },
            week: null,
            month: null,
          },
        },
      },
    ]);
  });

  it("merges a late Bot catalog and drops the previous host's draft", async () => {
    const first = EnvironmentId.make("budget-host-a");
    const second = EnvironmentId.make("budget-host-b");
    controls.bots = {};
    controls.settings.set(String(first), Atom.make<ServerSettings | null>(DEFAULT_SERVER_SETTINGS));
    controls.settings.set(
      String(second),
      Atom.make<ServerSettings | null>(DEFAULT_SERVER_SETTINGS),
    );
    await using fixture = await openSettings(first, "usage");
    const { registry, screen, show } = fixture;

    expect(screen.container.textContent).toContain("No Bot to budget");
    await act(() => {
      registry.set(controls.botsAtom as Atom.Writable<Record<string, Bot>>, {
        [ada]: namedBot(ada, "Ada"),
      });
    });
    const adaDay = dayCost(screen, `bot.${ada}`);
    expect(adaDay).not.toBeNull();
    await fillDayCost(adaDay!, "4");
    expect(dayCost(screen, `bot.${ada}`)?.value).toBe("4");

    await act(() => {
      registry.set(controls.botsAtom as Atom.Writable<Record<string, Bot>>, {
        [ada]: namedBot(ada, "Ada"),
        [bob]: namedBot(bob, "Bob"),
      });
    });
    expect(dayCost(screen, `bot.${ada}`)?.value).toBe("4");
    expect(screen.container.textContent).toContain("Bob");

    await show(second);
    const ceilings = [...screen.container.querySelectorAll('input[aria-label="Day cost ceiling"]')];
    expect(
      ceilings.map((node) => (node instanceof HTMLInputElement ? node.value : "")),
    ).not.toContain("4");
    expect(usageBudgetPatches()).toEqual([]);
  });
});

it("scopes duplicate project IDs, cleanup reads, changes and resets to the selected host", async () => {
  const first = EnvironmentId.make("worktree-host-a");
  const second = EnvironmentId.make("worktree-host-b");
  controls.bots = {};
  controls.projects = [first, second].map(
    (environmentId) =>
      ({
        id: ProjectId.make("project-1"),
        environmentId,
        title: String(environmentId),
        workspaceRoot: "/" + environmentId,
      }) as EnvironmentProject,
  );
  controls.readOnlyHost = second;
  const settings = Atom.make<ServerSettings | null>(null);
  controls.settings.set(first, settings);
  controls.settings.set(
    second,
    Atom.make<ServerSettings | null>({
      ...DEFAULT_SERVER_SETTINGS,
      worktreeCleanup: { mode: "off" },
    }),
  );
  await using fixture = await openSettings(first, "projects");
  const { registry, screen } = fixture;
  await expect
    .element(screen.getByRole("button", { name: "worktree-host-a", exact: true }))
    .toHaveAttribute("aria-description", "/worktree-host-a");
  await expect
    .element(screen.getByRole("button", { name: "worktree-host-b", exact: true }))
    .not.toBeInTheDocument();
  expect(screen.container.textContent).not.toContain("Automatic worktree cleanup");
  const inherited = {
    ...DEFAULT_SERVER_SETTINGS,
    storageCleanup: {
      ...DEFAULT_SERVER_SETTINGS.storageCleanup,
      worktreeAfterDays: 23,
      worktreeOnMerge: true,
    },
  };
  await act(() => {
    registry.set(settings, inherited);
  });
  await screen.getByText("Advanced development settings", { exact: true }).click();
  const policy = screen.getByRole("combobox", { name: "Cleanup policy" });
  const days = screen.getByRole("combobox", { name: "Worktree retention days" });
  await expect.element(policy).toHaveTextContent("Use storage defaults");
  await screen.getByText("View inherited rules").click();
  await expect.element(days).toHaveTextContent("23 days");
  await expect.element(days).toBeDisabled();
  await policy.click();
  await page.getByRole("option", { name: "Custom", exact: true }).click();
  expect(settingsWrites()).toEqual([
    { environmentId: first, input: { patch: { worktreeCleanup: { mode: "custom", rules: {} } } } },
  ]);
  await act(() => {
    registry.set(settings, {
      ...inherited,
      worktreeCleanup: {
        mode: "custom",
        rules: { ...inherited.storageCleanup, worktreeAfterDays: null },
      },
    });
  });
  await expect.element(days).toHaveTextContent("Never");
  await days.click();
  await page.getByRole("option", { name: "30 days", exact: true }).click();
  expect(settingsWrites().at(-1)).toEqual({
    environmentId: first,
    input: { patch: { worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 30 } } } },
  });
  await policy.click();
  await page.getByRole("option", { name: "Use storage defaults" }).click();
  expect(settingsWrites().at(-1)).toEqual({
    environmentId: first,
    input: { patch: { worktreeCleanup: null } },
  });
  await fixture.show(second);
  await expect
    .element(screen.getByRole("button", { name: "worktree-host-a", exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "worktree-host-b", exact: true }))
    .toHaveAttribute("aria-description", "/worktree-host-b");
  await screen.getByText("Advanced development settings", { exact: true }).click();
  await expect.element(policy).toHaveTextContent("Off");
  await expect.element(policy).toBeDisabled();
  await expect.element(days).not.toBeInTheDocument();
  expect(settingsWrites()).toHaveLength(3);
});

it("sends favorite and visibility changes to the owning Pi instance and waits for host readback", async () => {
  const owner = EnvironmentId.make("model-owner");
  const next = EnvironmentId.make("model-readonly");
  const provider = ProviderInstanceId.make("work-pi");
  const model = "anthropic/shared";
  const pi: ServerProvider = {
    instanceId: provider,
    driver: ProviderDriverKind.make("pi"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-04T00:00:00Z",
    models: [
      {
        slug: model,
        name: "Shared",
        isCustom: false,
        subProvider: "anthropic",
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  };
  const duplicate = {
    ...pi,
    driver: ProviderDriverKind.make("other"),
    instanceId: ProviderInstanceId.make("other"),
  };
  controls.providers.set(owner, [duplicate, pi]);
  controls.providers.set(next, [pi]);
  controls.readOnlyHost = next;
  const empty = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
    favorites: [],
    providerModelPreferences: {},
  });
  const settings = Atom.make<ServerSettings | null>(null);
  controls.settings.set(owner, settings);
  controls.settings.set(next, Atom.make<ServerSettings | null>(empty));
  await using fixture = await openSettings(owner, "models");
  const { screen, registry } = fixture;
  const anthropic = screen.getByTestId("provider-row-anthropic");
  await anthropic.getByRole("button", { name: /Anthropic/ }).click();
  const star = anthropic.getByRole("button", { name: "Add Shared to favorites" });
  const visible = anthropic.getByRole("switch", { name: "Show Shared in model picker" });
  await expect.element(star).toBeDisabled();
  await expect.element(visible).toBeDisabled();
  const idle = screen.getByRole("combobox", { name: "Idle context compaction" });
  await expect.element(idle).not.toBeInTheDocument();
  await act(() => {
    registry.set(settings, empty);
  });
  await expect.element(idle).toBeEnabled();
  await star.click();
  await visible.click();
  const favorite = { setModelFavorites: [{ provider, model, favorite: true }] };
  const hidden = { setModelsHidden: [{ provider, model, hidden: true }] };
  await expect.poll(settingsWrites).toEqual([
    { environmentId: owner, input: { patch: favorite } },
    { environmentId: owner, input: { patch: hidden } },
  ]);
  await expect.element(star).toHaveAttribute("aria-pressed", "false");
  await expect.element(visible).toHaveAttribute("aria-checked", "true");
  await act(() => {
    registry.set(settings, applyServerSettingsPatch(empty, { ...favorite, ...hidden }));
  });
  await expect
    .element(anthropic.getByRole("button", { name: "Remove Shared from favorites" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(visible).toHaveAttribute("aria-checked", "false");
  await fixture.show(next);
  const header = anthropic.getByRole("button", { name: /Anthropic/ });
  if (header.element().getAttribute("aria-expanded") !== "true") await header.click();
  await expect.element(star).toBeDisabled();
  await expect.element(visible).toHaveAttribute("aria-checked", "true");
  await expect.element(visible).toBeDisabled();
  await expect.element(idle).toBeDisabled();
  await expect
    .element(screen.getByText("Add custom model", { exact: true }))
    .not.toBeInTheDocument();
  expect(settingsWrites()).toHaveLength(2);
});

it("sends only the edited Git policy and waits for the selected Host to publish its cadence", async () => {
  const owner = EnvironmentId.make("background-owner");
  const next = EnvironmentId.make("background-readonly");
  const settings = Atom.make<ServerSettings | null>(null);
  const initial = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
    backgroundActivity: {
      profile: "custom",
      baseProfile: "balanced",
      overrides: { automaticGitFetchInterval: Duration.seconds(7), pauseWhenOnBattery: true },
    },
  });
  const profile = {
    backgroundActivity: { profile: "custom", baseProfile: "performance" },
  } as const;
  const reset = { automaticGitFetchInterval: Duration.seconds(15) };
  const faster = applyServerSettingsPatch(initial, profile);
  const inherited = applyServerSettingsPatch(faster, reset);
  controls.settings.set(owner, settings);
  controls.settings.set(next, Atom.make<ServerSettings | null>(initial));
  controls.readOnlyHost = next;
  await using fixture = await openSettings(owner, "devices");
  const { registry, screen } = fixture;
  expect(screen.container.textContent).not.toContain("Automatic Git fetch");
  await act(() => {
    registry.set(settings, initial);
  });
  await screen.getByText("Power and background work", { exact: true }).click();
  const cadence = screen.getByRole("combobox", { name: "Automatic Git fetch" });
  await expect.element(cadence).toHaveTextContent("7 sec");
  await screen.getByRole("tab", { name: "Performance", exact: true }).click();
  await expect.poll(settingsWrites).toEqual([{ environmentId: owner, input: { patch: profile } }]);
  await act(() => {
    registry.set(settings, faster);
  });
  await expect.element(cadence).toHaveTextContent("7 sec");
  await cadence.click();
  await page.getByRole("option", { name: /Use profile.*15 sec/ }).click();
  await expect.poll(settingsWrites).toEqual([
    { environmentId: owner, input: { patch: profile } },
    { environmentId: owner, input: { patch: reset } },
  ]);
  await expect.element(cadence).toHaveTextContent("7 sec");
  await act(() => {
    registry.set(settings, inherited);
  });
  await expect.element(cadence).toHaveTextContent("Use profile (15 sec)");
  await fixture.show(next);
  await screen.getByText("Power and background work", { exact: true }).click();
  await expect.element(cadence).toHaveTextContent("7 sec");
  await expect.element(cadence).toBeDisabled();
  await expect
    .element(screen.getByRole("tab", { name: "Performance", exact: true }))
    .toBeDisabled();
  expect(settingsWrites()).toHaveLength(2);
});

it("writes individual billing rules, rejects alias loops and shows only the selected Host's readback", async () => {
  const owner = EnvironmentId.make("usage-rule-owner");
  const readOnly = EnvironmentId.make("usage-rule-reader");
  const settings = Atom.make<ServerSettings | null>(null);
  const old = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
    usageHistoryRetentionDays: 123,
    usageModelAliases: { "demo/middle": "demo/base" },
  });
  controls.settings.set(owner, settings);
  controls.settings.set(readOnly, Atom.make<ServerSettings | null>(old));
  controls.readOnlyHost = readOnly;
  await using fixture = await openSettings(owner, "usage");
  const { registry, screen } = fixture;
  const open = () => screen.getByText("History and model costs", { exact: true }).click();
  const retention = screen.getByRole("combobox", { name: "Cached usage history" });
  const model = screen.getByRole("textbox", { name: "Model ID", exact: true });
  const target = screen.getByRole("textbox", { name: "Count usage as" });
  const alias = screen.getByRole("button", { name: "Save alias" });
  const remove = screen.getByRole("button", { name: "Remove alias" });
  const reset = screen.getByRole("button", { name: "Reset price" });
  await open();
  await expect.element(retention).not.toBeInTheDocument();
  await act(() => {
    registry.set(settings, old);
  });
  await expect.element(retention).toHaveTextContent("123 days");
  await retention.click();
  await page.getByRole("option", { name: "Unlimited", exact: true }).click();
  const keep = { usageHistoryRetentionDays: "unlimited" } as const;
  const write = (patch: unknown) => ({ environmentId: owner, input: { patch } });
  await expect.poll(settingsWrites).toEqual([write(keep)]);
  await expect.element(retention).toHaveTextContent("123 days");
  const retained = applyServerSettingsPatch(old, keep);
  await act(() => {
    registry.set(settings, retained);
  });
  await expect.element(retention).toHaveTextContent("Unlimited");

  await userEvent.fill(model, "demo/base");
  await userEvent.fill(target, "demo/middle");
  await expect.element(alias).toBeDisabled();
  await expect.element(screen.getByText("This alias would create or enter a loop.")).toBeVisible();
  await userEvent.fill(target, "demo/final");
  await alias.click();
  const map = { usageModelAliases: { "demo/base": "demo/final" } };
  await expect.poll(settingsWrites).toEqual([write(keep), write(map)]);
  await expect.element(remove).not.toBeInTheDocument();
  const mapped = applyServerSettingsPatch(retained, map);
  await act(() => {
    registry.set(settings, mapped);
  });
  await expect.element(alias).toBeDisabled();
  await remove.click();
  const unmap = { usageModelAliases: { "demo/base": null } };
  await expect.poll(() => settingsWrites().at(-1)).toEqual(write(unmap));
  await act(() => {
    registry.set(settings, applyServerSettingsPatch(mapped, unmap));
  });

  const input = screen.getByRole("textbox", { name: "Input price", exact: true });
  await userEvent.fill(input, "0.2");
  await userEvent.fill(screen.getByRole("textbox", { name: "Output price" }), "1");
  await userEvent.fill(screen.getByRole("textbox", { name: "Cache read price" }), "0");
  await screen.getByRole("button", { name: "Save price" }).click();
  const rate = {
    usagePriceOverrides: {
      "demo/base": {
        inputCostPerMillionTokens: 0.2,
        outputCostPerMillionTokens: 1,
        cacheReadCostPerMillionTokens: 0,
      },
    },
  };
  await expect.poll(() => settingsWrites().at(-1)).toEqual(write(rate));
  await expect.element(reset).not.toBeInTheDocument();
  await act(() => {
    registry.set(settings, applyServerSettingsPatch(retained, rate));
  });
  await reset.click();
  await expect
    .poll(() => settingsWrites().at(-1))
    .toEqual(write({ usagePriceOverrides: { "demo/base": null } }));
  await fixture.show(readOnly);
  await open();
  await expect.element(retention).toHaveTextContent("123 days");
  await expect.element(retention).toBeDisabled();
  await userEvent.fill(model, "demo/middle");
  await expect.element(target).toHaveValue("demo/base");
  await expect.element(target).toBeDisabled();
  await expect.element(remove).toBeDisabled();
  expect(settingsWrites()).toHaveLength(5);
});

it("saves path display on this device without requiring a writable Host", async () => {
  const viewer = EnvironmentId.make("location-read-only");
  controls.settings.set(viewer, Atom.make<ServerSettings | null>(DEFAULT_SERVER_SETTINGS));
  controls.readOnlyHost = viewer;
  await using fixture = await openSettings(viewer, "general");
  const option = (name: string) => fixture.screen.getByRole("tab", { name, exact: true });
  await expect.element(option("Smart")).toHaveAttribute("aria-selected", "true");
  for (const [name, mode] of [
    ["Relative path", "relative"],
    ["Full path", "full"],
    ["Smart", "smart"],
  ] as const) {
    await option(name).click();
    await expect.element(option(name)).toHaveAttribute("aria-selected", "true");
    expect(readBrowserClientSettings()?.workLocationDisplay).toBe(mode);
  }
  expect(settingsWrites()).toEqual([]);
});

it("waits for the selected Host's reply mode without blocking local keyboard settings", async () => {
  const owner = EnvironmentId.make("general-owner");
  const other = EnvironmentId.make("general-read-only");
  const settings = Atom.make<ServerSettings | null>(null);
  const initial: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    responseStreamingMode: "paragraph",
  };
  controls.settings.set(owner, settings);
  controls.settings.set(other, Atom.make<ServerSettings | null>(initial));
  controls.readOnlyHost = other;
  await using fixture = await openSettings(owner, "general");
  const { registry, screen } = fixture;
  const paragraph = screen.getByRole("tab", { name: "By paragraph", exact: true });
  const turn = screen.getByRole("tab", { name: "Full reply", exact: true });
  const enter = screen.getByRole("tab", { name: "Enter", exact: true });
  await expect.element(enter).toBeEnabled();
  await expect.element(turn).not.toBeInTheDocument();
  await act(() => {
    registry.set(settings, initial);
  });
  await expect.element(paragraph).toHaveAttribute("aria-selected", "true");
  await turn.click();
  const patch = { responseStreamingMode: "turn" } as const;
  await expect.poll(settingsWrites).toEqual([{ environmentId: owner, input: { patch } }]);
  await expect.element(paragraph).toHaveAttribute("aria-selected", "true");
  await act(() => {
    registry.set(settings, { ...initial, ...patch });
  });
  await expect.element(turn).toHaveAttribute("aria-selected", "true");
  await fixture.show(other);
  await expect.element(paragraph).toHaveAttribute("aria-selected", "true");
  await expect.element(turn).toBeDisabled();
  await expect.element(enter).toBeEnabled();
  expect(settingsWrites()).toHaveLength(1);
});

it("routes one project preference to the host and follows confirmed values without a Bot grant", async () => {
  const owner = EnvironmentId.make("project-owner");
  const other = EnvironmentId.make("project-viewer");
  const projectId = ProjectId.make("same-folder");
  controls.bots = {};
  controls.projects = [owner, other].map(
    (environmentId) =>
      ({
        id: projectId,
        environmentId,
        title: String(environmentId),
        workspaceRoot: "/" + environmentId,
      }) as EnvironmentProject,
  );
  controls.readOnlyHost = other;
  const initial = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
    responseStreamingMode: "paragraph",
    worktreeCleanup: { mode: "off" },
  });
  const settings = Atom.make<ServerSettings | null>(initial);
  controls.settings.set(owner, settings);
  controls.settings.set(other, Atom.make<ServerSettings | null>(initial));
  await using fixture = await openSettings(owner, "projects");
  const { screen, registry } = fixture;
  await screen.getByRole("button", { name: String(owner), exact: true }).click();
  await screen.getByText("Advanced development settings", { exact: true }).first().click();
  const reply = screen.getByRole("combobox", { name: "Reply display for project-owner" });
  const cleanup = screen.getByRole("combobox", { name: "Cleanup policy for project-owner" });
  await expect.element(reply).toHaveTextContent("Use host: by paragraph");
  await expect.element(cleanup).toHaveTextContent("Use host: off");
  await reply.click();
  await page.getByRole("option", { name: "Full reply", exact: true }).click();
  const edit = { projectId, key: "responseStreamingMode", value: "turn" } as const;
  await expect
    .poll(settingsWrites)
    .toEqual([{ environmentId: owner, input: { patch: { setProjectPreference: edit } } }]);
  await expect.element(reply).toHaveTextContent("Use host: by paragraph");
  const confirmed = applyServerSettingsPatch(initial, { setProjectPreference: edit });
  await act(() => {
    registry.set(settings, confirmed);
  });
  await expect.element(reply).toHaveTextContent("Full reply");
  await cleanup.click();
  await page.getByRole("option", { name: "Use storage defaults", exact: true }).click();
  const storage = { projectId, key: "worktreeCleanup", value: null } as const;
  expect(settingsWrites().at(-1)).toEqual({
    environmentId: owner,
    input: { patch: { setProjectPreference: storage } },
  });
  await act(() => {
    registry.set(settings, applyServerSettingsPatch(confirmed, { setProjectPreference: storage }));
  });
  await expect.element(cleanup).toHaveTextContent("Use storage defaults");
  await cleanup.click();
  await page.getByRole("option", { name: "Use host: off", exact: true }).click();
  expect(settingsWrites().at(-1)).toEqual({
    environmentId: owner,
    input: { patch: { setProjectPreference: { ...storage, value: "inherit" } } },
  });
  await fixture.show(other);
  await expect
    .element(screen.getByRole("button", { name: "Add folder", exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Remove folder project-viewer" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: String(other), exact: true }).click();
  await screen.getByText("Advanced development settings", { exact: true }).first().click();
  await expect
    .element(screen.getByRole("combobox", { name: "Reply display for project-viewer" }))
    .toBeDisabled();
  await expect
    .element(screen.getByRole("combobox", { name: "Cleanup policy for project-viewer" }))
    .toBeDisabled();
  expect(settingsWrites()).toHaveLength(3);
});
