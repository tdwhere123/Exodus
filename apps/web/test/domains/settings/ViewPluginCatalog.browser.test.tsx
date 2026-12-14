import { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import * as Schema from "effect/Schema";
import { GTProvider, useMessages } from "gt-react";
import { useSyncExternalStore } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { mapSpacesFromStore } from "~/domains/settings/connected/settingsProjection";
import { createSpacesController } from "~/domains/settings/connected/spacesController";
import { ViewPluginCatalog } from "~/domains/settings/ViewPluginCatalog";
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

const PREVIEWED_VIEWS = [
  "git",
  "file",
  "diff",
  "pr",
  "observation",
  "workflow",
  "preview",
  "terminal",
  "device",
  "issue",
  "artifact",
] as const;

function previewStyle(view: HTMLElement) {
  return getComputedStyle(view.querySelector<HTMLElement>("[data-view-preview]")!).backgroundImage;
}

const variants = (["en", "zh"] as const).flatMap((locale) =>
  (["ember", "dark"] as const).map((theme) => ({ locale, theme })),
);

it.each(variants)(
  "decodes all eleven full-bleed product previews in $locale $theme",
  async ({ locale, theme }) => {
    const width = theme === "dark" ? 420 : 1440;
    const mode = theme === "dark" ? "dark" : "light";
    await page.viewport(width, theme === "dark" ? 820 : 1070);
    const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
    await using screen = await render(settings(store, theme, locale), { router: false });
    const directory = screen.getByRole("region", {
      name: locale === "zh" ? "全局视图" : "Views in all spaces",
      exact: true,
    });
    await expect.element(directory).toBeVisible();
    const root = directory.element();
    const previews = Array.from(root.querySelectorAll<HTMLElement>("[data-view-preview]"));
    expect(previews.map((preview) => preview.dataset.viewPreview)).toEqual(PREVIEWED_VIEWS);
    expect(root.querySelectorAll("[data-plugin-id]")).toHaveLength(11);
    expect(root.querySelector("[data-catalog-quiet-list]")).toBeNull();
    const scroller = screen.container.querySelector<HTMLElement>('[data-slot="settings-scroll"]')!;
    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth + 1);

    await Promise.all(
      previews.map(async (preview) => {
        const card = preview.closest("article")!;
        const style = getComputedStyle(preview);
        const url = new URL(style.backgroundImage.replace(/^url\("|"\)$/g, ""), document.baseURI);
        expect(url.origin).toBe(document.location.origin);
        expect(
          url.pathname.endsWith(`/${preview.dataset.viewPreview}-${locale}-${mode}.webp`),
        ).toBe(true);
        expect(style.backgroundSize).toBe("cover");
        expect(preview.getBoundingClientRect().width).toBeCloseTo(
          card.getBoundingClientRect().width,
          0,
        );
        const image = new Image();
        image.src = url.href;
        await image.decode();
        expect([image.naturalWidth, image.naturalHeight]).toEqual([680, 376]);
      }),
    );
    await expect
      .element(
        directory.getByText(
          locale === "zh"
            ? "查看对话交付结果及其版本。"
            : "View conversation deliverables and their versions.",
          { exact: true },
        ),
      )
      .toBeVisible();
  },
);

it("keeps a configurable view with no complete preview in a quiet row instead of inventing an image", async () => {
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ViewPluginCatalog
        capabilities={[
          { id: "git", name: "Git Workbench", enabled: true },
          { id: "unpictured-fixture", name: "Unpictured fixture", enabled: false },
        ]}
      />
    </GTProvider>,
    { router: false },
  );
  const directory = screen.getByRole("region", { name: "Views in all spaces", exact: true });
  await expect.element(directory.getByRole("heading", { name: "Other views" })).toBeVisible();
  const root = directory.element();
  expect(
    [...root.querySelectorAll<HTMLElement>("[data-view-preview]")].map(
      (x) => x.dataset.viewPreview,
    ),
  ).toEqual(["git"]);
  const quiet = root.querySelector<HTMLElement>("[data-catalog-quiet-list]")!;
  expect(quiet.querySelectorAll("[data-catalog-no-preview]")).toHaveLength(1);
  expect(quiet.querySelector("[data-view-preview]")).toBeNull();
  await expect
    .element(directory.getByRole("heading", { name: "Unpictured fixture" }))
    .toBeVisible();
  await expect
    .element(directory.getByRole("button", { name: "Add Unpictured fixture" }))
    .toBeDisabled();
});

it("persists only existing global availability, after a card-scoped confirmation", async () => {
  await page.viewport(1440, 900);
  const disk = new Map<string, string>();
  const storage = {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => {
      disk.set(key, value);
    },
  };
  const store = createSpaceStore({ storage, viewManifests: EXODUS_VIEW_MANIFESTS });
  const first = store.getSnapshot().activeSpaceId;
  store.createSpace({ name: "Reading", mode: "blank", activate: false });
  const spaces = store.getSnapshot().spaces;
  expect(store.registry.isEnabled("git")).toBe(true);

  await using screen = await render(settings(store, "ember"), { router: false });
  const directory = screen.getByRole("region", { name: "Views in all spaces" });
  const ratio = directory.getByRole("status");
  await expect.element(screen.getByText("Capabilities and access")).not.toBeInTheDocument();
  await expect.element(screen.getByText("External MCP services")).not.toBeInTheDocument();
  const views = store.registry.list().filter((manifest) => manifest.disableable);
  const on = views.filter((view) => store.registry.isEnabled(view.kind)).length;
  await expect.element(ratio).toHaveTextContent(`${on} of ${views.length} added`);
  const grid = directory.element().querySelector<HTMLElement>('[data-slot="view-store-grid"]')!;
  expect(getComputedStyle(grid).gridTemplateColumns.split(" ")).toHaveLength(3);
  const cards = Array.from(directory.element().querySelectorAll<HTMLElement>("[data-plugin-id]"));
  expect(cards).toHaveLength(11);
  expect(new Set(cards.map((node) => node.dataset.pluginId))).toEqual(
    new Set(views.map((v) => v.kind)),
  );
  const art = Array.from(grid.querySelectorAll<HTMLElement>("[data-view-preview]"));
  expect(art.map((node) => node.dataset.viewPreview)).toEqual(PREVIEWED_VIEWS);
  expect(art.every((node) => getComputedStyle(node).backgroundImage.includes(".webp"))).toBe(true);
  expect(directory.element().querySelector("[data-catalog-quiet-list]")).toBeNull();

  const search = directory.getByRole("searchbox", { name: "Search views" });
  const gitCard = cards.find((card) => card.dataset.pluginId === "git")!;
  const fileCard = cards.find((card) => card.dataset.pluginId === "file")!;
  const gitPreview = previewStyle(gitCard);
  const beforePreview = fileCard.getBoundingClientRect().height;
  const initialManage = directory.getByRole("button", { name: /^Git Workbench added/ });
  await initialManage.click();
  expect(gitCard.getBoundingClientRect().height).toBeGreaterThan(beforePreview);
  expect(fileCard.getBoundingClientRect().height).toBe(beforePreview);
  await userEvent.keyboard("{Escape}");
  await search.fill("git");
  await expect.element(ratio).toHaveTextContent(`${on} of ${views.length} added`);
  const tabs = directory.getByRole("tablist", { name: "Filter workspace views" });
  await tabs.getByRole("tab", { name: /^All/ }).click();
  await userEvent.keyboard("{ArrowRight}");
  await expect
    .element(tabs.getByRole("tab", { name: "Code" }))
    .toHaveAttribute("aria-selected", "true");

  const added = directory.getByRole("button", { name: /^Git Workbench added/ });
  await added.click();
  expect(store.registry.isEnabled("git")).toBe(true);
  await directory.getByRole("button", { name: "Remove from global views" }).click();
  await expect
    .element(directory.getByRole("button", { name: "Cancel", exact: true }))
    .toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(added).toHaveFocus();
  await expect.element(added).toHaveAttribute("aria-expanded", "false");
  expect(store.registry.isEnabled("git")).toBe(true);

  const addedFilter = tabs.getByRole("tab", { name: "Added", exact: true });
  await addedFilter.click();
  await added.click();
  await directory.getByRole("button", { name: "Remove from global views" }).click();
  await expect
    .element(directory.getByText(/Saved layouts and Bot permissions stay unchanged/))
    .toBeVisible();
  await directory.getByRole("button", { name: "Remove view", exact: true }).click();
  await expect.element(added).not.toBeInTheDocument();
  await expect.element(addedFilter).toHaveFocus();
  expect(store.registry.isEnabled("git")).toBe(false);
  expect(
    createSpaceStore({ storage, viewManifests: EXODUS_VIEW_MANIFESTS }).registry.isEnabled("git"),
  ).toBe(false);
  expect(store.getSnapshot().spaces).toBe(spaces);

  const second = spaces.find((space) => space.id !== first)!;
  expect(store.switchSpace(second.id)).toBe(true);
  await tabs.getByRole("tab", { name: "All", exact: true }).click();
  await userEvent.keyboard("{Tab}{Tab}");
  const add = directory.getByRole("button", { name: "Add Git Workbench" });
  await expect.element(add).toHaveFocus();
  expect(
    previewStyle(directory.element().querySelector<HTMLElement>('[data-plugin-id="git"]')!),
  ).toBe(gitPreview);
  await userEvent.keyboard(" ");
  await expect.element(added).toHaveFocus();
  await expect.element(ratio).toHaveTextContent(`${on} of ${views.length} added`);
  expect(
    createSpaceStore({ storage, viewManifests: EXODUS_VIEW_MANIFESTS }).registry.isEnabled("git"),
  ).toBe(true);
  expect(store.getSnapshot().spaces).toBe(spaces);
});

it("keeps full previews and view-only search usable in narrow dark Settings", async () => {
  await page.viewport(420, 820);
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  await using screen = await render(settings(store, "dark"), { router: false });
  const directory = screen.getByRole("region", { name: "Views in all spaces" });
  const search = directory.getByRole("searchbox", { name: "Search views" });
  const scroll = screen.container.querySelector<HTMLElement>('[data-slot="settings-scroll"]')!;

  await expect.element(search).toBeVisible();
  const grid = directory.element().querySelector<HTMLElement>('[data-slot="view-store-grid"]')!;
  expect(getComputedStyle(grid).gridTemplateColumns.split(" ")).toHaveLength(1);
  const firstCard = grid.querySelector<HTMLElement>("article")!;
  const picture = firstCard.querySelector<HTMLElement>("[data-catalog-preview-stage]")!;
  const action = firstCard.querySelector<HTMLElement>("[data-catalog-card-action]")!;
  const shot = picture.getBoundingClientRect();
  const preview = getComputedStyle(picture);
  expect(preview.backgroundSize).toBe("cover");
  const image = new Image();
  image.src = preview.backgroundImage.replace(/^url\("|"\)$/g, "");
  expect(new URL(image.src).pathname).toMatch(/git-en-dark\.webp$/);
  await image.decode();
  expect(image.naturalWidth).toBeGreaterThan(0);
  expect(shot.width).toBeCloseTo(firstCard.getBoundingClientRect().width, 0);
  expect(grid.querySelectorAll("[data-view-preview]")).toHaveLength(11);
  expect(directory.element().querySelector("[data-catalog-quiet-list]")).toBeNull();
  expect(action.getBoundingClientRect().top).toBeGreaterThan(shot.top + shot.height / 2);
  expect(action.getBoundingClientRect().bottom).toBeLessThan(shot.bottom);
  expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth + 1);
  expect(directory.element().scrollWidth).toBeLessThanOrEqual(directory.element().clientWidth + 1);
  await search.fill("unmatched_404");
  await expect.element(directory.getByText("No matching views", { exact: true })).toBeVisible();
  expect(directory.element().querySelector("[data-catalog-card-action]")).toBeNull();
  await screen.getByRole("button", { name: "Clear filter" }).click();
  await expect.element(search).toHaveFocus();
  await expect.element(search).toHaveValue("");

  // Host capabilities are present in the fixture, but this directory only searches views.
  for (const query of ["attachments", "Gmail", "MCP"]) {
    await search.fill(query);
    await expect.element(directory.getByText("No matching views", { exact: true })).toBeVisible();
    expect(directory.element().querySelector("[data-catalog-card-action]")).toBeNull();
    await expect
      .element(screen.getByRole("region", { name: "Built into Studio" }))
      .not.toBeInTheDocument();
    await expect
      .element(directory.getByText("External accounts", { exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(directory.getByText("External MCP services", { exact: true }))
      .not.toBeInTheDocument();
  }
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(search).toHaveFocus();
});
