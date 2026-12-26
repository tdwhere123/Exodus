import "~/index.css";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import type { DocumentExtensionState } from "@exodus/contracts/observation";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../render";
import { ConnectedContactsWorkspace } from "~/shell/ConnectedContactsWorkspace";
import { createSpaceStore, SpaceStoreContext } from "~/space/spaceStore";
import { MAX_EXTENSION_SECTIONS } from "~/space/spaceLayout";

const state = vi.hoisted(() => ({
  catalog: [] as readonly DocumentExtensionState[],
  connected: true,
  readable: true,
  checked: true,
}));
vi.mock("~/environments/environments", async (original) => ({
  ...(await original<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: () => EnvironmentId.make("study"),
  useEnvironment: () => ({ connection: { phase: state.connected ? "connected" : "disconnected" } }),
}));
vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  useEnvironmentScope: (_id: unknown, scope: string) =>
    state.readable && scope === AuthOrchestrationReadScope,
}));
vi.mock("@exodus/client-runtime/transport/rpc", async (original) => {
  const actual = await original<typeof import("@exodus/client-runtime/transport/rpc")>();
  const { Atom } = await import("effect/reactivity");
  const generation = Atom.make(1);
  return { ...actual, environmentSessionGenerationAtom: () => generation };
});
vi.mock("~/rpc/environmentQuery", async (original) => ({
  ...(await original<typeof import("~/rpc/environmentQuery")>()),
  useEnvironmentQuery: (query: unknown) => ({
    isSuccess: Boolean(query) && state.checked,
    data: { kind: "catalog", extensions: state.catalog },
  }),
}));
vi.mock("~/domains/relations/contacts/ContactsView", () => ({ default: () => null }));
vi.mock("~/domains/relations/bot-config/ConnectedBotConfigModal", () => ({
  ConnectedBotConfigModal: () => null,
}));
vi.mock("~/shell/workspace/WorkspaceBotAutomations", () => ({
  WorkspaceBotAutomations: () => null,
}));
vi.mock("~/shell/workspace/WorkspaceCreationDialogs", async () => ({
  WorkspaceContactActions: (await import("react")).createContext(null),
  WorkspaceCreationDialogs: () => null,
}));

const environmentId = EnvironmentId.make("study");
const ref = { environmentId, extensionId: "local.navigation", sectionId: "local.panel" };
const digest = "a".repeat(64);
const entry: DocumentExtensionState = {
  id: ref.extensionId,
  revision: 1,
  installedDigest: digest,
  enabled: true,
  botIds: [],
  releases: [
    {
      digest,
      title: "Local panel",
      version: "1.0.0",
      source: "local",
      withdrawn: false,
      navigation: true,
      provides: { name: ref.sectionId, major: 1 },
    },
  ],
};

it.each([
  {
    label: "disabled",
    catalog: [{ ...entry, enabled: false }],
    connected: true,
    readable: true,
    checked: true,
    reason: "Extension is disabled.",
  },
  {
    label: "uninstalled",
    catalog: [],
    connected: true,
    readable: true,
    checked: true,
    reason: "Extension is not installed.",
  },
  {
    label: "withdrawn",
    catalog: [{ ...entry, releases: [{ ...entry.releases[0]!, withdrawn: true }] }],
    connected: true,
    readable: true,
    checked: true,
    reason: "Installed version is withdrawn.",
  },
  {
    label: "changed",
    catalog: [
      {
        ...entry,
        releases: [{ ...entry.releases[0]!, provides: { name: "local.other", major: 1 } }],
      },
    ],
    connected: true,
    readable: true,
    checked: true,
    reason: "The installed version no longer provides this section.",
  },
  {
    label: "offline",
    catalog: [entry],
    connected: false,
    readable: true,
    checked: true,
    reason: "Host disconnected. Availability is unknown.",
  },
  {
    label: "permission",
    catalog: [entry],
    connected: true,
    readable: false,
    checked: true,
    reason: "Host read access is required to check this section.",
  },
  {
    label: "unknown",
    catalog: [entry],
    connected: true,
    readable: true,
    checked: false,
    reason: "Availability is unknown. The Host catalog could not be checked.",
  },
])(
  "cleans a $label navigation reference without loading it or changing extension permissions",
  async (scenario) => {
    Object.assign(state, scenario);
    const store = createSpaceStore({ storage: null });
    for (let index = 0; index < MAX_EXTENSION_SECTIONS; index++)
      expect(
        store.setExtensionSection(
          { ...ref, sectionId: index ? `local.panel-${index}` : ref.sectionId },
          true,
        ),
      ).toBe(true);
    expect(store.setExtensionSection({ ...ref, sectionId: "new-panel" }, true)).toBe(false);
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <SpaceStoreContext value={store}>
          <ConnectedContactsWorkspace
            resource={{ kind: "contacts" }}
            container="navigation"
            visible
          />
        </SpaceStoreContext>
      </GTProvider>,
    );
    await screen.getByText(`Unavailable navigation sections (${MAX_EXTENSION_SECTIONS})`).click();
    await expect.element(screen.getByText(scenario.reason).first()).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Local panel", exact: true }))
      .not.toBeInTheDocument();
    await screen
      .getByRole("button", { name: "Remove from this space", exact: true })
      .first()
      .click();
    expect(store.getSnapshot().effectiveLayout.navigation.extensionSections).toHaveLength(
      MAX_EXTENSION_SECTIONS - 1,
    );
    expect(store.setExtensionSection({ ...ref, sectionId: "new-panel" }, true)).toBe(true);
    store.dispose();
  },
);

it("shows an enabled navigation entry with read access and removes an entry belonging to another Host", async () => {
  Object.assign(state, { catalog: [entry], connected: true, readable: true, checked: true });
  const store = createSpaceStore({ storage: null });
  store.setExtensionSection(ref, true);
  store.setExtensionSection({ ...ref, environmentId: EnvironmentId.make("other") }, true);
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <ConnectedContactsWorkspace
          resource={{ kind: "contacts" }}
          container="navigation"
          visible
        />
      </SpaceStoreContext>
    </GTProvider>,
  );
  await expect
    .element(screen.getByRole("button", { name: "Local panel", exact: true }))
    .toBeVisible();
  await screen.getByText("Unavailable navigation sections (1)").click();
  await expect
    .element(screen.getByText("This navigation section belongs to another Host."))
    .toBeVisible();
  await screen.getByRole("button", { name: "Remove from this space", exact: true }).click();
  expect(store.getSnapshot().effectiveLayout.navigation.extensionSections).toEqual([ref]);
  store.dispose();
});
