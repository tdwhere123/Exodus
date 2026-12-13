import { RegistryContext } from "@effect/atom-react";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@exodus/contracts/host";
import { BotId, EnvironmentId, ProjectId, type Bot } from "@exodus/contracts/protocol/identity";
import { Atom, AtomRegistry } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render, type Screen } from "../../../render";

const ada = "bot-ada";
const bob = "bot-bob";

const controls = vi.hoisted(() => ({
  patches: [] as unknown[],
  settings: new Map<string, Atom.Writable<ServerSettings | null>>(),
  bots: {} as Record<string, Bot>,
  botsAtom: null as unknown,
  projects: [] as EnvironmentProject[],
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

vi.mock(import("~/environments/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => controls.projects,
}));

vi.mock(import("~/rpc/atomHooks"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { readonly label?: string }) => async (input: unknown) => {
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
}));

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

async function openSettings(environmentId: EnvironmentId, section: "usage" | "projects") {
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
  expect(screen.container.textContent).toContain("/worktree-host-a");
  expect(screen.container.textContent).not.toContain("/worktree-host-b");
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
  const policy = screen.getByRole("combobox", { name: "Cleanup policy" });
  const days = screen.getByRole("combobox", { name: "Worktree retention days" });
  await expect.element(policy).toHaveTextContent("Use storage defaults");
  await screen.getByText("View inherited rules").click();
  await expect.element(days).toHaveTextContent("23 days");
  await expect.element(days).toBeDisabled();
  const saved = () =>
    controls.patches
      .filter(
        (call) => (call as { label?: string }).label === "environment-data:server:update-settings",
      )
      .map((call) => (call as { input: unknown }).input);
  await policy.click();
  await page.getByRole("option", { name: "Custom", exact: true }).click();
  expect(saved()).toEqual([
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
  expect(saved().at(-1)).toEqual({
    environmentId: first,
    input: { patch: { worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 30 } } } },
  });
  await policy.click();
  await page.getByRole("option", { name: "Use storage defaults" }).click();
  expect(saved().at(-1)).toEqual({
    environmentId: first,
    input: { patch: { worktreeCleanup: null } },
  });
  await fixture.show(second);
  expect(screen.container.textContent).not.toContain("/worktree-host-a");
  expect(screen.container.textContent).toContain("/worktree-host-b");
  await expect.element(policy).toHaveTextContent("Off");
  await expect.element(policy).toBeDisabled();
  await expect.element(days).not.toBeInTheDocument();
  expect(saved()).toHaveLength(3);
});
