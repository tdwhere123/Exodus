import { GTProvider, useMessages } from "gt-react";
import { useSyncExternalStore } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { mapSpacesFromStore } from "~/domains/settings/connected/settingsProjection";
import { createSpacesController } from "~/domains/settings/connected/spacesController";
import { SettingsSurface } from "~/domains/settings/SettingsSurface";
import type { SettingsSurfaceProps } from "~/domains/settings/settingsTypes";
import zh from "~/i18n/translations/zh.json";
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
        onRestoreDefaultSpaces={controller.resetDefaultSpace}
        spaceNavigation={{
          sections: snapshot.effectiveLayout.navigation.sections,
          syncPending: snapshot.layoutSync === "pending",
          edit: controller.editNavigation,
        }}
        onMoveSpace={controller.moveSpace}
        onRenameSpace={controller.renameSpace}
        onDeleteSpace={controller.deleteSpace}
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

it("restores hidden groups by keyboard in Spaces & Views without opening the collapsed rail", async () => {
  await page.viewport(420, 820);
  const store = createSpaceStore({ storage: null });
  try {
    store.createSpace({ name: "Reading", mode: "current" });
    store.toggleNavigationExpanded();
    await using screen = await render(settings(store, "dark"), { router: false });
    const before = store.getSnapshot().activeSpaceId;
    expect(screen.container.querySelectorAll('[data-slot="space-sketch"]')).toHaveLength(2);
    await screen.getByRole("button", { name: "Move Reading up" }).click();
    expect(store.getSnapshot().spaces[0]?.id).toBe(before);
    expect(store.getSnapshot().activeSpaceId).toBe(before);
    expect(screen.container.querySelector("[data-view-catalog]")).toBeNull();
    await screen.getByRole("button", { name: "Move Rooms up" }).click();
    for (const name of ["Rooms", "Neighbors"]) await screen.getByRole("switch", { name }).click();
    expect(
      store.getSnapshot().effectiveLayout.navigation.sections?.map((s) => [s.id, s.visible]),
    ).toEqual([
      ["rooms", false],
      ["neighbors", false],
    ]);
    const rooms = screen.getByRole("switch", { name: "Rooms" });
    (rooms.element() as HTMLElement).focus();
    await userEvent.keyboard(" ");
    await expect.element(rooms).toHaveAttribute("aria-checked", "true");
    await screen.getByRole("button", { name: "Restore default navigation" }).click();
    expect(store.getSnapshot().effectiveLayout.navigation.sections).toBeUndefined();
    expect(store.getSnapshot().effectiveLayout.navigation.expanded).toBe(false);
    await screen.getByRole("button", { name: "Restore system default" }).click();
    expect(store.getSnapshot().activeSpace.isDefault).toBe(true);
  } finally {
    store.dispose();
  }
});
