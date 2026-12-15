import { paletteControls, presetPreferences } from "~/appearance/deskPalette";
import { useState } from "react";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { SETTINGS_NAVIGATION } from "~/domains/settings/navigation/settingsNavigation";
import { SettingsSurface } from "~/domains/settings/SettingsSurface";
import type {
  SettingsNavSectionId,
  SettingsRowNavigation,
  SettingsSurfaceProps,
} from "~/domains/settings/settingsTypes";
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
  spaces: { spaces: [], viewCapabilities: [] },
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
  const diagnostics = screen.getByRole("button", { name: "Storage, Diagnostics & About" });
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
  const backup = screen.getByRole("button", { name: "Backup & Restore" });
  await expect.element(backup).toHaveAttribute("aria-current", "page");
  await expect.poll(() => isWithinRail(nav, backup.element(), "vertical")).toBe(true);
  await expect.element(backup).not.toHaveFocus();
});

it("still reveals the selected section and scroll-edge cue in the narrow horizontal Settings rail", async () => {
  await using screen = await render(layout(420, 650, "profile"), { router: false });
  const nav = screen.getByRole("navigation", { name: "Settings sections" });
  const profile = screen.getByRole("button", { name: "Personal Center", exact: true });
  expect(nav.element().scrollWidth).toBeGreaterThan(nav.element().clientWidth);
  expect(isWithinRail(nav.element(), profile.element(), "horizontal")).toBe(true);
  await expect.element(nav).toHaveAttribute("data-overflow-end", "");

  await screen.rerender(layout(420, 650, "backup"));
  const backup = screen.getByRole("button", { name: "Backup & Restore" });
  await expect.element(backup).toHaveAttribute("aria-current", "page");
  await expect.poll(() => isWithinRail(nav.element(), backup.element(), "horizontal")).toBe(true);
  await expect.element(nav).toHaveAttribute("data-overflow-start", "");
  await expect.element(nav).not.toHaveAttribute("data-overflow-end");
  await expect.element(backup).not.toHaveFocus();
});

it.each([650, 360])(
  "keeps the four category labels in one compact, horizontal Settings rail at 420×%i",
  async (height) => {
    await using screen = await render(layout(420, height, "profile"), { router: false });
    const nav = screen.getByRole("navigation", { name: "Settings sections" }).element();
    const headings = Array.from(
      nav.querySelectorAll<HTMLElement>('[data-slot="settings-nav-group-title"]'),
    );
    expect(headings.map((heading) => heading.textContent)).toEqual([
      "Profile & Preferences",
      "Models & Workspace",
      "Connections & Automation",
      "Devices & Data",
    ]);

    expect(nav.scrollWidth).toBeGreaterThan(nav.clientWidth);
    for (const heading of headings) {
      const bounds = heading.getBoundingClientRect();
      expect(bounds.width, heading.textContent ?? "").toBeGreaterThan(0);
      expect(bounds.height, heading.textContent ?? "").toBeGreaterThan(0);
      expect(bounds.height).toBeLessThanOrEqual(24);
    }
    expect(isWithinRail(nav, headings[0]!, "horizontal")).toBe(true);
    expect(nav.clientHeight).toBeLessThanOrEqual(62);
    expect(nav.scrollHeight).toBeLessThanOrEqual(nav.clientHeight + 1);
    const body = screen.container.querySelector<HTMLElement>('[data-slot="settings-scroll"]');
    expect(body?.clientHeight ?? 0).toBeGreaterThanOrEqual(height - 130);

    await screen.rerender(layout(420, height, "backup"));
    const backup = screen.getByRole("button", { name: "Backup & Restore" });
    await expect.poll(() => isWithinRail(nav, headings[3]!, "horizontal")).toBe(true);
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
    layout(420, 370, "devices", { section: "devices", row: "keyboard-shortcuts" }),
  );
  await expect
    .poll(() => document.activeElement?.getAttribute("data-settings-jump"))
    .toBe("keyboard-shortcuts");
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
  SETTINGS_NAVIGATION.flatMap((group) =>
    group.sections.map((section) => ({ width, id: section.id })),
  ),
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
  function Appearance() {
    const [preferences, setPreferences] = useState(() => presetPreferences("grove"));
    return (
      <GTProvider locale="en" translations={{ en: {} }}>
        <div
          data-exodus-shell=""
          data-ex-desktop=""
          data-exodus-theme="grove"
          style={{ width: 1080, height: 760 }}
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
  await choice("Dark · Ember").click();
  await expect.element(choice("Light · Celadon")).toHaveAttribute("aria-pressed", "true");
  await expect.element(choice("Dark · Ember")).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText("Interface font", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Monospace font", { exact: true })).toBeVisible();
  await screen.getByRole("switch", { name: "Wrap code" }).click();
  expect(edits).toContainEqual(expect.objectContaining({ wordWrap: false }));
});

it("searches bilingual destinations with the keyboard and lands on the control label, not the action", async () => {
  await using screen = await render(layout(980, 580, "profile"), { router: false });
  const search = screen.getByRole("searchbox", { name: "Search settings" });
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

it("keeps view search separate from connector settings and preserves it on return", async () => {
  await using screen = await render(layout(980, 650, "spaces"), { router: false });
  const search = screen.getByRole("searchbox", { name: "Search views" });
  await search.fill("gmail");
  const directory = screen.getByRole("region", { name: "Views in all spaces" });
  await expect.element(directory.getByText("No matching views")).toBeVisible();
  await expect.element(directory.getByText("External accounts")).not.toBeInTheDocument();
  await expect.element(directory.getByText("External MCP services")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Environment monitoring" }).click();
  await expect
    .element(screen.getByRole("heading", { name: "Environment monitoring" }))
    .toBeVisible();
  await expect.element(screen.getByText("External MCP services")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Spaces & Views" }).click();
  await expect.element(search).toHaveValue("gmail");
  await directory.getByRole("button", { name: "Clear filter" }).click();
  await expect.element(search).toHaveValue("");
});
