import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { FileExplorerPreviewStage } from "~/domains/files/explorer/FileExplorerPreviewStage";
import { FilesWorkspaceTools } from "~/domains/files/explorer/FilesWorkspaceTools";
import { resolveFilePreviewMode } from "~/domains/files/explorer/fileExplorerProjection";
import { render } from "../../../render";

const seen = vi.hoisted(() => ({
  query: "",
}));

vi.mock("~/state/projects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/projects")>();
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
vi.mock("~/state/filesystem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/filesystem")>();
  return {
    ...actual,
    filesystemEnvironment: {
      ...actual.filesystemEnvironment,
      listFolders: () => "folders",
      scanFolders: () => "scan",
      getMetadata: () => null,
      addTaskFolderRepository: vi.fn(),
    },
  };
});
vi.mock("~/state/query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/query")>();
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
          isPending: false,
          error: null,
          refresh: () => {},
          data: atom === "folders" || atom === "scan" ? { folders: [] } : null,
        },
  };
});
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: () => vi.fn(),
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const environmentId = EnvironmentId.make("env-files");
const projectId = ProjectId.make("proj-files");

function localized(node: ReactNode) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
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
