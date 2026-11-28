import { T } from "gt-react";
import { cn } from "~/ui/cn";
import { getDiffHeaderClickAction } from "~/domains/git/core/diff/navigation/diffHeaderClick";
import { DiffPanelLoadingState } from "../DiffPanelLoadingState";
import { DiffCodeView } from "../DiffCodeView";
import type { useDiffPanelModel } from "../../useDiffPanelModel";

export function DiffPanelBody({
  activeCwd,
  canReadFiles,
  codeViewMountKey,
  codeViewProps,
  diffPathRepositoryRoot,
  fileAccess,
  fileTree,
  gt,
  hasNoNetChanges,
  hasRepositoryChanges,
  isGitRepo,
  isGitSelection,
  isLoadingSelectedPatch,
  isSelectedPatchTruncated,
  lazySource,
  omittedToolCallFiles,
  onFileContextMenu,
  openDiffFile,
  orderedTurnDiffSummaries,
  preview,
  recordedToolCallFileCount,
  renderCodeView,
  renderFileTree,
  renderablePatch,
  repositoryFileTarget,
  selectedGitScope,
  selectedGitSource,
  selectedPatchError,
  selectedRunId,
  selectedTurn,
  toggleDiffFileCollapsed,
  toolCallPreview,
  toolCallSelection,
  wordWrap,
  workspace,
}: ReturnType<typeof useDiffPanelModel>["body"]) {
  return (
    <>
      {!workspace ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          <T>Select a thread to inspect turn diffs.</T>
        </div>
      ) : !isGitRepo && !hasRepositoryChanges && !toolCallSelection ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          <T>Turn diffs are unavailable because this project is not a git repository.</T>
        </div>
      ) : selectedRunId !== null && orderedTurnDiffSummaries.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          <T>No completed turns yet.</T>
        </div>
      ) : isGitSelection && !canReadFiles ? (
        fileAccess.isPending ? (
          <DiffPanelLoadingState label={gt("Checking file access...")} />
        ) : (
          <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
            {fileAccess.error ?? gt("This connection cannot read local diffs.")}
          </div>
        )
      ) : (
        <>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
            {preview?.incomplete && (
              <p className="shrink-0 border-b border-border/70 bg-muted/40 px-3 py-1.5 text-2xs text-muted-foreground">
                {selectedPatchError
                  ? gt(
                      "Showing tracked changes. Untracked changes could not be loaded. Refresh to retry.",
                    )
                  : gt("Showing tracked changes. Checking untracked files...")}
              </p>
            )}
            {isSelectedPatchTruncated && !lazySource && (
              <p className="shrink-0 border-b border-border/70 bg-muted/40 px-3 py-1.5 text-2xs text-muted-foreground">
                {isGitSelection && selectedGitSource?.files && !preview?.incomplete
                  ? gt(
                      "This preview exceeds the size limit. Changes shown are incomplete. Totals include all changes.",
                    )
                  : gt("This preview exceeds the size limit. Changes shown are incomplete.")}
              </p>
            )}
            {omittedToolCallFiles > 0 && (
              <p className="shrink-0 border-b border-border/70 bg-muted/40 px-3 py-1.5 text-2xs text-muted-foreground">
                {gt(
                  "This tool call changed {recorded} files. The recorded patch omits {omitted} of them.",
                  {
                    recorded: recordedToolCallFileCount,
                    omitted: omittedToolCallFiles,
                  },
                )}
              </p>
            )}
            {selectedPatchError && !renderablePatch && (
              <div className="px-3">
                <p className="mb-2 text-2xs text-error/80">{selectedPatchError}</p>
              </div>
            )}
            {!renderablePatch && toolCallPreview && toolCallPreview.content.length > 0 ? (
              <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3 text-xs">
                <p className="text-muted-foreground">
                  <T>The provider recorded file content without a diff.</T>
                </p>
                {toolCallPreview.content.map(({ label, text }) => (
                  <div key={label} className="space-y-1">
                    <p className="text-muted-foreground">{label}</p>
                    <pre
                      className={cn(
                        "overflow-auto font-mono text-2xs",
                        wordWrap && "whitespace-pre-wrap wrap-break-word",
                      )}
                    >
                      {text === "" ? gt("Empty content.") : text}
                    </pre>
                  </div>
                ))}
              </div>
            ) : !renderablePatch && !lazySource ? (
              isLoadingSelectedPatch ? (
                <DiffPanelLoadingState
                  label={
                    toolCallSelection
                      ? gt("Loading tool call diff...")
                      : selectedTurn
                        ? gt("Loading checkpoint diff...")
                        : selectedGitScope === "unstaged"
                          ? gt("Loading uncommitted changes...")
                          : selectedGitScope === "commit"
                            ? gt("Loading commit...")
                            : gt("Loading changes...")
                  }
                />
              ) : (
                <div className="flex h-full items-center justify-center px-3 py-2 text-xs text-muted-foreground/70">
                  <p>
                    {hasNoNetChanges
                      ? gt("No net changes in this selection.")
                      : gt("No patch available for this selection.")}
                  </p>
                </div>
              )
            ) : lazySource || renderablePatch?.kind === "files" ? (
              <div className="flex min-h-0 flex-1 overflow-hidden">
                <div
                  className="min-h-0 min-w-0 flex-1"
                  onClickCapture={(event) => {
                    const action = getDiffHeaderClickAction(event.nativeEvent);
                    if (action?.type === "open") openDiffFile(action.filePath);
                    else if (action?.type === "toggle") toggleDiffFileCollapsed(action.fileKey);
                  }}
                  onContextMenuCapture={(event) => {
                    const composedPath = event.nativeEvent.composedPath?.() ?? [];
                    const title = composedPath.find(
                      (node): node is HTMLElement =>
                        node instanceof HTMLElement && node.hasAttribute("data-title"),
                    );
                    const filePath = title?.textContent?.trim();
                    if (!filePath) return;
                    event.preventDefault();
                    const repositoryFile = repositoryFileTarget(filePath);
                    onFileContextMenu(
                      repositoryFile?.cwd === undefined
                        ? {
                            environmentId: workspace?.environmentId ?? null,
                            filePath,
                            workspaceRoot: activeCwd,
                            repositoryRoot: repositoryFile ? undefined : diffPathRepositoryRoot,
                          }
                        : {
                            environmentId: workspace?.environmentId ?? null,
                            filePath: repositoryFile.path,
                            workspaceRoot: repositoryFile.cwd,
                          },
                      event,
                    );
                  }}
                >
                  {renderCodeView ? (
                    renderCodeView(codeViewProps)
                  ) : (
                    <DiffCodeView key={codeViewMountKey} {...codeViewProps} />
                  )}
                </div>
                {fileTree ? (renderFileTree?.(fileTree) ?? fileTree) : null}
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-auto p-2">
                <div className="space-y-2">
                  <p className="text-2xs text-muted-foreground/75">
                    {renderablePatch?.kind === "raw" ? renderablePatch.reason : null}
                  </p>
                  <pre
                    className={cn(
                      "max-h-[72vh] rounded-md border border-border/70 bg-background/70 p-3 font-mono text-2xs leading-relaxed text-muted-foreground/90",
                      wordWrap
                        ? "overflow-auto whitespace-pre-wrap wrap-break-word"
                        : "overflow-auto",
                    )}
                  >
                    {renderablePatch?.kind === "raw" ? renderablePatch.text : null}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
