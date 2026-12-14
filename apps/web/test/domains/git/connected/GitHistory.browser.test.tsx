import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { ProjectId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import GitWorkbenchView from "~/domains/git/connected/GitWorkbenchView";
import { GitWorkbench } from "~/domains/git/workbench/GitWorkbench";
import { render } from "../../../render";

const repo = vi.hoisted(() => ({ id: "docs", environmentId: "local", workspaceRoot: "/docs" }));
vi.mock("~/environments/entities", async (load) => ({
  ...(await load<typeof import("~/environments/entities")>()),
  useProjects: () => [repo],
  useAllEnvironmentProjectSnapshotsReady: () => true,
  useQuietThreadShells: () => [],
}));
vi.mock("~/environments/environments", async (load) => ({
  ...(await load<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: () => repo.environmentId,
}));
vi.mock("~/environments/exodus", async (load) => ({
  ...(await load<typeof import("~/environments/exodus")>()),
  useExodusDomainProjection: () => ({ state: emptyDomainProjectionState }),
}));
vi.mock("~/environments/access", async (load) => ({
  ...(await load<typeof import("~/environments/access")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("~/rpc/atomHooks", async (load) => ({
  ...(await load<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: () => vi.fn(),
}));
vi.mock("~/environments/workspace/sourceControl", async (load) => ({
  ...(await load<typeof import("~/environments/workspace/sourceControl")>()),
  vcsEnvironment: {
    status: ({ input }: { input: { cwd: string } }) => ({
      isRepo: true,
      refName: input.cwd === "/docs" ? "main" : "notes",
      workingTree: { rootPath: input.cwd, files: [] },
    }),
    listRefs: () => ({
      isRepo: true,
      refs: [
        { name: "main", current: true, worktreePath: "/docs" },
        { name: "notes", worktreePath: "/notes" },
        { name: "origin/main", isRemote: true },
      ],
    }),
  },
  sourceControlEnvironment: {},
  reviewEnvironment: {
    diffPreview: () => ({ sources: [] }),
    branchCommits: ({
      input,
    }: {
      input: { cwd: string; history: { scope: string; branch?: string } };
    }) => ({
      commits: [
        {
          sha: "abcdef12",
          committedAt: "2026-02-03T00:00:00Z",
          authorName: "Lin",
          parents: [],
          subject: [input.cwd, input.history.scope, input.history.branch ?? "all"].join(" · "),
        },
      ],
    }),
  },
  useGitStackedAction: () => ({ isPending: false }),
}));
vi.mock("~/rpc/environmentQuery", async (load) => ({
  ...(await load<typeof import("~/rpc/environmentQuery")>()),
  useEnvironmentQuery: (data: unknown) => ({
    data,
    error: null,
    isSuccess: data !== null,
    isPending: false,
    refresh: vi.fn(),
  }),
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

it("isolates copy drafts and queries the chosen worktree, scope and branch without checkout", async () => {
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ width: 400, height: 540 }}>
        <GitWorkbenchView
          visible
          resource={{ kind: "git", projectId: ProjectId.make(repo.id) }}
          container="resources"
        />
      </div>
    </GTProvider>,
  );
  const message = screen.getByRole("textbox", { name: "Commit message" });
  await message.fill("Update reading list");
  await screen.getByRole("button", { name: /Main workspace/ }).click();
  await page.getByRole("menuitemradio", { name: /\/notes/ }).click();
  await expect.element(message).toHaveValue("");
  await message.fill("Independent notes");
  await screen.getByRole("tab", { name: "Graph" }).click();
  await expect.element(screen.getByText("/notes · local · all")).toBeVisible();
  await screen.getByRole("button", { name: "Filter by branch" }).click();
  await page.getByRole("menuitem", { name: /main/ }).click();
  await expect.element(screen.getByText("/notes · local · main")).toBeVisible();
  await screen.getByRole("tab", { name: "Remote" }).click();
  await expect.element(screen.getByText("/notes · remote · all")).toBeVisible();
  await screen.getByRole("button", { name: /Isolated copy/ }).click();
  await page.getByRole("menuitemradio", { name: /Main workspace/ }).click();
  await expect.element(screen.getByText("/docs · local · all")).toBeVisible();
  await screen.getByRole("tab", { name: "Changes" }).click();
  await expect.element(message).toHaveValue("Update reading list");
});

it("roves one Tab stop, keeps a selected merge through paging and returns focus after a resize", async () => {
  const commits = Array.from({ length: 201 }, (_, index) => ({
    hash: String(index).padStart(7, "0") + "123456",
    shortHash: String(index).padStart(7, "0"),
    parents:
      index === 100
        ? ["0000101123456", "0000102123456"]
        : index === 200
          ? []
          : [String(index + 1).padStart(7, "0") + "123456"],
    subject: "Sync notes",
    authorName: "Lin",
    timestamp: "2026-12-01T00:00:00Z",
    ...(index === 100
      ? {
          refs: [
            { kind: "tag" as const, name: "v1.0" },
            { kind: "remote" as const, name: "origin/main" },
          ],
        }
      : {}),
  }));
  const load = vi.fn();
  const copy = vi.fn(async () => {});
  const view = (count: number, width: number) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ width, height: 540 }}>
        <GitWorkbench
          activeTab="graph"
          commits={commits.slice(0, count)}
          historyTail={count < 201 ? { kind: "more", onAction: load } : undefined}
          onCopySha={copy}
        />
      </div>
    </GTProvider>
  );
  await using screen = await render(view(101, 820));
  const rows = () =>
    Array.from(screen.container.querySelectorAll<HTMLButtonElement>('[data-slot="git-graph-row"]'));
  const selected = rows()[100]!;
  expect(rows().filter((item) => item.tabIndex === 0)).toHaveLength(1);
  rows()[99]!.focus();
  await userEvent.keyboard("{ArrowDown}");
  expect(document.activeElement === selected).toBe(true);
  expect(selected.hasAttribute("data-selected")).toBe(false);
  await userEvent.keyboard("{Enter}");
  const detail = screen.container.querySelector('[data-slot="commit-detail-meta"]');
  expect(detail?.textContent).toContain("Merge commit");
  expect(detail?.textContent).toContain("origin/main");
  await screen.getByRole("button", { name: "Copy full SHA" }).click();
  expect(copy).toHaveBeenCalledExactlyOnceWith(commits[100]);
  await expect.element(screen.getByRole("button", { name: "SHA copied" })).toBeVisible();
  await screen.getByRole("button", { name: "Load older commits" }).click();
  expect(load).toHaveBeenCalledOnce();
  await screen.rerender(view(201, 820));
  expect(rows()).toHaveLength(201);
  expect(selected.hasAttribute("data-selected")).toBe(true);
  selected.focus();
  await screen.rerender(view(201, 430));
  await expect
    .poll(() => document.activeElement?.getAttribute("aria-label"))
    .toBe("Close commit details");
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.activeElement === selected).toBe(true);
  expect(rows().filter((item) => item.tabIndex === 0)).toHaveLength(1);
  expect(selected.tabIndex).toBe(0);
});
