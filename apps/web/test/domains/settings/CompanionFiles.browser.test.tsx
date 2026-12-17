import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../render";
import { PartnerFilesSection } from "~/domains/settings/sections/storage/PartnerFilesSection";
import { IssueTrackerSettingsSection } from "~/domains/settings/sections/IssueTrackerSettingsSection";
import { ProjectsSettingsSection } from "~/domains/settings/WorkspaceSections";
import "~/index.css";

const { command, query } = vi.hoisted(() => ({ command: vi.fn(), query: vi.fn() }));
vi.mock("~/environments/access", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useEnvironmentScope: () => true,
}));
vi.mock("~/environments/entities", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useProjects: () => [],
}));
vi.mock("~/environments/environments", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  usePrimaryEnvironmentId: () => "home",
  useEnvironment: () => ({ connection: { phase: "connected" } }),
}));
vi.mock("~/environments/workspace/filesystem", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useFilesystemReadAccess: () => ({ canReadFiles: true }),
}));
vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useExodusDomainProjection: () => ({
    status: "ready",
    state: {
      bots: {
        maple: { botId: "maple", name: "Maple", lifecycle: "active", createdAt: "1" },
        oak: { botId: "oak", name: "Oak", lifecycle: "active", createdAt: "2" },
      },
    },
  }),
}));
vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useAtomCommand: () => command,
}));
vi.mock("~/rpc/environmentQuery", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useEnvironmentQuery: query,
}));

it("counts managed storage once, reads on demand and opens the selected companion for organizing", async () => {
  const file = {
    title: "Draft.md",
    documentId: "draft",
    ownerBotId: "maple",
    sharedWith: [],
    projectId: null,
    byteSize: 12,
  };
  command
    .mockResolvedValueOnce({
      _tag: "Success",
      value: {
        kind: "list",
        documents: [
          file,
          { ...file, documentId: "lost", title: "Lost.md", byteSize: null },
          {
            ...file,
            documentId: "trash",
            title: "Old.md",
            trashToken: "token",
            sharedWith: ["oak"],
          },
          {
            ...file,
            documentId: "other",
            title: "Other.md",
            ownerBotId: "oak",
            sharedWith: ["maple"],
          },
          { ...file, documentId: "external", title: "Project.md", projectId: "p" },
        ],
      },
    })
    .mockResolvedValueOnce({ _tag: "Success", value: { kind: "read", contents: "Paper boats" } })
    .mockResolvedValueOnce({ _tag: "Success", value: { kind: "denied" } });
  const open = vi.fn();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="">
        <PartnerFilesSection onOpen={open} />
      </div>
    </GTProvider>,
    { router: false },
  );
  const maple = screen.getByRole("button", { name: /Maple/ });
  await expect.element(maple).toBeVisible();
  expect(maple.element().textContent).toMatch(/At least.*24.*B/);
  expect(maple.element().textContent).toMatch(/2.*files.*Received.*1.*Trash.*1/);
  const oak = screen.getByRole("button", { name: /^Oak 1 file.*12 B$/ });
  const folder = maple.element().getBoundingClientRect();
  expect(oak.element().getBoundingClientRect().top).toBe(folder.top);
  expect(oak.element().getBoundingClientRect().left).toBeGreaterThan(folder.right);
  await maple.click();
  await expect.element(screen.getByRole("button", { name: /Old.md/ })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: /Lost.md/ })).toBeDisabled();
  await expect.element(screen.getByText("Unknown")).toBeVisible();
  await expect.element(screen.getByText("Project.md")).not.toBeInTheDocument();
  expect(command).toHaveBeenCalledTimes(1);
  await screen.getByRole("button", { name: /Draft.md/ }).click();
  expect(command).toHaveBeenLastCalledWith({
    environmentId: "home",
    input: { action: "read", documentId: "draft" },
  });
  await expect.element(screen.getByText("Paper boats")).toBeVisible();
  await screen.getByRole("button", { name: /Shared by.*Oak/ }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Access denied.");
  await screen.getByRole("button", { name: "Organize in Daily files" }).click();
  expect(open).toHaveBeenCalledWith("maple");
  await oak.click();
  await expect.element(screen.getByText("Paper boats")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Old.md")).not.toBeInTheDocument();
});

it.each([true, false])(
  "shows tracker errors under advanced settings and hides confirmed empty sources (empty=%s)",
  async (empty) => {
    query.mockReturnValue(
      empty ? { isSuccess: true, data: { trackers: [], bindings: {} } } : { error: "Offline" },
    );
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <div data-exodus-shell="">
          <ProjectsSettingsSection
            projects={{ folders: [] }}
            issueTrackersSlot={
              <IssueTrackerSettingsSection environmentId={EnvironmentId.make("home")} />
            }
          />
        </div>
      </GTProvider>,
      { router: false },
    );
    const advanced = screen.getByText("Advanced development settings");
    if (empty) {
      await expect.element(advanced).not.toBeVisible();
      await expect.element(screen.getByText("Project issues")).not.toBeInTheDocument();
    } else {
      await expect.element(screen.getByText("Offline")).not.toBeVisible();
      await advanced.click();
      await expect.element(screen.getByText("Offline")).toBeVisible();
    }
  },
);

it("keeps an available issue source connectable before linking a project", async () => {
  query.mockReturnValue({
    isSuccess: true,
    data: {
      trackers: [
        {
          tracker: "linear",
          displayName: "Linear",
          connected: false,
          account: null,
          scopes: [],
          credential: { label: "Personal API key" },
        },
      ],
      bindings: {},
    },
  });
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="">
        <ProjectsSettingsSection
          projects={{ folders: [] }}
          issueTrackersSlot={
            <IssueTrackerSettingsSection environmentId={EnvironmentId.make("home")} />
          }
        />
      </div>
    </GTProvider>,
    { router: false },
  );
  await screen.getByText("Advanced development settings").click();
  await expect.element(screen.getByText("Linear", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
});
