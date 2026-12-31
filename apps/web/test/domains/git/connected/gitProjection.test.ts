import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { WorkDetailFound } from "@exodus/contracts/work";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  ReviewBranchCommitsResult,
  ReviewDiffPreviewSource,
  TaskFolder,
  ThreadTurnDiff,
  VcsRef,
  VcsStatusResult,
} from "@exodus/contracts/workspace";
import { describe, expect, it, vi } from "vite-plus/test";

import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";

import {
  mapReviewSourceToDiffFiles,
  mapTurnDiffToDiffFiles,
  partitionWorkingTreeChanges,
  splitRawDiffByFile,
} from "~/domains/git/connected/gitDiffMapping";
import {
  appendDraftReference,
  appendReferenceToActiveTargetDraft,
  buildGitCommitDetail,
  deriveGitWorkspaceCopies,
  formatChatCommitReference,
  formatChatFileReference,
  mapBranchCommitsToSummaries,
  mapVcsRefsToBranches,
  resolveGitProjectScope,
  resolveTurnRangeThreadId,
  overlayPresentWorktreeMetadata,
  selectPresentWorktreeThreads,
  type GitWorkspaceThreadShell,
} from "~/domains/git/connected/gitProjection";

const ENV_ID = EnvironmentId.make("env-local");
const PROJECT_ID = ProjectId.make("proj-exodus");
const SCRATCH_ID = ProjectId.make("proj-scratch");
const BOT_ID = BotId.make("bot-ada");
const CONV_ID = ConversationId.make("conv-main");
const OTHER_CONV_ID = ConversationId.make("conv-room");
const THREAD_MAIN_ID = ThreadId.make("thread-main");
const THREAD_WORKER_ID = ThreadId.make("thread-worker-1");
const BINDING_MAIN_ID = BindingId.make("bind-main");
const BINDING_WORKER_ID = BindingId.make("bind-worker-1");
const WORK_ID = WorkItemId.make("work-auth");
const ATTEMPT_ID = WorkAttemptId.make("attempt-1");
const ISO_TS = "2026-11-30T10:00:00.000Z";

function makeProject(overrides?: Partial<EnvironmentProject>): EnvironmentProject {
  return {
    id: PROJECT_ID,
    environmentId: ENV_ID,
    title: "Exodus",
    workspaceRoot: "/repo/exodus",
    defaultModelSelection: null,
    scripts: [],
    createdAt: ISO_TS,
    updatedAt: ISO_TS,
    ...overrides,
  };
}

function makeDomainStateWithWorker(
  workItemStatus: "running" | "completed" = "running",
): DomainProjectionState {
  const base = emptyDomainProjectionState;
  const baseBot = {
    botId: BOT_ID,
    name: "Ada",
    avatar: "ada",
    identityColor: "sage",
    defaultModel: null,
    lifecycle: "active" as const,
    deletionBarrierAt: null,
    isMain: true,
    version: EntityVersion.make(1),
    createdAt: ISO_TS,
    updatedAt: ISO_TS,
  };
  const mainBinding = {
    bindingId: BINDING_MAIN_ID,
    conversationId: CONV_ID,
    botId: BOT_ID,
    kind: "bot_main" as const,
    generation: 1,
    projectId: PROJECT_ID,
    threadId: THREAD_MAIN_ID,
    status: "valid" as const,
    invalidationReason: null,
    version: EntityVersion.make(1),
    createdAt: ISO_TS,
    updatedAt: ISO_TS,
  };
  const workerBinding = {
    bindingId: BINDING_WORKER_ID,
    conversationId: null,
    botId: BOT_ID,
    kind: "ephemeral_worker" as const,
    generation: 1,
    projectId: PROJECT_ID,
    threadId: THREAD_WORKER_ID,
    status: "valid" as const,
    invalidationReason: null,
    version: EntityVersion.make(1),
    createdAt: ISO_TS,
    updatedAt: ISO_TS,
  };
  const currentKey = `conversation:${CONV_ID}`;
  return {
    ...base,
    bots: { [BOT_ID]: baseBot },
    bindings: {
      [BINDING_MAIN_ID]: mainBinding,
      [BINDING_WORKER_ID]: workerBinding,
    },
    currentBindings: {
      [currentKey]: {
        scope: { kind: "conversation" as const, conversationId: CONV_ID },
        bindingId: BINDING_MAIN_ID,
        version: EntityVersion.make(1),
        updatedAt: ISO_TS,
      },
    },
    workItems: {
      [WORK_ID]: {
        workItemId: WORK_ID,
        title: "Fix auth redirect",
        goal: "Repair OAuth callback redirect handling",
        completionCondition: "Tests pass",
        origin: {
          conversationId: CONV_ID,
          bindingId: BINDING_MAIN_ID,
          messageId: null,
          initiator: { kind: "bot" as const, botId: BOT_ID },
          audience: { kind: "bot_private" as const, botId: BOT_ID },
        },
        responsibleBotId: BOT_ID,
        projectId: PROJECT_ID,
        currentAttemptId: ATTEMPT_ID,
        result: null,
        artifacts: [],
        status: workItemStatus,
        version: EntityVersion.make(1),
        createdAt: ISO_TS,
        updatedAt: ISO_TS,
      },
    },
    workAttempts: {
      [ATTEMPT_ID]: {
        attemptId: ATTEMPT_ID,
        workItemId: WORK_ID,
        attemptOrdinal: 1,
        bindingId: BINDING_WORKER_ID,
        childThreadId: THREAD_WORKER_ID,
        launchMode: "idle_standalone" as const,
        parentRunId: null,
        delegatedTaskId: null,
        runId: RunId.make("run-1"),
        executionSnapshotId: null,
        phase:
          workItemStatus === "running"
            ? ("result_pending" as const)
            : ("result_committed" as const),
        terminalOutcome: workItemStatus === "completed" ? ("completed" as const) : null,
        result: null,
        failureReason: null,
        isArchivedLateResult: false,
        version: EntityVersion.make(1),
        createdAt: ISO_TS,
        updatedAt: ISO_TS,
      },
    },
  };
}

function workDetail(state: DomainProjectionState): WorkDetailFound {
  return {
    kind: "found",
    workItem: state.workItems[WORK_ID]!,
    currentAttempt: state.workAttempts[ATTEMPT_ID]!,
    latestDelivery: null,
    workerBinding: state.bindings[BINDING_WORKER_ID]!,
  };
}
function makeThreadShell(overrides?: Partial<GitWorkspaceThreadShell>): GitWorkspaceThreadShell {
  return {
    id: THREAD_WORKER_ID,
    projectId: PROJECT_ID,
    title: "Worker session",
    branch: "feat/auth-fix",
    worktreePath: "/worktrees/auth-fix",
    runtime: null,
    ...overrides,
  };
}

const SAMPLE_MULTI_DIFF = [
  "diff --git a/src/auth.ts b/src/auth.ts",
  "--- a/src/auth.ts",
  "+++ b/src/auth.ts",
  "@@ -1,3 +1,4 @@",
  " export function login() {",
  "-  return false;",
  "+  return true;",
  "+  // ok",
  " }",
  "diff --git a/src/new.ts b/src/new.ts",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/src/new.ts",
  "@@ -0,0 +1,2 @@",
  "+export const created = 1;",
  "+export const two = 2;",
].join("\n");

describe("resolveGitProjectScope", () => {
  it("handles null, loading, missing, scratch, and ready projects cleanly", () => {
    const project = makeProject();
    for (const environmentId of [null, EnvironmentId.make("other-host")]) {
      expect(
        resolveGitProjectScope({
          projectId: PROJECT_ID,
          environmentId,
          projects: [project],
          projectsReady: true,
        }),
      ).toEqual({
        status: "missing_project",
        reason: "not_found",
      });
    }
    const scratch = makeProject({ id: SCRATCH_ID, title: "Scratch", isScratch: true });

    expect(
      resolveGitProjectScope({ projectId: null, projects: [project], projectsReady: true }),
    ).toEqual({ status: "missing_project", reason: "no_project_id" });

    expect(
      resolveGitProjectScope({ projectId: PROJECT_ID, projects: [], projectsReady: false }),
    ).toEqual({ status: "loading" });

    expect(
      resolveGitProjectScope({ projectId: PROJECT_ID, projects: [], projectsReady: true }),
    ).toEqual({ status: "missing_project", reason: "not_found" });

    expect(
      resolveGitProjectScope({
        projectId: SCRATCH_ID,
        projects: [scratch],
        projectsReady: true,
      }),
    ).toEqual({ status: "scratch_project", project: scratch });

    expect(
      resolveGitProjectScope({
        projectId: PROJECT_ID,
        projects: [project, scratch],
        projectsReady: true,
        environmentId: ENV_ID,
      }),
    ).toEqual({
      status: "ready",
      project,
      environmentId: ENV_ID,
      cwd: "/repo/exodus",
    });
  });
});

describe("deriveGitWorkspaceCopies", () => {
  it("derives main workspace and isolated Worker copies with Bot metadata", () => {
    const refs: VcsRef[] = [
      { name: "main", current: true, isDefault: true, worktreePath: "/repo/exodus" },
      {
        name: "feat/auth-fix",
        current: false,
        isDefault: false,
        worktreePath: "/worktrees/auth-fix",
      },
    ];
    const entries = deriveGitWorkspaceCopies({
      projectId: PROJECT_ID,
      mainCwd: "/repo/exodus",
      mainBranch: "main",
      mainChangedFilesCount: 2,
      vcsRefs: refs,
      domainState: makeDomainStateWithWorker("running"),
      threadShells: [makeThreadShell()],
    });

    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      copy: {
        kind: "main",
        branch: "main",
        worktreePath: "/repo/exodus",
        changedFilesCount: 2,
      },
      canCleanup: false,
    });
    expect(entries[1]).toMatchObject({
      copy: {
        kind: "isolated",
        label: "Worker: Fix auth redirect · feat/auth-fix",
        branch: "feat/auth-fix",
        worktreePath: "/worktrees/auth-fix",
        responsibleBotName: "Ada",
        responsibleBotPortraitSrc: getNeighborAvatarById("ada")?.headshot.src,
        workerRunning: true,
      },
      workItemId: WORK_ID,
      threadId: THREAD_WORKER_ID,
      canCleanup: false,
    });
  });

  it("resolves multi-repo TaskFolder worktrees and omits deleted terminal worktrees", () => {
    const taskFolder: TaskFolder = {
      root: "/tasks/t-1",
      projectId: PROJECT_ID,
      projectRoot: "/repo/wrapper",
      anchor: "wrapper",
      projectPath: "/tasks/t-1/wrapper",
      projectIsWorktree: false,
      repositories: [
        {
          repositoryPath: "/repo/exodus",
          worktreePath: "/tasks/t-1/exodus",
          name: "exodus",
        },
      ],
    };
    const entries = deriveGitWorkspaceCopies({
      projectId: PROJECT_ID,
      mainCwd: "/repo/exodus",
      mainBranch: "main",
      vcsRefs: [
        { name: "main", current: true, isDefault: true, worktreePath: "/repo/exodus" },
        {
          name: "feat/auth-fix",
          current: false,
          isDefault: false,
          worktreePath: "/tasks/t-1/exodus",
        },
      ],
      domainState: makeDomainStateWithWorker("completed"),
      verifiedWorkDetails: [workDetail(makeDomainStateWithWorker("completed"))],
      threadShells: [
        makeThreadShell({
          worktreePath: "/tasks/t-1/wrapper",
        }),
      ],
      taskFoldersByPath: new Map([["/tasks/t-1/wrapper", taskFolder]]),
    });

    expect(entries[1]).toMatchObject({
      copy: { kind: "isolated", worktreePath: "/tasks/t-1/exodus", workerRunning: false },
      worktreePath: "/tasks/t-1/exodus",
      canCleanup: true,
    });

    const cleanedEntries = deriveGitWorkspaceCopies({
      projectId: PROJECT_ID,
      mainCwd: "/repo/exodus",
      mainBranch: "main",
      vcsRefs: [{ name: "main", current: true, isDefault: true, worktreePath: "/repo/exodus" }],
      domainState: makeDomainStateWithWorker("completed"),
      threadShells: [makeThreadShell()],
    });
    expect(cleanedEntries).toHaveLength(1);
  });
  it("uses cold exact Worktree metadata without restoring a global Work table, and guards missing or ambiguous identity", () => {
    const complete = makeDomainStateWithWorker("completed");
    const detail = workDetail(complete);
    const cold = { ...complete, workItems: {}, workAttempts: {}, bindings: {} };
    const refs: VcsRef[] = [
      { name: "main", current: true, isDefault: true, worktreePath: "/repo/exodus" },
      {
        name: "feat/auth-fix",
        current: false,
        isDefault: false,
        worktreePath: "/worktrees/auth-fix",
      },
      { name: "manual", current: false, isDefault: false, worktreePath: "/worktrees/manual" },
      { name: "unknown", current: false, isDefault: false, worktreePath: "/worktrees/unknown" },
    ];
    const manual = ThreadId.make("manual");
    const threadShells = [
      makeThreadShell(),
      makeThreadShell({
        id: manual,
        branch: "manual",
        worktreePath: "/worktrees/manual",
        title: "Manual copy",
      }),
      makeThreadShell({ id: ThreadId.make("absent-ref"), worktreePath: "/worktrees/not-present" }),
    ];
    const input = {
      projectId: PROJECT_ID,
      mainCwd: "/repo/exodus",
      mainBranch: "main",
      vcsRefs: refs,
      refsVerified: true,
      threadShells,
    };
    const selected = selectPresentWorktreeThreads(input);
    expect(selected.childThreadIds.toSorted()).toEqual([THREAD_WORKER_ID, manual].toSorted());
    const entries = deriveGitWorkspaceCopies({
      ...input,
      domainState: overlayPresentWorktreeMetadata(cold, [detail]),
      verifiedWorkDetails: [detail],
      nonWorkerThreadIds: [manual],
    });
    expect(cold.workItems).toEqual({});
    expect(entries.find((entry) => entry.workItemId === WORK_ID)).toMatchObject({
      copy: { label: "Worker: Fix auth redirect · feat/auth-fix" },
      canCleanup: true,
    });
    expect(entries.find((entry) => entry.threadId === manual)).toMatchObject({
      workItemId: null,
      canCleanup: true,
    });
    expect(entries.find((entry) => entry.worktreePath === "/worktrees/unknown")).toMatchObject({
      workItemId: null,
      canCleanup: false,
    });
    const unconfirmed = deriveGitWorkspaceCopies({ ...input, domainState: complete });
    expect(unconfirmed.find((entry) => entry.workItemId === WORK_ID)?.canCleanup).toBe(false);
    expect(
      unconfirmed.find((entry) => entry.worktreePath === "/worktrees/manual")?.canCleanup,
    ).toBe(false);
    const ambiguous = {
      ...input,
      threadShells: [...threadShells, makeThreadShell({ id: ThreadId.make("duplicate") })],
    };
    expect(selectPresentWorktreeThreads(ambiguous).childThreadIds).not.toContain(THREAD_WORKER_ID);
    expect(
      deriveGitWorkspaceCopies({
        ...ambiguous,
        domainState: complete,
        verifiedWorkDetails: [detail],
      }).find((entry) => entry.worktreePath === "/worktrees/auth-fix"),
    ).toMatchObject({ workItemId: null, canCleanup: false });
    const newPointer = {
      ...complete,
      workItems: {
        [WORK_ID]: { ...detail.workItem, currentAttemptId: WorkAttemptId.make("new-attempt") },
      },
    };
    const changed = deriveGitWorkspaceCopies({
      ...input,
      domainState: overlayPresentWorktreeMetadata(newPointer, [detail]),
      verifiedWorkDetails: [detail],
    });
    expect(changed.find((entry) => entry.worktreePath === "/worktrees/auth-fix")).toMatchObject({
      workItemId: null,
      canCleanup: false,
    });
    expect(
      deriveGitWorkspaceCopies({
        ...input,
        domainState: complete,
        verifiedWorkDetails: [detail],
        refsVerified: false,
      }).find((entry) => entry.workItemId === WORK_ID)?.canCleanup,
    ).toBe(false);
  });
});

describe("VCS, diff, commit, and branch mapping", () => {
  it("maps branches, commits, working tree partitions, and commit details", () => {
    const status: VcsStatusResult = {
      isRepo: true,
      hasPrimaryRemote: true,
      isDefaultRef: false,
      refName: "feat/ui",
      hasWorkingTreeChanges: true,
      workingTree: {
        files: [
          { path: "src/auth.ts", insertions: 2, deletions: 1 },
          { path: "src/new.ts", insertions: 2, deletions: 0 },
          { path: "README.md", insertions: 1, deletions: 0 },
        ],
        insertions: 5,
        deletions: 1,
      },
      hasUpstream: true,
      aheadCount: 2,
      behindCount: 1,
      pr: null,
    };

    const branches = mapVcsRefsToBranches(
      [
        { name: "main", current: false, isDefault: true, worktreePath: "/repo/exodus" },
        { name: "feat/ui", current: true, isDefault: false, worktreePath: "/repo/exodus" },
        {
          name: "origin/main",
          isRemote: true,
          current: false,
          isDefault: false,
          worktreePath: null,
        },
      ],
      status,
    );
    expect(branches).toEqual([
      { name: "main", kind: "local", isCurrent: false },
      { name: "feat/ui", kind: "local", isCurrent: true, ahead: 2, behind: 1 },
      { name: "origin/main", kind: "remote", isCurrent: false },
    ]);

    const source: ReviewDiffPreviewSource = {
      id: "working-tree",
      kind: "working-tree",
      title: "Uncommitted",
      baseRef: "HEAD",
      headRef: null,
      diff: SAMPLE_MULTI_DIFF,
      diffHash: "hash-1",
      truncated: false,
      files: [
        {
          path: "src/auth.ts",
          previousPath: null,
          changeType: "change",
          additions: 2,
          deletions: 1,
        },
        { path: "src/new.ts", previousPath: null, changeType: "new", additions: 2, deletions: 0 },
      ],
    };

    const split = splitRawDiffByFile(SAMPLE_MULTI_DIFF);
    expect([...split.keys()]).toEqual(["src/auth.ts", "src/new.ts"]);

    const parsed = mapReviewSourceToDiffFiles(source);
    expect(parsed.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([
      ["src/auth.ts", "modified", 2, 1],
      ["src/new.ts", "added", 2, 0],
    ]);

    const partition = partitionWorkingTreeChanges({
      status,
      workingTreeSource: source,
      stagedPaths: new Set(["src/auth.ts"]),
      conflictPaths: new Set(["README.md"]),
    });
    expect(partition.conflicts.map((f) => f.path)).toEqual(["README.md"]);
    expect(partition.staged.map((f) => f.path)).toEqual(["src/auth.ts"]);
    expect(partition.unstaged.map((f) => f.path)).toEqual(["src/new.ts"]);

    const explicitPartition = partitionWorkingTreeChanges({
      status: {
        ...status,
        workingTree: {
          files: [
            {
              path: "src/mixed.ts",
              insertions: 3,
              deletions: 1,
              staged: true,
              unstaged: true,
              untracked: false,
              conflicted: false,
              status: "modified",
              stateDigest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            },
            {
              path: "src/staged-only.ts",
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
              path: "notes.txt",
              insertions: 0,
              deletions: 0,
              staged: false,
              unstaged: true,
              untracked: true,
              conflicted: false,
              status: "untracked",
              stateDigest: "cccccccccccccccccccccccccccccccc",
            },
          ],
          insertions: 4,
          deletions: 1,
        },
      },
      workingTreeSource: null,
    });
    expect(explicitPartition.staged).toEqual([
      expect.objectContaining({
        id: "staged:src/mixed.ts",
        path: "src/mixed.ts",
        section: "staged",
        staged: true,
        unstaged: true,
        untracked: false,
        stateDigest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      }),
      expect.objectContaining({
        id: "staged:src/staged-only.ts",
        path: "src/staged-only.ts",
        section: "staged",
        staged: true,
        unstaged: false,
        untracked: false,
        status: "added",
        stateDigest: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      }),
    ]);
    expect(explicitPartition.unstaged).toEqual([
      expect.objectContaining({
        id: "unstaged:src/mixed.ts",
        path: "src/mixed.ts",
        section: "unstaged",
        staged: true,
        unstaged: true,
        untracked: false,
        stateDigest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      }),
      expect.objectContaining({
        id: "unstaged:notes.txt",
        path: "notes.txt",
        section: "unstaged",
        staged: false,
        unstaged: true,
        untracked: true,
        stateDigest: "cccccccccccccccccccccccccccccccc",
      }),
    ]);

    const commitsResult: ReviewBranchCommitsResult = {
      commits: [
        {
          sha: "abcdef1234567890",
          subject: "Add UI",
          committedAt: ISO_TS,
          parents: ["1234567890abcdef"],
          isHead: true,
          authorName: "Lin",
        },
        {
          sha: "1234567890abcdef",
          subject: "Init",
          committedAt: ISO_TS,
          parents: [],
          isHead: false,
          authorName: "Lin",
        },
      ],
      truncated: false,
    };
    const summaries = mapBranchCommitsToSummaries(commitsResult, "feat/ui");
    expect(summaries[0]).toMatchObject({
      hash: "abcdef1234567890",
      shortHash: "abcdef1",
      parents: ["1234567890abcdef"],
      refs: [{ name: "feat/ui", kind: "head" }],
      isHead: true,
    });

    const detail = buildGitCommitDetail({
      commit: summaries[0]!,
      source: { ...source, id: "commit", kind: "commit" },
      loading: false,
      error: null,
    });
    expect(detail.error).toBeNull();
    expect(detail.files).toHaveLength(2);
  });

  it("maps TurnDiff and resolves conversation turn-range thread IDs", () => {
    const turnDiff: typeof ThreadTurnDiff.Type = {
      threadId: THREAD_MAIN_ID,
      fromTurnCount: 0,
      toTurnCount: 1,
      diff: SAMPLE_MULTI_DIFF,
    };
    const files = mapTurnDiffToDiffFiles(turnDiff, "Exodus");
    expect(files.map((f) => f.path)).toEqual(["src/auth.ts", "src/new.ts"]);

    const domainState = makeDomainStateWithWorker("running");
    expect(
      resolveTurnRangeThreadId({ domainState, conversationId: CONV_ID, projectId: PROJECT_ID }),
    ).toEqual({ status: "ready", threadId: THREAD_MAIN_ID });
    expect(
      resolveTurnRangeThreadId({
        domainState,
        conversationId: OTHER_CONV_ID,
        projectId: PROJECT_ID,
      }),
    ).toEqual({ status: "unavailable" });
  });
});

describe("chat draft reference formatting and InteractionTargetStore insertion", () => {
  it("formats file and commit references and writes to active draft without mutating activeTarget", () => {
    const fileRef = formatChatFileReference("apps/web/src/auth.ts");
    expect(fileRef).toBe("[auth.ts](apps/web/src/auth.ts)");
    expect(formatChatCommitReference("abcdef1234", "Fix bug")).toBe("commit abcdef1234 (Fix bug)");
    expect(appendDraftReference("Check", fileRef)).toBe(`Check ${fileRef}`);

    const store = createInteractionTargetStore({ storage: null });
    const spySetTarget = vi.spyOn(store, "setExplicitTarget");

    expect(appendReferenceToActiveTargetDraft(store, fileRef)).toBeNull();
    expect(store.getActiveTarget()).toBeNull();
    expect(spySetTarget).not.toHaveBeenCalled();

    store.setExplicitTarget({ conversationId: CONV_ID }, "user-select");
    spySetTarget.mockClear();

    expect(appendReferenceToActiveTargetDraft(store, fileRef)).toBe(CONV_ID);
    expect(store.getDraft(CONV_ID)?.text).toBe(fileRef);

    const commitRef = formatChatCommitReference("abcdef1234");
    expect(appendReferenceToActiveTargetDraft(store, commitRef)).toBe(CONV_ID);
    expect(store.getDraft(CONV_ID)?.text).toBe(`${fileRef} ${commitRef}`);
    expect(store.getActiveTarget()).toEqual({ conversationId: CONV_ID });
    expect(spySetTarget).not.toHaveBeenCalled();
  });
});
