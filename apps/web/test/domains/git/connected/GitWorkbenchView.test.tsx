import type { EnvironmentThreadShell } from "@exodus/client-runtime/execution";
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
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  ReviewBranchCommitsResult,
  ReviewDiffPreviewInput,
  ReviewDiffPreviewResult,
  ReviewDiffPreviewSource,
  VcsListRefsResult,
  VcsStatusResult,
} from "@exodus/contracts/workspace";
import { AsyncResult } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import type { ComponentProps } from "react";
import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import type { GitWorkbenchProps } from "~/domains/git/workbench/gitWorkbenchTypes";

const PROJECT_ID = ProjectId.make("proj-1");
const SCRATCH_ID = ProjectId.make("proj-scratch");
const ENV_ID = EnvironmentId.make("env-1");
const CONV_ID = ConversationId.make("conv-1");
const BOT_ID = BotId.make("bot-ada");
const BIND_MAIN_ID = BindingId.make("bind-main");
const WORK_ID = WorkItemId.make("work-1");
const ATTEMPT_ID = WorkAttemptId.make("attempt-1");
const BINDING_ID = BindingId.make("bind-worker");
const THREAD_ID = ThreadId.make("thread-worker");
const ISO_TS = "2026-11-30T10:00:00.000Z";

interface MockQueryState<T> {
  readonly data: T | null;
  readonly dataUpdatedAt: number;
  readonly error: unknown;
  readonly failure: unknown;
  readonly isPending: boolean;
  readonly isSuccess: boolean;
  readonly refresh: ReturnType<typeof vi.fn>;
}

function makeQuery<T>(data: T | null, overrides?: Partial<MockQueryState<T>>): MockQueryState<T> {
  return {
    data,
    dataUpdatedAt: data ? 1 : 0,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: data !== null,
    refresh: vi.fn(),
    ...overrides,
  };
}

let mockProjects: EnvironmentProject[] = [];
let mockProjectsReady = true;
let mockThreads: Array<
  Pick<
    EnvironmentThreadShell,
    "environmentId" | "id" | "projectId" | "title" | "branch" | "worktreePath" | "runtime"
  >
> = [];
let mockDomainState: DomainProjectionState = emptyDomainProjectionState;
let mockColdWorktreeDetails: readonly WorkDetailFound[] | undefined;
const worktreeQueries: { projectId: ProjectId | null; childThreadIds: readonly ThreadId[] }[] = [];
let mockQueries = new Map<string, MockQueryState<unknown>>();
let capturedWorkbenchProps: GitWorkbenchProps | null = null;
const mockStackedRun = vi.fn(async () =>
  AsyncResult.success({
    action: "commit",
    branch: { status: "skipped_not_requested" },
    commit: { status: "created" },
    push: { status: "pushed" },
    pr: { status: "skipped_not_requested" },
    toast: { title: "Pushed branch", cta: { kind: "none" } },
  }),
);
const scopedPreviewRequests: ReviewDiffPreviewInput[] = [];
const mockRefreshCmd = vi.fn(async () => AsyncResult.success({}));
const mockStageFilesCmd = vi.fn(async () => AsyncResult.success(undefined));
const mockUnstageFilesCmd = vi.fn(async () => AsyncResult.success(undefined));
const mockDiscardFilesCmd = vi.fn(async () => AsyncResult.success(undefined));
const mockCherryPickCmd = vi.fn(async () =>
  AsyncResult.success({ commitSha: "deadbeef123456", subject: "Wire git workbench" }),
);
const mockMergeBranchCmd = vi.fn(async () =>
  AsyncResult.success({
    mergedBranch: "feat/worker",
    targetBranch: "main",
    commitSha: "cafebabe123456",
    alreadyUpToDate: false,
  }),
);
const mockPullCmd = vi.fn(async () =>
  AsyncResult.success({ status: "pulled", refName: "main", upstreamRef: "origin/main" }),
);
const mockRemoveWorktreeCmd = vi.fn(async () => AsyncResult.success(undefined));
const mockCreateRefCmd = vi.fn(async () => AsyncResult.success({ refName: "feature/test" }));
const mockSwitchRefCmd = vi.fn(async () => AsyncResult.success({ refName: "main" }));

vi.mock("~/domains/git/diff-surface/StyledDiffCodeView", () => ({
  StyledDiffCodeView: () => null,
}));

vi.mock("~/domains/git/workbench/GitWorkbench", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/domains/git/workbench/GitWorkbench")>();
  return {
    GitWorkbench: (props: ComponentProps<typeof actual.GitWorkbench>) => {
      capturedWorkbenchProps = props;
      return actual.GitWorkbench(props);
    },
  };
});

vi.mock("~/ui/useSurfaceTheme", () => ({
  useSurfaceTheme: () => ({
    theme: {
      appearance: "light" as const,
      canvas: "ember",
      ink: "neutral",
      paper: "warm",
      border: "subtle",
      font: "sans",
    },
    attachTheme: () => {},
  }),
}));

vi.mock("~/environments/entities", () => ({
  useProjects: () => mockProjects,
  useAllEnvironmentProjectSnapshotsReady: () => mockProjectsReady,
  useQuietThreadShells: () => mockThreads,
}));

vi.mock("~/environments/environments", () => ({
  usePrimaryEnvironmentId: () => ENV_ID,
}));

vi.mock("~/environments/exodus", () => ({
  useExodusDomainProjection: () => ({ status: "ready" as const, state: mockDomainState }),
}));

const gitTaskState = vi.hoisted(() => ({
  folders: new Map<
    string,
    {
      readonly taskFolder: {
        readonly projectIsWorktree: boolean;
        readonly projectRoot: string;
        readonly projectPath: string;
        readonly repositories: ReadonlyArray<{
          readonly repositoryPath: string;
          readonly worktreePath: string;
        }>;
      } | null;
    }
  >(),
}));

vi.mock("~/domains/git/connected/GitRepositoryActions", () => ({
  GitRepositoryActions: () => null,
}));

vi.mock("~/environments/workspace/filesystem", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const atoms = new Map<string, unknown>();
  return {
    filesystemEnvironment: {
      taskFolder: ({ input }: { input: { worktreePath: string } }) => {
        const cached = atoms.get(input.worktreePath);
        if (cached) return cached;
        const atom = Atom.make(() => {
          const data = gitTaskState.folders.get(input.worktreePath);
          return data === undefined ? AsyncResult.initial(false) : AsyncResult.success(data);
        });
        atoms.set(input.worktreePath, atom);
        return atom;
      },
    },
  };
});

vi.mock("~/environments/workspace/sourceControl", () => ({
  useGitStackedAction: () => ({
    isPending: false,
    isAllowed: true,
    error: null,
    run: mockStackedRun,
    resetError: vi.fn(),
  }),
  vcsEnvironment: {
    status: ({ input }: { input: { cwd: string } }) => `status:${input.cwd}`,
    listRefs: ({ input }: { input: { cwd: string } }) => `listRefs:${input.cwd}`,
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
    diffPreview: ({ input }: { input: ReviewDiffPreviewInput }) =>
      input.commitSha
        ? `diffPreview:${input.cwd}:commit:${input.commitSha}`
        : `diffPreview:${input.cwd}:${input.sourceKind}`,
    diffFilePatch: ({
      input,
    }: {
      input: {
        request: ReviewDiffPreviewInput & { file: NonNullable<ReviewDiffPreviewInput["file"]> };
        preview?: ReviewDiffPreviewInput;
        cacheKey: string;
      };
    }) => {
      scopedPreviewRequests.push(input.request);
      expect(input.preview).toEqual({ cwd: input.request.cwd, sourceKind: "working-tree" });
      expect(input.cacheKey).toBe(JSON.stringify(input.request));
      return scopedDiffKey(
        input.request.cwd,
        input.request.file.path,
        input.request.file.comparison,
      );
    },
    branchCommits: ({ input }: { input: { cwd: string } }) => `branchCommits:${input.cwd}`,
  },
}));

vi.mock("~/environments/workBatch", () => ({
  useProjectWorktreeBatch: (
    _host: EnvironmentId | null,
    projectId: ProjectId | null,
    childThreadIds: readonly ThreadId[],
    _state: DomainProjectionState,
    enabled: boolean,
  ) => {
    if (enabled) worktreeQueries.push({ projectId, childThreadIds });
    const items = enabled
      ? (
          mockColdWorktreeDetails ??
          Object.values(mockDomainState.workItems).flatMap((workItem): WorkDetailFound[] => {
            const currentAttempt = workItem.currentAttemptId
              ? mockDomainState.workAttempts[workItem.currentAttemptId]
              : undefined;
            const workerBinding = currentAttempt
              ? mockDomainState.bindings[currentAttempt.bindingId]
              : undefined;
            return currentAttempt && workerBinding
              ? [{ kind: "found", workItem, currentAttempt, latestDelivery: null, workerBinding }]
              : [];
          })
        ).filter(
          (item) =>
            item.currentAttempt && childThreadIds.includes(item.currentAttempt.childThreadId),
        )
      : [];
    return { status: "ready", items, nonWorkerThreadIds: [], scopeKey: null };
  },
}));
vi.mock("~/rpc/environmentQuery", () => ({
  useEnvironmentQuery: (atomKey: string | null) => {
    if (!atomKey) return makeQuery(null);
    return mockQueries.get(atomKey) ?? makeQuery(null);
  },
}));

vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: (cmd: string) =>
    cmd === "stageFiles"
      ? mockStageFilesCmd
      : cmd === "unstageFiles"
        ? mockUnstageFilesCmd
        : cmd === "discardFiles"
          ? mockDiscardFilesCmd
          : cmd === "cherryPick"
            ? mockCherryPickCmd
            : cmd === "mergeBranch"
              ? mockMergeBranchCmd
              : cmd === "pull"
                ? mockPullCmd
                : cmd === "removeWorktree"
                  ? mockRemoveWorktreeCmd
                  : cmd === "createRef"
                    ? mockCreateRefCmd
                    : cmd === "switchRef"
                      ? mockSwitchRefCmd
                      : mockRefreshCmd,
}));

vi.mock("~/space/spaceStore", () => ({
  defaultSpaceStore: {
    openResourceInTemporaryLayer: vi.fn(),
    getSnapshot: () => ({
      revision: "rev-1",
      activeSpace: { saved: { resources: { preferredWidthPx: 420 } } },
    }),
    requestResourcesWidth: vi.fn(),
  },
}));

const { readHistoryWindow } = await import("~/domains/git/connected/useCommitHistory");
const GitWorkbenchViewModule = await import("~/domains/git/connected/GitWorkbenchView");
const { default: GitWorkbenchView, ConnectedGitWorkbench } = GitWorkbenchViewModule;

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function renderWorkbench(props: ComponentProps<typeof ConnectedGitWorkbench>) {
  return renderToStaticMarkup(
    <RegistryContext.Provider value={AtomRegistry.make()}>
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedGitWorkbench {...props} />
      </GTProvider>
    </RegistryContext.Provider>,
  );
}

function scopedDiffKey(cwd: string, path: string, comparison: string | undefined) {
  return JSON.stringify([cwd, path, comparison]);
}

const SAMPLE_STATUS: VcsStatusResult = {
  isRepo: true,
  hasPrimaryRemote: true,
  isDefaultRef: true,
  refName: "main",
  hasWorkingTreeChanges: true,
  workingTree: {
    files: [
      {
        path: "src/app.ts",
        insertions: 2,
        deletions: 1,
        stateDigest: "11111111111111111111111111111111",
      },
    ],
    insertions: 2,
    deletions: 1,
  },
  hasUpstream: true,
  aheadCount: 1,
  behindCount: 0,
  pr: null,
};

const SAMPLE_REFS: VcsListRefsResult = {
  refs: [
    { name: "main", current: true, isDefault: true, worktreePath: "/repo/main" },
    { name: "feat/worker", current: false, isDefault: false, worktreePath: "/wt/worker-1" },
  ],
  isRepo: true,
  hasPrimaryRemote: true,
  nextCursor: null,
  totalCount: 2,
};

const SAMPLE_DIFF_PREVIEW: ReviewDiffPreviewResult = {
  cwd: "/repo/main",
  generatedAt: "2026-11-30T10:00:00.000Z" as unknown as ReviewDiffPreviewResult["generatedAt"],
  sources: [
    {
      id: "working-tree",
      kind: "working-tree",
      title: "Uncommitted",
      baseRef: "HEAD",
      headRef: null,
      diff: [
        "diff --git a/src/app.ts b/src/app.ts",
        "--- a/src/app.ts",
        "+++ b/src/app.ts",
        "@@ -1 +1,2 @@",
        "-const a = 1;",
        "+const a = 2;",
        "+const b = 3;",
      ].join("\n"),
      diffHash: "dh-1",
      truncated: false,
      files: [
        {
          path: "src/app.ts",
          previousPath: null,
          changeType: "change",
          additions: 2,
          deletions: 1,
        },
      ],
    },
  ],
};

const SAMPLE_COMMITS: ReviewBranchCommitsResult = {
  commits: [
    {
      sha: "deadbeef123456",
      subject: "Wire git workbench",
      committedAt: ISO_TS,
      parents: [],
      isHead: true,
      authorName: "Lin",
    },
  ],
  truncated: false,
};

beforeEach(() => {
  capturedWorkbenchProps = null;
  mockColdWorktreeDetails = undefined;
  worktreeQueries.length = 0;
  scopedPreviewRequests.length = 0;
  mockProjectsReady = true;
  mockProjects = [
    {
      id: PROJECT_ID,
      environmentId: ENV_ID,
      title: "Exodus",
      workspaceRoot: "/repo/main",
      defaultModelSelection: null,
      scripts: [],
      createdAt: ISO_TS,
      updatedAt: ISO_TS,
    },
  ];
  mockThreads = [
    {
      environmentId: ENV_ID,
      id: THREAD_ID,
      projectId: PROJECT_ID,
      title: "Worker session",
      branch: "feat/worker",
      worktreePath: "/wt/worker-1",
      runtime: null,
    },
  ];
  const baseDomain = emptyDomainProjectionState;
  mockDomainState = {
    ...baseDomain,
    bots: {
      [BOT_ID]: {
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
      },
    },
    bindings: {
      [BINDING_ID]: {
        bindingId: BINDING_ID,
        conversationId: null,
        botId: BOT_ID,
        kind: "ephemeral_worker" as const,
        generation: 1,
        projectId: PROJECT_ID,
        threadId: THREAD_ID,
        status: "valid" as const,
        invalidationReason: null,
        version: EntityVersion.make(1),
        createdAt: ISO_TS,
        updatedAt: ISO_TS,
      },
    },
    workItems: {
      [WORK_ID]: {
        workItemId: WORK_ID,
        title: "Refactor panel",
        goal: "Refactor panel",
        completionCondition: "Pass checks",
        origin: {
          conversationId: CONV_ID,
          bindingId: BIND_MAIN_ID,
          messageId: null,
          initiator: { kind: "bot" as const, botId: BOT_ID },
          audience: { kind: "bot_private" as const, botId: BOT_ID },
        },
        responsibleBotId: BOT_ID,
        projectId: PROJECT_ID,
        currentAttemptId: ATTEMPT_ID,
        result: null,
        artifacts: [],
        status: "completed" as const,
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
        bindingId: BINDING_ID,
        childThreadId: THREAD_ID,
        launchMode: "idle_standalone" as const,
        parentRunId: null,
        delegatedTaskId: null,
        runId: null,
        executionSnapshotId: null,
        phase: "result_committed" as const,
        terminalOutcome: "completed" as const,
        result: null,
        failureReason: null,
        isArchivedLateResult: false,
        version: EntityVersion.make(1),
        createdAt: ISO_TS,
        updatedAt: ISO_TS,
      },
    },
  };
  gitTaskState.folders.set("/wt/worker-1", { taskFolder: null });
  mockQueries = new Map<string, MockQueryState<unknown>>([
    ["status:/repo/main", makeQuery(SAMPLE_STATUS)],
    ["listRefs:/repo/main", makeQuery(SAMPLE_REFS)],
    ["diffPreview:/repo/main:working-tree", makeQuery(SAMPLE_DIFF_PREVIEW)],
    ["branchCommits:/repo/main", makeQuery(SAMPLE_COMMITS)],
  ]);
  mockStackedRun.mockClear();
  mockRefreshCmd.mockClear();
  mockStageFilesCmd.mockClear();
  mockUnstageFilesCmd.mockClear();
  mockDiscardFilesCmd.mockClear();
  mockCherryPickCmd.mockClear();
  mockMergeBranchCmd.mockClear();
  mockPullCmd.mockClear();
  mockRemoveWorktreeCmd.mockClear();
  mockSwitchRefCmd.mockClear();
  mockCreateRefCmd.mockClear();
});

describe("GitWorkbenchView & ConnectedGitWorkbench", () => {
  it("loads only the selected tracked comparison and never shows the aggregate as scoped", () => {
    const props = {
      resource: { kind: "git", projectId: PROJECT_ID },
      container: "resources",
      visible: true,
    } as const;
    const dirtyFile = SAMPLE_STATUS.workingTree.files[0]!;
    const renderOnlyGroups = (staged: boolean) => {
      mockQueries.set(
        "status:/repo/main",
        makeQuery({
          ...SAMPLE_STATUS,
          workingTree: {
            ...SAMPLE_STATUS.workingTree,
            files: [
              { ...dirtyFile, staged, unstaged: true },
              { ...dirtyFile, path: "src/other.ts" },
            ],
          },
        }),
      );
      scopedPreviewRequests.length = 0;
      return renderWorkbench(props);
    };

    const stagedKey = scopedDiffKey("/repo/main", "src/app.ts", "head-index");
    const unstagedKey = scopedDiffKey("/repo/main", "src/app.ts", "index-worktree");
    const makeScoped = (
      comparison: "head-index" | "index-worktree",
      text: string,
    ): ReviewDiffPreviewSource => ({
      ...SAMPLE_DIFF_PREVIEW.sources[0]!,
      comparison,
      diff: SAMPLE_DIFF_PREVIEW.sources[0]!.diff.replace("const a = 2;", text),
    });
    mockQueries.set(stagedKey, makeQuery(makeScoped("head-index", "staged changes")));
    mockQueries.set(unstagedKey, makeQuery(makeScoped("index-worktree", "unstaged changes")));

    renderOnlyGroups(true);
    expect(scopedPreviewRequests).toEqual([
      {
        cwd: "/repo/main",
        sourceKind: "working-tree",
        file: {
          path: "src/app.ts",
          previousPath: null,
          sourceKind: "working-tree",
          comparison: "head-index",
        },
      },
    ]);
    expect(capturedWorkbenchProps?.staged?.[0]).toMatchObject({ additions: 0, deletions: 0 });
    expect(capturedWorkbenchProps?.unstaged?.[0]).toMatchObject({ additions: 0, deletions: 0 });
    expect(capturedWorkbenchProps?.selectedChangePreview?.file?.patch).toContain("staged changes");

    renderOnlyGroups(false);
    expect(scopedPreviewRequests.map(({ file }) => file?.comparison)).toEqual(["index-worktree"]);
    expect(capturedWorkbenchProps?.selectedChangePreview?.file?.patch).toContain(
      "unstaged changes",
    );

    for (const response of [
      SAMPLE_DIFF_PREVIEW.sources[0]!,
      makeScoped("head-index", "STALE STAGED PATCH"),
      { ...makeScoped("index-worktree", "WRONG SOURCE PATCH"), kind: "commit" },
      {
        ...makeScoped("index-worktree", "WRONG FILE PATCH"),
        diff: "",
        files: [{ path: "src/other.ts", previousPath: null, additions: 2, deletions: 1 }],
      },
    ]) {
      mockQueries.set(unstagedKey, makeQuery(response));
      const html = renderOnlyGroups(false);
      expect(capturedWorkbenchProps?.selectedChangePreview?.file).toBeNull();
      expect(html).toContain("This comparison is not available.");
      expect(html).not.toContain('data-slot="diff-surface-code"');
    }

    mockQueries.set(
      unstagedKey,
      makeQuery(makeScoped("index-worktree", "PREVIOUS PATCH"), { isPending: true }),
    );
    expect(renderOnlyGroups(false)).toContain('aria-label="Loading diff"');
    expect(capturedWorkbenchProps?.selectedChangePreview?.file).toBeNull();

    mockQueries.set(
      unstagedKey,
      makeQuery({
        ...makeScoped("index-worktree", "no scoped changes"),
        diff: "",
        files: [],
      }),
    );
    expect(renderOnlyGroups(false)).toContain("No changes in this comparison");
    expect(capturedWorkbenchProps?.selectedChangePreview?.file).toBeNull();

    scopedPreviewRequests.length = 0;
    renderWorkbench({ ...props, visible: false });
    expect(scopedPreviewRequests).toEqual([]);
  });

  it("exposes default export only for GitWorkbenchView without duplicate named export", () => {
    expect(typeof GitWorkbenchView).toBe("function");
    expect(Object.keys(GitWorkbenchViewModule)).not.toContain("GitWorkbenchView");
    const html = renderToStaticMarkup(
      <RegistryContext.Provider value={AtomRegistry.make()}>
        <GTProvider locale="en" translations={{ en: {} }}>
          <GitWorkbenchView
            resource={{ kind: "git", projectId: PROJECT_ID }}
            container="resources"
            visible
          />
        </GTProvider>
      </RegistryContext.Provider>,
    );
    expect(html).toContain("Main workspace · main");
  });

  it("renders loading, scratch/missing project, non-Git repo, and error+retry states", () => {
    mockQueries.set("status:/repo/main", makeQuery(null, { isPending: true }));
    const loadingHtml = renderWorkbench({
      resource: { kind: "git", projectId: PROJECT_ID },
      container: "resources",
      visible: true,
    });
    expect(capturedWorkbenchProps?.loading).toBe(true);
    expect(loadingHtml.length).toBeGreaterThan(0);

    mockProjects = [
      {
        id: SCRATCH_ID,
        environmentId: ENV_ID,
        title: "Scratch",
        workspaceRoot: "/scratch/1",
        isScratch: true,
        defaultModelSelection: null,
        scripts: [],
        createdAt: ISO_TS,
        updatedAt: ISO_TS,
      },
    ];
    const scratchHtml = renderWorkbench({
      resource: { kind: "git", projectId: SCRATCH_ID },
      container: "resources",
      visible: true,
    });
    expect(scratchHtml).toContain("Project repository required");

    mockProjects = [
      {
        id: PROJECT_ID,
        environmentId: ENV_ID,
        title: "Plain Folder",
        workspaceRoot: "/repo/plain",
        defaultModelSelection: null,
        scripts: [],
        createdAt: ISO_TS,
        updatedAt: ISO_TS,
      },
    ];
    mockQueries.set(
      "status:/repo/plain",
      makeQuery<VcsStatusResult>({
        ...SAMPLE_STATUS,
        isRepo: false,
        hasWorkingTreeChanges: false,
        workingTree: { files: [], insertions: 0, deletions: 0 },
      }),
    );
    const nonRepoHtml = renderWorkbench({
      resource: { kind: "git", projectId: PROJECT_ID },
      container: "resources",
      visible: true,
    });
    expect(nonRepoHtml).toContain("Not a Git repository");

    const errorRefresh = vi.fn();
    mockQueries.set(
      "status:/repo/plain",
      makeQuery(null, { error: new Error("git daemon failed"), refresh: errorRefresh }),
    );
    const errorHtml = renderWorkbench({
      resource: { kind: "git", projectId: PROJECT_ID },
      container: "resources",
      visible: true,
    });
    expect(errorHtml).toContain("git daemon failed");
    capturedWorkbenchProps?.onRetry?.();
    expect(errorRefresh).toHaveBeenCalledTimes(1);
  });

  it("wires workspace copies, commit action, worktree cleanup, and draft-only chat references", async () => {
    const store = createInteractionTargetStore({ storage: null });
    store.setExplicitTarget({ conversationId: CONV_ID }, "user-select");
    const spySetTarget = vi.spyOn(store, "setExplicitTarget");

    const html = renderWorkbench({
      resource: { kind: "git", projectId: PROJECT_ID },
      container: "resources",
      visible: true,
      interactionStore: store,
    });

    expect(html).toContain("Main workspace · main");
    expect(html).toContain("app.ts");
    expect(capturedWorkbenchProps?.workspaceCopies).toHaveLength(2);
    expect(capturedWorkbenchProps?.workspaceCopies?.[1]).toMatchObject({
      label: "Worker: Refactor panel · feat/worker",
      responsibleBotName: "Ada",
      responsibleBotPortraitSrc: getNeighborAvatarById("ada")?.headshot.src,
      workerRunning: false,
      worktreePath: "/wt/worker-1",
    });

    capturedWorkbenchProps?.onBringToConversation?.("src/app.ts");
    expect(store.getDraft(CONV_ID)?.selection).toEqual({
      resource: { kind: "file", projectId: PROJECT_ID, path: "src/app.ts" },
      label: "app.ts",
      excerpt: "src/app.ts",
    });

    capturedWorkbenchProps?.onBringCommitToConversation?.("deadbeef123456");
    expect(store.getDraft(CONV_ID)?.selection).toEqual({
      resource: {
        kind: "diff",
        projectId: PROJECT_ID,
        scope: { kind: "commit", commitSha: "deadbeef123456" },
      },
      label: "commit deadbee",
      excerpt: "deadbeef123456",
    });
    expect(store.getActiveTarget()).toEqual({ conversationId: CONV_ID });
    expect(spySetTarget).not.toHaveBeenCalled();

    const emptyStore = createInteractionTargetStore({ storage: null });
    const emptySpy = vi.spyOn(emptyStore, "setExplicitTarget");
    renderWorkbench({
      resource: { kind: "git", projectId: PROJECT_ID },
      container: "resources",
      visible: true,
      interactionStore: emptyStore,
    });
    capturedWorkbenchProps?.onBringToConversation?.("src/app.ts");
    expect(emptyStore.getActiveTarget()).toBeNull();
    expect(emptySpy).not.toHaveBeenCalled();

    await capturedWorkbenchProps?.onCommit?.({
      message: "Ship changes",
      amend: false,
      stageAll: true,
    });
    expect(mockStackedRun).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "commit",
        commitMessage: "Ship changes",
        projectId: PROJECT_ID,
      }),
    );

    capturedWorkbenchProps?.onSelectWorkspaceCopy?.("isolated:/wt/worker-1");
  });

  it("projects a cold exact Worker only for present refs and never enables cleanup from missing metadata", () => {
    mockColdWorktreeDetails = [
      {
        kind: "found",
        workItem: mockDomainState.workItems[WORK_ID]!,
        currentAttempt: mockDomainState.workAttempts[ATTEMPT_ID]!,
        workerBinding: mockDomainState.bindings[BINDING_ID]!,
        latestDelivery: null,
      },
    ];
    mockDomainState = { ...mockDomainState, workItems: {}, workAttempts: {}, bindings: {} };
    const props = {
      resource: { kind: "git", projectId: PROJECT_ID } as const,
      container: "resources" as const,
      visible: true,
      focusedWorktreePath: "/wt/worker-1",
    };
    renderWorkbench(props);
    expect(worktreeQueries.at(-1)).toEqual({ projectId: PROJECT_ID, childThreadIds: [THREAD_ID] });
    expect(capturedWorkbenchProps?.workspaceCopies?.[1]).toMatchObject({
      workerId: WORK_ID,
      label: "Worker: Refactor panel · feat/worker",
    });
    expect(capturedWorkbenchProps?.onCleanupWorkspaceCopy).toBeTypeOf("function");
    mockColdWorktreeDetails = [];
    renderWorkbench(props);
    expect(capturedWorkbenchProps?.workspaceCopies?.[1]?.workerId).toBeUndefined();
    expect(capturedWorkbenchProps?.onCleanupWorkspaceCopy).toBeUndefined();
    mockQueries.set(
      "listRefs:/repo/main",
      makeQuery({ ...SAMPLE_REFS, refs: [SAMPLE_REFS.refs[0]!] }),
    );
    renderWorkbench(props);
    expect(worktreeQueries.at(-1)?.childThreadIds).toEqual([]);
    expect(capturedWorkbenchProps?.workspaceCopies).toHaveLength(1);
  });
  it("wires real staging, unstaging, amend, pull, push, switch branch, merge, cherry-pick, and non-destructive errors", async () => {
    mockQueries.set(
      "status:/repo/main",
      makeQuery<VcsStatusResult>({
        ...SAMPLE_STATUS,
        workingTree: {
          files: [
            {
              path: "src/app.ts",
              insertions: 2,
              deletions: 1,
              staged: true,
              unstaged: true,
              status: "modified",
            },
          ],
          insertions: 2,
          deletions: 1,
        },
      }),
    );

    renderWorkbench({
      resource: { kind: "git", projectId: PROJECT_ID },
      container: "resources",
      visible: true,
    });

    // Partially staged file appears in both lists with distinct IDs.
    expect(capturedWorkbenchProps?.staged?.map((f) => f.id)).toEqual(["staged:src/app.ts"]);
    expect(capturedWorkbenchProps?.unstaged?.map((f) => f.id)).toEqual(["unstaged:src/app.ts"]);

    await capturedWorkbenchProps?.onStageFile?.(capturedWorkbenchProps.unstaged![0]!);
    expect(mockStageFilesCmd).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: { cwd: "/repo/main", filePaths: ["src/app.ts"] },
    });

    await capturedWorkbenchProps?.onUnstageFile?.(capturedWorkbenchProps.staged![0]!);
    expect(mockUnstageFilesCmd).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: { cwd: "/repo/main", filePaths: ["src/app.ts"] },
    });

    await capturedWorkbenchProps?.onStageAll?.();
    expect(mockStageFilesCmd).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: { cwd: "/repo/main" },
    });

    await capturedWorkbenchProps?.onUnstageAll?.();
    expect(mockUnstageFilesCmd).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: { cwd: "/repo/main" },
    });

    await capturedWorkbenchProps?.onCommit?.({
      message: "Amend staged changes",
      amend: true,
      stageAll: false,
    });
    expect(mockStackedRun).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "commit",
        commitMessage: "Amend staged changes",
        projectId: PROJECT_ID,
        amend: true,
        useStagedOnly: true,
      }),
    );

    await capturedWorkbenchProps?.onPull?.();
    expect(mockPullCmd).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: { cwd: "/repo/main" },
    });

    await capturedWorkbenchProps?.onPush?.();
    expect(mockStackedRun).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "push",
        projectId: PROJECT_ID,
      }),
    );

    await capturedWorkbenchProps?.onSwitchBranch?.("feat/worker");
    expect(mockSwitchRefCmd).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: { cwd: "/repo/main", refName: "feat/worker" },
    });

    await capturedWorkbenchProps?.onMergeWorkspaceCopy?.("isolated:/wt/worker-1");
    expect(mockMergeBranchCmd).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: { cwd: "/repo/main", sourceBranch: "feat/worker", targetBranch: "main" },
    });

    await capturedWorkbenchProps?.onCherryPick?.({
      hash: "deadbeef123456",
      shortHash: "deadbee",
      parents: [],
      subject: "Initial commit",
      authorName: "Ada",
      timestamp: ISO_TS,
    });
    expect(mockCherryPickCmd).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: { cwd: "/repo/main", commitSha: "deadbeef123456" },
    });

    await capturedWorkbenchProps?.onCheckoutCommit?.({
      hash: "deadbeef123456",
      shortHash: "deadbee",
      parents: [],
      subject: "Initial commit",
      authorName: "Ada",
      timestamp: ISO_TS,
    });
    expect(mockSwitchRefCmd).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: { cwd: "/repo/main", refName: "deadbeef123456" },
    });

    // Supports focusing a specific Worker worktree copy when requested.
    renderWorkbench({
      resource: { kind: "git", projectId: PROJECT_ID },
      focusedWorktreePath: "/wt/worker-1",
      container: "resources",
      visible: true,
    });
    expect(capturedWorkbenchProps?.activeWorkspaceCopyId).toBe("isolated:/wt/worker-1");
    expect(capturedWorkbenchProps?.onOpenFile).toBeUndefined();
    expect(capturedWorkbenchProps?.onBringToConversation).toBeUndefined();
  });

  it("counts changes only for Git copies with matching observed status", () => {
    const worktreePath = "/wt/worker-1";
    const queryKey = `status:${worktreePath}`;
    const status: VcsStatusResult = {
      ...SAMPLE_STATUS,
      refName: "feat/worker",
      workingTree: { ...SAMPLE_STATUS.workingTree, rootPath: worktreePath },
    };
    const counts = (focusedWorktreePath: string | null = worktreePath) => {
      renderWorkbench({
        resource: { kind: "git", projectId: PROJECT_ID },
        container: "resources",
        visible: true,
        focusedWorktreePath,
      });
      return capturedWorkbenchProps?.workspaceCopies?.map((copy) => copy.changedFilesCount);
    };

    expect(counts()).toEqual([1, null]);
    mockQueries.set(queryKey, makeQuery(status, { isPending: true }));
    expect(counts()).toEqual([1, 1]);
    expect(counts(null)).toEqual([1, null]);

    mockQueries.set(
      queryKey,
      makeQuery({ ...status, workingTree: { ...status.workingTree, rootPath: "/other" } }),
    );
    expect(counts()).toEqual([1, null]);

    mockQueries.set(
      queryKey,
      makeQuery({
        ...status,
        hasWorkingTreeChanges: false,
        workingTree: { rootPath: worktreePath, files: [], insertions: 0, deletions: 0 },
      }),
    );
    expect(counts()).toEqual([1, 0]);

    mockQueries.set(queryKey, makeQuery(status, { error: "Read failed", isSuccess: false }));
    mockQueries.set("status:/repo/main", makeQuery(null, { isPending: true }));
    expect(counts()).toEqual([null, null]);
  });

  it("remaps a ninth task folder instead of stopping at eight subscriptions", () => {
    const templateBinding = mockDomainState.bindings[BINDING_ID]!;
    const templateItem = mockDomainState.workItems[WORK_ID]!;
    const templateAttempt = mockDomainState.workAttempts[ATTEMPT_ID]!;
    const bindings = { ...mockDomainState.bindings };
    const workItems = { ...mockDomainState.workItems };
    const workAttempts = { ...mockDomainState.workAttempts };
    mockThreads = [];
    for (let index = 1; index <= 9; index += 1) {
      const threadId = ThreadId.make(`thread-wt-${index}`);
      const bindingId = BindingId.make(`bind-wt-${index}`);
      const workId = WorkItemId.make(`work-wt-${index}`);
      const attemptId = WorkAttemptId.make(`attempt-wt-${index}`);
      const rawPath = `/task/${index}`;
      mockThreads.push({
        environmentId: ENV_ID,
        id: threadId,
        projectId: PROJECT_ID,
        title: `Worker ${index}`,
        branch: "feat/worker",
        worktreePath: rawPath,
        runtime: null,
      });
      gitTaskState.folders.set(rawPath, {
        taskFolder: {
          projectIsWorktree: true,
          projectRoot: "/repo/main",
          projectPath: `/repo/wt-${index}`,
          repositories: [],
        },
      });
      bindings[bindingId] = { ...templateBinding, bindingId, threadId };
      workAttempts[attemptId] = {
        ...templateAttempt,
        attemptId,
        workItemId: workId,
        bindingId,
        childThreadId: threadId,
      };
      workItems[workId] = {
        ...templateItem,
        workItemId: workId,
        currentAttemptId: attemptId,
        status: "running",
        title: `Task ${index}`,
      };
    }
    mockDomainState = { ...mockDomainState, bindings, workItems, workAttempts };
    renderWorkbench({
      resource: { kind: "git", projectId: PROJECT_ID },
      container: "resources",
      visible: true,
    });
    const paths = capturedWorkbenchProps?.workspaceCopies?.map((copy) => copy.worktreePath);
    expect(paths).toContain("/repo/wt-9");
    expect(paths).not.toContain("/task/9");
    expect(capturedWorkbenchProps?.workspaceCopies?.length).toBeGreaterThan(8);
  });
});

it("does not splice a delayed branch response or a changed snapshot into the loaded prefix", () => {
  const filter = { scope: "local" as const, branch: null };
  const cursor = { snapshot: "a".repeat(64), previousSha: "deadbeef123456", offset: 1 };
  const prefix = { commits: SAMPLE_COMMITS.commits, cursor };
  const first = {
    ...SAMPLE_COMMITS,
    truncated: true,
    historyPage: { scope: filter.scope, snapshot: cursor.snapshot, nextCursor: cursor, offset: 0 },
  };
  const page = {
    commits: [
      {
        ...SAMPLE_COMMITS.commits[0]!,
        sha: "older",
        refs: [{ kind: "tag" as const, name: "release" }],
      },
    ],
    truncated: false,
    historyPage: { ...first.historyPage, nextCursor: null, offset: 1 },
  };
  expect(readHistoryWindow(filter, first, prefix, page).commits.map((item) => item.sha)).toEqual([
    "deadbeef123456",
    "older",
  ]);
  expect(readHistoryWindow(filter, first, prefix, null).commits).toBe(prefix.commits);
  for (const stale of [
    { ...page, historyPage: { ...page.historyPage, scope: "remote" as const } },
    { ...page, historyPage: { ...page.historyPage, branch: "other" } },
    { ...page, historyPage: { ...page.historyPage, offset: 0 } },
    { ...page, historyPage: { ...page.historyPage, snapshot: "b".repeat(64) } },
    { ...page, commits: first.commits },
  ]) {
    const result = readHistoryWindow(filter, first, prefix, stale);
    expect(result.changed).toBe(true);
    expect(result.commits).toBe(prefix.commits);
    expect(result.nextCursor).toBeNull();
  }
});
