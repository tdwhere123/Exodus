import { DiffPanel } from "~/domains/git/core/DiffPanel";
import type { DiffPanelContent } from "~/domains/git/core/diffPanelProps";

import { DiffDisplayControls } from "./DiffDisplayControls";
import { DiffScopeControls } from "./DiffScopeControls";
import type { ConnectedDiffPanelProps } from "./diffPanelProps";
import { useDiffPanelModel } from "./useDiffPanelModel";

type DiffModel = ReturnType<typeof useDiffPanelModel>["body"];

function contentForModel(model: DiffModel): DiffPanelContent {
  const { gt, renderablePatch: patch, workspace } = model;
  if (!workspace) {
    return { kind: "empty", message: gt("Select a thread to inspect turn diffs.") };
  }
  if (!model.isGitRepo && !model.hasRepositoryChanges && !model.toolCallSelection) {
    return {
      kind: "empty",
      message: gt("Turn diffs are unavailable because this project is not a git repository."),
    };
  }
  if (model.selectedRunId !== null && model.orderedTurnDiffSummaries.length === 0) {
    return { kind: "empty", message: gt("No completed turns yet.") };
  }
  if (model.isGitSelection && !model.canReadFiles) {
    return model.fileAccess.isPending
      ? { kind: "loading", message: gt("Checking file access...") }
      : {
          kind: "error",
          message: model.fileAccess.error ?? gt("This connection cannot read local diffs."),
        };
  }
  if (model.lazySource || patch?.kind === "files") {
    const { fileTree, renderCodeView, renderFileTree } = model;
    return {
      kind: "diff",
      codeView: model.codeViewProps,
      ...(fileTree ? { fileTree } : {}),
      ...(renderCodeView ? { renderCodeView } : {}),
      ...(renderFileTree ? { renderFileTree } : {}),
      onOpenFile: model.openDiffFile,
      onToggleFile: model.toggleDiffFileCollapsed,
      onFileContextMenu: (filePath, event) => {
        const repositoryFile = model.repositoryFileTarget(filePath);
        model.onFileContextMenu(
          repositoryFile?.cwd === undefined
            ? {
                environmentId: workspace.environmentId,
                filePath,
                workspaceRoot: model.activeCwd,
                repositoryRoot: repositoryFile ? undefined : model.diffPathRepositoryRoot,
              }
            : {
                environmentId: workspace.environmentId,
                filePath: repositoryFile.path,
                workspaceRoot: repositoryFile.cwd,
              },
          event,
        );
      },
    };
  }
  if (patch?.kind === "raw") return { ...patch, wordWrap: model.wordWrap };
  if (model.toolCallPreview?.content.length) {
    return { kind: "recorded", files: model.toolCallPreview.content, wordWrap: model.wordWrap };
  }
  if (model.selectedPatchError) return { kind: "error", message: model.selectedPatchError };
  if (model.isLoadingSelectedPatch) {
    const message = model.toolCallSelection
      ? gt("Loading tool call diff...")
      : model.selectedTurn
        ? gt("Loading checkpoint diff...")
        : model.selectedGitScope === "unstaged"
          ? gt("Loading uncommitted changes...")
          : model.selectedGitScope === "commit"
            ? gt("Loading commit...")
            : gt("Loading changes...");
    return { kind: "loading", message };
  }
  return {
    kind: "empty",
    message: model.hasNoNetChanges
      ? gt("No net changes in this selection.")
      : gt("No patch available for this selection."),
  };
}

function noticesForModel(model: DiffModel) {
  const { gt } = model;
  const notices: string[] = [];
  if (model.preview?.incomplete) {
    notices.push(
      model.selectedPatchError
        ? gt("Showing tracked changes. Untracked changes could not be loaded. Refresh to retry.")
        : gt("Showing tracked changes. Checking untracked files..."),
    );
  }
  if (model.isSelectedPatchTruncated && !model.lazySource) {
    notices.push(
      model.isGitSelection && model.selectedGitSource?.files && !model.preview?.incomplete
        ? gt(
            "This preview exceeds the size limit. Changes shown are incomplete. Totals include all changes.",
          )
        : gt("This preview exceeds the size limit. Changes shown are incomplete."),
    );
  }
  if (model.omittedToolCallFiles > 0) {
    notices.push(
      gt("This tool call changed {recorded} files. The recorded patch omits {omitted} of them.", {
        recorded: model.recordedToolCallFileCount,
        omitted: model.omittedToolCallFiles,
      }),
    );
  }
  return notices;
}

export function ConnectedDiffPanel(props: ConnectedDiffPanelProps) {
  const model = useDiffPanelModel(props);
  return (
    <DiffPanel
      scope={<DiffScopeControls {...model.scopeControls} />}
      displayControls={<DiffDisplayControls {...model.displayControls} />}
      content={contentForModel(model.body)}
      notices={noticesForModel(model.body)}
      {...(props.renderShell ? { renderShell: props.renderShell } : {})}
    />
  );
}
