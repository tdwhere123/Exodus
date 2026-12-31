import {
  type PersonalReadFolderRequest,
  type PersonalReadFolderResponse,
} from "@exodus/contracts/access";
import { BotId, EnvironmentId, Revision } from "@exodus/contracts/protocol/identity";
import * as Exit from "effect/Exit";
import { GTProvider } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../render";
import { PersonalReadFolders } from "~/domains/relations/bot-config/personal-read/PersonalReadFolders";

const mocked = vi.hoisted(() => ({
  run: vi.fn(),
  candidates: vi.fn(),
  pick: vi.fn(),
  confirmDialog: vi.fn(),
  canManage: true,
  primaryHost: "host-local-real",
  descriptorHost: "host-local-real",
  scope: null as PersonalReadFolderResponse | null,
}));
vi.mock("~/rpc/environmentQuery", async (original) => {
  const react = await import("react");
  return {
    ...(await original<typeof import("~/rpc/environmentQuery")>()),
    useEnvironmentQuery: () => {
      const [data, setData] = react.useState(() => mocked.scope);
      return {
        data,
        error: null,
        isPending: false,
        isSuccess: true,
        refresh: () => setData(mocked.scope),
      };
    },
  };
});
vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: () => mocked.run,
}));
vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  useEnvironmentScope: () => mocked.canManage,
  readEnvironmentScope: () => mocked.canManage,
}));
vi.mock("~/environments/environments", async (original) => {
  const { Atom } = await import("effect/reactivity");
  const identity = () => ({
    entry: { target: { _tag: "PrimaryConnectionTarget", environmentId: mocked.primaryHost } },
    connection: { phase: "connected" },
    serverConfig: { environment: { environmentId: mocked.descriptorHost } },
  });
  return {
    ...(await original<typeof import("~/environments/environments")>()),
    usePrimaryEnvironmentId: () => mocked.primaryHost,
    readPrimaryEnvironmentId: () => mocked.primaryHost,
    useEnvironment: () => identity(),
    environmentPresentations: { presentationAtom: () => Atom.make(identity()) },
  };
});
vi.mock("~/platform/platformBridge", async (original) => ({
  ...(await original<typeof import("~/platform/platformBridge")>()),
  getDesktopBridge: () => ({ getPersonalFolderCandidates: mocked.candidates }),
}));
vi.mock("~/host/localApi", async (original) => ({
  ...(await original<typeof import("~/host/localApi")>()),
  ensureLocalApi: () => ({ dialogs: { pickFolder: mocked.pick, confirm: mocked.confirmDialog } }),
}));

const env = EnvironmentId.make("host-local-real");
const botId = BotId.make("personal-folders-test");
const initial: PersonalReadFolderResponse = {
  kind: "state",
  environmentId: env,
  stateDigest: "a".repeat(64),
  folders: [],
};
const prepared: PersonalReadFolderResponse = {
  kind: "prepared",
  environmentId: env,
  stateDigest: "a".repeat(64),
  candidates: [
    {
      title: "Desktop",
      path: "/canonical/Desktop",
      label: "desktop",
      candidateDigest: "b".repeat(64),
    },
    {
      title: "Documents",
      path: "/canonical/Documents",
      label: "documents",
      candidateDigest: "c".repeat(64),
    },
  ],
  rejected: [
    { label: "downloads", reason: "protected" },
    { label: "custom", reason: "overlap" },
  ],
};
const allowedFolder = {
  title: "Desktop",
  path: "/canonical/Desktop",
  scopeId: "118935a1-1d82-4bbf-9f0b-824affdc8690",
  status: "active" as const,
  revision: Revision.make(1),
};
const approved: PersonalReadFolderResponse = {
  kind: "state",
  environmentId: env,
  stateDigest: "d".repeat(64),
  folders: [allowedFolder],
};
function ui(
  environmentId = env,
  lifecycle: "active" | "archived" | "deleting" | "deleted" = "active",
) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <PersonalReadFolders environmentId={environmentId} botId={botId} lifecycle={lifecycle} />
    </GTProvider>
  );
}

function resetMocks() {
  mocked.run.mockReset();
  mocked.candidates.mockReset().mockResolvedValue([
    { label: "desktop", path: "/os/Desktop" },
    { label: "documents", path: "/os/Documents" },
    { label: "downloads", path: "/os/Downloads" },
  ]);
  mocked.pick.mockReset();
  mocked.confirmDialog.mockReset();
  mocked.canManage = true;
  mocked.primaryHost = env;
  mocked.descriptorHost = env;
  mocked.scope = initial;
}

describe("personal folder read authorization", () => {
  it("uses only verified canonical candidates, requires explicit choice and confirmation, and revokes on explicit approval", async () => {
    resetMocks();
    mocked.run.mockImplementation(async ({ input }: { input: PersonalReadFolderRequest }) => {
      if (input.action === "prepare") return Exit.succeed(prepared);
      mocked.scope =
        input.action === "confirm"
          ? approved
          : {
              ...approved,
              folders: [{ ...allowedFolder, status: "revoked" }],
              stateDigest: "e".repeat(64),
            };
      return Exit.succeed(mocked.scope);
    });
    await using screen = await render(ui(), { router: false });
    await expect
      .element(screen.getByText("No personal folders are authorized for this Bot."))
      .toBeVisible();
    expect(mocked.run).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Review recommended folders" }).click();
    await expect.element(screen.getByText("/canonical/Desktop")).toBeVisible();
    await expect
      .element(
        screen.getByText("Some folders were unavailable or protected and cannot be selected."),
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Folders overlapping a registered project cannot be granted personal access. Choose a separate folder.",
        ),
      )
      .toBeVisible();
    expect(screen.getByRole("checkbox").all()).toHaveLength(2);
    const desktop = screen.getByRole("checkbox", { name: "Allow read access to Desktop" });
    await expect.element(desktop).not.toBeChecked();
    await expect
      .element(screen.getByRole("button", { name: "Confirm read access" }))
      .toBeDisabled();
    await desktop.click();
    expect(mocked.run.mock.calls).toHaveLength(1);
    await screen.getByRole("button", { name: "Confirm read access" }).click();
    await expect.element(screen.getByText("Read only")).toBeVisible();
    expect(mocked.run).toHaveBeenLastCalledWith({
      environmentId: env,
      input: {
        action: "confirm",
        botId,
        expectedStateDigest: "a".repeat(64),
        selected: [{ path: "/canonical/Desktop", candidateDigest: "b".repeat(64) }],
      },
    });
    mocked.confirmDialog.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await screen.getByRole("button", { name: "Revoke access to Desktop" }).click();
    expect(mocked.run).toHaveBeenCalledTimes(2);
    await screen.getByRole("button", { name: "Revoke access to Desktop" }).click();
    await expect
      .element(screen.getByText("No personal folders are authorized for this Bot."))
      .toBeVisible();
    expect(mocked.run).toHaveBeenLastCalledWith({
      environmentId: env,
      input: {
        action: "revoke",
        botId,
        scopeId: allowedFolder.scopeId,
        expectedStateDigest: "d".repeat(64),
      },
    });
  });

  it("allows dismissing a review with no grant and does not treat denied access as a configured empty scope", async () => {
    resetMocks();
    mocked.run.mockResolvedValueOnce(Exit.succeed(prepared));
    await using screen = await render(ui(), { router: false });
    await screen.getByRole("button", { name: "Review recommended folders" }).click();
    await screen.getByRole("checkbox", { name: "Allow read access to Desktop" }).click();
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(mocked.run).toHaveBeenCalledTimes(1);
    mocked.scope = { kind: "rejected", reason: "permission_denied" };
    await using denied = await render(ui(), { router: false });
    await expect.element(denied.getByRole("alert")).toBeVisible();
    expect(denied.getByText("No personal folders are authorized for this Bot.").all()).toHaveLength(
      0,
    );
    expect(denied.getByRole("button", { name: "Review recommended folders" }).all()).toHaveLength(
      0,
    );
  });

  it("does not offer the desktop's folder picker or scope RPC for a remote Host", async () => {
    resetMocks();
    await using screen = await render(ui(EnvironmentId.make("remote-host")), { router: false });
    await expect
      .element(
        screen.getByText(
          "Personal file access can only be managed from this Bot's trusted local desktop.",
        ),
      )
      .toBeVisible();
    expect(mocked.run).not.toHaveBeenCalled();
    expect(mocked.candidates).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Choose folder" }).all()).toHaveLength(0);
  });

  it("lists and revokes archived scopes without allowing further grants", async () => {
    resetMocks();
    mocked.scope = approved;
    mocked.confirmDialog.mockResolvedValue(true);
    mocked.run.mockImplementation(async () => {
      mocked.scope = {
        ...approved,
        folders: [{ ...allowedFolder, status: "revoked" }],
        stateDigest: "e".repeat(64),
      };
      return Exit.succeed(mocked.scope);
    });
    await using screen = await render(ui(env, "archived"), { router: false });
    await expect.element(screen.getByText("/canonical/Desktop")).toBeVisible();
    expect(screen.getByRole("button", { name: "Review recommended folders" }).all()).toHaveLength(
      0,
    );
    expect(screen.getByRole("button", { name: "Choose folder" }).all()).toHaveLength(0);
    await screen.getByRole("button", { name: "Revoke access to Desktop" }).click();
    await expect
      .element(screen.getByText("No personal folders are authorized for this Bot."))
      .toBeVisible();
    expect(mocked.run).toHaveBeenCalledTimes(1);
    expect(mocked.run).toHaveBeenLastCalledWith({
      environmentId: env,
      input: {
        action: "revoke",
        botId,
        expectedStateDigest: approved.stateDigest,
        scopeId: allowedFolder.scopeId,
      },
    });
  });

  it("does not accept the pool alias or a changed actual Host as authorization", async () => {
    resetMocks();
    await using alias = await render(ui(EnvironmentId.make("primary")), { router: false });
    expect(alias.getByRole("button", { name: "Choose folder" }).all()).toHaveLength(0);
    mocked.run.mockResolvedValueOnce(Exit.succeed(prepared));
    await using screen = await render(ui(), { router: false });
    await screen.getByRole("button", { name: "Review recommended folders" }).click();
    await screen.getByRole("checkbox", { name: "Allow read access to Desktop" }).click();
    mocked.descriptorHost = "replacement-host";
    await screen.getByRole("button", { name: "Confirm read access" }).click();
    expect(mocked.run).toHaveBeenCalledTimes(1);
  });

  it("routes a local OS picker by the pool alias while sending a reviewed actual Host RPC", async () => {
    resetMocks();
    mocked.pick.mockResolvedValue("/os/Desktop");
    mocked.run.mockResolvedValue(Exit.succeed(prepared));
    await using screen = await render(ui(), { router: false });
    await screen.getByRole("button", { name: "Choose folder" }).click();
    await expect.element(screen.getByText("/canonical/Desktop")).toBeVisible();
    expect(mocked.pick).toHaveBeenCalledWith({ targetEnvironmentId: "primary" });
    expect(mocked.run).toHaveBeenLastCalledWith({
      environmentId: env,
      input: { action: "prepare", botId, paths: [{ path: "/os/Desktop", label: "custom" }] },
    });
  });
});
