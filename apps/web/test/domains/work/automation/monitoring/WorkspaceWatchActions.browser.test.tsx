import { ObservationSourceKind, type ObservationSubscription } from "@exodus/contracts/observation";
import {
  EntityVersion,
  ObservationSubscriptionId,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { WorkspaceWatchActions } from "~/domains/work/automation/monitoring/WorkspaceWatchActions";
import { render } from "../../../../render";
import "~/index.css";

const { list, dispatch, runtime, host, catalog } = vi.hoisted(() => ({
  catalog: vi.fn(),
  list: vi.fn(),
  dispatch: vi.fn(),
  runtime: vi.fn(),
  host: vi.fn(),
}));
vi.mock("~/rpc/atomHooks", () => ({ useAtomCommand: () => list }));
vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("~/rpc/environmentQuery", async (original) => ({
  ...(await original<typeof import("~/rpc/environmentQuery")>()),
  useEnvironmentQuery: catalog,
}));
vi.mock("@exodus/client-runtime/transport/rpc", async (original) => {
  const { Atom } = await import("effect/reactivity");
  const generation = Atom.make(1);
  return {
    ...(await original<typeof import("@exodus/client-runtime/transport/rpc")>()),
    environmentSessionGenerationAtom: () => generation,
  };
});
vi.mock("~/environments/environments", () => ({ usePrimaryEnvironmentId: host }));
vi.mock("~/domains/work/automation/connected/useAutomationRuntime", () => ({
  useConnectedAutomationRuntime: runtime,
}));
vi.mock("~/domains/work/automation/connected/ConnectedAutomationEditorModal", () => ({
  ConnectedAutomationEditorModal: () => null,
}));

const projectId = ProjectId.make("project");
const subscription: ObservationSubscription = {
  subscriptionId: ObservationSubscriptionId.make("listener"),
  sourceKind: ObservationSourceKind.make("builtin.workspace-files"),
  targetKey: JSON.stringify({ projectId }),
  credentialScopeKey: projectId,
  filterDigest: "{}",
  ownerKind: "project",
  ownerId: projectId,
  projectId,
  exclusiveBotId: null,
  schedule: null,
  nextDueAt: null,
  status: "active",
  version: EntityVersion.make(1),
  createdAt: "2026-12-14T03:02:03.101Z",
  updatedAt: "2026-12-14T03:02:03.101Z",
};
const digest = "a".repeat(64);
const release = { title: "Uppercase", version: "1.0.0", digest, withdrawn: false, summary: true };
const entry = {
  id: "local.upper",
  enabled: true,
  revision: 3,
  installedDigest: digest,
  botIds: ["ada"],
  releases: [release],
};

function view({
  environmentId = "study",
  botId = "ada",
  ruleId = "changes",
  grant,
  active = false,
  liveStatus = "ready",
  grantStatus = "active",
}: {
  environmentId?: string;
  botId?: string;
  ruleId?: string;
  grant?: object;
  active?: boolean;
  liveStatus?: "ready" | "loading" | "syncing" | "error";
  grantStatus?: "active" | "revoked";
} = {}) {
  host.mockReturnValue(environmentId);
  runtime.mockReturnValue({
    liveStatus,
    dispatchCommand: dispatch,
    domainState: {
      conversations: {},
      bots: { [botId]: { botId, name: botId, lifecycle: "active" } },
      grants: { access: { projectId, botId, status: grantStatus } },
    },
    observationState: {
      subscriptions: { listener: subscription },
      automationGrants: grant ? { grant } : {},
      rules: {
        [ruleId]: {
          ruleId,
          subscriptionId: subscription.subscriptionId,
          version: 1,
          status: active ? "active" : "awaiting_approval",
          targetProjectId: projectId,
          creatorKind: "user",
          responsibleBotId: botId,
          executorKind: "bot_worker",
          grantId: active ? "grant" : null,
          grantRevision: active ? 1 : null,
          pendingProposal: null,
          offlineCatchupEnabled: false,
          action: {
            executorKind: "bot_worker",
            subject: "Report changes",
            audience: { kind: "project", projectId },
            toolIds: [],
          },
        },
      },
    },
  });
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <WorkspaceWatchActions subscription={{ ...subscription }} />
    </GTProvider>
  );
}

function prepareApproval() {
  catalog.mockReturnValue({
    isSuccess: true,
    data: { kind: "catalog", extensions: [{ ...entry, grantValidFrom: { ada: 3 } }] },
  });
  dispatch
    .mockReset()
    .mockResolvedValue({ command: "automation.putGrant", outcome: { kind: "success" } });
  list.mockReset().mockResolvedValue({
    _tag: "Success",
    value: {
      kind: "catalog",
      extensions: [
        entry,
        { ...entry, id: "other.bot", botIds: ["ben"] },
        { ...entry, id: "other.disabled", enabled: false },
        { ...entry, id: "other.version", installedDigest: "b".repeat(64) },
        { ...entry, id: "other.withdrawn", releases: [{ ...release, withdrawn: true }] },
        { ...entry, id: "other.selection", releases: [{ ...release, summary: undefined }] },
      ],
    },
  });
}

it("only binds an explicitly selected installed title extension, without tools", async () => {
  prepareApproval();
  await using screen = await render(view());
  expect(list).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Load title extensions" }).click();
  expect(list).toHaveBeenCalledWith({ environmentId: "study", input: { action: "list" } });
  const select = screen.getByRole("combobox", { name: "File event title" });
  await expect.element(select).toHaveValue("");
  await expect.element(screen.getByRole("option", { name: /other\./ })).not.toBeInTheDocument();
  await select.selectOptions(digest);
  await expect.element(screen.getByText(/No file contents/)).toBeVisible();
  await screen.getByRole("button", { name: "Allow this listener" }).click();
  expect(dispatch).toHaveBeenCalledTimes(1);
  const payload = dispatch.mock.calls[0]![0].payload;
  expect(payload.ceiling.summaryTransform).toEqual({ id: entry.id, digest, revision: 3 });
  expect(payload.ceiling.allowedToolIds).toEqual([]);
  expect(payload.ceiling.allowedActions[0].toolIds).toEqual([]);
  await screen.rerender(view({ grant: { ...payload, revokedAt: null } }));
  await expect.element(screen.getByText(/local\.upper/)).toBeVisible();
  await expect.element(screen.getByText(/aaaaaaaaaaaa/)).toBeVisible();
  await expect.element(select).not.toBeInTheDocument();
  expect(list).toHaveBeenCalledTimes(1);
});

it("requires renewed title access and a versioned rule rebind after disable and enable", async () => {
  prepareApproval();
  await using screen = await render(view());
  await screen.getByRole("button", { name: "Load title extensions" }).click();
  await screen.getByRole("combobox").selectOptions(digest);
  await screen.getByRole("button", { name: "Allow this listener" }).click();
  const grant = {
    ...dispatch.mock.calls[0]![0].payload,
    grantId: "grant",
    revision: 1,
    revokedAt: null,
  };
  dispatch.mockClear();
  const refreshed = { ...entry, revision: 6, grantValidFrom: { ada: 5 } };
  catalog.mockReturnValue({ isSuccess: true, data: { kind: "catalog", extensions: [refreshed] } });
  await screen.rerender(view({ grant, active: true }));
  await expect.element(screen.getByText("Rule active")).toBeVisible();
  await expect.element(screen.getByText(/Title extension access expired/)).toBeVisible();
  expect(dispatch).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: /Authorize title extension/ }).click();
  const renewed = dispatch.mock.calls[0]![0];
  expect(renewed).toMatchObject({
    command: "automation.putGrant",
    expectedVersion: 1,
    payload: { grantId: "grant", ceiling: { summaryTransform: { digest, revision: 6 } } },
  });
  await screen.rerender(
    view({ active: true, grant: { ...grant, ...renewed.payload, revision: 2 } }),
  );
  await screen.getByRole("button", { name: /Rebind rule/ }).click();
  expect(dispatch.mock.calls[1]![0]).toMatchObject({
    command: "automation.rule.update",
    expectedVersion: 1,
    payload: { grantId: "grant", expectedGrantRevision: 2, ruleId: "changes" },
  });
});

it.each([{ environmentId: "other" }, { botId: "ben" }, { ruleId: "updated" }])(
  "drops the choice after changing %o",
  async (next) => {
    prepareApproval();
    await using screen = await render(view());
    await screen.getByRole("button", { name: "Load title extensions" }).click();
    await screen.getByRole("combobox").selectOptions(digest);
    await screen.rerender(view(next));
    await expect.element(screen.getByRole("combobox")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Allow this listener" }).click();
    expect(dispatch.mock.calls[0]![0].payload.ceiling).not.toHaveProperty("summaryTransform");
  },
);

it("distinguishes a failed lookup from an empty list and allows retry", async () => {
  prepareApproval();
  list.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({
    _tag: "Success",
    value: { kind: "catalog", extensions: [] },
  });
  await using screen = await render(view());
  const load = screen.getByRole("button", { name: "Load title extensions" });
  await load.click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await load.click();
  await expect.element(screen.getByText(/No enabled title extensions/)).toBeVisible();
  expect(dispatch).not.toHaveBeenCalled();
});

it("keeps listener rules visible during syncing while disabling mutations, and reflects grant revocation", async () => {
  prepareApproval();
  await using screen = await render(view({ liveStatus: "syncing" }));
  await expect.element(screen.getByText("Report changes")).toBeVisible();
  await expect.element(screen.getByText(/Syncing latest permissions and rules/)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Allow this listener" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Add task or report" })).toBeDisabled();

  await screen.rerender(view({ liveStatus: "ready", grantStatus: "revoked" }));
  await expect.element(screen.getByText("Project access required")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Allow this listener" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Add task or report" }))
    .not.toBeInTheDocument();
});
