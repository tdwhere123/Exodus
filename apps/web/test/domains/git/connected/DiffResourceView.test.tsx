import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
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
} from "@exodus/contracts/protocol/identity";
import type {
  ReviewDiffPreviewResult,
  ThreadTurnDiff,
  VcsStatusResult,
} from "@exodus/contracts/workspace";
import { GTProvider, initializeGT } from "gt-react";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import type { DiffSurfaceProps } from "~/domains/git/diff-surface/diffSurfaceTypes";

const PROJECT_ID = ProjectId.make("proj-1");
const SCRATCH_ID = ProjectId.make("proj-scratch");
const ENV_ID = EnvironmentId.make("env-1");
const CONV_ID = ConversationId.make("conv-1");
const BOT_ID = BotId.make("bot-lin");
const BINDING_ID = BindingId.make("bind-main");
const THREAD_ID = ThreadId.make("thread-main");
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
let mockDomainState: DomainProjectionState = emptyDomainProjectionState;
let mockQueries = new Map<string, MockQueryState<unknown>>();
let mockAppearance: "light" | "dark" = "light";
let capturedDiffSurfaceProps: DiffSurfaceProps | null = null;

vi.mock("~/domains/git/diff-surface/StyledDiffCodeView", () => ({
  StyledDiffCodeView: () => null,
}));

vi.mock("~/domains/git/diff-surface/DiffSurface", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/domains/git/diff-surface/DiffSurface")>();
  return {
    DiffSurface: (props: ComponentProps<typeof actual.DiffSurface>) => {
      capturedDiffSurfaceProps = props;
      return actual.DiffSurface(props);
    },
  };
});

vi.mock("~/ui/useSurfaceTheme", () => ({
  useSurfaceTheme: () => ({
    theme: {
      appearance: mockAppearance,
      canvas: "ember",
      ink: "neutral",
      paper: "warm",
      border: "subtle",
      font: "sans",
    },
    attachTheme: () => {},
  }),
}));

let diffIgnoreWhitespace = true;
vi.mock("~/environments/settings/clientSettings", () => ({
  useClientSettings: (select: (settings: { diffIgnoreWhitespace: boolean }) => unknown) =>
    select({ diffIgnoreWhitespace }),
}));

vi.mock("~/environments/entities", () => ({
  useProjects: () => mockProjects,
  useAllEnvironmentProjectSnapshotsReady: () => mockProjectsReady,
}));

vi.mock("~/environments/environments", () => ({
  usePrimaryEnvironmentId: () => ENV_ID,
}));

vi.mock("~/environments/exodus", () => ({
  useExodusDomainProjection: () => ({ status: "ready" as const, state: mockDomainState }),
}));

vi.mock("~/environments/workspace/sourceControl", () => ({
  vcsEnvironment: {
    status: ({ input }: { input: { cwd: string } }) => `status:${input.cwd}`,
  },
}));
vi.mock("~/environments/workspace/review", () => ({
  reviewEnvironment: {
    diffPreview: ({
      input,
    }: {
      input: {
        ignoreWhitespace: boolean;
        cwd: string;
        sourceKind?: string;
        commitSha?: string;
        baseRef?: string;
      };
    }) =>
      input.commitSha
        ? `diffPreview:${input.ignoreWhitespace}:${input.cwd}:commit:${input.commitSha}`
        : `diffPreview:${input.ignoreWhitespace}:${input.cwd}:${input.sourceKind}:${input.baseRef ?? ""}`,
  },
}));

vi.mock("~/connection/runtime", () => ({
  connectionAtomRuntime: {},
}));

vi.mock("@exodus/client-runtime/transport/rpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@exodus/client-runtime/transport/rpc")>();
  const { ORCHESTRATION_V2_WS_METHODS } = await import("@exodus/contracts/execution");
  return {
    ...actual,
    createEnvironmentRpcQueryAtomFamily: ((runtime: unknown, options: { readonly tag: string }) => {
      if (options.tag === ORCHESTRATION_V2_WS_METHODS.getTurnDiff) {
        return ({
          input,
        }: {
          input: {
            ignoreWhitespace: boolean;
            threadId: string;
            fromTurnCount: number;
            toTurnCount: number;
            runId?: string;
          };
        }) =>
          input.runId
            ? `run:${input.ignoreWhitespace}:${input.threadId}:${input.runId}`
            : `turnDiff:${input.ignoreWhitespace}:${input.threadId}:${input.fromTurnCount}:${input.toTurnCount}`;
      }
      return actual.createEnvironmentRpcQueryAtomFamily(runtime as never, options as never);
    }) as typeof actual.createEnvironmentRpcQueryAtomFamily,
  };
});

vi.mock("~/rpc/environmentQuery", () => ({
  useEnvironmentQuery: (atomKey: string | null) => {
    if (!atomKey) return makeQuery(null);
    return mockQueries.get(atomKey) ?? makeQuery(null);
  },
}));

vi.mock("~/space/spaceStore", () => ({
  defaultSpaceStore: {
    openResourceInTemporaryLayer: vi.fn(),
  },
}));

const DiffResourceViewModule = await import("~/domains/git/connected/DiffResourceView");
const { default: DiffResourceView, ConnectedDiffView } = DiffResourceViewModule;

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function renderDiffView(props: ComponentProps<typeof ConnectedDiffView>) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ConnectedDiffView {...props} />
    </GTProvider>,
  );
}

const REPO_STATUS: VcsStatusResult = {
  isRepo: true,
  hasPrimaryRemote: true,
  isDefaultRef: true,
  refName: "main",
  hasWorkingTreeChanges: true,
  workingTree: { files: [], insertions: 0, deletions: 0 },
  hasUpstream: false,
  aheadCount: 0,
  behindCount: 0,
  pr: null,
};

const SAMPLE_PATCH = [
  "diff --git a/src/ui/Panel.tsx b/src/ui/Panel.tsx",
  "--- a/src/ui/Panel.tsx",
  "+++ b/src/ui/Panel.tsx",
  "@@ -1 +1,2 @@",
  "-export const open = false;",
  "+export const open = true;",
  "+export const ready = true;",
].join("\n");

beforeEach(() => {
  diffIgnoreWhitespace = true;
  capturedDiffSurfaceProps = null;
  mockProjectsReady = true;
  mockAppearance = "light";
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
  const baseDomain = emptyDomainProjectionState;
  mockDomainState = {
    ...baseDomain,
    bindings: {
      [BINDING_ID]: {
        bindingId: BINDING_ID,
        conversationId: CONV_ID,
        botId: BOT_ID,
        kind: "bot_main" as const,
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
    currentBindings: {
      [`conversation:${CONV_ID}`]: {
        scope: { kind: "conversation" as const, conversationId: CONV_ID },
        bindingId: BINDING_ID,
        version: EntityVersion.make(1),
        updatedAt: ISO_TS,
      },
    },
  };

  const wtPreview: ReviewDiffPreviewResult = {
    cwd: "/repo/main",
    generatedAt: ISO_TS as unknown as ReviewDiffPreviewResult["generatedAt"],
    sources: [
      {
        id: "working-tree",
        kind: "working-tree",
        title: "Uncommitted",
        baseRef: "HEAD",
        headRef: null,
        diff: SAMPLE_PATCH,
        diffHash: "wt-1",
        truncated: false,
        files: [
          {
            path: "src/ui/Panel.tsx",
            previousPath: null,
            changeType: "change",
            additions: 2,
            deletions: 1,
          },
        ],
      },
    ],
  };

  const turnDiff: typeof ThreadTurnDiff.Type = {
    threadId: THREAD_ID,
    fromTurnCount: 1,
    toTurnCount: 2,
    diff: SAMPLE_PATCH,
  };

  mockQueries = new Map<string, MockQueryState<unknown>>([
    ["status:/repo/main", makeQuery(REPO_STATUS)],
    ["diffPreview:true:/repo/main:working-tree:", makeQuery(wtPreview)],
    [`turnDiff:false:${THREAD_ID}:1:2`, makeQuery(turnDiff)],
  ]);
});

describe("DiffResourceView & ConnectedDiffView", () => {
  it("exposes default export only for DiffResourceView", () => {
    expect(typeof DiffResourceView).toBe("function");
    expect(Object.keys(DiffResourceViewModule)).not.toContain("DiffResourceView");
    const html = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <DiffResourceView
          resource={{ kind: "diff", projectId: PROJECT_ID, scope: { kind: "working_tree" } }}
          container="resources"
          visible
        />
      </GTProvider>,
    );
    expect(html).toContain("src/ui");
    expect(html).toContain("Panel.tsx");
    expect(html).toContain("Reference in chat");
  });

  it("handles loading, project unavailable, non-repo, empty, and error+retry states", () => {
    mockQueries.set(
      "diffPreview:true:/repo/main:working-tree:",
      makeQuery(null, { isPending: true }),
    );
    renderDiffView({
      resource: { kind: "diff", projectId: PROJECT_ID, scope: { kind: "working_tree" } },
      container: "resources",
      visible: true,
    });
    expect(capturedDiffSurfaceProps?.loading).toBe(true);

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
    const scratchHtml = renderDiffView({
      resource: { kind: "diff", projectId: SCRATCH_ID, scope: { kind: "working_tree" } },
      container: "resources",
      visible: true,
    });
    expect(scratchHtml).toContain("Project repository required");

    mockProjects = [
      {
        id: PROJECT_ID,
        environmentId: ENV_ID,
        title: "Plain",
        workspaceRoot: "/repo/plain",
        defaultModelSelection: null,
        scripts: [],
        createdAt: ISO_TS,
        updatedAt: ISO_TS,
      },
    ];
    mockQueries.set(
      "status:/repo/plain",
      makeQuery<VcsStatusResult>({ ...REPO_STATUS, isRepo: false }),
    );
    const nonRepoHtml = renderDiffView({
      resource: {
        kind: "diff",
        projectId: PROJECT_ID,
        scope: { kind: "commit", commitSha: "abc1234" },
      },
      container: "resources",
      visible: true,
    });
    expect(nonRepoHtml).toContain("Not a Git repository");

    const retrySpy = vi.fn();
    mockQueries.set(
      "status:/repo/plain",
      makeQuery(null, { error: new Error("Failed status"), refresh: retrySpy }),
    );
    const errHtml = renderDiffView({
      resource: { kind: "diff", projectId: PROJECT_ID, scope: { kind: "working_tree" } },
      container: "resources",
      visible: true,
    });
    expect(errHtml).toContain("Failed status");
    capturedDiffSurfaceProps?.onRetry?.();
    expect(retrySpy).toHaveBeenCalledTimes(1);
  });

  it("selects the requested historical file and refuses missing paths, stale runs and foreign bindings", () => {
    const runId = RunId.make("run-second");
    const scope = {
      kind: "turn" as const,
      conversationId: CONV_ID,
      environmentId: ENV_ID,
      bindingId: BINDING_ID,
      bindingGeneration: 1,
      threadId: THREAD_ID,
      runId,
      checkpoint: null,
      path: "src/ui/Second.tsx",
    };
    const resource = { kind: "diff" as const, projectId: PROJECT_ID, scope };
    const props = { resource, container: "resources" as const, visible: true };
    const response = {
      threadId: THREAD_ID,
      runId,
      fromTurnCount: 8,
      toTurnCount: 9,
      diff: [SAMPLE_PATCH, SAMPLE_PATCH.replaceAll("Panel.tsx", "Second.tsx")].join("\n"),
    };
    const key = `run:false:${THREAD_ID}:${runId}`;
    mockQueries.set(key, makeQuery(response));
    mockQueries.set(
      `run:true:${THREAD_ID}:${runId}`,
      makeQuery({ ...response, diff: SAMPLE_PATCH.replaceAll("Panel.tsx", "Second.tsx") }),
    );
    renderDiffView(props);
    expect(capturedDiffSurfaceProps?.files).toHaveLength(1);
    diffIgnoreWhitespace = false;
    renderDiffView(props);
    expect(capturedDiffSurfaceProps?.files).toHaveLength(2);
    expect(capturedDiffSurfaceProps?.selectedFileId).toBe(capturedDiffSurfaceProps?.files[1]?.id);
    expect(capturedDiffSurfaceProps?.onOpenFile).toBeUndefined();
    renderDiffView({ ...props, navigation: "headers" });
    expect(capturedDiffSurfaceProps?.files[0]?.path).toBe(scope.path);
    renderDiffView({
      ...props,
      resource: { ...resource, scope: { ...scope, path: "missing.txt" } },
    });
    expect(capturedDiffSurfaceProps?.error).toContain("not available");
    renderDiffView({
      ...props,
      resource: { ...resource, scope: { ...scope, bindingGeneration: 2 } },
    });
    expect(capturedDiffSurfaceProps?.files).toHaveLength(0);
    mockQueries.set(key, makeQuery({ ...response, runId: RunId.make("other") }));
    renderDiffView(props);
    expect(capturedDiffSurfaceProps?.error).toContain("unavailable");
    expect(capturedDiffSurfaceProps?.files).toHaveLength(0);
  });

  it("keeps the commit SHA and exact path together in a historical file reference", () => {
    const store = createInteractionTargetStore({ storage: null });
    store.setExplicitTarget({ conversationId: CONV_ID }, "user-select");
    const scope = { kind: "commit" as const, commitSha: "abc1234" };
    renderDiffView({
      resource: { kind: "diff", projectId: PROJECT_ID, scope },
      container: "resources",
      visible: true,
      files: [
        { id: "file", path: "src/ui/Panel.tsx", status: "modified", additions: 2, deletions: 1 },
      ],
      interactionStore: store,
    });
    capturedDiffSurfaceProps?.onBringToConversation?.("src/ui/Panel.tsx");
    expect(store.getDraft(CONV_ID)?.selection?.resource).toEqual({
      kind: "diff",
      projectId: PROJECT_ID,
      scope: { ...scope, path: "src/ui/Panel.tsx" },
    });
    expect(capturedDiffSurfaceProps?.onOpenFile).toBeUndefined();
  });

  it("renders turn-range diffs, respects rail/headers navigation & theme, and appends chat references without mutating activeTarget", () => {
    mockAppearance = "dark";
    const store = createInteractionTargetStore({ storage: null });
    store.setExplicitTarget({ conversationId: CONV_ID }, "user-select");
    const spySetTarget = vi.spyOn(store, "setExplicitTarget");

    diffIgnoreWhitespace = false;
    const turnHtml = renderDiffView({
      resource: {
        kind: "diff",
        projectId: PROJECT_ID,
        scope: {
          kind: "turn_range",
          conversationId: CONV_ID,
          fromTurnCount: 1,
          toTurnCount: 2,
        },
      },
      container: "resources",
      visible: true,
      navigation: "headers",
      interactionStore: store,
    });

    expect(turnHtml).toContain("src/ui");
    expect(turnHtml).toContain("Panel.tsx");
    expect(capturedDiffSurfaceProps?.navigation).toBe("headers");
    expect(capturedDiffSurfaceProps?.appearance).toBe("dark");
    // The surface follows the global layout until the user overrides it locally.
    expect(capturedDiffSurfaceProps?.defaultViewMode).toBeUndefined();

    capturedDiffSurfaceProps?.onBringToConversation?.("src/ui/Panel.tsx");
    expect(store.getDraft(CONV_ID)?.selection).toEqual({
      resource: { kind: "file", projectId: PROJECT_ID, path: "src/ui/Panel.tsx" },
      label: "Panel.tsx",
      excerpt: "src/ui/Panel.tsx",
    });
    expect(store.getActiveTarget()).toEqual({ conversationId: CONV_ID });
    expect(spySetTarget).not.toHaveBeenCalled();

    // Also verifies explicit files override renders directly.
    const explicitHtml = renderDiffView({
      resource: { kind: "diff", projectId: PROJECT_ID, scope: { kind: "working_tree" } },
      container: "resources",
      visible: true,
      files: [
        {
          id: "explicit-1",
          path: "README.md",
          status: "modified",
          additions: 1,
          deletions: 0,
        },
      ],
    });
    expect(explicitHtml).toContain("README.md");
    expect(capturedDiffSurfaceProps?.navigation).toBe("rail");
  });
});
