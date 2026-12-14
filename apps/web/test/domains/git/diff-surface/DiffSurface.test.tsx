import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/domains/git/diff-surface/StyledDiffCodeView", () => ({
  StyledDiffCodeView: (props: {
    readonly items: ReadonlyArray<{
      readonly id: string;
      readonly fileDiff?: { readonly name: string };
    }>;
    readonly options?: {
      readonly disableFileHeader?: boolean;
      readonly diffIndicators?: string;
      readonly lineDiffType?: string;
      readonly hunkSeparators?: string;
      readonly diffStyle?: string;
      readonly overflow?: string;
      readonly themeType?: string;
    };
    readonly unsafeCSSExtra?: string;
  }) => (
    <div
      data-slot="mock-styled-diff"
      data-file-count={props.items.length}
      data-first-file={props.items[0]?.fileDiff?.name ?? ""}
      data-disable-file-header={String(props.options?.disableFileHeader ?? false)}
      data-diff-indicators={props.options?.diffIndicators ?? ""}
      data-line-diff-type={props.options?.lineDiffType ?? ""}
      data-hunk-separators={props.options?.hunkSeparators ?? ""}
      data-diff-style={props.options?.diffStyle ?? ""}
      data-overflow={props.options?.overflow}
      data-theme-type={props.options?.themeType ?? ""}
      data-has-cursor-css={String(Boolean(props.unsafeCSSExtra?.includes("--ex-diff-add-bg")))}
    />
  ),
}));

import { DIFF_SURFACE_THEME_UNSAFE_CSS } from "~/ui/code/diffRendering";
import { CodeDisplayContext } from "~/ui/code/CodeDisplayContext";
import { GitWorkbench } from "~/domains/git/workbench/GitWorkbench";
import { CURSOR_MINIMAL_DIFF_UNSAFE_CSS } from "~/domains/git/diff-surface/diffSurfaceCss";
import { DiffFileHeader } from "~/domains/git/diff-surface/DiffFileHeader";
import { DiffSurface } from "~/domains/git/diff-surface/DiffSurface";
import {
  resolveDiffFileContent,
  resolveDiffStatusBadge,
  splitDisplayPath,
  type DiffSurfaceFile,
} from "~/domains/git/diff-surface/diffSurfaceTypes";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

function renderEn(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const SAMPLE_PATCH = [
  "diff --git a/src/ui/SendButton.tsx b/src/ui/SendButton.tsx",
  "index 1111111..2222222 100644",
  "--- a/src/ui/SendButton.tsx",
  "+++ b/src/ui/SendButton.tsx",
  "@@ -1,3 +1,4 @@",
  ' import { useState } from "react";',
  '-const label = "Send";',
  '+const label = "Submit";',
  "+const ready = true;",
  " export { label };",
].join("\n");

const SAMPLE_FILES: ReadonlyArray<DiffSurfaceFile> = [
  {
    id: "send-button",
    path: "src/ui/SendButton.tsx",
    status: "modified",
    additions: 2,
    deletions: 1,
    patch: SAMPLE_PATCH,
  },
  {
    id: "new-helper",
    path: "src/lib/newHelper.ts",
    status: "added",
    additions: 14,
    deletions: 0,
    patch: SAMPLE_PATCH,
  },
  {
    id: "old-file",
    path: "src/legacy/old.ts",
    status: "deleted",
    additions: 0,
    deletions: 9,
    emptyReason: "File removed",
  },
  {
    id: "renamed-file",
    path: "src/ui/ComposerBar.tsx",
    oldPath: "src/ui/InputBar.tsx",
    status: "renamed",
    additions: 3,
    deletions: 2,
    emptyReason: "Renamed without content changes",
  },
];

const noop = () => {};

describe("workspace copies in the Git workbench", () => {
  const copies = [
    {
      id: "copy",
      kind: "isolated",
      branch: "fix/sort",
      label: "Sort contacts",
      worktreePath: "/copies/sort",
      changedFilesCount: 3,
      workerId: "worker",
      workerRunning: true,
    },
    { id: "main", kind: "main", branch: "main", worktreePath: "/repo", changedFilesCount: 0 },
  ] as const;

  it("defaults to the main workspace and keeps filesystem paths out of the header", () => {
    const html = renderEn(<GitWorkbench workspaceCopies={copies} onMergeWorkspaceCopy={noop} />);
    expect(html).toContain("Main workspace · main");
    expect(html).not.toContain("/repo");
    expect(html).not.toContain("Merge to main");
  });

  it("exposes the selected copy's Worker and only available actions", () => {
    const html = renderEn(
      <GitWorkbench
        workspaceCopies={copies}
        activeWorkspaceCopyId="copy"
        onOpenCopyWorker={noop}
        onMergeWorkspaceCopy={noop}
        onBringToConversation={noop}
        unstaged={SAMPLE_FILES}
        selectedChangeFileId={SAMPLE_FILES[0]!.id}
      />,
    );
    for (const label of [
      "Isolated copy · Sort contacts",
      "Isolated copy for Sort contacts · fix/sort",
      "Inspect Worker",
      "Merge to main",
      "Reference in chat",
    ])
      expect(html).toContain(label);
    expect(html).toContain('data-running="true"');
    expect(html).not.toContain("/copies/sort");
    expect(html).not.toContain("Clean up");
  });
});

describe("diffSurfaceTypes helpers", () => {
  it("splits display paths into filename and parent directory", () => {
    expect(splitDisplayPath("src/ui/SendButton.tsx")).toEqual({
      filename: "SendButton.tsx",
      directory: "src/ui",
    });
    expect(splitDisplayPath("README.md")).toEqual({
      filename: "README.md",
      directory: "",
    });
  });

  it("hides the common modified status badge while exposing A, D, and R", () => {
    expect(resolveDiffStatusBadge("modified")).toBeNull();
    expect(resolveDiffStatusBadge("added")).toBe("A");
    expect(resolveDiffStatusBadge("deleted")).toBe("D");
    expect(resolveDiffStatusBadge("renamed")).toBe("R");
    expect(resolveDiffStatusBadge("untracked", { includeUntracked: true })).toBe("U");
  });

  it("selects the requested file when several patch entries have no previous name", () => {
    const other = SAMPLE_PATCH.replaceAll("src/ui/SendButton.tsx", "src/lib/newHelper.ts");
    const result = resolveDiffFileContent({
      ...SAMPLE_FILES[1]!,
      patch: SAMPLE_PATCH + "\n" + other,
    });
    expect(result.kind === "diff" && result.fileDiff.name).toBe("src/lib/newHelper.ts");
  });

  it("parses unified patches through @pierre/diffs and handles binary and empty files", () => {
    const parsed = resolveDiffFileContent(SAMPLE_FILES[0]!);
    expect(parsed.kind).toBe("diff");
    if (parsed.kind === "diff") {
      expect(parsed.fileDiff.name).toBe("src/ui/SendButton.tsx");
      expect(parsed.fileDiff.hunks.length).toBe(1);
    }

    expect(
      resolveDiffFileContent({
        id: "img",
        path: "assets/logo.png",
        status: "added",
        additions: 0,
        deletions: 0,
        binary: true,
      }),
    ).toEqual({ kind: "binary" });

    expect(
      resolveDiffFileContent({
        id: "empty",
        path: "empty.txt",
        status: "added",
        additions: 0,
        deletions: 0,
        emptyReason: "Empty file",
      }),
    ).toEqual({ kind: "empty", reason: "Empty file" });
  });
});

describe("CURSOR_MINIMAL_DIFF_UNSAFE_CSS", () => {
  it("overrides every shared surface tint where Pierre declares it", () => {
    const surfaceRule = CURSOR_MINIMAL_DIFF_UNSAFE_CSS.split(
      "[data-virtualizer-buffer] {",
    )[1]?.split("}")[0];
    const inheritedTints = [...DIFF_SURFACE_THEME_UNSAFE_CSS.matchAll(/(--diffs-bg-[\w-]+)\s*:/gu)];
    expect(inheritedTints.length).toBeGreaterThan(0);
    for (const [, variable] of inheritedTints) {
      expect(surfaceRule).toContain(variable + ":");
    }
  });

  it("enforces 2px edge bars, uncolored gutters, semantic tokens, and zero literal colors", () => {
    expect(CURSOR_MINIMAL_DIFF_UNSAFE_CSS).toContain("var(--ex-diff-add-bg)");
    expect(CURSOR_MINIMAL_DIFF_UNSAFE_CSS).toContain("var(--ex-diff-del-bg)");
    expect(CURSOR_MINIMAL_DIFF_UNSAFE_CSS).toContain("var(--ex-diff-add-emph)");
    expect(CURSOR_MINIMAL_DIFF_UNSAFE_CSS).toContain("var(--ex-diff-del-emph)");
    expect(CURSOR_MINIMAL_DIFF_UNSAFE_CSS).toContain("var(--ex-diff-add-bar)");
    expect(CURSOR_MINIMAL_DIFF_UNSAFE_CSS).toContain("var(--ex-diff-del-bar)");
    expect(CURSOR_MINIMAL_DIFF_UNSAFE_CSS).toContain("var(--ex-diff-gutter-fg)");
    expect(CURSOR_MINIMAL_DIFF_UNSAFE_CSS).toContain("var(--ex-diff-hunk-bg)");
    expect(CURSOR_MINIMAL_DIFF_UNSAFE_CSS).toContain("width: 2px !important");
    expect(CURSOR_MINIMAL_DIFF_UNSAFE_CSS).toContain("background: transparent !important");
    expect(CURSOR_MINIMAL_DIFF_UNSAFE_CSS).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
    expect(CURSOR_MINIMAL_DIFF_UNSAFE_CSS).not.toMatch(/\brgba?\(/iu);
  });
});

describe("DiffFileHeader", () => {
  it("renders a quiet header that hides modified status and shows tabular diff stats", () => {
    const html = renderEn(
      <DiffFileHeader
        file={SAMPLE_FILES[0]!}
        viewMode="unified"
        onViewModeChange={noop}
        wrapLines={false}
        onWrapLinesChange={noop}
      />,
    );
    expect(html).toContain('data-slot="diff-file-header"');
    expect(html).toContain("SendButton.tsx");
    expect(html).toContain("src/ui");
    expect(html).toContain("+2");
    expect(html).toContain("-1");
    expect(html).not.toContain('data-slot="diff-status-badge"');
    expect(html).not.toContain(" title=");
  });

  it("renders single-letter badges for added, deleted, and renamed files", () => {
    const addedHtml = renderEn(
      <DiffFileHeader
        file={SAMPLE_FILES[1]!}
        viewMode="unified"
        onViewModeChange={noop}
        wrapLines={false}
        onWrapLinesChange={noop}
      />,
    );
    expect(addedHtml).toContain('data-slot="diff-status-badge"');
    expect(addedHtml).toContain(">A<");

    const renamedHtml = renderEn(
      <DiffFileHeader
        file={SAMPLE_FILES[3]!}
        viewMode="unified"
        onViewModeChange={noop}
        wrapLines={false}
        onWrapLinesChange={noop}
      />,
    );
    expect(renamedHtml).toContain(">R<");
    expect(renamedHtml).toContain("InputBar.tsx");
  });
});

describe("DiffSurface", () => {
  it("renders loading, error, and empty states cleanly", () => {
    const loadingHtml = renderEn(<DiffSurface files={[]} loading />);
    expect(loadingHtml).toContain('data-state="loading"');
    expect(loadingHtml).toContain('aria-busy="true"');

    const errorHtml = renderEn(
      <DiffSurface files={[]} error="Patch fetch timed out" onRetry={noop} />,
    );
    expect(errorHtml).toContain('data-state="error"');
    expect(errorHtml).toContain("Patch fetch timed out");
    expect(errorHtml).toContain("Retry");

    const emptyHtml = renderEn(<DiffSurface files={[]} />);
    expect(emptyHtml).toContain('data-state="empty"');
    expect(emptyHtml).toContain("No changes to display");
  });

  it("passes minimalist Pierre options and supports rail, headers, and none modes", () => {
    const railHtml = renderEn(
      <DiffSurface files={SAMPLE_FILES} navigation="rail" appearance="dark" />,
    );
    expect(railHtml).toContain('data-navigation="rail"');
    expect(railHtml).toContain('data-slot="diff-nav-rail"');
    expect(railHtml).toContain('data-slot="diff-file-switcher"');
    expect(railHtml).toContain('data-disable-file-header="true"');
    expect(railHtml).toContain('data-diff-indicators="bars"');
    expect(railHtml).toContain('data-line-diff-type="word"');
    expect(railHtml).toContain('data-hunk-separators="line-info-basic"');
    expect(railHtml).toContain('data-diff-style="unified"');
    expect(railHtml).toContain('data-overflow="wrap"');
    const noWrap = renderEn(
      <CodeDisplayContext
        value={{ wordWrap: false, diffLayout: "split", diffColorScheme: "blue-orange" }}
      >
        <DiffSurface files={SAMPLE_FILES} navigation="rail" appearance="dark" />
      </CodeDisplayContext>,
    );
    expect(noWrap).toContain('data-overflow="scroll"');
    expect(noWrap).toContain('data-diff-style="split"');
    expect(noWrap).toContain('data-diff-colors="blue-orange"');
    expect(railHtml).toContain('data-theme-type="dark"');
    expect(railHtml).toContain('data-has-cursor-css="true"');

    const headersHtml = renderEn(
      <DiffSurface files={SAMPLE_FILES.slice(2)} navigation="headers" appearance="light" />,
    );
    expect(headersHtml).toContain('data-navigation="headers"');
    expect(headersHtml).toContain("File removed");
    expect(headersHtml).toContain("Renamed without content changes");

    const binaryHtml = renderEn(
      <DiffSurface
        navigation="none"
        files={[
          {
            id: "bin",
            path: "assets/cover.webp",
            status: "added",
            additions: 0,
            deletions: 0,
            binary: true,
          },
        ]}
      />,
    );
    expect(binaryHtml).toContain("Binary file changed");
    expect(binaryHtml).not.toContain('data-slot="diff-nav-rail"');
  });

  it("rounds the branch at both nodes in either parent order and preserves unknown details", () => {
    const commits = [
      { hash: "merge", parents: ["main", "side"] },
      { hash: "side", parents: ["base"] },
      { hash: "main", parents: ["base"] },
      { hash: "base", parents: [] },
    ].map((entry) => ({
      ...entry,
      shortHash: entry.hash,
      subject: entry.hash,
      authorName: "Lee",
      timestamp: "2026-11-28T09:32:00.000Z",
    }));
    const html = renderEn(
      <GitWorkbench activeTab="graph" commits={commits} selectedCommitHash="main" />,
    );
    const mainFirst = renderEn(
      <GitWorkbench
        activeTab="graph"
        commits={[commits[0]!, commits[2]!, commits[1]!, commits[3]!]}
      />,
    );
    for (const graph of [html, mainFirst]) {
      expect(graph).toContain('d="M 9 16 H 13 A 10 10 0 0 1 23 26 V 48"');
      expect(graph).toContain('d="M 23 16 V 38 A 10 10 0 0 1 13 48 H 9"');
      expect(graph).toContain('d="M 9 16 V 48"');
    }
    expect(html).toContain('vector-effect="non-scaling-stroke"');
    expect(html).toContain("File changes unavailable");
    expect(html).toContain(
      new Date(commits[2]!.timestamp).toLocaleString("en", {
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }),
    );
    const day = new Date(commits[2]!.timestamp);
    const date = [day.getFullYear(), day.getMonth() + 1, day.getDate()]
      .map((v) => String(v).padStart(2, "0"))
      .join("-");
    expect(html).toContain(`data-slot="git-graph-date" dateTime="${date}"`);
    expect(html).not.toContain(commits[2]!.timestamp);
    expect(html).not.toContain("No file changes in this commit");
    const empty = renderEn(
      <GitWorkbench
        activeTab="graph"
        commits={commits}
        selectedCommitHash="main"
        commitDetail={{ commit: commits[2]!, files: [] }}
      />,
    );
    expect(empty).toContain("No file changes in this commit");
  });

  it("counts a file once in the workbench tab even if it appears in both change sections", () => {
    const duplicatePath = SAMPLE_FILES[0]!;
    const html = renderEn(
      <GitWorkbench
        activeTab="changes"
        staged={[duplicatePath]}
        unstaged={[{ ...duplicatePath, id: "same-path-unstaged" }, SAMPLE_FILES[1]!]}
      />,
    );
    expect(html).toContain('data-slot="segmented-control-count">2</span>');
    expect(html).not.toContain('data-slot="segmented-control-count">3</span>');
    expect(html).toContain('data-slot="git-changes-section-count">1</span>');
    expect(html).toContain('data-slot="git-changes-section-count">2</span>');
  });

  it("renders GitWorkbench changes and graph views without native title tooltips", () => {
    const changesHtml = renderEn(
      <GitWorkbench
        activeTab="changes"
        currentBranch="main"
        aheadCount={2}
        staged={[SAMPLE_FILES[0]!]}
        unstaged={[SAMPLE_FILES[1]!]}
        onRefresh={noop}
      />,
    );
    expect(changesHtml).toContain('data-slot="git-workbench"');
    expect(changesHtml).toContain("Changes");
    expect(changesHtml).toContain("Graph");
    expect(changesHtml).toContain("Staged Changes");
    expect(changesHtml).not.toContain(" title=");

    const graphHtml = renderEn(
      <GitWorkbench
        activeTab="graph"
        currentBranch="main"
        branches={[
          { name: "main", kind: "local", isCurrent: true },
          { name: "origin/main", kind: "remote" },
        ]}
        commits={[
          {
            hash: "3066e77c9999",
            shortHash: "3066e77c",
            parents: ["2044b11a8888"],
            subject: "feat(theme): split InputActionBar into model and view",
            body: "- Split model and view layers\n- Migrate button tokens",
            authorName: "flowerswine",
            timestamp: "7/6/2026, 4:58:58 PM",
            refs: [{ name: "main", kind: "head" }],
            isHead: true,
          },
        ]}
        selectedCommitHash="3066e77c9999"
        commitDetail={{
          commit: {
            hash: "3066e77c9999",
            shortHash: "3066e77c",
            parents: ["2044b11a8888"],
            subject: "feat(theme): split InputActionBar into model and view",
            body: "- Split model and view layers\n- Migrate button tokens",
            authorName: "flowerswine",
            timestamp: "7/6/2026, 4:58:58 PM",
            refs: [{ name: "main", kind: "head" }],
            isHead: true,
          },
          files: [SAMPLE_FILES[0]!],
        }}
      />,
    );
    expect(graphHtml).toContain('data-slot="git-graph-view"');
    expect(graphHtml).toContain('data-slot="commit-detail-pane"');
    expect(graphHtml).toContain("3066e77c");
    expect(graphHtml).toContain("Split model and view layers");
    expect(graphHtml).toContain("7/6/2026, 4:58:58 PM");
    expect(graphHtml).not.toContain(" title=");
  });
});
