import { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import * as Schema from "effect/Schema";
import { GTProvider, useMessages } from "gt-react";
import { useSyncExternalStore } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { mapSpacesFromStore } from "~/domains/settings/connected/settingsProjection";
import { createSpacesController } from "~/domains/settings/connected/spacesController";
import { SettingsSurface } from "~/domains/settings/SettingsSurface";
import type { SettingsSurfaceProps } from "~/domains/settings/settingsTypes";
import zh from "~/i18n/translations/zh.json";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { createSpaceStore, type SpaceStore } from "~/space/spaceStore";
import { resolveExodusThemeAttributes, type ExodusThemeId } from "~/ui/theme";
import { render } from "../../render";

const fixture = {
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
  models: {
    runtime: { version: "1.10.0", status: "healthy" },
    providers: [],
    availableModels: [],
    defaultModelId: "",
    reasoningEffort: "medium",
  },
  projects: { folders: [] },
  devices: {
    hostName: "Studio",
    hostAddress: "127.0.0.1:3773",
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
} satisfies Partial<SettingsSurfaceProps>;

const isResourceRefKind = Schema.is(ResourceRefKind);

const hostBundle = {
  label: "Studio",
  version: "0.1.0",
  apps: [
    { id: "documents", description: "Local document text extraction", access: ["attachments"] },
    { id: "source-control", description: "Read local changes", access: ["files", "processes"] },
  ],
} as const;

function CatalogSettings({
  store,
  theme,
}: {
  readonly store: SpaceStore;
  readonly theme: ExodusThemeId;
}) {
  const translate = useMessages();
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const controller = createSpacesController(store);
  return (
    <div
      {...resolveExodusThemeAttributes(theme)}
      data-ex-desktop=""
      data-testid="catalog-settings"
      style={{ width: "100vw", height: "100vh" }}
    >
      <SettingsSurface
        {...fixture}
        appearance={{ theme, typographyScale: "default", reducedMotion: true }}
        spaces={{
          ...mapSpacesFromStore(snapshot, store.registry, translate).spaces,
          hostBundle,
        }}
        defaultSection="spaces"
        onToggleViewCapability={(id, enabled) => {
          if (isResourceRefKind(id)) controller.setViewEnabled(id, enabled);
        }}
        onCopyDiagnostics={() => {}}
        onClose={() => {}}
      />
    </div>
  );
}

function settings(store: SpaceStore, theme: ExodusThemeId, locale: "en" | "zh" = "en") {
  return (
    <GTProvider locale={locale} translations={{ en: {}, zh }}>
      <CatalogSettings store={store} theme={theme} />
    </GTProvider>
  );
}

it("shows the scoped availability and keeps a changed switch focused without rewriting either Space", async () => {
  await page.viewport(1440, 900);
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const first = store.getSnapshot().activeSpaceId;
  store.createSpace({ name: "Reading", mode: "blank", activate: false });
  const spaces = store.getSnapshot().spaces;
  expect(store.registry.isEnabled("git")).toBe(true);

  await using screen = await render(settings(store, "ember"), { router: false });
  const directory = screen.getByRole("region", { name: "Views in all spaces" });
  const ratio = directory.getByRole("status");
  const views = store.registry.list().filter((manifest) => manifest.disableable);
  const on = views.filter((view) => store.registry.isEnabled(view.kind)).length;
  await expect.element(ratio).toHaveTextContent(`${on} of ${views.length} enabled`);
  const search = directory.getByRole("searchbox", { name: "Search capabilities or access" });

  await search.fill("git");
  // Searching narrows the result tabs, not the global count.
  await expect.element(ratio).toHaveTextContent(`${on} of ${views.length} enabled`);
  const tabs = directory.getByRole("tablist", { name: "Filter workspace views" });
  await tabs.getByRole("tab", { name: /^All/ }).click();
  await userEvent.keyboard("{ArrowRight}");
  await expect
    .element(tabs.getByRole("tab", { name: /^Enabled/ }))
    .toHaveAttribute("aria-selected", "true");

  const git = directory.getByRole("switch", { name: "Git Workbench" });
  await git.click();
  await expect.element(git).toHaveFocus();
  await expect.element(git).not.toBeChecked();
  await expect.element(ratio).toHaveTextContent(`${on - 1} of ${views.length} enabled`);
  expect(store.registry.isEnabled("git")).toBe(false);
  expect(store.getSnapshot().spaces).toBe(spaces);

  const second = spaces.find((space) => space.id !== first)!;
  expect(store.switchSpace(second.id)).toBe(true);
  await expect.element(git).not.toBeChecked();
  expect(store.registry.isEnabled("git")).toBe(false);
  await userEvent.keyboard(" ");
  await expect.element(git).toBeChecked();
  await expect.element(ratio).toHaveTextContent(`${on} of ${views.length} enabled`);
  expect(store.registry.isEnabled("git")).toBe(true);
  expect(store.getSnapshot().spaces).toBe(spaces);
});

it("keeps search, host readbacks and an honest empty state usable in a narrow dark Settings pane", async () => {
  await page.viewport(420, 820);
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  await using screen = await render(settings(store, "dark"), { router: false });
  const directory = screen.getByRole("region", { name: "Views in all spaces" });
  const search = directory.getByRole("searchbox", { name: "Search capabilities or access" });
  const scroll = screen.container.querySelector<HTMLElement>('[data-slot="settings-scroll"]')!;

  await expect.element(search).toBeVisible();
  expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth + 1);
  expect(directory.element().scrollWidth).toBeLessThanOrEqual(directory.element().clientWidth + 1);
  await search.fill("unmatched_404");
  await expect.element(directory.getByText("No matching views", { exact: true })).toBeVisible();
  expect(directory.element().querySelector('[role="switch"]')).toBeNull();
  await screen.getByRole("button", { name: "Clear filter" }).click();
  await expect.element(search).toHaveFocus();
  await expect.element(search).toHaveValue("");

  await search.fill("attachments");
  const host = screen.getByRole("region", { name: "Built into Studio" });
  await expect.element(host.getByText("May use: Attachments", { exact: true })).toBeVisible();
  expect(host.element().querySelector('[role="switch"]')).toBeNull();
  await expect
    .element(directory.getByText("No matching views", { exact: true }))
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(search).toHaveFocus();
});
