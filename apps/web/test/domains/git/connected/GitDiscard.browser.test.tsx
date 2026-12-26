import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { ProjectId } from "@exodus/contracts/protocol/identity";
import type { VcsStatusResult } from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import GitWorkbenchView from "~/domains/git/connected/GitWorkbenchView";
import { render } from "../../../render";

const repo = vi.hoisted(() => ({
  id: "repo-discard",
  environmentId: "local",
  workspaceRoot: "/repo",
}));
const state = vi.hoisted(() => ({
  status: null as VcsStatusResult | null,
  statusRefresh: vi.fn(),
  diffRefresh: vi.fn(),
  refsRefresh: vi.fn(),
  discardCmd: vi.fn(),
  noopCmd: vi.fn(),
}));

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
vi.mock("~/domains/git/connected/GitRepositoryActions", () => ({
  GitRepositoryActions: () => null,
}));
vi.mock("~/domains/git/diff-surface/StyledDiffCodeView", () => ({
  StyledDiffCodeView: () => null,
}));
vi.mock("~/environments/workspace/sourceControl", async (load) => ({
  ...(await load<typeof import("~/environments/workspace/sourceControl")>()),
  useGitStackedAction: () => ({ isPending: false, isAllowed: true, error: null, run: vi.fn() }),
  vcsEnvironment: {
    status: () => "status",
    listRefs: () => "listRefs",
    refreshStatus: "refreshStatus",
    stageFiles: "stageFiles",
    unstageFiles: "unstageFiles",
    discardFiles: "discardFiles",
    cherryPick: "cherryPick",
    mergeBranch: "mergeBranch",
    pull: "pull",
    removeWorktree: "removeWorktree",
    createRef: "createRef",
    switchRef: "switchRef",
  },
}));
vi.mock("~/environments/workspace/review", () => ({
  reviewEnvironment: {
    diffPreview: () => "diffPreview",
    diffFilePatch: () => "diffFilePatch",
    branchCommits: () => "branchCommits",
  },
}));
vi.mock("~/rpc/environmentQuery", async (load) => ({
  ...(await load<typeof import("~/rpc/environmentQuery")>()),
  useEnvironmentQuery: (key: string | null) => {
    if (key === "status") {
      return {
        data: state.status,
        error: null,
        isSuccess: state.status !== null,
        isPending: false,
        refresh: state.statusRefresh,
      };
    }
    if (key === "listRefs") {
      return {
        data: {
          isRepo: true,
          hasPrimaryRemote: false,
          refs: [{ name: "main", current: true, isDefault: true, worktreePath: "/repo" }],
          nextCursor: null,
          totalCount: 1,
        },
        error: null,
        isSuccess: true,
        isPending: false,
        refresh: state.refsRefresh,
      };
    }
    if (key === "diffPreview") {
      return {
        data: { cwd: "/repo", generatedAt: "2026-12-01T00:00:00Z", sources: [] },
        error: null,
        isSuccess: true,
        isPending: false,
        refresh: state.diffRefresh,
      };
    }
    return {
      data: null,
      error: null,
      isSuccess: false,
      isPending: false,
      refresh: vi.fn(),
    };
  },
}));
vi.mock("~/rpc/atomHooks", async (load) => ({
  ...(await load<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: (cmd: string) => (cmd === "discardFiles" ? state.discardCmd : state.noopCmd),
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function makeStatus(files: VcsStatusResult["workingTree"]["files"]): VcsStatusResult {
  return {
    isRepo: true,
    hasPrimaryRemote: false,
    isDefaultRef: true,
    refName: "main",
    hasWorkingTreeChanges: files.length > 0,
    workingTree: {
      rootPath: "/repo",
      files,
      insertions: 0,
      deletions: 0,
    },
    hasUpstream: false,
    aheadCount: 0,
    behindCount: 0,
    pr: null,
  };
}

function resetGitState() {
  state.statusRefresh.mockClear();
  state.diffRefresh.mockClear();
  state.refsRefresh.mockClear();
  state.discardCmd.mockReset();
  state.discardCmd.mockResolvedValue(AsyncResult.success(undefined));
  state.noopCmd.mockReset();
  state.noopCmd.mockResolvedValue(AsyncResult.success(undefined));
}

it("distinguishes discarding unstaged edits from discarding all changes on mixed, staged-new, and untracked files", async () => {
  resetGitState();
  state.status = makeStatus([
    {
      path: "src/mixed.ts",
      insertions: 2,
      deletions: 1,
      staged: true,
      unstaged: true,
      untracked: false,
      conflicted: false,
      status: "modified",
      stateDigest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    },
    {
      path: "src/staged-new.ts",
      insertions: 1,
      deletions: 0,
      staged: true,
      unstaged: false,
      untracked: false,
      conflicted: false,
      status: "added",
      stateDigest: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    },
    {
      path: "scratch.txt",
      insertions: 0,
      deletions: 0,
      staged: false,
      unstaged: true,
      untracked: true,
      conflicted: false,
      status: "untracked",
      stateDigest: "cccccccccccccccccccccccccccccccc",
    },
  ]);

  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ width: 640, height: 540 }}>
        <GitWorkbenchView
          visible
          resource={{ kind: "git", projectId: ProjectId.make(repo.id) }}
          container="resources"
        />
      </div>
    </GTProvider>,
  );

  async function openDiscardForRow(rowId: string, buttonLabel: string) {
    const rowSelect = screen.container.querySelector<HTMLButtonElement>(`[data-row-id="${rowId}"]`);
    expect(rowSelect).not.toBeNull();
    rowSelect!.focus();
    await screen
      .getByRole("region", { name: "Git workbench" })
      .getByRole("button", { name: buttonLabel })
      .click();
  }

  // 1. Mixed file clicked from Changes (unstaged) offers both scopes; confirming unstaged-only keeps index.
  await openDiscardForRow("unstaged:src/mixed.ts", "Discard unstaged changes");
  await expect.element(page.getByText(/keeps staged changes/i)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Discard unstaged only" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Discard all changes" })).toBeVisible();
  await page.getByRole("button", { name: "Discard unstaged only" }).click();

  expect(state.discardCmd).toHaveBeenLastCalledWith({
    environmentId: repo.environmentId,
    input: {
      cwd: "/repo",
      filePaths: ["src/mixed.ts"],
      scope: "worktree",
      expectedStates: [{ path: "src/mixed.ts", stateDigest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }],
    },
  });

  // 2. Same mixed file can explicitly discard all changes.
  await openDiscardForRow("unstaged:src/mixed.ts", "Discard unstaged changes");
  await page.getByRole("button", { name: "Discard all changes" }).click();
  expect(state.discardCmd).toHaveBeenLastCalledWith({
    environmentId: repo.environmentId,
    input: {
      cwd: "/repo",
      filePaths: ["src/mixed.ts"],
      scope: "all",
      expectedStates: [{ path: "src/mixed.ts", stateDigest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }],
    },
  });

  // 3. Staged-only new file clicked from Staged Changes confirms full deletion.
  await openDiscardForRow("staged:src/staged-new.ts", "Discard all changes");
  await expect.element(page.getByText("Delete staged new file?")).toBeVisible();
  await page.getByRole("button", { name: "Delete file" }).click();
  expect(state.discardCmd).toHaveBeenLastCalledWith({
    environmentId: repo.environmentId,
    input: {
      cwd: "/repo",
      filePaths: ["src/staged-new.ts"],
      scope: "all",
      expectedStates: [
        { path: "src/staged-new.ts", stateDigest: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
      ],
    },
  });

  // 4. Pure untracked file confirms worktree deletion.
  await openDiscardForRow("unstaged:scratch.txt", "Delete untracked file");
  await expect.element(page.getByText("Delete untracked file?")).toBeVisible();
  await page.getByRole("button", { name: "Delete file" }).click();
  expect(state.discardCmd).toHaveBeenLastCalledWith({
    environmentId: repo.environmentId,
    input: {
      cwd: "/repo",
      filePaths: ["scratch.txt"],
      scope: "worktree",
      expectedStates: [{ path: "scratch.txt", stateDigest: "cccccccccccccccccccccccccccccccc" }],
    },
  });
});

it("refreshes status and reports the error when a stale discard is rejected or lacks a version digest", async () => {
  resetGitState();
  state.status = makeStatus([
    {
      path: "src/stale.ts",
      insertions: 1,
      deletions: 0,
      staged: false,
      unstaged: true,
      untracked: false,
      conflicted: false,
      status: "modified",
      stateDigest: "dddddddddddddddddddddddddddddddd",
    },
    {
      path: "src/unverified.ts",
      insertions: 1,
      deletions: 0,
      staged: false,
      unstaged: true,
      untracked: false,
      conflicted: false,
      status: "modified",
    },
  ]);

  state.discardCmd.mockResolvedValueOnce(
    AsyncResult.failure(
      Cause.fail(
        new Error(
          'Changes in "src/stale.ts" no longer match the version you viewed. Refresh Git status and try again.',
        ),
      ),
    ),
  );

  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ width: 640, height: 540 }}>
        <GitWorkbenchView
          visible
          resource={{ kind: "git", projectId: ProjectId.make(repo.id) }}
          container="resources"
        />
      </div>
    </GTProvider>,
  );

  const staleRow = screen.container.querySelector<HTMLButtonElement>(
    '[data-row-id="unstaged:src/stale.ts"]',
  );
  expect(staleRow).not.toBeNull();
  staleRow!.focus();
  await screen.getByRole("button", { name: "Discard unstaged changes" }).click();
  await page.getByRole("button", { name: "Discard unstaged" }).click();

  await expect
    .poll(() => screen.getByRole("alert").element().textContent)
    .toMatch(/no longer match/i);
  expect(state.statusRefresh).toHaveBeenCalledTimes(1);

  // Unverified file without stateDigest refuses to invoke discardFiles and refreshes status.
  state.discardCmd.mockClear();
  state.statusRefresh.mockClear();
  const unverifiedRow = screen.container.querySelector<HTMLButtonElement>(
    '[data-row-id="unstaged:src/unverified.ts"]',
  );
  expect(unverifiedRow).not.toBeNull();
  unverifiedRow!.focus();
  await screen.getByRole("button", { name: "Discard unstaged changes" }).click();
  await page.getByRole("button", { name: "Discard unstaged" }).click();

  expect(state.discardCmd).not.toHaveBeenCalled();
  expect(state.statusRefresh).toHaveBeenCalledTimes(1);
  await expect
    .poll(() => screen.getByRole("alert").element().textContent)
    .toMatch(/Could not verify/i);
});
