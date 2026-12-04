import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@exodus/client-runtime/execution";
import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("@pierre/diffs/worker/worker.js?worker", () => ({ default: vi.fn() }));

vi.mock("~/domains/files/preview-core/data/MermaidFilePreview", async () => {
  const { default: MermaidViewer } =
    await import("~/domains/files/preview-core/data/MermaidViewer");
  return {
    MermaidFilePreview: MermaidViewer,
  };
});

vi.mock("~/state/environments", () => ({
  usePrimaryEnvironmentId: () => EnvironmentId.make("env-1"),
}));

vi.mock("~/state/exodus", () => ({
  newExodusRequestId: () => "req-1",
  useExodusDispatchCommand: () => vi.fn(async () => ({ _tag: "Success" })),
  useExodusDomainProjection: () => ({
    status: "ready",
    state: { runs: {}, workItems: {}, grants: {} },
  }),
}));

vi.mock("~/state/filesystem", () => ({
  useFilesystemReadAccess: () => ({
    canReadFiles: true,
    isPending: false,
    error: null,
    retry: vi.fn(),
  }),
}));

vi.mock("~/state/projects", () => ({
  environmentProjects: {
    projectAtom: () => null,
  },
}));

vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  return {
    ...actual,
    useAtomValue: () => ({
      id: ProjectId.make("proj-1"),
      title: "Exodus",
      workspaceRoot: "/repo/exodus",
    }),
  };
});

vi.mock("~/state/entities", () => ({
  useThreadShellsForProjectRefs: () => [],
}));

vi.mock("~/state/threads", () => ({
  useEnvironmentThread: () => EMPTY_ENVIRONMENT_THREAD_STATE,
}));

vi.mock("~/assets/assetUrls", () => ({
  useAssetUrlState: () => ({ _tag: "Idle" }),
}));

vi.mock("~/domains/files/explorer/FilesWorkspaceTools", () => ({
  FilesWorkspaceTools: () => null,
}));

vi.mock("~/domains/files/preview-core/state/projectFilesQueryState", () => ({
  useProjectEntriesQuery: () => ({
    data: { entries: [{ path: "docs/arch.mmd", kind: "file" }] },
    isPending: false,
    error: null,
    refresh: vi.fn(),
  }),
  useProjectFileQuery: () => ({
    data: { contents: "flowchart TD\n  A[Start] --> B[End]\n", truncated: false },
    isPending: false,
    error: null,
    readError: null,
    refresh: vi.fn(),
  }),
}));

const { default: FilesResourceView } = await import("~/domains/files/explorer/FilesResourceView");

await initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

describe("FilesResourceView", () => {
  it("supplies a working renderMermaid SVG renderer to FilesExplorerWorkspace", () => {
    const html = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <FilesResourceView
          resource={{ kind: "file", projectId: ProjectId.make("proj-1"), path: "docs/arch.mmd" }}
          container="resources"
          visible
        />
      </GTProvider>,
    );

    expect(html).toContain('data-slot="file-mermaid-diagram"');
    expect(html).toContain("<svg");
    expect(html).toContain("Start");
    expect(html).toContain("End");
  });
});
