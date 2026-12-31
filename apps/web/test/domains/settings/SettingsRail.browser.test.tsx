import { paletteControls, presetPreferences } from "~/appearance/deskPalette";
import { useEffect, useState } from "react";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { SETTINGS_SECTIONS } from "~/domains/settings/settingsTypes";
import {
  SettingsLayout,
  SettingsSurface,
  type SettingsSurfaceProps,
  useSettingsNavigation,
} from "~/domains/settings/SettingsSurface";
import type { SettingsNavSectionId, SettingsRowNavigation } from "~/domains/settings/settingsTypes";
import "~/index.css";

import { render } from "../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const settings = {
  profile: {
    displayName: "Lin",
    handle: "lin",
    bio: "",
    googleAccount: { signedIn: false },
    stats: {
      joinedAt: null,
      daysTogether: null,
      currentStreakDays: null,
      conversationCount: null,
      totalTokens: null,
    },
    preferences: { language: "English", replyStyle: "balanced", workingHours: "" },
    activityDays: [],
  },
  appearance: { theme: "ember", typographyScale: "default", reducedMotion: true },
  models: {
    runtime: { version: "1.8.0", status: "healthy" },
    providers: [],
    availableModels: [],
    defaultModelId: "",
    reasoningEffort: "medium",
  },
  spaces: { spaces: [] },
  projects: { folders: [] },
  devices: {
    hostName: "Test host",
    hostAddress: "127.0.0.1",
    hostStatus: "online",
    pairedDevices: [],
    speechEnabled: false,
  },
  diagnostics: {
    sqlitePath: "/tmp/example.sqlite",
    sqliteSizeLabel: "0 B",
    cacheSizeLabel: "0 B",
    logsSizeLabel: "0 B",
  },
  onCopyDiagnostics: () => {},
} satisfies SettingsSurfaceProps;

function layout(
  width: number,
  height: number,
  section: SettingsNavSectionId,
  rowNavigation?: SettingsRowNavigation,
  extensionLibrary?: SettingsSurfaceProps["extensionLibrary"],
) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div
        data-testid="settings-audit-frame"
        data-exodus-shell=""
        data-exodus-theme="ember"
        style={{ width, height }}
      >
        <SettingsSurface
          {...settings}
          activeSection={section}
          rowNavigation={rowNavigation}
          extensionLibrary={extensionLibrary}
          onClose={() => {}}
        />
      </div>
    </GTProvider>
  );
}

function isWithinRail(nav: Element, item: Element, axis: "horizontal" | "vertical") {
  const viewport = nav.getBoundingClientRect();
  const bounds = item.getBoundingClientRect();
  return axis === "vertical"
    ? bounds.top >= viewport.top - 1 && bounds.bottom <= viewport.top + nav.clientHeight + 1
    : bounds.left >= viewport.left - 1 && bounds.right <= viewport.left + nav.clientWidth + 1;
}

it("keeps the selected lower Settings section visible when a desktop window gets shorter", async () => {
  await using screen = await render(layout(980, 760, "diagnostics"), { router: false });
  const nav = screen.getByRole("navigation", { name: "Settings sections" }).element();
  const diagnostics = screen.getByRole("button", { name: "About & Diagnostics" });
  const bodyControl = screen.getByRole("button", { name: "Copy diagnostics" });
  await expect.element(diagnostics).toHaveAttribute("aria-current", "page");
  (bodyControl.element() as HTMLElement).focus();
  await expect.element(bodyControl).toHaveFocus();
  expect(nav.scrollTop).toBe(0);
  expect(isWithinRail(nav, diagnostics.element(), "vertical")).toBe(true);

  await screen.rerender(layout(980, 360, "diagnostics"));
  expect(nav.scrollWidth).toBeLessThanOrEqual(nav.clientWidth + 1);
  expect(nav.scrollHeight).toBeGreaterThan(nav.clientHeight);
  await expect.poll(() => isWithinRail(nav, diagnostics.element(), "vertical")).toBe(true);
  await expect.element(bodyControl).toHaveFocus();

  await screen.rerender(layout(980, 360, "backup"));
  const backup = screen.getByRole("button", { name: "Data & Storage" });
  await expect.element(backup).toHaveAttribute("aria-current", "page");
  await expect.poll(() => isWithinRail(nav, backup.element(), "vertical")).toBe(true);
  await expect.element(backup).not.toHaveFocus();
});

it("still reveals the selected section and scroll-edge cue in the narrow horizontal Settings rail", async () => {
  await using screen = await render(layout(420, 650, "profile"), { router: false });
  const nav = screen.getByRole("navigation", { name: "Settings sections" });
  const profile = screen.getByRole("button", { name: "My profile", exact: true });
  expect(nav.element().scrollWidth).toBeGreaterThan(nav.element().clientWidth);
  expect(isWithinRail(nav.element(), profile.element(), "horizontal")).toBe(true);
  await expect.element(nav).toHaveAttribute("data-overflow-end", "");

  await screen.rerender(layout(420, 650, "backup"));
  const backup = screen.getByRole("button", { name: "Data & Storage" });
  await expect.element(backup).toHaveAttribute("aria-current", "page");
  await expect.poll(() => isWithinRail(nav.element(), backup.element(), "horizontal")).toBe(true);
  await expect.element(nav).toHaveAttribute("data-overflow-start", "");
  await expect.element(nav).not.toHaveAttribute("data-overflow-end");
  await expect.element(backup).not.toHaveFocus();
});

it.each([650, 360])(
  "keeps accessible groups in a single aligned row without extra headings at 420×%i",
  async (height) => {
    await using screen = await render(layout(420, height, "profile"), { router: false });
    const nav = screen.getByRole("navigation", { name: "Settings sections" }).element();
    const headings = Array.from(
      nav.querySelectorAll<HTMLElement>('[data-slot="settings-nav-group-title"]'),
    );
    expect(headings.map((heading) => heading.textContent)).toEqual([
      "Preferences",
      "Workspace",
      "Devices & Data",
    ]);

    expect(nav.scrollWidth).toBeGreaterThan(nav.clientWidth);
    expect(headings.every((heading) => heading.getBoundingClientRect().height === 0)).toBe(true);
    const items = Array.from(nav.querySelectorAll<HTMLElement>('[data-slot="settings-nav-item"]'));
    const centers = items.map((item) => {
      const rect = item.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(1);
    expect(nav.clientHeight).toBeLessThanOrEqual(46);
    expect(nav.scrollHeight).toBeLessThanOrEqual(nav.clientHeight + 1);
    const body = screen.container.querySelector<HTMLElement>('[data-slot="settings-scroll"]');
    expect(body?.clientHeight ?? 0).toBeGreaterThanOrEqual(height - 130);

    await screen.rerender(layout(420, height, "backup"));
    const backup = screen.getByRole("button", { name: "Data & Storage" });
    await expect.poll(() => isWithinRail(nav, backup.element(), "horizontal")).toBe(true);
    await expect.element(backup).not.toHaveFocus();
  },
);

it("focuses and reveals the exact Settings label without performing the action", async () => {
  await using screen = await render(
    layout(420, 370, "diagnostics", { section: "diagnostics", row: "logs-path" }),
    { router: false },
  );
  const logs = screen.container.querySelector<HTMLElement>('[data-settings-jump="logs-path"]')!;
  await expect.poll(() => document.activeElement === logs).toBe(true);
  const scroller = screen.container.querySelector<HTMLElement>('[data-slot="settings-scroll"]')!;
  await expect.poll(() => isWithinRail(scroller, logs, "vertical")).toBe(true);
  await screen.rerender(
    layout(420, 370, "diagnostics", { section: "diagnostics", row: "check-updates" }),
  );
  await expect
    .poll(() => document.activeElement?.getAttribute("data-settings-jump"))
    .toBe("check-updates");
  await screen.rerender(
    layout(420, 370, "general", { section: "general", row: "voice-dictation" }),
  );
  await expect
    .poll(() => document.activeElement?.getAttribute("data-settings-jump"))
    .toBe("voice-dictation");
});

it("keeps restore in view as storage loads and navigates to companion files without running a restore", async () => {
  const pending = Promise.withResolvers<import("@exodus/contracts/host").BackupManageResult>();
  const manage = vi.fn(() => pending.promise);
  const reclaim = vi.fn();
  const verify = vi.fn();
  const select = vi.fn();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="" data-exodus-theme="ember" style={{ width: 420, height: 520 }}>
        <SettingsSurface
          {...settings}
          activeSection="backup"
          rowNavigation={{ section: "backup", row: "restore-archive" }}
          backupActions={{ manage, create: vi.fn(), verify }}
          diagnostics={{ ...settings.diagnostics, canReclaimDatabase: true }}
          onReclaimDatabase={reclaim}
          partnerFilesSlot={<div>Partner list</div>}
          onSelectSection={select}
        />
      </div>
    </GTProvider>,
    { router: false },
  );
  const target = screen.container.querySelector<HTMLElement>(
    '[data-settings-jump="restore-archive"]',
  )!;
  const scroller = screen.container.querySelector<HTMLElement>('[data-slot="settings-scroll"]')!;
  await expect.poll(() => document.activeElement === target).toBe(true);
  pending.resolve({
    schedule: null,
    history: [],
    canRestore: true,
    lastRestore: null,
    cache: null,
    logs: null,
    attachments: null,
    workflows: null,
    documents: null,
    persona: null,
  });
  const button = screen.getByRole("button", { name: "Reclaim space" });
  await expect.element(button).toBeInTheDocument();
  await expect.poll(() => isWithinRail(scroller, target, "vertical")).toBe(true);
  expect(verify).not.toHaveBeenCalled();
  expect(reclaim).not.toHaveBeenCalled();
  expect(manage).toHaveBeenCalledWith({ action: "inspect", confirmed: true });
  await button.click();
  expect(reclaim).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "Companion files" }).click();
  expect(select).toHaveBeenCalledWith("projects");
  await expect.element(screen.getByText("Partner list")).toBeVisible();
});

it("keeps project access at the confirmed level and distinguishes pending Worker approval from editing a grant", async () => {
  const change = vi.fn();
  const folder = {
    id: "notes",
    name: "Notes",
    path: "/work/notes",
    activeGrantCount: 1,
    botGrants: [
      {
        botId: "ada",
        botName: "Ada",
        access: "read" as const,
        pending: [{ id: "request-1", label: "Approve and resume Worker" }],
      },
    ],
  };
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="" data-exodus-theme="ember" style={{ width: 420, height: 650 }}>
        <SettingsSurface
          {...settings}
          activeSection="projects"
          projects={{ folders: [folder] }}
          onToggleProjectBotGrant={change}
          onRevokeProjectFolder={vi.fn()}
          onDeleteProjectFolder={vi.fn()}
        />
      </div>
    </GTProvider>,
    { router: false },
  );
  const expand = screen.getByRole("button", { name: "Notes", exact: true });
  expect(expand.element().getAttribute("aria-description")).toBe(folder.path);
  await expect.element(screen.getByText(folder.path, { exact: true })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Revoke", exact: true }))
    .not.toBeInTheDocument();
  await expand.click();
  await expect.element(screen.getByText(folder.path, { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Revoke", exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Remove folder Notes", exact: true }))
    .toBeVisible();
  const current = screen.getByRole("combobox", { name: "Grant Ada access to Notes" });
  await current.click();
  await page.getByRole("option", { name: "Can work" }).click();
  expect(change).toHaveBeenLastCalledWith("notes", "ada", "work");
  await expect.element(current).toHaveTextContent("Read only");
  await expect.element(page.getByRole("listbox")).not.toBeInTheDocument();
  await screen.getByRole("combobox", { name: "Approve and resume Worker" }).click();
  await page.getByRole("option", { name: "Read only" }).click();
  expect(change).toHaveBeenLastCalledWith("notes", "ada", "read", "request-1");
  await screen.getByRole("button", { name: "Remove access" }).click();
  expect(change).toHaveBeenLastCalledWith("notes", "ada", null);
});

it("keeps one exit and separates optional desktop power settings from daily preferences", async () => {
  await using screen = await render(layout(980, 760, "general"), { router: false });
  await expect.element(screen.getByRole("button", { name: "Back to workspace" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Close settings" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("heading", { name: "Language & input" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Conversation display" })).toBeVisible();
  const disclosure = screen.getByText("Power and background work", { exact: true });
  const awake = screen.getByText("Keep host awake while agents work", { exact: true });
  await expect.element(awake).not.toBeVisible();
  await disclosure.click();
  await expect.element(awake).toBeVisible();
  await expect.element(screen.getByText("Quit confirmation", { exact: true })).toBeVisible();
});

const pageWidths = [420, 980].flatMap((width) =>
  SETTINGS_SECTIONS.map((section) => ({ width, id: section.id })),
);

it.each(pageWidths)("keeps Settings $id readable at $width px", async ({ width, id }) => {
  await page.viewport(width + 16, 666);
  await using screen = await render(layout(width, 650, id), { router: false });
  const primaryHeading = screen.getByRole("heading", { level: 1 });
  await expect.element(primaryHeading).toBeVisible();
  const body = screen.container.querySelector<HTMLElement>('[data-slot="settings-scroll"]')!;
  expect(body.querySelectorAll("h1")).toHaveLength(1);
  expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth + 1);
  expect(getComputedStyle(primaryHeading.element()).fontSize).not.toBe("0px");
  if (import.meta.env.VITE_EXODUS_SETTINGS_CAPTURE === "1") {
    await screen.getByTestId("settings-audit-frame").screenshot({
      path: `.exodus-settings-capture/${width}-${id}.png`,
      animations: "disabled",
    });
  }
});

it("selects a palette per mode and keeps typography controls in one place", async () => {
  const edits: unknown[] = [];
  function Appearance({ width = 1080 }: { width?: number }) {
    const [preferences, setPreferences] = useState(() => presetPreferences("grove"));
    return (
      <GTProvider locale="en" translations={{ en: {} }}>
        <div
          data-exodus-shell=""
          data-ex-desktop=""
          data-exodus-theme="grove"
          style={{ width, height: 760 }}
        >
          <SettingsSurface
            {...settings}
            deskPalette={paletteControls(preferences, setPreferences)}
            activeSection="appearance"
            onChangeAppearancePreference={(patch) => edits.push(patch)}
            onClose={() => {}}
          />
        </div>
      </GTProvider>
    );
  }
  await page.viewport(1120, 800);
  await using screen = await render(<Appearance />, { router: false });
  const choice = (name: string) => screen.getByRole("button", { name, exact: true });
  await expect.element(choice("Light · Celadon")).toHaveAttribute("aria-pressed", "true");
  await expect.element(choice("Dark · Nightfall")).toHaveAttribute("aria-pressed", "true");
  const preview = screen.container.querySelector<HTMLElement>("[data-desk-preview]")!;
  const contact = preview.querySelector<HTMLElement>('[data-preview-contact="current"]')!;
  const label = contact.querySelector<HTMLElement>("[data-preview-label]")!;
  const documentPane = preview.querySelector<HTMLElement>("[data-preview-page]")!;
  expect(label.checkVisibility()).toBe(true);
  expect(documentPane.checkVisibility()).toBe(true);
  expect(preview.querySelector("button, input, a, [tabindex]")).toBeNull();
  const initialHeight = preview.offsetHeight;
  await choice("Dark · Ember").hover();
  expect(preview.offsetHeight).toBe(initialHeight);
  expect(preview.dataset.pigment).toBe("ember");
  expect(preview.dataset.paletteSwatch).toBe("dark");
  await expect.element(choice("Dark · Nightfall")).toHaveAttribute("aria-pressed", "true");
  await screen.getByText("Interface font", { exact: true }).hover();
  expect(preview.hasAttribute("data-pigment")).toBe(false);
  await choice("Dark · Ember").click();
  await expect.element(choice("Light · Celadon")).toHaveAttribute("aria-pressed", "true");
  await expect.element(choice("Dark · Ember")).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText("Interface font", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Monospace font", { exact: true })).not.toBeVisible();
  await screen.getByText("Code, diffs and terminal", { exact: true }).click();
  await expect.element(screen.getByText("Terminal font size", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Monospace font", { exact: true })).toBeVisible();
  await screen.getByRole("switch", { name: "Wrap code" }).click();
  expect(edits).toContainEqual(expect.objectContaining({ wordWrap: false }));
  await screen.rerender(<Appearance width={420} />);
  expect(contact.checkVisibility()).toBe(true);
  expect(label.checkVisibility()).toBe(false);
  expect(documentPane.checkVisibility()).toBe(false);
  expect(preview.scrollWidth).toBeLessThanOrEqual(preview.clientWidth + 1);
  await expect.element(choice("Dark · Ember")).toHaveAttribute("aria-pressed", "true");
});

it("searches bilingual destinations with the keyboard and lands on the control label, not the action", async () => {
  await using screen = await render(layout(980, 580, "profile"), { router: false });
  const search = screen.getByRole("searchbox", { name: "Search settings" });
  await search.fill("GLM");
  await expect.element(screen.getByRole("button", { name: /Model connections/ })).toBeVisible();
  await search.fill("provider");
  expect(
    screen.container.querySelectorAll(
      '[data-slot="settings-find-results"] [data-section="models"]',
    ),
  ).toHaveLength(1);
  await search.fill("供应商");
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(screen.getByRole("button", { name: /Model connections/ })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => document.activeElement?.getAttribute("data-settings-jump"))
    .toBe("model-providers");
  await userEvent.keyboard("{Control>}f{/Control}");
  await expect.element(search).toHaveFocus();
  await search.fill("视图目录");
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => document.activeElement?.getAttribute("data-settings-jump"))
    .toBe("view-catalog");
  await search.fill("zzz_unknown");
  await expect.element(screen.getByText("No matching settings")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect
    .element(screen.getByRole("button", { name: "Spaces & Views" }))
    .toHaveAttribute("aria-current", "page");
});

it("finds the Gmail connection rather than the personal profile or the monitoring overview", async () => {
  await using screen = await render(layout(980, 580, "profile"), { router: false });
  const search = screen.getByRole("searchbox", { name: "Search settings" });
  for (const query of ["谷歌邮箱", "Gmail"]) {
    await search.fill(query);
    await screen.getByRole("button", { name: /External accounts/ }).click();
    await expect
      .poll(() => document.activeElement?.getAttribute("data-settings-jump"))
      .toBe("external-accounts");
  }
});

it.each([
  ["models", "Models & Usage", "Models", "Usage"],
  ["observation", "Monitoring & Automation", "Environment monitoring", "Automations"],
] as const)(
  "keeps the %s rail entry active while navigating the page tabs",
  async (id, label, first, second) => {
    await using screen = await render(layout(980, 650, id), { router: false });
    const entry = screen.getByRole("button", { name: label, exact: true });
    const tabs = screen.getByRole("tablist", { name: label, exact: true });
    const next = tabs.getByRole("tab", { name: second, exact: true });
    await next.click();
    await expect.element(next).toHaveAttribute("aria-selected", "true");
    await expect.element(entry).toHaveAttribute("aria-current", "page");
    const previous = tabs.getByRole("tab", { name: first, exact: true });
    await previous.click();
    await expect.element(previous).toHaveAttribute("aria-selected", "true");
  },
);

it("mounts only the selected panel and releases its subscription when opening the library", async () => {
  const active = new Set<string>();
  const onSelect = vi.fn();
  function Panel({ name }: { name: string }) {
    useEffect(() => {
      active.add(name);
      return () => {
        active.delete(name);
      };
    }, [name]);
    return null;
  }
  function Host() {
    const library = {
      title: "Skills",
      content: <Panel name="extensions" />,
      initiallySelected: false,
    };
    const navigation = useSettingsNavigation(undefined, "account", library);
    return (
      <SettingsLayout
        profile={settings.profile}
        navigation={navigation}
        onSelectNavSection={onSelect}
        extensionLibrary={library}
        onClose={() => {}}
        renderSection={(section, open) => (
          <>
            <Panel name={section} />
            <button type="button" onClick={() => open("extensions")}>
              Open library
            </button>
          </>
        )}
      />
    );
  }
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="" data-exodus-theme="ember" style={{ width: 980, height: 650 }}>
        <Host />
      </div>
    </GTProvider>,
    { router: false },
  );
  await expect.poll(() => [...active]).toEqual(["account"]);
  await screen.getByRole("button", { name: "Open library" }).click();
  await expect.poll(() => [...active]).toEqual(["extensions"]);
  expect(onSelect).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Account", exact: true }).click();
  await expect.poll(() => [...active]).toEqual(["account"]);
  expect(onSelect).toHaveBeenCalledWith("account");
});

it("opens the usage tab directly from the profile", async () => {
  await using screen = await render(layout(980, 650, "profile"), { router: false });
  await screen.getByRole("button", { name: "View usage" }).click();
  await expect
    .element(screen.getByRole("tab", { name: "Usage", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(screen.getByRole("button", { name: "Models & Usage", exact: true }))
    .toHaveAttribute("aria-current", "page");
});

it("opens the editable account from the read-only profile", async () => {
  await using screen = await render(layout(980, 650, "profile"), { router: false });
  await screen.getByRole("button", { name: "Edit profile" }).click();
  await expect.element(screen.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Account", exact: true }))
    .toHaveAttribute("aria-current", "page");
});

it("restores the previous settings page scroll offset without moving focus from the rail", async () => {
  await using screen = await render(layout(420, 370, "general"), { router: false });
  const scroll = screen.container.querySelector<HTMLElement>('[data-slot="settings-scroll"]')!;
  scroll.scrollTop = 96;
  const saved = scroll.scrollTop;
  expect(saved).toBeGreaterThan(0);
  await screen.rerender(layout(420, 370, "backup"));
  await expect.poll(() => scroll.scrollTop).toBe(0);
  const backup = screen.getByRole("button", { name: "Data & Storage" });
  (backup.element() as HTMLElement).focus();
  await screen.rerender(layout(420, 370, "general"));
  await expect.poll(() => scroll.scrollTop).toBe(saved);
  await expect.element(backup).toHaveFocus();
});
