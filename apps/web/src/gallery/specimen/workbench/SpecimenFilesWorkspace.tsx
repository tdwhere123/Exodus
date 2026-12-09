import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { ReactNode } from "react";
import { useState } from "react";

import { ProjectFileEditor } from "~/domains/editing/ProjectFileEditor";
import type { ProjectFileEditorIo } from "~/domains/editing/editingTypes";
import { FilesExplorerWorkspace } from "~/domains/files/explorer/FilesExplorerWorkspace";
import type { ActiveFileWriter } from "~/domains/files/writer-status/FileWriterBanner";
import { DotsThree } from "~/ui/icons";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/ui/overlays/menu";
import { Button } from "~/ui/primitives/button";

import { pick } from "../i18n/localizedCopy";
import type { SpecimenContext } from "../specimenData";
import { PROJECT_FILE_ENTRIES, resolveProjectFile } from "./projectFiles";
import { NOTES_DOC_MARKDOWN, NOTES_DOC_PATH } from "./workbenchData";

const SPECIMEN_ENVIRONMENT_ID = EnvironmentId.make("specimen-local");
const SPECIMEN_PROJECT_ID = ProjectId.make("exodus");
const SPECIMEN_CWD = "/workspace/exodus";

function buildNotesActiveWriter(context: SpecimenContext): ActiveFileWriter | null {
  if (!context.git.fileDraft.aiEditing) return null;
  const mira = context.directory.profiles.mira;
  return {
    kind: "bot",
    name: mira?.name ?? "Mira",
    portraitSrc: mira?.portraitSrc ?? "",
  };
}

function createInMemoryEditorIo({
  context,
  activePath,
  fallbackPatch,
  onWrite,
}: {
  readonly context: SpecimenContext;
  readonly activePath: string | null;
  readonly fallbackPatch?: string | undefined;
  readonly onWrite?: (() => void) | undefined;
}): ProjectFileEditorIo {
  const { locale, git } = context;
  const initialContents = (path: string) =>
    resolveProjectFile(path, locale, path === activePath ? fallbackPatch : undefined).contents;

  return {
    // Every fixture copy has its own stable disk. Recreated read closures and
    // file revisions do not change that copy's authority over a local draft.
    draftAccess: (projectId, cwd) => ({
      current: () => (projectId === SPECIMEN_PROJECT_ID && cwd === SPECIMEN_CWD ? git.disk : null),
      subscribe: () => () => {},
    }),
    readFile: async ({ relativePath }) => {
      const file = git.disk.read(relativePath, initialContents(relativePath));
      return { ...file, relativePath, byteLength: file.byteSize, truncated: false, exists: true };
    },
    writeFile: async (input) => {
      const { digest, mtimeNs, byteSize } = git.disk.write(
        input,
        initialContents(input.relativePath),
      );
      if (input.relativePath === NOTES_DOC_PATH) {
        git.updateFileDraft({ contents: input.contents, conflict: false });
      }
      onWrite?.();
      return { relativePath: input.relativePath, digest, mtimeNs, byteSize };
    },
  };
}

/**
 * Pure in-memory fixture adapter mounting the real production `FilesExplorerWorkspace`
 * (backed by `@pierre/diffs` `ReadOnlySourcePreview`, `ChatMarkdown`, and `ProjectFileEditor`).
 */
export function SpecimenFilesWorkspace({
  context,
  activePath,
  tabStrip,
  fallbackPatch,
  onOpenFile,
}: {
  readonly context: SpecimenContext;
  readonly activePath: string | null;
  readonly tabStrip?: ReactNode;
  readonly fallbackPatch?: string | undefined;
  readonly onOpenFile: (path: string) => void;
}) {
  const { locale, git } = context;
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  const isEditingActive = activePath !== null && editingPath === activePath;
  const isNotesPath = activePath === NOTES_DOC_PATH;
  const activeWriter = isNotesPath ? buildNotesActiveWriter(context) : null;

  const previewText = activePath
    ? isNotesPath
      ? (git.fileDraft.contents ??
        git.disk.contents(NOTES_DOC_PATH) ??
        pick(NOTES_DOC_MARKDOWN, locale))
      : (git.disk.contents(activePath) ??
        resolveProjectFile(activePath, locale, fallbackPatch).contents)
    : null;

  const editorIo = createInMemoryEditorIo({
    context,
    activePath,
    fallbackPatch,
    onWrite: () => setRevision((current) => current + 1),
  });

  const simulateExternalEdit = () => {
    const base = git.disk.contents(NOTES_DOC_PATH) ?? pick(NOTES_DOC_MARKDOWN, locale);
    const external = `${base}\n\n${pick(
      {
        zh: "外部修订：已复核时间戳。",
        en: "External revision: timestamps verified.",
      },
      locale,
    )}`;
    git.disk.replace(NOTES_DOC_PATH, external);
    git.updateFileDraft({ conflict: true });
    setRevision((current) => current + 1);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {tabStrip || isNotesPath ? (
        <div className="flex shrink-0 items-center justify-between gap-2">
          <div className="min-w-0 flex-1">{tabStrip}</div>
          {isNotesPath ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    className="mr-2 shrink-0"
                    aria-label={pick({ zh: "更多文件操作", en: "More file actions" }, locale)}
                  />
                }
              >
                <DotsThree aria-hidden="true" size={16} />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={simulateExternalEdit}>
                  {pick({ zh: "模拟外部修改", en: "Simulate external edit" }, locale)}
                </MenuItem>
                {!git.fileDraft.aiEditing ? (
                  <MenuItem
                    onClick={() => git.updateFileDraft({ aiEditing: true, unlocked: false })}
                  >
                    {pick({ zh: "恢复 AI 编辑状态", en: "Resume AI editing" }, locale)}
                  </MenuItem>
                ) : null}
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <FilesExplorerWorkspace
          entries={PROJECT_FILE_ENTRIES}
          selectedPath={activePath}
          fileStatus={
            !isEditingActive && isNotesPath && git.fileDraft.conflict ? "changed" : "ready"
          }
          projectName="Exodus"
          environmentId={SPECIMEN_ENVIRONMENT_ID}
          projectId={SPECIMEN_PROJECT_ID}
          cwd={SPECIMEN_CWD}
          previewContent={
            activePath !== null && previewText !== null
              ? {
                  text: previewText,
                  cacheKey: `${git.activeWorkspaceCopyId}:${activePath}:${locale}:${revision}`,
                }
              : null
          }
          activeWriter={activeWriter}
          activeWriterId="specimen-mira"
          editorIo={editorIo}
          onEditingChange={(next) => setEditingPath(next ? activePath : null)}
          onSelectFile={onOpenFile}
          onReloadFile={() => {
            if (isNotesPath) {
              git.updateFileDraft({
                contents: git.disk.contents(NOTES_DOC_PATH) ?? null,
                conflict: false,
              });
              setRevision((current) => current + 1);
            }
          }}
          onReferenceInChat={(payload) =>
            context.activity.reference(
              context.draftKey,
              `${git.currentBranch} · ${payload.resource.path}`,
            )
          }
          onStopWriter={() => git.updateFileDraft({ aiEditing: false, unlocked: false })}
        />
      </div>
    </div>
  );
}

/**
 * Pure in-memory fixture adapter mounting the real production `ProjectFileEditor` for the preview tab.
 */
export function SpecimenPreviewFile({ context }: { readonly context: SpecimenContext }) {
  const editorIo = createInMemoryEditorIo({
    context,
    activePath: NOTES_DOC_PATH,
  });

  return (
    <ProjectFileEditor
      key={context.git.activeWorkspaceCopyId}
      environmentId={SPECIMEN_ENVIRONMENT_ID}
      projectId={SPECIMEN_PROJECT_ID}
      cwd={SPECIMEN_CWD}
      relativePath={NOTES_DOC_PATH}
      io={editorIo}
      activeWriter={buildNotesActiveWriter(context)}
      activeWriterId="specimen-mira"
      onStopWriter={() => context.git.updateFileDraft({ aiEditing: false, unlocked: false })}
      onReferenceInChat={(citation) =>
        context.activity.reference(
          context.draftKey,
          `${context.git.currentBranch} · ${citation.resource.path}`,
        )
      }
    />
  );
}
