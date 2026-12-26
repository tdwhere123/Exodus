import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@exodus/client-runtime/execution";
import {
  EnvironmentId,
  ProjectId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { WriterLeaseSnapshot } from "@exodus/contracts/workspace";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ProjectFileEditorIo } from "~/domains/editing/editingTypes";
import { appAtomRegistry } from "~/rpc/atomRegistry";

const { writeFile, previewQuery, captured, interrupt, writerSnapshot, refreshFile } = vi.hoisted(
  () => ({
    writeFile: vi.fn<ProjectFileEditorIo["writeFile"]>(),
    previewQuery: vi.fn(),
    interrupt: vi.fn(),
    writerSnapshot: vi.fn<() => WriterLeaseSnapshot | null>(() => null),
    refreshFile: vi.fn(),
    captured: {
      editorIo: undefined as ProjectFileEditorIo | undefined,
      takeover: undefined as (() => Promise<boolean>) | undefined,
    },
  }),
);

vi.mock("~/domains/editing/projectFileEditorIo", () => ({
  createProjectFileEditorIo: () => ({ writeFile }),
}));

vi.mock("~/domains/files/explorer/FilesExplorerWorkspace", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/domains/files/explorer/FilesExplorerWorkspace")>();
  return {
    ...actual,
    FilesExplorerWorkspace: (props: Parameters<typeof actual.FilesExplorerWorkspace>[0]) => {
      captured.editorIo = props.editorIo;
      captured.takeover = props.onTakeover;
      return <actual.FilesExplorerWorkspace {...props} />;
    },
  };
});

vi.mock("@pierre/diffs/worker/worker.js?worker", () => ({ default: vi.fn() }));

vi.mock("~/domains/files/preview-core/data/MermaidFilePreview", async () => {
  const { default: MermaidViewer } =
    await import("~/domains/files/preview-core/data/MermaidViewer");
  return {
    MermaidFilePreview: MermaidViewer,
  };
});

vi.mock("~/environments/environments", () => ({
  usePrimaryEnvironmentId: () => EnvironmentId.make("env-1"),
}));

vi.mock("~/environments/exodus", () => ({
  newExodusRequestId: () => "req-1",
  useExodusDispatchCommand: () => vi.fn(async () => ({ _tag: "Success" })),
  useExodusDomainProjection: () => ({
    status: "ready",
    state: {
      runs: {},
      workItems: {},
      grants: {},
      conversations: {},
      workAttempts: {},
      bots: { bot: { name: "Ada" } },
      bindings: {
        main: { threadId: "thread", botId: "bot", kind: "bot_main", status: "valid", version: 1 },
      },
    },
  }),
}));

vi.mock("~/rpc/atomHooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: () => interrupt,
}));

vi.mock("~/environments/workspace/collaboration", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/workspace/collaboration")>()),
  useWriterLeaseSnapshot: writerSnapshot,
}));

vi.mock("~/environments/workspace/filesystem", () => ({
  useFilesystemReadAccess: () => ({
    canReadFiles: true,
    isPending: false,
    error: null,
    retry: vi.fn(),
  }),
}));

vi.mock("~/environments/workspace/projects", () => ({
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

vi.mock("~/environments/entities", () => ({
  useThreadShellsForProjectRefs: () => [],
}));

vi.mock("~/environments/threads", () => ({
  useEnvironmentThread: () => EMPTY_ENVIRONMENT_THREAD_STATE,
}));

vi.mock("~/assets/assetUrls", () => ({
  useAssetUrlState: () => ({ _tag: "Idle" }),
}));

vi.mock("~/domains/files/explorer/FilesWorkspaceTools", () => ({
  FilesWorkspaceTools: () => null,
}));

vi.mock("~/domains/files/preview-core/state/projectFilesQueryState", () => ({
  getProjectFileQueryAtom: previewQuery,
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
    refresh: refreshFile,
  }),
}));

const { default: FilesResourceView } = await import("~/domains/files/explorer/FilesResourceView");

await initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

describe("FilesResourceView", () => {
  it("sends the displayed writer and refreshes only leases when ownership has changed", async () => {
    const { workspaceCollaboration } = await import("~/environments/workspace/collaboration");
    const environmentId = EnvironmentId.make("env-1");
    const projectId = ProjectId.make("proj-1");
    const relativePath = "docs/arch.mmd";
    const cwd = "/repo/exodus";
    const expectedWriter = {
      threadId: ThreadId.make("thread"),
      runId: RunId.make("displayed"),
      attemptId: RunAttemptId.make("attempt"),
    };
    writerSnapshot.mockReturnValueOnce({
      leases: [
        {
          resourceKind: "workspace_file",
          projectId,
          relativePath,
          workspaceCwd: cwd,
          writerKind: "bot",
          phase: "write",
          ...expectedWriter,
        },
      ],
    });
    using refresh = vi.spyOn(appAtomRegistry, "refresh").mockImplementation(() => undefined);
    renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <FilesResourceView
          resource={{ kind: "file", projectId, path: relativePath }}
          container="resources"
          visible
        />
      </GTProvider>,
    );
    interrupt.mockResolvedValueOnce({ _tag: "Success", value: { released: false } });
    expect(await captured.takeover?.()).toBe(false);
    expect(interrupt).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        botId: "bot",
        expectedWriter,
        resource: { kind: "workspace_file", projectId, cwd, relativePath },
      },
    });
    expect(refresh).toHaveBeenCalledExactlyOnceWith(
      workspaceCollaboration.writerLeases({ environmentId, input: {} }),
    );
    expect(refreshFile).not.toHaveBeenCalled();
    interrupt.mockResolvedValueOnce({
      _tag: "Success",
      value: { released: true, stoppedRunId: expectedWriter.runId },
    });
    expect(await captured.takeover?.()).toBe(true);
    expect(refreshFile).toHaveBeenCalledTimes(1);
  });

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

  it("refreshes only the preview of an acknowledged editor write", async () => {
    const refresh = vi.spyOn(appAtomRegistry, "refresh").mockImplementation(() => undefined);
    try {
      renderToStaticMarkup(
        <GTProvider locale="en" translations={{ en: {} }}>
          <FilesResourceView
            resource={{ kind: "file", projectId: ProjectId.make("proj-1"), path: "docs/arch.mmd" }}
            container="resources"
            visible
          />
        </GTProvider>,
      );
      const io = captured.editorIo;
      if (!io) throw new Error("Editor IO was not supplied.");
      const input = { cwd: "/repo/exodus", relativePath: "notes.md", contents: "updated" };
      writeFile.mockRejectedValueOnce(new Error("write refused"));
      await expect(io.writeFile(input)).rejects.toThrow("write refused");
      expect(refresh).not.toHaveBeenCalled();

      const query = {};
      previewQuery.mockReturnValueOnce(query);
      const receipt = { relativePath: "notes.md" };
      writeFile.mockResolvedValueOnce(receipt);
      await expect(io.writeFile(input)).resolves.toEqual(receipt);
      expect(previewQuery).toHaveBeenCalledExactlyOnceWith(
        EnvironmentId.make("env-1"),
        input.cwd,
        input.relativePath,
        true, // match the read-only preview query, not the editor read
      );
      expect(refresh).toHaveBeenCalledExactlyOnceWith(query);
    } finally {
      refresh.mockRestore();
    }
  });
});
