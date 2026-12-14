import { AuthSettingsWriteScope } from "@exodus/contracts/access";
import { ManageSkillPackageCommand, type ManagedSkillPackage } from "@exodus/contracts/bot";
import { SkillId } from "@exodus/contracts/execution";
import { EntityVersion, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ExternalMcpChange, ExternalMcpServer } from "@exodus/contracts/protocol/mcp";
import { GTProvider } from "gt-react";
import { useState, useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { SettingsFocusBoundary } from "~/domains/settings/focus/SettingsFocusBoundary";
import { ExodusShell } from "~/shell/ExodusShell";
import { useWorkspaceSurfaceNavigation } from "~/shell/workspace/useWorkspaceSurfaceNavigation";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { createSpaceStore, type SpaceStore } from "~/space/spaceStore";
import {
  botId,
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
let connected: boolean;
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
  useEnvironmentPresentation: () => ({
    presentation: {
      connection: { phase: connected ? "connected" : "offline" },
      serverConfig: hostConfig,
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
    id === env && (scope !== AuthSettingsWriteScope || enabledSettingsWrite),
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
      readonly input: Partial<ExternalMcpChange>;
    }) => {
      expect(environmentId).toBe(env);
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

function setupStore() {
  return createSpaceStore({
    storage: null,
    viewManifests: EXODUS_VIEW_MANIFESTS.map((manifest) => {
      if (manifest.kind === "conversation")
        return { ...manifest, load: async () => ({ default: DraftActivity }) };
      if (manifest.kind === "contacts")
        return { ...manifest, load: async () => ({ default: () => <p>Neighbors</p> }) };
      return manifest;
    }),
  });
}

function Workspace({ store }: { readonly store: SpaceStore }) {
  const [managedBot, setManagedBot] = useState("");
  const { settingsRoute, settingsSection, setSettingsSection, capabilitySurface } =
    useWorkspaceSurfaceNavigation(env, store, false, setManagedBot);
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ height: "100vh", width: "100vw" }}>
        <ExodusShell
          store={store}
          theme="ember"
          activeConversationId={mainId}
          {...capabilitySurface}
          settingsOpen={settingsSection !== null}
          onSettingsOpenChange={(open) => setSettingsSection(open ? "profile" : null)}
          renderSettingsOverlay={() => (
            <SettingsFocusBoundary onClose={() => setSettingsSection(null)}>
              <p>{typeof settingsRoute === "object" && settingsRoute?.row}</p>
              <button type="button" onClick={() => setSettingsSection(null)}>
                Back from settings
              </button>
            </SettingsFocusBoundary>
          )}
        />
        <output data-testid="managed-bot" hidden>
          {managedBot}
        </output>
      </div>
    </GTProvider>
  );
}

function renderWorkspace({
  store = setupStore(),
  allowSettingsWrite = true,
  hostConnected = true,
  seededSkill = true,
}: {
  store?: SpaceStore;
  allowSettingsWrite?: boolean;
  hostConnected?: boolean;
  seededSkill?: boolean;
} = {}) {
  enabledSettingsWrite = allowSettingsWrite;
  connected = hostConnected;
  managedSkills = seededSkill ? { [skill.skillId]: skill } : {};
  servers = [originalService];
  skillCommand.mockClear();
  mcpList.mockClear();
  mcpChange.mockClear();
  return render(<Workspace store={store} />, { router: false });
}

it("opens the independent directory by keyboard and returns to the same draft and saved layout", async () => {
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
  const capabilities = screen.getByRole("button", { name: "Capabilities", exact: true });
  const settings = screen.getByRole("button", { name: "Settings", exact: true });
  await expect.element(settings).toBeVisible();
  (capabilities.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Enter}");
  const dialog = screen.getByRole("dialog", { name: "Capabilities", exact: true });
  await expect.element(dialog.getByRole("heading", { name: "Capabilities" })).toHaveFocus();
  await expect
    .element(dialog.getByRole("tab", { name: "Connected capabilities" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(dialog.getByText("Reading guide", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Books", { exact: true })).toBeVisible();
  await expect.element(dialog.getByRole("region", { name: "Built into Studio" })).toBeVisible();
  expect(skillCommand).not.toHaveBeenCalled();
  expect(mcpChange).not.toHaveBeenCalled();
  await userEvent.keyboard("{Tab}");
  expect(dialog.element().contains(document.activeElement)).toBe(true);
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(capabilities).toHaveFocus();
  expect(draft.element()).toBe(original);
  await expect.element(draft).toHaveValue("未发送的草稿");
  expect([original.selectionStart, original.selectionEnd]).toEqual([1, 4]);
  expect(scroller.scrollTop).toBe(135);
  expect(store.getSnapshot().activeSpace.saved).toBe(saved);
  expect(store.getSnapshot().temporaryStack).toHaveLength(0);
});

it("keeps discovery read-only at 420px and restores the navigation trigger", async () => {
  await page.viewport(420, 820);
  const store = setupStore();
  await using screen = await renderWorkspace({ store });
  const nav = screen.getByRole("button", { name: "Expand navigation", exact: true });
  await nav.click();
  await screen.getByRole("button", { name: "Capabilities", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Capabilities", exact: true });
  const discover = dialog.getByRole("tab", { name: "Discover", exact: true });
  await discover.click();
  await expect.element(dialog.getByText("Mobile Devices", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Disabled in all spaces").first()).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Add service" })).not.toBeInTheDocument();
  await expect
    .element(dialog.getByRole("button", { name: "Install SKILL.md" }))
    .not.toBeInTheDocument();
  const surface = screen.getByTestId("workspace-capabilities").element();
  expect(surface.scrollWidth).toBeLessThanOrEqual(surface.clientWidth + 1);
  expect(store.registry.isEnabled("device")).toBe(false);
  expect(skillCommand).not.toHaveBeenCalled();
  expect(mcpChange).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Back to workspace" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(nav).toHaveFocus();
});

it("leaves discovery for the existing settings surface rather than duplicating its controls", async () => {
  await page.viewport(1440, 900);
  await using screen = await renderWorkspace();
  const settings = screen.getByRole("button", { name: "Settings", exact: true });
  await screen.getByRole("button", { name: "Capabilities", exact: true }).click();
  const directory = screen.getByRole("dialog", { name: "Capabilities", exact: true });
  await directory.getByRole("tab", { name: "Discover", exact: true }).click();
  await directory.getByRole("button", { name: "Manage views", exact: true }).click();
  await expect.element(directory).not.toBeInTheDocument();
  const settingsDialog = screen.getByRole("dialog", { name: "Workspace settings" });
  await expect.element(settingsDialog.getByText("view-catalog", { exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(settingsDialog).not.toBeInTheDocument();
  await expect.element(settings).toHaveFocus();
});

it("uses existing skill commands and MCP writes rather than inventing installed state", async () => {
  await page.viewport(1440, 930);
  const store = setupStore();
  await using screen = await renderWorkspace({ store, seededSkill: false });
  await screen.getByRole("button", { name: "Capabilities", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Capabilities", exact: true });

  await dialog.getByRole("button", { name: "Install SKILL.md" }).click();
  const markdown =
    "---\nname: reading-guide\ndescription: Read notes\n---\nSummarize only supplied notes.";
  await userEvent.upload(
    dialog.getByLabelText("Choose SKILL.md"),
    new File([markdown], "SKILL.md", { type: "text/markdown" }),
  );
  const install = dialog.getByRole("button", { name: "Install", exact: true });
  await expect.element(install).toBeEnabled();
  await install.click();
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
  await expect.element(dialog.getByText("Not assigned", { exact: true })).toBeVisible();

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
  expect(mcpList.mock.calls.length).toBeGreaterThanOrEqual(2);
  await dialog.getByRole("button", { name: /Mira.*Manage/ }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(screen.getByTestId("managed-bot")).toHaveTextContent(botId);
});

it("does not query the MCP inventory or offer a write without its host settings scope", async () => {
  await page.viewport(1100, 880);
  await using screen = await renderWorkspace({ allowSettingsWrite: false });
  await screen.getByRole("button", { name: "Capabilities", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Capabilities", exact: true });
  await expect
    .element(dialog.getByText("Managing MCP services requires host settings access."))
    .toBeVisible();
  await expect.element(dialog.getByText("Reading guide", { exact: true })).toBeVisible();
  await expect
    .element(dialog.getByText("You can view these skills but cannot change them."))
    .toBeVisible();
  expect(mcpList).not.toHaveBeenCalled();
  expect(mcpChange).not.toHaveBeenCalled();
  expect(skillCommand).not.toHaveBeenCalled();
});

it("uses disconnected states rather than displaying a stale inventory from the host", async () => {
  await page.viewport(1440, 900);
  await using screen = await renderWorkspace({ hostConnected: false });
  await screen.getByRole("button", { name: "Capabilities", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Capabilities", exact: true });
  await expect
    .element(dialog.getByText("Connect a host to manage its skills and MCP services."))
    .toBeVisible();
  await expect.element(dialog.getByText("Books", { exact: true })).not.toBeInTheDocument();
  await expect.element(dialog.getByText("Reading guide", { exact: true })).not.toBeInTheDocument();
  expect(mcpList).not.toHaveBeenCalled();
});
