import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type {
  FilesystemGetMetadataInput,
  FilesystemGetMetadataResult,
} from "@exodus/contracts/workspace";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { FileExplorerPreviewStage } from "~/domains/files/explorer/FileExplorerPreviewStage";
import { FilesWorkspaceTools } from "~/domains/files/explorer/FilesWorkspaceTools";
import { resolveFilePreviewMode } from "~/domains/files/explorer/fileExplorerProjection";
import zhTranslations from "~/i18n/translations/zh.json";
import { render } from "../../../render";

const seen = vi.hoisted(() => ({
  query: "",
  metadata: new Map<string, FilesystemGetMetadataResult>(),
}));

vi.mock("~/environments/workspace/projects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/workspace/projects")>();
  return {
    ...actual,
    projectEnvironment: {
      ...actual.projectEnvironment,
      searchContents: ({ input }: { input: { query: string } }) => {
        seen.query = input.query;
        return "search";
      },
      listIgnoredFiles: () => "ignored",
    },
  };
});
vi.mock("~/environments/workspace/filesystem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/workspace/filesystem")>();
  return {
    ...actual,
    filesystemEnvironment: {
      ...actual.filesystemEnvironment,
      listFolders: () => "folders",
      scanFolders: () => "scan",
      getMetadata: ({
        environmentId,
        input,
      }: {
        environmentId: EnvironmentId;
        input: FilesystemGetMetadataInput;
      }) => JSON.stringify([environmentId, input.paths]),
      addTaskFolderRepository: vi.fn(),
    },
  };
});
vi.mock("~/rpc/environmentQuery", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/rpc/environmentQuery")>();
  return {
    ...actual,
    useEnvironmentQuery: (atom: string | null) =>
      atom === "search"
        ? {
            isSuccess: true,
            isPending: false,
            error: null,
            refresh: () => {},
            data: {
              matches: [
                {
                  path: "src/app.ts",
                  lineNumber: 4,
                  lineContent: "needle",
                  matchRanges: [],
                },
              ],
              truncated: false,
            },
          }
        : {
            isSuccess: true,
            isPending: atom !== null && atom.startsWith("[") && !seen.metadata.has(atom),
            error: null,
            refresh: () => {},
            data:
              atom === "folders" || atom === "scan"
                ? { folders: [] }
                : atom === null
                  ? null
                  : (seen.metadata.get(atom) ?? null),
          },
  };
});
vi.mock("~/rpc/atomHooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: () => vi.fn(),
}));

initializeGT({ defaultLocale: "en", locales: ["en", "zh"], loadTranslations: async () => ({}) });

const environmentId = EnvironmentId.make("env-files");
const projectId = ProjectId.make("proj-files");

function localized(node: ReactNode, locale: "en" | "zh" = "en") {
  return (
    <GTProvider locale={locale} translations={{ en: {}, zh: zhTranslations }}>
      {node}
    </GTProvider>
  );
}

it("searches file contents and keeps the typed query", async () => {
  const onSelectFile = vi.fn();
  await using screen = await render(
    localized(
      <FilesWorkspaceTools
        environmentId={environmentId}
        projectId={projectId}
        cwd="/repo"
        selectedPath=""
        threadId={null}
        onSelectFile={onSelectFile}
      />,
    ),
  );
  await screen.getByRole("textbox", { name: "Search file contents" }).fill("  needle  ");
  await expect.element(screen.getByRole("button", { name: "src/app.ts:4 needle" })).toBeVisible();
  expect(seen.query).toBe("  needle  ");
  await screen.getByRole("button", { name: "src/app.ts:4 needle" }).click();
  expect(onSelectFile).toHaveBeenCalledWith("src/app.ts");
});

it("labels exact byte sizes and never borrows a different selected path's result", async () => {
  const metadataKey = (path: string) => JSON.stringify([environmentId, [path]]);
  const tools = (selectedPath: string, locale?: "en" | "zh") =>
    localized(
      <FilesWorkspaceTools
        environmentId={environmentId}
        projectId={projectId}
        cwd="/repo"
        selectedPath={selectedPath}
        threadId={null}
        onSelectFile={() => {}}
      />,
      locale,
    );

  seen.metadata.set(metadataKey("/repo/src/app.ts"), {
    entries: [{ kind: "file", byteLength: 62, mimeType: "text/plain" }],
  });
  try {
    await using screen = await render(tools("src/app.ts"));
    await expect.element(screen.getByText("Size: 62 bytes", { exact: true })).toBeVisible();
    await screen.rerender(tools("src/app.ts", "zh"));
    await expect.element(screen.getByText("大小: 62 字节", { exact: true })).toBeVisible();

    await screen.rerender(tools("/repo/empty.txt"));
    seen.metadata.set(metadataKey("/repo/src/app.ts"), {
      entries: [{ kind: "file", byteLength: 91 }],
    });
    await screen.rerender(tools("/repo/empty.txt"));
    expect(screen.container.querySelector('[data-slot="file-metadata"]')).toBeNull();

    seen.metadata.set(metadataKey("/repo/empty.txt"), {
      entries: [{ kind: "file", byteLength: 0 }],
    });
    await screen.rerender(tools("/repo/empty.txt"));
    await expect.element(screen.getByText("Size: 0 bytes", { exact: true })).toBeVisible();

    seen.metadata.set(metadataKey("/repo/unknown"), { entries: [{ kind: "file" }] });
    await screen.rerender(tools("unknown"));
    await expect.element(screen.getByText("Size: Unknown", { exact: true })).toBeVisible();

    await screen.rerender(tools(""));
    expect(screen.container.querySelector('[data-slot="file-metadata"]')).toBeNull();
  } finally {
    seen.metadata.clear();
  }
});

it("plays a video file in the explorer preview", async () => {
  await using screen = await render(
    localized(
      <FileExplorerPreviewStage
        selectedPath="media/clip.mp4"
        fileStatus="ready"
        fileLoading={false}
        resolvedMode={resolveFilePreviewMode("media/clip.mp4")}
        isEditing={false}
        canEdit={false}
        theme="light"
        previewContent={{ assetSrc: "blob:clip" }}
        onEnterEditMode={() => {}}
      />,
    ),
  );
  const video = screen.container.querySelector("video");
  expect(video).not.toBeNull();
  expect(video?.getAttribute("src")).toBe("blob:clip");
  expect(video?.getAttribute("aria-label")).toBe("media/clip.mp4");
  expect(video?.hasAttribute("controls")).toBe(true);
});
