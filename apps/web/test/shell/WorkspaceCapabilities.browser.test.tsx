import { AuthOrchestrationReadScope, AuthSettingsWriteScope } from "@exodus/contracts/access";
import { ManageSkillPackageCommand, type ManagedSkillPackage } from "@exodus/contracts/bot";
import { SkillId } from "@exodus/contracts/execution";
import { EntityVersion, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ExternalMcpChange, ExternalMcpServer } from "@exodus/contracts/protocol/mcp";
import { GTProvider } from "gt-react";
import { m } from "~/i18n/messages";
import zh from "~/i18n/translations/zh.json";
import type { ExodusThemeId } from "~/ui/theme";
import { useContext, useState, useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { ContactsRail } from "~/domains/relations/contacts/ContactsRail";
import { SettingsFocusBoundary } from "~/domains/settings/focus/SettingsFocusBoundary";
import { SpacesSettingsSection } from "~/domains/settings/WorkspaceSections";
import { buildWorkspaceDocking } from "~/shell/workspace/workspaceViewPool";
import { CompactNavigation } from "~/shell/CompactNavigation";
import { ExodusShell } from "~/shell/ExodusShell";
import { useWorkspaceSurfaceNavigation } from "~/shell/workspace/useWorkspaceSurfaceNavigation";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { createSpaceStore, type SpaceStore } from "~/space/spaceStore";
import {
  mainId,
  makeWorkspaceDomainState,
} from "../domains/conversation/conversationWorkspace.test-fixtures";
import { render } from "../render";

const env = EnvironmentId.make("studio");
const skill: ManagedSkillPackage = {
  skillId: SkillId.make("managed:reading"),
  name: "Reading guide",
  description: "Summarize supplied book notes.",
  release: "1.0",
  digest: "0".repeat(64),
  source: "local_markdown",
  enabled: false,
  supported: true,
  version: EntityVersion.make(1),
  updatedAt: "2026-12-13T12:00:00.000Z",
};
const originalService: ExternalMcpServer = {
  name: "Books",
  endpoint: "https://books.example/mcp",
  serverId: "books",
  version: 1,
  credentialProvider: null,
  state: "unchecked",
  checkedAt: null,
  validUntil: null,
  tools: [],
  grants: [],
};
const hostConfig = {
  environment: { label: "Studio", serverVersion: "0.1.0" },
  bundledApps: [{ id: "documents", description: "Document extraction", access: ["attachments"] }],
  managedSkillsSupported: true,
};
let enabledSettingsWrite: boolean;
let enabledRead: boolean;
let connected: boolean;
let managedPiPackagesSupported: boolean | undefined;
let managedSkills: Record<string, ManagedSkillPackage>;
let servers: ExternalMcpServer[];
let projectionRevision = 0;
const projectionListeners = new Set<() => void>();
const subscribeToProjection = (listener: () => void) => {
  projectionListeners.add(listener);
  return () => void projectionListeners.delete(listener);
};
const getProjectionRevision = () => projectionRevision;

const skillCommand = vi.fn(async () => ({
  _tag: "Success",
  value: {
    command: ManageSkillPackageCommand,
    outcome: { kind: "success", value: { skillId: skill.skillId, version: skill.version } },
  },
}));
const documentList = vi.fn(() => ({
  _tag: "Success",
  value: {
    kind: "catalog",
    extensions: [
      {
        id: "book.notes",
        installedDigest: "a".repeat(64),
        enabled: true,
        revision: 1,
        botIds: [],
        releases: [
          {
            title: "Notes index",
            source: "bundled",
            digest: "a".repeat(64),
            provides: { name: "books.index", major: 1 },
            navigation: true,
            preview: true,
            view: "lines",
            version: "1.0.0",
            withdrawn: false,
          },
        ],
      },
      {
        id: "book.watch",
        installedDigest: null,
        enabled: false,
        revision: 1,
        botIds: [],
        releases: [
          {
            title: "Watch titles",
            source: "local",
            digest: "b".repeat(64),
            provides: { name: "books.monitor", major: 1 },
            summary: true,
            version: "1.0.0",
            withdrawn: false,
          },
        ],
      },
    ],
  },
}));
const mcpList = vi.fn(() => ({ _tag: "Success", value: { servers } }));
const mcpChange = vi.fn((request: ExternalMcpChange) => {
  if (request.change.kind === "configure") {
    servers = [
      ...servers,
      {
        ...originalService,
        name: request.change.name,
        endpoint: request.change.endpoint,
        serverId: request.serverId,
      },
    ];
  }
  return { _tag: "Success", value: {} };
});

vi.mock("~/environments/environments", async (original) => ({
  ...(await original<typeof import("~/environments/environments")>()),
  useEnvironment: () => ({
    label: "Study",
    connection: { phase: connected ? "connected" : "offline" },
  }),
  useEnvironmentPresentation: () => ({
    presentation: {
      connection: { phase: connected ? "connected" : "offline" },
      serverConfig: { ...hostConfig, managedPiPackagesSupported },
    },
  }),
  useEnvironmentProviders: () => new Map(),
}));
vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<typeof import("~/environments/exodus")>()),
  useExodusDomainProjection: () => {
    useSyncExternalStore(subscribeToProjection, getProjectionRevision);
    return { status: "ready", state: { ...makeWorkspaceDomainState(), managedSkills } };
  },
  useExodusDispatchCommand: () => skillCommand,
}));
vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  useEnvironmentScope: (id: EnvironmentId | null, scope: string) =>
    id === env &&
    (scope !== AuthSettingsWriteScope || enabledSettingsWrite) &&
    (scope !== AuthOrchestrationReadScope || enabledRead),
}));
vi.mock("~/environments/server", async (original) => {
  const value = await original<typeof import("~/environments/server")>();
  const { Atom } = await import("effect/reactivity");
  const emptyConfig = Atom.make(null);
  return {
    ...value,
    serverEnvironment: { ...value.serverEnvironment, configValueAtom: () => emptyConfig },
  };
});
vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand:
    () =>
    async ({
      environmentId,
      input,
    }: {
      readonly environmentId: EnvironmentId;
      readonly input: Partial<ExternalMcpChange> & { action?: string };
    }) => {
      expect(environmentId).toBe(env);
      if (input.action === "list") return documentList();
      return input.change ? mcpChange(input as ExternalMcpChange) : mcpList();
    },
}));

function DraftActivity() {
  const [value, setValue] = useState("");
  return (
    <div>
      <input
        aria-label="Conversation draft"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <div data-testid="conversation-scroll" style={{ height: 200, overflowY: "auto" }}>
        <div style={{ height: 900 }}>Conversation history</div>
      </div>
    </div>
  );
}

const demoBots = [
  { key: "mira", name: "Mira", latest: "把刚才的资料放进了笔记" },
  { key: "ren", name: "Ren", latest: "读书间隙，有事叫我" },
  { key: "finn", name: "Finn", latest: null },
] as const;
const demoContacts = demoBots.map(({ key, name, latest }) => {
  const portrait = getNeighborAvatarById(key)?.headshot;
  return {
    id: key,
    displayName: name,
    bio: "",
    chatting: key === "mira",
    blockingReason: null,
    unreadCount: null,
    latestMessagePreview: latest,
    running: false,
    ...(portrait ? { portraitSrc: portrait.src, opticalCenter: portrait.opticalCenter } : {}),
  };
});
function RailContactsFixture({ store }: { readonly store: SpaceStore }) {
  const compact = useContext(CompactNavigation);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const collapsed = !(compact?.open ?? snapshot.effectiveLayout.navigation.expanded);
  return (
    <div data-relation="contacts-directory" data-collapsed={collapsed}>
      <div data-relation="contacts-content">
        <ContactsRail
          bots={demoContacts}
          rooms={[
            {
              id: "paper",
              displayName: "纸上工作台",
              members: demoContacts.slice(0, 2),
              coordinatorId: "mira",
              blockingReason: null,
              unreadCount: null,
              latestMessagePreview: "已收到",
              running: false,
            },
          ]}
          mainBotId="mira"
          selected={{ kind: "bot", id: "mira" }}
          collapsed={collapsed}
          onSelectBot={() => {}}
          onSelectRoom={() => {}}
          onCreateBot={() => {}}
          onCreateRoom={() => {}}
          onRevealSearch={() => {
            if (compact) compact.show();
            else if (collapsed) store.toggleNavigationExpanded();
          }}
        />
      </div>
    </div>
  );
}

function setupStore() {
  const store = createSpaceStore({
    storage: null,
    viewManifests: EXODUS_VIEW_MANIFESTS.map((manifest) => {
      if (manifest.kind === "conversation")
        return { ...manifest, load: async () => ({ default: DraftActivity }) };
      if (manifest.kind === "contacts")
        return {
          ...manifest,
          load: async () => ({ default: () => <RailContactsFixture store={store} /> }),
        };
      return manifest;
    }),
  });
  return store;
}

function Workspace({
  store,
  theme,
  locale,
}: {
  readonly store: SpaceStore;
  readonly theme: ExodusThemeId;
  readonly locale: "en" | "zh";
}) {
  const { openViews, settingsRoute, setSettingsSection, shellSurfaceProps } =
    useWorkspaceSurfaceNavigation(env, false, store);
  return (
    <GTProvider locale={locale} translations={{ en: {}, zh }}>
      <div style={{ height: "100vh", width: "100vw" }}>
        <ExodusShell
          store={store}
          theme={theme}
          activeConversationId={mainId}
          {...shellSurfaceProps}
          freeformDocking={{
            ...buildWorkspaceDocking(null, store.registry, m),
            onManageViews: openViews,
          }}
          renderSettingsOverlay={() => (
            <SettingsFocusBoundary onClose={() => setSettingsSection(null)}>
              <SpacesSettingsSection spaces={{ spaces: [] }} onManageViews={openViews} />
              <p data-testid="settings-route">
                {typeof settingsRoute === "string" ? settingsRoute : settingsRoute?.section}
              </p>
              <button type="button" onClick={() => setSettingsSection(null)}>
                Back from settings
              </button>
            </SettingsFocusBoundary>
          )}
        />
      </div>
    </GTProvider>
  );
}

function renderWorkspace({
  store = setupStore(),
  allowSettingsWrite = true,
  allowRead = true,
  hostConnected = true,
  piPackagesSupported,
  seededSkill = true,
  theme = "ember",
  locale = "en",
}: {
  store?: SpaceStore;
  allowSettingsWrite?: boolean;
  allowRead?: boolean;
  hostConnected?: boolean;
  piPackagesSupported?: boolean;
  seededSkill?: boolean;
  theme?: ExodusThemeId;
  locale?: "en" | "zh";
} = {}) {
  enabledSettingsWrite = allowSettingsWrite;
  enabledRead = allowRead;
  connected = hostConnected;
  managedPiPackagesSupported = piPackagesSupported;
  managedSkills = seededSkill ? { [skill.skillId]: skill } : {};
  servers = [originalService];
  skillCommand.mockClear();
  mcpList.mockClear();
  documentList.mockClear();
  mcpChange.mockClear();
  return render(<Workspace store={store} theme={theme} locale={locale} />, { router: false });
}

it("aligns the profile with navigation and keeps the settings and extensions labels separate", async () => {
  await page.viewport(1120, 680);
  await using screen = await renderWorkspace({ locale: "zh" });
  const settings = screen.getByRole("button", { name: "设置", exact: true });
  const extensions = screen.getByRole("button", { name: "扩展", exact: true });
  const left = settings.element() as HTMLButtonElement;
  const right = extensions.element() as HTMLButtonElement;
  const cluster = left.parentElement!;
  const leftGlyph = left.querySelector("[data-ex-cluster-glyph]")!;
  const rightGlyph = right.querySelector("[data-ex-cluster-glyph]")!;
  const leftWord = left.querySelector<HTMLElement>("[data-ex-cluster-word]")!;
  const rightWord = right.querySelector<HTMLElement>("[data-ex-cluster-word]")!;
  const centerX = (element: Element) => {
    const box = element.getBoundingClientRect();
    return box.left + box.width / 2;
  };
  const initial = cluster.getBoundingClientRect().toJSON();
  const trueSearch = '[data-ex-nav-rail] [data-relation="contacts-search"] button svg';
  await vi.waitFor(() => expect(screen.container.querySelector(trueSearch)).not.toBeNull());
  const searchMark = screen.container.querySelector(trueSearch)!;
  const profile = screen.getByTestId("shell-cluster-profile").element();
  expect(centerX(profile)).toBe(centerX(searchMark));
  expect(profile.getBoundingClientRect().right).toBeLessThan(left.getBoundingClientRect().left);
  const origin = centerX(leftGlyph);
  const idleExt = centerX(rightGlyph);
  const expectNames = async (which: "settings" | "capabilities" | null) => {
    const visibleLeft = which === "settings",
      visibleRight = which === "capabilities";
    expect(getComputedStyle(leftWord).visibility).toBe(visibleLeft ? "visible" : "hidden");
    expect(getComputedStyle(rightWord).visibility).toBe(visibleRight ? "visible" : "hidden");
    await expect
      .poll(
        () => [
          cluster.dataset.reveal,
          getComputedStyle(leftWord).opacity,
          getComputedStyle(rightWord).opacity,
        ],
        { timeout: 1600 },
      )
      .toEqual([which ?? undefined, visibleLeft ? "1" : "0", visibleRight ? "1" : "0"]);
    expect(cluster.getBoundingClientRect().toJSON()).toEqual(initial);
    expect(centerX(leftGlyph)).toBe(origin);
  };
  expect(left.nextElementSibling).toBe(right);
  expect(idleExt - origin).toBe(38);
  expect(left.getBoundingClientRect().width).toBe(34);
  expect(right.getBoundingClientRect().width).toBe(34);
  expect(left.getBoundingClientRect().height).toBeGreaterThanOrEqual(28);
  expect(right.getBoundingClientRect().left - left.getBoundingClientRect().right).toBe(4);
  const mark = right.querySelector("svg[data-ex-extension-mark]")!;
  expect(mark.getBoundingClientRect().width).toBe(17);
  expect(mark.getBoundingClientRect().width).toBe(
    left.querySelector("svg")?.getBoundingClientRect().width,
  );
  expect(mark.getAttribute("stroke")).toBe("currentColor");
  await expectNames(null);

  await userEvent.hover(settings);
  await expectNames("settings");
  await expect.poll(() => left.getBoundingClientRect().width).toBeGreaterThan(58);
  expect(leftWord.getBoundingClientRect().left).toBeGreaterThan(
    leftGlyph.getBoundingClientRect().right,
  );
  const settingsEnd = right.getBoundingClientRect().right;
  const tracks: number[] = [];
  let sampling = true;
  const sample = () => {
    if (!sampling) return;
    tracks.push(right.getBoundingClientRect().right);
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  try {
    await userEvent.hover(extensions);
    await expectNames("capabilities");
  } finally {
    sampling = false;
  }
  expect(tracks.length).toBeGreaterThan(1);
  for (const end of tracks) expect(Math.abs(end - settingsEnd)).toBeLessThan(0.75);
  expect(rightWord.getBoundingClientRect().left).toBeGreaterThan(
    rightGlyph.getBoundingClientRect().right,
  );
  await expect
    .element(page.getByRole("tooltip", { name: "扩展", exact: true }))
    .not.toBeInTheDocument();
  await userEvent.hover(settings);
  await userEvent.hover(extensions);
  await userEvent.hover(settings);
  await expectNames("settings");

  const draft = screen.getByRole("textbox", { name: "Conversation draft" });
  await userEvent.hover(draft);
  await expectNames(null);
  screen.container.querySelector<HTMLElement>("[data-ex-navigation-toggle]")!.focus();
  for (let i = 0; i < 24 && document.activeElement !== left; i++) await userEvent.keyboard("{Tab}");
  await expect.element(settings).toHaveFocus();
  await expectNames("settings");
  await userEvent.keyboard("{Tab}");
  await expect.element(extensions).toHaveFocus();
  await expectNames("capabilities");
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(settings).toHaveFocus();
  await expectNames("settings");
  await userEvent.keyboard("{Escape}");
  await expectNames(null);
  await expect.element(settings).toHaveFocus();

  await userEvent.keyboard("{Tab}");
  await userEvent.keyboard("{Enter}");
  const directory = screen.getByRole("dialog", { name: "扩展", exact: true });
  await expect.element(directory.getByRole("tab", { name: "发现", exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(directory).not.toBeInTheDocument();
  await expect.element(extensions).toHaveFocus();
  await draft.click();
  await expectNames(null);
  await settings.click();
  await expect.element(screen.getByRole("dialog", { name: "工作区设置" })).toBeVisible();
  await expect.element(screen.getByTestId("settings-route")).toHaveTextContent("account");
});

it("opens the profile from the folded rail even when the avatar is unknown", async () => {
  await page.viewport(1120, 680);
  await using screen = await renderWorkspace();
  await screen.getByRole("button", { name: "Collapse navigation", exact: true }).click();
  const profile = screen.getByRole("button", { name: "My profile", exact: true });
  const settings = screen.getByTestId("shell-cluster-settings").element();
  expect(profile.element().querySelector("svg")).not.toBeNull();
  expect(profile.element().getBoundingClientRect().bottom).toBeLessThan(
    settings.getBoundingClientRect().top,
  );
  await profile.click();
  await expect.element(screen.getByTestId("settings-route")).toHaveTextContent("profile");
});

it("keeps the folded entry legible on keyboard focus and respects the app's motion preference", async () => {
  await page.viewport(1120, 680);
  const html = document.documentElement;
  const prior = html.getAttribute("data-ex-reduced-motion");
  html.setAttribute("data-ex-reduced-motion", "true");
  try {
    await using screen = await renderWorkspace();
    await screen.getByRole("button", { name: "Collapse navigation", exact: true }).click();
    const extension = screen.getByRole("button", { name: "Extensions", exact: true });
    const left = extension.element() as HTMLButtonElement;
    const right = screen.getByRole("button", { name: "Settings", exact: true }).element();
    const group = left.parentElement!;
    expect(group.dataset.expanded).toBe("false");
    const rail = left.closest<HTMLElement>("[data-ex-nav-rail]")!;
    expect(group.getBoundingClientRect().left).toBeGreaterThanOrEqual(
      rail.getBoundingClientRect().left,
    );
    expect(group.getBoundingClientRect().right).toBeLessThanOrEqual(
      rail.getBoundingClientRect().right,
    );
    expect(group.scrollWidth).toBeLessThanOrEqual(group.clientWidth);
    expect(left.getBoundingClientRect().width).toBeGreaterThanOrEqual(28);
    expect(right.getBoundingClientRect().bottom).toBeLessThan(left.getBoundingClientRect().top);
    const label = left.querySelector<HTMLElement>("[data-ex-cluster-word]")!;
    expect(label.querySelector('[data-ex-cluster-label="short"]')?.textContent).toBe("Ext.");
    expect(getComputedStyle(label).opacity).toBe("0");
    for (let i = 0; i < 24 && document.activeElement !== left; i++)
      await userEvent.keyboard("{Tab}");
    await expect.element(extension).toHaveFocus();
    await expect.poll(() => getComputedStyle(label).opacity, { timeout: 900 }).toEqual("1");
    expect(
      getComputedStyle(label)
        .transitionDuration.split(",")
        .every((value) => value.trim() === "0s"),
    ).toBe(true);
    await userEvent.keyboard("{Escape}");
    expect(getComputedStyle(label).opacity).toBe("0");
    await expect.element(extension).toHaveFocus();
    await extension.click();
    await expect
      .element(screen.getByRole("dialog", { name: "Extensions", exact: true }))
      .toBeVisible();
  } finally {
    if (prior === null) html.removeAttribute("data-ex-reduced-motion");
    else html.setAttribute("data-ex-reduced-motion", prior);
  }
});

it("opens discovery independently and returns to the same draft, scroll and saved layout", async () => {
  await page.viewport(1440, 900);
  const store = setupStore();
  await using screen = await renderWorkspace({ store });
  const draft = screen.getByRole("textbox", { name: "Conversation draft" });
  await draft.fill("未发送的草稿");
  const original = draft.element() as HTMLInputElement;
  original.setSelectionRange(1, 4);
  const scroller = screen.getByTestId("conversation-scroll").element();
  scroller.scrollTop = 135;
  const saved = store.getSnapshot().activeSpace.saved;

  const extensions = screen.getByRole("button", { name: "Extensions", exact: true });
  await expect.element(screen.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  expect(extensions.element().parentElement).toBe(
    screen.getByTestId("shell-cluster-settings").element().parentElement,
  );
  (extensions.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Enter}");
  const dialog = screen.getByRole("dialog", { name: "Extensions", exact: true });
  await expect.element(dialog.getByRole("heading", { name: "Extensions" })).toHaveFocus();
  await expect
    .element(dialog.getByRole("tab", { name: "Discover" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(dialog.getByRole("button", { name: /Local Skills/ })).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: /External MCP/ })).toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: /Document extensions.*Local catalog/ }))
    .toBeVisible();
  await expect.element(dialog.getByText("Mobile Devices", { exact: true })).not.toBeInTheDocument();
  await expect.element(dialog.getByText("Reading guide", { exact: true })).not.toBeInTheDocument();
  expect(mcpList).not.toHaveBeenCalled();
  expect(skillCommand).not.toHaveBeenCalled();
  expect(mcpChange).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(extensions).toHaveFocus();
  expect(draft.element()).toBe(original);
  await expect.element(draft).toHaveValue("未发送的草稿");
  expect([original.selectionStart, original.selectionEnd]).toEqual([1, 4]);
  expect(scroller.scrollTop).toBe(135);
  expect(store.getSnapshot().activeSpace.saved).toBe(saved);
  expect(store.getSnapshot().temporaryStack).toHaveLength(0);
});

it("filters real releases by view and automation without discovery, installation or granting", async () => {
  await page.viewport(1080, 760);
  await using screen = await renderWorkspace({});
  await screen.getByRole("button", { name: "Extensions", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Extensions" });
  const notes = dialog.getByRole("article", { name: "Notes index" });
  const watch = dialog.getByRole("article", { name: "Watch titles" });
  await expect.element(notes).toBeVisible();
  await expect.element(watch).toBeVisible();
  await dialog.getByRole("button", { name: "Views", exact: true }).click();
  await expect.element(notes).toBeVisible();
  await expect.element(watch).not.toBeInTheDocument();
  const search = dialog.getByRole("searchbox");
  await search.fill("books.index");
  await expect.element(notes).toBeVisible();
  await search.fill("");
  await dialog.getByRole("button", { name: "Automations", exact: true }).click();
  await expect.element(notes).not.toBeInTheDocument();
  await expect.element(watch).toBeVisible();
  expect(documentList).toHaveBeenCalledTimes(1);
  expect(mcpList).not.toHaveBeenCalled();
  expect(skillCommand).not.toHaveBeenCalled();
});

it("filters and previews at 420px without mutating the workspace or losing search and focus", async () => {
  await page.viewport(420, 820);
  const store = setupStore();
  await using screen = await renderWorkspace({ store, theme: "dark" });
  const nav = screen.getByRole("button", { name: "Expand navigation", exact: true });
  await nav.click();
  const extensions = screen.getByRole("button", { name: "Extensions", exact: true });
  expect(extensions.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(28);
  await extensions.click();
  const dialog = screen.getByRole("dialog", { name: "Extensions" });
  const search = dialog.getByRole("searchbox", { name: "Search extensions" });
  await search.fill("skill.md");
  const card = dialog.getByRole("button", { name: /Local Skills/ });
  await expect.element(card).toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: /Document extensions/ }))
    .not.toBeInTheDocument();
  await card.click();
  await expect.element(dialog.getByRole("heading", { name: "Local Skills" })).toHaveFocus();
  await expect.element(dialog.getByRole("button", { name: "Install SKILL.md" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).toBeVisible();
  await expect.element(card).toHaveFocus();
  await expect.element(search).toHaveValue("skill.md");

  await dialog.getByRole("button", { name: "Plugins", exact: true }).click();
  await expect.element(dialog.getByText("No matching extensions.", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Clear search" }).click();
  await dialog.getByRole("button", { name: /Document extensions/ }).click();
  await expect.element(dialog.getByRole("heading", { name: "Document extensions" })).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: /Install/ })).not.toBeInTheDocument();
  const surface = screen.getByTestId("workspace-capabilities").element();
  expect(surface.scrollWidth).toBeLessThanOrEqual(surface.clientWidth + 1);
  expect(store.registry.isEnabled("device")).toBe(false);
  expect(skillCommand).not.toHaveBeenCalled();
  expect(mcpList).not.toHaveBeenCalled();
  expect(mcpChange).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Back to workspace" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(nav).toHaveFocus();
});

it.each([undefined, false, true])(
  "offers plugin review only with explicit Pi package support (%s)",
  async (supported) => {
    await page.viewport(1440, 900);
    await using screen = await renderWorkspace(
      supported === undefined ? {} : { piPackagesSupported: supported },
    );
    await screen.getByRole("button", { name: "Extensions", exact: true }).click();
    const dialog = screen.getByRole("dialog", { name: "Extensions" });
    await dialog.getByRole("button", { name: /do-it-pi/ }).click();
    const review = dialog.getByRole("button", { name: "Review plugin folder", exact: true });
    const coreOnly = dialog.getByRole("button", { name: "Use only the core Skill" });
    const reviewCore = dialog.getByRole("button", { name: "Review on this device" });
    if (supported) {
      await expect.element(review).toBeEnabled();
      await coreOnly.click();
      await expect.element(reviewCore).toBeEnabled();
      await review.click();
      await expect.element(coreOnly).toBeEnabled();
      await expect.element(reviewCore).not.toBeInTheDocument();
    } else {
      await expect.element(reviewCore).toBeEnabled();
      await expect.element(review).not.toBeInTheDocument();
      await expect.element(coreOnly).not.toBeInTheDocument();
    }
    expect(skillCommand).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "keeps Pi package cleanup when the Host or package lacks support (Host %s)",
  async (piPackagesSupported) => {
    await page.viewport(1440, 900);
    await using screen = await renderWorkspace({ piPackagesSupported });
    const plugin: ManagedSkillPackage = {
      ...skill,
      source: "pi_package",
      supported: !piPackagesSupported,
      enabled: true,
    };
    managedSkills = { [skill.skillId]: plugin };
    await screen.getByRole("button", { name: "Extensions", exact: true }).click();
    const dialog = screen.getByRole("dialog", { name: "Extensions" });
    await dialog.getByRole("button", { name: /Local Skills/ }).click();
    await expect.element(dialog.getByRole("button", { name: "Install SKILL.md" })).toBeEnabled();
    await expect.element(dialog.getByRole("button", { name: "Disable" })).toBeEnabled();
    await expect.element(dialog.getByRole("button", { name: "Remove" })).toBeEnabled();
    await expect.element(dialog.getByRole("button", { name: "Update" })).not.toBeInTheDocument();
    managedSkills = { [skill.skillId]: { ...plugin, enabled: false } };
    projectionRevision += 1;
    projectionListeners.forEach((listener) => listener());
    await expect.element(dialog.getByRole("button", { name: "Disable" })).not.toBeInTheDocument();
    await expect.element(dialog.getByRole("button", { name: "Enable" })).not.toBeInTheDocument();
    await expect.element(dialog.getByRole("button", { name: "Remove" })).toBeEnabled();
  },
);

it("reuses the original Host skill installation and waits for the actual readback", async () => {
  await page.viewport(1440, 900);
  await using screen = await renderWorkspace({ seededSkill: false });
  await screen.getByRole("button", { name: "Extensions", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Extensions" });
  await dialog.getByRole("button", { name: /Local Skills/ }).click();
  await expect.element(dialog.getByRole("heading", { name: "Local Skills" })).toHaveFocus();
  expect(skillCommand).not.toHaveBeenCalled();
  expect(mcpList).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Install SKILL.md" }).click();
  const markdown =
    "---\nname: reading-guide\ndescription: Read notes\n---\nSummarize only supplied notes.";
  await userEvent.upload(
    dialog.getByLabelText("Choose SKILL.md"),
    new File([markdown], "SKILL.md", { type: "text/markdown" }),
  );
  await dialog.getByRole("button", { name: "Install", exact: true }).click();
  await expect.poll(() => skillCommand.mock.calls.length).toBe(1);
  expect(skillCommand).toHaveBeenCalledExactlyOnceWith(
    env,
    expect.objectContaining({
      command: ManageSkillPackageCommand,
      payload: { operation: "install", document: markdown },
    }),
  );
  await expect
    .element(dialog.getByText("Waiting for the host to update the skill list…"))
    .toBeVisible();
  await expect.element(dialog.getByText("Reading guide", { exact: true })).not.toBeInTheDocument();
  managedSkills = { [skill.skillId]: skill };
  projectionRevision += 1;
  projectionListeners.forEach((listener) => listener());
  await expect.element(dialog.getByText("Reading guide", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Disabled", { exact: true })).toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: /Mira.*Manage/ }))
    .not.toBeInTheDocument();

  await userEvent.keyboard("{Escape}");
  await dialog.getByRole("tab", { name: "Installed & connected" }).click();
  await expect.element(dialog.getByText("Reading guide", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Installed · disabled")).toBeVisible();
});

it("renders the actual Host inventory and exposes no automatic writes, tool calls or Bot grants", async () => {
  await page.viewport(1440, 930);
  await using screen = await renderWorkspace();
  await screen.getByRole("button", { name: "Extensions", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Extensions", exact: true });
  await dialog.getByRole("tab", { name: "Installed & connected" }).click();
  await expect.element(dialog.getByText("Reading guide", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Installed · disabled")).toBeVisible();
  await expect.element(dialog.getByText("Books", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Saved · not checked")).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Add service" })).not.toBeInTheDocument();
  await expect.element(dialog.getByText("Tool permissions")).not.toBeInTheDocument();
  await dialog.getByRole("button", { name: /Books.*not checked/ }).click();
  await expect.element(dialog.getByRole("heading", { name: "Books" })).toHaveFocus();
  await expect
    .element(dialog.getByText("Finding tools does not authorize a neighbor to run them."))
    .toBeVisible();
  expect(skillCommand).not.toHaveBeenCalled();
  expect(mcpChange).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog.getByRole("button", { name: /Books.*not checked/ })).toHaveFocus();
  managedSkills = {};
  projectionRevision += 1;
  projectionListeners.forEach((listener) => listener());
  await expect.element(dialog.getByText("Reading guide", { exact: true })).not.toBeInTheDocument();
  await expect.element(dialog.getByText("No local skills installed")).toBeVisible();
});

it("uses the existing MCP connection form and only changes Host state after an explicit save", async () => {
  await page.viewport(1400, 850);
  await using screen = await renderWorkspace();
  await screen.getByRole("button", { name: "Extensions", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Extensions" });
  await dialog.getByRole("button", { name: /External MCP/ }).click();
  await expect
    .element(dialog.getByRole("heading", { name: "MCP connections", exact: true }))
    .toHaveFocus();
  expect(mcpChange).not.toHaveBeenCalled();

  await dialog.getByRole("button", { name: "Add service", exact: true }).click();
  await dialog.getByLabelText("Service name").fill("Paper");
  await dialog.getByLabelText("MCP endpoint").fill("https://paper.example/mcp");
  await dialog.getByRole("button", { name: "Save service", exact: true }).click();
  await expect.element(dialog.getByText("Paper", { exact: true })).toBeVisible();
  expect(mcpChange).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      expectedVersion: 0,
      change: {
        kind: "configure",
        name: "Paper",
        endpoint: "https://paper.example/mcp",
        credential: null,
      },
    }),
  );
  await userEvent.keyboard("{Escape}");
  await dialog.getByRole("tab", { name: "Installed & connected" }).click();
  await expect.element(dialog.getByText("Paper", { exact: true })).toBeVisible();
});

it("shows read-only installed packages without requesting privileged MCP reads or writes", async () => {
  await page.viewport(1100, 880);
  await using screen = await renderWorkspace({ allowSettingsWrite: false });
  await screen.getByRole("button", { name: "Extensions", exact: true }).click();
  await expect.poll(() => documentList.mock.calls.length).toBe(1);
  const dialog = screen.getByRole("dialog", { name: "Extensions" });
  await dialog.getByRole("tab", { name: "Installed & connected" }).click();
  await expect
    .element(dialog.getByText("Managing MCP services requires host settings access."))
    .toBeVisible();
  await expect.element(dialog.getByText("Reading guide", { exact: true })).toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: "Open MCP connections" }))
    .not.toBeInTheDocument();
  expect(mcpList).not.toHaveBeenCalled();
  expect(mcpChange).not.toHaveBeenCalled();
  expect(skillCommand).not.toHaveBeenCalled();
});

it("does not load installed packages without read access", async () => {
  await using screen = await renderWorkspace({ allowSettingsWrite: false, allowRead: false });
  await screen.getByRole("button", { name: "Extensions", exact: true }).click();
  await expect
    .element(screen.getByText("Viewing installed packages requires Host read access."))
    .toBeVisible();
  expect(documentList).not.toHaveBeenCalled();
});

it("uses a disconnected state rather than displaying cached data from another Host", async () => {
  await page.viewport(1440, 900);
  await using screen = await renderWorkspace({ hostConnected: false });
  await screen.getByRole("button", { name: "Extensions", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Extensions" });
  await dialog.getByRole("tab", { name: "Installed & connected" }).click();
  await expect
    .element(dialog.getByText("Connect a host to manage its skills and MCP services."))
    .toBeVisible();
  await expect.element(dialog.getByText("Books", { exact: true })).not.toBeInTheDocument();
  await expect.element(dialog.getByText("Reading guide", { exact: true })).not.toBeInTheDocument();
  expect(mcpList).not.toHaveBeenCalled();
});

it("browses official views, previews Git and uses the shared workspace switch only on confirmation", async () => {
  await page.viewport(1040, 760);
  const store = setupStore();
  await using screen = await renderWorkspace({ store });
  await screen.getByRole("button", { name: "Extensions", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Extensions" });
  await dialog.getByRole("button", { name: "Browse all views" }).click();
  const git = dialog.getByRole("button", { name: /Git Workbench/ });
  await git.click();
  await expect.element(dialog.getByRole("heading", { name: "Git Workbench" })).toHaveFocus();
  expect(screen.container.querySelector('[data-view-preview="git"]')).not.toBeNull();
  expect(store.registry.isEnabled("git")).toBe(true);
  await dialog.getByRole("button", { name: "Remove from workspace" }).click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(store.registry.isEnabled("git")).toBe(true);
  await dialog.getByRole("button", { name: "Remove from workspace" }).click();
  await dialog.getByRole("button", { name: "Confirm removal" }).click();
  expect(store.registry.isEnabled("git")).toBe(false);
  await dialog.getByRole("button", { name: "Add view", exact: true }).click();
  expect(store.registry.isEnabled("git")).toBe(true);
  await userEvent.keyboard("{Escape}");
  await expect.element(git).toHaveFocus();
  expect(mcpList).not.toHaveBeenCalled();
  expect(skillCommand).not.toHaveBeenCalled();
});

it.each(["settings", "pane"])(
  "opens Extensions directly on Views from %s without changing space",
  async (entry) => {
    await page.viewport(1120, 720);
    const store = setupStore();
    await using screen = await renderWorkspace({ store });
    const before = store.getSnapshot();
    if (entry === "settings") {
      await screen.getByTestId("shell-cluster-settings").click();
      await screen.getByRole("button", { name: "Manage views" }).click();
    } else {
      await screen.getByTestId("connected-tab-add").first().click();
      await page.getByRole("menuitem", { name: "More views" }).click();
    }
    const dialog = screen.getByRole("dialog", { name: "Extensions" });
    await expect.element(dialog.getByRole("button", { name: /Git Workbench/ })).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Browse all views" }))
      .not.toBeInTheDocument();
    expect(store.getSnapshot().activeSpaceId).toBe(before.activeSpaceId);
    expect(store.getSnapshot().effectiveLayout).toEqual(before.effectiveLayout);
  },
);
