import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { PrResourceRef } from "@exodus/contracts/protocol/resource-ref";
import {
  PullRequestOperationError,
  PullRequestUnavailableError,
  type PullRequestCheck,
  type PullRequestChecks,
  type PullRequestDetail,
  type PullRequestDiffResult,
} from "@exodus/contracts/workspace";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  PullRequestReadOnlyView,
  classifyPullRequestError,
  mapPullRequestDiffFiles,
  resolvePullRequestReadOnlyModel,
  summarizePullRequestChecks,
  type PullRequestReadOnlyChecksSummary,
  type PullRequestReadOnlyDetail,
} from "~/domains/environment/secondary/PullRequestResourceView";
import type { EnvironmentQueryView } from "~/state/query";

initializeGT({ defaultLocale: "en", locales: ["en"] });

const ENV_ID = EnvironmentId.make("env-1");
const PROJECT_ID = ProjectId.make("proj-1");

const RESOURCE_42: PrResourceRef = {
  kind: "pr",
  projectId: PROJECT_ID,
  repository: "exodus/app",
  number: 42,
};

const RESOURCE_99: PrResourceRef = {
  kind: "pr",
  projectId: PROJECT_ID,
  repository: "exodus/app",
  number: 99,
};

function makeQuery<A>(
  data: A | null,
  overrides?: Partial<EnvironmentQueryView<A, unknown>>,
): EnvironmentQueryView<A, unknown> {
  return {
    data,
    dataUpdatedAt: data === null ? 0 : 100,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: data !== null,
    refresh: vi.fn(),
    ...overrides,
  };
}

function makeDetail(overrides?: Partial<PullRequestDetail>): PullRequestDetail {
  return {
    provider: "github",
    capabilities: {
      comments: false,
      reviews: false,
      actions: [],
      reviewers: false,
      labels: false,
      edit: false,
      threadResolution: false,
      reactions: false,
      stackActions: false,
    },
    viewerPermissions: {
      comment: false,
      review: false,
      actions: [],
      edit: false,
      labels: false,
      reviewers: false,
      threadResolution: false,
      reactions: false,
    },
    projectId: PROJECT_ID,
    projectTitle: "Exodus",
    workspaceRoot: "/workspace/exodus",
    repository: "exodus/app",
    number: 42,
    title: "Add read-only pull request view",
    body: "Implements **read-only** PR inspection.",
    url: "https://github.com/exodus/app/pull/42",
    author: { login: "alice", name: "Alice Chen", avatarUrl: null },
    state: "open",
    isDraft: false,
    mergeability: "clean",
    additions: 148,
    deletions: 23,
    changedFiles: 2,
    headBranch: "feat/pr-readonly",
    baseBranch: "main",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-02T14:30:00.000Z",
    observedAt: 100,
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    labels: [],
    checks: [
      {
        name: "typecheck",
        status: "success",
        description: "Passed in 12s",
        url: "https://ci.example/1",
        required: true,
      },
    ],
    mergeCapabilities: {
      methods: ["squash"],
      defaultMethod: "squash",
      autoMerge: false,
    },
    ...overrides,
  } as PullRequestDetail;
}

const SAMPLE_PATCH = [
  "diff --git a/src/added.ts b/src/added.ts",
  "new file mode 100644",
  "index 0000000..1111111",
  "--- /dev/null",
  "+++ b/src/added.ts",
  "@@ -0,0 +1,2 @@",
  "+export const ok = true;",
  "+export const version = 1;",
  "diff --git a/src/edited.ts b/src/edited.ts",
  "index 2222222..3333333 100644",
  "--- a/src/edited.ts",
  "+++ b/src/edited.ts",
  "@@ -1,2 +1,2 @@",
  "-const prev = 1;",
  "+const next = 2;",
  " export default next;",
  "",
].join("\n");

const SAMPLE_DIFF_RESULT: PullRequestDiffResult = {
  patch: SAMPLE_PATCH,
  truncated: false,
  nextCursor: null,
  omittedFileStats: [
    { path: "src/edited.ts", additions: 99, deletions: 99 },
    { path: "assets/large.json", additions: 120, deletions: 4 },
  ],
};

describe("pullRequestModel", () => {
  it("classifies tagged and message-based errors into explicit read-only states", () => {
    expect(
      classifyPullRequestError(
        new PullRequestOperationError({
          operation: "detail",
          detail: "Not found",
          reason: "not-found",
        }),
        "Not found",
      ),
    ).toBe("not_found");

    expect(
      classifyPullRequestError(
        new PullRequestUnavailableError({ reason: "cli-unauthenticated" }),
        "This host has no working credentials.",
      ),
    ).toBe("unauthorized");

    expect(classifyPullRequestError(null, "HTTP 403 Forbidden")).toBe("unauthorized");
    expect(classifyPullRequestError(null, "The environment HTTP connection is not ready.")).toBe(
      "offline",
    );
    expect(classifyPullRequestError(null, "Anything", false)).toBe("offline");
    expect(classifyPullRequestError(null, "Unexpected 500 failure")).toBe("error");
  });

  it("summarizes checks while excluding placeholder entries", () => {
    const checks: PullRequestCheck[] = [
      { name: "lint", status: "success", description: null, url: null },
      { name: "unit", status: "failure", description: "1 failed", url: "https://ci.example/u" },
      { name: "e2e", status: "pending", description: "Running", url: null },
      {
        name: "awaiting-approval",
        status: "pending",
        description: null,
        url: null,
        placeholder: true,
      },
    ];

    const summary = summarizePullRequestChecks(checks);
    expect(summary.total).toBe(3);
    expect(summary.passed).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.pending).toBe(1);
    expect(summary.status).toBe("failing");
  });

  it("maps diff files from patch and appends unique omitted file stats", () => {
    const files = mapPullRequestDiffFiles(SAMPLE_DIFF_RESULT, "test-pr-42");
    expect(files).toEqual([
      { path: "src/added.ts", status: "added", additions: 2, deletions: 0, revision: "1111111" },
      {
        path: "src/edited.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        revision: "3333333",
      },
      { path: "assets/large.json", status: "modified", additions: 120, deletions: 4 },
    ]);
  });

  it.each([
    { error: "404 Not found", status: "not_found" },
    { error: "403 Forbidden", status: "unauthorized" },
    { error: "Environment is not connected.", status: "offline" },
    { error: "Unexpected failure", status: "error" },
  ])(
    "renders $status when a failed detail refresh retains its previous result",
    ({ error, status }) => {
      const model = resolvePullRequestReadOnlyModel({
        environmentId: ENV_ID,
        resource: RESOURCE_42,
        detailQuery: makeQuery(makeDetail(), { error, isSuccess: false }),
        checksQuery: makeQuery<PullRequestChecks | null>(null),
        diffQuery: makeQuery(SAMPLE_DIFF_RESULT),
      });
      expect(model).toMatchObject({ status, detail: null, checks: null, errorMessage: error });
    },
  );

  it("resolves loading, ready, partial, offline, and target-switch stale-guard states", () => {
    const emptyChecks = makeQuery<PullRequestChecks | null>(null);
    const emptyDiff = makeQuery<PullRequestDiffResult>(null);

    const offline = resolvePullRequestReadOnlyModel({
      environmentId: null,
      resource: RESOURCE_42,
      detailQuery: makeQuery<PullRequestDetail>(null),
      checksQuery: emptyChecks,
      diffQuery: emptyDiff,
    });
    expect(offline.status).toBe("offline");

    const browserOffline = resolvePullRequestReadOnlyModel({
      environmentId: ENV_ID,
      resource: RESOURCE_42,
      detailQuery: makeQuery<PullRequestDetail>(null, { isPending: true }),
      checksQuery: emptyChecks,
      diffQuery: emptyDiff,
      isOnline: false,
    });
    expect(browserOffline.status).toBe("offline");

    const loading = resolvePullRequestReadOnlyModel({
      environmentId: ENV_ID,
      resource: RESOURCE_42,
      detailQuery: makeQuery<PullRequestDetail>(null, { isPending: true }),
      checksQuery: emptyChecks,
      diffQuery: emptyDiff,
    });
    expect(loading.status).toBe("loading");

    // Stale data from PR #42 must never bleed when viewing PR #99.
    const switchedTarget = resolvePullRequestReadOnlyModel({
      environmentId: ENV_ID,
      resource: RESOURCE_99,
      detailQuery: makeQuery(makeDetail({ number: 42 })),
      checksQuery: emptyChecks,
      diffQuery: emptyDiff,
    });
    expect(switchedTarget.status).toBe("loading");
    expect(switchedTarget.detail).toBeNull();

    const newerChecks: PullRequestChecks = {
      observedAt: 200,
      state: "open",
      checks: [
        { name: "typecheck", status: "success", description: null, url: null },
        { name: "tests", status: "failure", description: "2 failed", url: null },
      ],
    };
    const ready = resolvePullRequestReadOnlyModel({
      environmentId: ENV_ID,
      resource: RESOURCE_42,
      detailQuery: makeQuery(makeDetail()),
      checksQuery: makeQuery(newerChecks, { dataUpdatedAt: 200 }),
      diffQuery: makeQuery(SAMPLE_DIFF_RESULT),
    });
    expect(ready.status).toBe("ready");
    expect(ready.checks?.failed).toBe(1);
    expect(ready.detail?.changedFiles).toHaveLength(3);

    const partial = resolvePullRequestReadOnlyModel({
      environmentId: ENV_ID,
      resource: RESOURCE_42,
      detailQuery: makeQuery(makeDetail()),
      checksQuery: makeQuery<PullRequestChecks | null>(null, {
        error: "Rate limited on checks",
      }),
      diffQuery: makeQuery(SAMPLE_DIFF_RESULT),
    });
    expect(partial.status).toBe("partial");
    expect(partial.partialIssues).toEqual(["checks"]);
    expect(partial.detail?.title).toBe("Add read-only pull request view");
  });
});

describe("PullRequestReadOnlyView rendering", () => {
  const readyDetail: PullRequestReadOnlyDetail = {
    title: "Refine workspace layout",
    state: "open",
    isDraft: false,
    author: "Alice Chen",
    baseBranch: "main",
    headBranch: "feat/layout",
    body: "Clean layout adjustments without regressions.",
    url: "https://github.com/exodus/app/pull/42",
    updatedAt: "2026-12-02T14:30:00.000Z",
    additions: 42,
    deletions: 7,
    changedFilesCount: 2,
    changedFiles: [
      { path: "src/new-file.ts", status: "added", additions: 30, deletions: 0 },
      { path: "src/existing.ts", status: "modified", additions: 12, deletions: 7 },
    ],
  };

  const readyChecks: PullRequestReadOnlyChecksSummary = {
    status: "passing",
    total: 2,
    passed: 2,
    failed: 0,
    pending: 0,
    items: [
      {
        id: "lint",
        name: "lint",
        status: "success",
        tone: "passed",
        description: null,
        url: null,
        required: true,
      },
      {
        id: "test",
        name: "test",
        status: "success",
        tone: "passed",
        description: null,
        url: null,
        required: true,
      },
    ],
  };

  const renderMarkup = (element: React.ReactNode) =>
    renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        {element}
      </GTProvider>,
    );

  it("renders ready state with Cursor-minimal file badges (A shown, M omitted) and zero spec-leakage", () => {
    const html = renderMarkup(
      <PullRequestReadOnlyView
        resource={RESOURCE_42}
        visible
        status="ready"
        detail={readyDetail}
        checks={readyChecks}
        onReferenceInChat={() => {}}
        onOpenExternal={() => {}}
        onRefresh={() => {}}
        onOpenFile={() => {}}
        onOpenDiff={() => {}}
      />,
    );

    expect(html).toContain("#42");
    expect(html).toContain("exodus/app");
    expect(html).toContain("Refine workspace layout");
    expect(html).toContain("feat/layout");
    expect(html).toContain("main");
    expect(html).toContain("+42");
    expect(html).toContain("-7");
    expect(html).toContain("new-file.ts");
    expect(html).toContain("existing.ts");
    expect(html).toContain('data-status="added">A</span>');
    expect(html).not.toContain('data-status="modified">M</span>');
    expect(html).not.toContain("Optional pull request view");
    expect(html).not.toContain('data-variant="outline"');
  });

  it("stays quiet when body and checks are empty", () => {
    const html = renderMarkup(
      <PullRequestReadOnlyView
        resource={RESOURCE_42}
        visible
        status="ready"
        detail={{ ...readyDetail, body: "   ", isDraft: true }}
        checks={{ status: "neutral", total: 0, passed: 0, failed: 0, pending: 0, items: [] }}
      />,
    );
    expect(html).toContain('data-pr-state="draft"');
    expect(html).not.toContain('data-slot="pr-description"');
    expect(html).not.toContain('data-slot="pr-checks"');
  });

  it("renders explicit loading, partial, not_found, unauthorized, offline, and error states", () => {
    expect(
      renderMarkup(<PullRequestReadOnlyView resource={RESOURCE_42} visible status="loading" />),
    ).toContain('data-slot="pr-skeleton"');

    const partialHtml = renderMarkup(
      <PullRequestReadOnlyView
        resource={RESOURCE_42}
        visible
        status="partial"
        detail={readyDetail}
        partialNote="Checks could not be loaded."
        onRetry={() => {}}
      />,
    );
    expect(partialHtml).toContain('data-slot="pr-partial-note"');
    expect(partialHtml).toContain("Checks could not be loaded.");
    expect(partialHtml).toContain("Refine workspace layout");
    expect(partialHtml).not.toContain('data-variant="outline"');

    for (const status of ["not_found", "unauthorized", "offline", "error"] as const) {
      const html = renderMarkup(
        <PullRequestReadOnlyView
          resource={RESOURCE_42}
          visible
          status={status}
          onRetry={() => {}}
        />,
      );
      expect(html).toContain(`data-pr-state-kind="${status}"`);
      expect(html).toContain('data-variant="secondary"');
      expect(html).not.toContain('data-variant="outline"');
    }
  });
});
