import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import GitWorkbenchView, { ConnectedGitWorkbench } from "~/domains/git/connected/GitWorkbenchView";
import { GitWorkbench } from "~/domains/git/workbench/GitWorkbench";
import type { GitChangeFile, GitHistoryTail } from "~/domains/git/workbench/gitWorkbenchTypes";
import { render } from "../../../render";

const reviewSource = vi.hoisted(() => ({
  kind: "commit",
  id: "47376f87e8ecce89a42d8bc45ea1ad0ba1748546",
  title: "Commit 47376f8",
  baseRef: "4ec77a494aa09a1deb7f5b359c926ce7f18e189a",
  headRef: "47376f87e8ecce89a42d8bc45ea1ad0ba1748546",
  diff: 'diff --git a/src/theme.ts b/src/theme.ts\nindex b548c96..0efc819 100644\n--- a/src/theme.ts\n+++ b/src/theme.ts\n@@ -5,6 +5,13 @@ export const paper = {\n   selection: "#eaded4",\n };\n \n-export function theme() {\n-  return paper;\n+export const pine = {\n+  background: "#15201e",\n+  foreground: "#efece6",\n+  link: "#97beb0",\n+  selection: "#314540",\n+};\n+\n+export function theme(dark: boolean) {\n+  return dark ? pine : paper;\n }\n',
  diffHash: "df4a7f277f1802ffccd4739489e88e244869ce455e7064a27a86fb6faf5977e3",
  truncated: false,
  files: [
    { path: "src/theme.ts", previousPath: null, changeType: "change", additions: 9, deletions: 2 },
  ],
}));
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
  useGitStackedAction: () => ({ isPending: false }),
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
}));
vi.mock("~/environments/workspace/forge", () => ({ sourceControlEnvironment: {} }));
vi.mock("~/environments/workspace/review", () => ({
  reviewEnvironment: {
    diffPreview: ({ input }: { input: { commitSha?: string } }) => ({
      sources: input.commitSha === reviewSource.headRef ? [reviewSource] : [],
    }),
    branchCommits: ({
      input,
    }: {
      input: { cwd: string; history: { scope: string; branch?: string } };
    }) => ({
      commits: [
        {
          sha: reviewSource.headRef,
          committedAt: "2026-02-03T00:00:00Z",
          authorName: "Lin",
          parents: [],
          subject: [input.cwd, input.history.scope, input.history.branch ?? "all"].join(" · "),
        },
      ],
    }),
  },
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

it.each([true, false])(
  "restores focus after the final page only if the reader stayed ($0)",
  async (stay) => {
    const commits = ["New", "Recent", "Older", "Root"].map((subject, index) => ({
      hash: `${index}-sha`,
      shortHash: `${index}-sha`,
      parents: index === 3 ? [] : [`${index + 1}-sha`],
      subject,
      authorName: "Lin",
      timestamp: "2026-12-01T00:00:00Z",
    }));
    const load = vi.fn();
    const view = (count: number, historyTail?: GitHistoryTail) => (
      <GTProvider locale="en" translations={{ en: {} }}>
        <div style={{ width: 390, height: 480 }}>
          <GitWorkbench
            activeTab="graph"
            commits={commits.slice(0, count)}
            historyTail={historyTail}
          />
          <button type="button" data-testid="outside-history">
            Outside history
          </button>
        </div>
      </GTProvider>
    );
    await using screen = await render(view(2, { kind: "more", onAction: load }), { router: false });
    const getAction = () => screen.getByRole("button", { name: "Load older commits" });
    const outside = screen.getByTestId("outside-history");
    (getAction().element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");
    expect(load).toHaveBeenCalledTimes(1);
    await screen.rerender(view(2, { kind: "loading" }));
    const duringLoad = document.activeElement?.textContent;
    await userEvent.keyboard("{Enter}");
    expect(load).toHaveBeenCalledTimes(1);
    if (!stay) (outside.element() as HTMLButtonElement).focus();
    await screen.rerender(view(4));
    if (!stay) {
      await expect.element(outside).toHaveFocus();
      return;
    }
    const afterLoad = document.activeElement?.getAttribute("data-row-id");
    expect({ duringLoad, afterLoad }).toEqual({
      duringLoad: "Loading older commits…",
      afterLoad: "2-sha",
    });
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.getAttribute("data-row-id")).toBe("3-sha");
  },
);

it("returns from a narrow pending change to the exact selected file without an operation", async () => {
  const files = ["alpha.md", "beta.md"].map((path): GitChangeFile => ({
    id: path,
    path,
    status: "modified",
    section: "unstaged",
    additions: 1,
    deletions: 0,
  }));
  const widen = vi.fn();
  const release = vi.fn();
  const stage = vi.fn();
  const discard = vi.fn();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ width: 390, height: 480 }}>
        <GitWorkbench
          activeTab="changes"
          unstaged={files}
          onStageFile={stage}
          onDiscardFile={discard}
          onRequestWiden={widen}
          onReleaseWidth={release}
        />
      </div>
    </GTProvider>,
    { router: false },
  );
  const selected = screen.container.querySelector<HTMLButtonElement>(
    'button[data-row-id="beta.md"]',
  )!;
  selected.focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("button", { name: "Back to changes" })).toHaveFocus();
  expect(screen.container.querySelector('[data-slot="git-narrow-back-file"]')?.textContent).toBe(
    "beta.md",
  );
  expect(widen).toHaveBeenCalledTimes(1);
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.activeElement === selected).toBe(true);
  expect(release).toHaveBeenCalledTimes(1);
  expect(stage).not.toHaveBeenCalled();
  expect(discard).not.toHaveBeenCalled();
});

it("references either the whole commit or this historical file from the 372px detail", async () => {
  const projectId = ProjectId.make(repo.id);
  const conversationId = ConversationId.make("test-draft");
  const otherConversationId = ConversationId.make("another-draft");
  const store = createInteractionTargetStore({ storage: null });
  const path = "src/theme.ts";
  store.setExplicitTarget({ conversationId }, "user-select");
  store.setDraftText(conversationId, "Keep this draft");
  store.setDraftText(otherConversationId, "Leave the other draft alone");
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="" data-exodus-theme="ember" style={{ width: 372, height: 540 }}>
        <ConnectedGitWorkbench
          visible
          resource={{ kind: "git", projectId }}
          container="resources"
          interactionStore={store}
        />
      </div>
    </GTProvider>,
    { router: false },
  );
  await screen.getByRole("tab", { name: "Graph" }).click();
  await screen.getByRole("button", { name: /\/docs · local · all/ }).click();
  const whole = screen.getByRole("button", { name: "Reference entire commit" });
  const fileLabel = "Reference this file's changes";
  const file = page.getByRole("menuitem", { name: fileLabel, exact: true });
  const menu = screen.getByRole("button", { name: "Diff options for theme.ts" });
  const close = screen.getByRole("button", { name: "Close commit details" });
  expect(store.getDraft(conversationId)?.selection).toBeUndefined();
  await expect.element(screen.getByRole("button", { name: fileLabel })).not.toBeInTheDocument();
  await expect.element(file).not.toBeInTheDocument();
  await expect.element(menu).toBeVisible();
  expect(screen.container.querySelectorAll('[data-slot="diff-file-menu-trigger"]')).toHaveLength(1);
  expect(whole.element().getAttribute("data-variant")).toBe("secondary");
  await whole.click();
  const wholeReference = {
    kind: "diff",
    projectId,
    scope: { kind: "commit", commitSha: reviewSource.headRef },
  };
  expect(store.getDraft(conversationId)?.selection?.resource).toEqual(wholeReference);
  (close.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Tab}");
  await expect.element(menu).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(file).toBeVisible();
  await userEvent.keyboard("{End}{ArrowUp}");
  await expect.element(file).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(store.getDraft(conversationId)?.selection?.resource).toEqual({
    ...wholeReference,
    scope: { ...wholeReference.scope, path },
  });
  expect(store.getDraft(conversationId)?.text).toBe("Keep this draft");
  expect(store.getDraft(otherConversationId)?.selection).toBeUndefined();
});
