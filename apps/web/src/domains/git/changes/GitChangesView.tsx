import { T, useGT } from "gt-react";
import { useState } from "react";

import { DiffSurface } from "../diff-surface/DiffSurface";
import {
  splitDisplayPath,
  type DiffSurfaceAppearance,
  type DiffSurfaceFile,
} from "../diff-surface/diffSurfaceTypes";
import { ArrowDown, ArrowUp, CaretLeft, GitBranch } from "~/ui/icons";
import type { GitChangeFile, GitCommitSubmitPayload } from "../workbench/gitWorkbenchTypes";
import { useDrilldownFocus } from "../workbench/listNavigation";
import { ChangesFileList } from "./ChangesFileList";
import { CommitComposer } from "./CommitComposer";
import "./git-changes.css";

const PREFERRED_SPLIT_WIDTH_PX = 620;

export interface GitChangesViewProps {
  readonly currentBranch?: string | null | undefined;
  readonly aheadCount?: number | undefined;
  readonly behindCount?: number | undefined;
  readonly conflicts: ReadonlyArray<GitChangeFile>;
  readonly staged: ReadonlyArray<GitChangeFile>;
  readonly unstaged: ReadonlyArray<GitChangeFile>;
  readonly selectedFileId?: string | null | undefined;
  readonly onSelectFile?: ((file: GitChangeFile) => void) | undefined;
  readonly commitMessage?: string | undefined;
  readonly onCommitMessageChange?: ((message: string) => void) | undefined;
  readonly amend?: boolean | undefined;
  readonly onAmendChange?: ((amend: boolean) => void) | undefined;
  readonly isCommitting?: boolean | undefined;
  readonly onCommit?: ((payload: GitCommitSubmitPayload) => void) | undefined;
  readonly onStageFile?: ((file: GitChangeFile) => void) | undefined;
  readonly onUnstageFile?: ((file: GitChangeFile) => void) | undefined;
  readonly onDiscardFile?: ((file: GitChangeFile) => void) | undefined;
  readonly onStageAll?: (() => void) | undefined;
  readonly onUnstageAll?: (() => void) | undefined;
  readonly onOpenFile?: ((file: DiffSurfaceFile) => void) | undefined;
  readonly onBringToConversation?: ((filePath: string) => void) | undefined;
  readonly onCopyPath?: ((file: DiffSurfaceFile) => void) | undefined;
  readonly onRequestWiden?: ((minWidthPx: number) => void) | undefined;
  readonly appearance?: DiffSurfaceAppearance | undefined;
}

export function GitChangesView({
  currentBranch,
  aheadCount = 0,
  behindCount = 0,
  conflicts,
  staged,
  unstaged,
  selectedFileId,
  onSelectFile,
  onStageFile,
  onUnstageFile,
  onDiscardFile,
  onStageAll,
  onUnstageAll,
  onBringToConversation,
  onOpenFile,
  onCopyPath,
  onRequestWiden,
  appearance,
  ...formProps
}: GitChangesViewProps) {
  const { viewRef, selectedFile, narrowDrilldown, setNarrowDrilldown, handleSelectFile } =
    useChangeSelection({
      conflicts,
      staged,
      unstaged,
      selectedFileId,
      onSelectFile,
      onRequestWiden,
    });
  return (
    <div
      ref={viewRef}
      data-slot="git-changes-view"
      data-narrow-view={narrowDrilldown && selectedFile ? "diff" : "list"}
    >
      <div data-slot="git-changes-sidebar">
        <BranchStatus
          currentBranch={currentBranch}
          aheadCount={aheadCount}
          behindCount={behindCount}
        />
        <ChangeCommitForm
          {...formProps}
          stagedCount={staged.length}
          unstagedCount={unstaged.length}
          hasConflicts={conflicts.length > 0}
        />

        <div data-slot="git-changes-scroll">
          <ChangesFileList
            conflicts={conflicts}
            staged={staged}
            unstaged={unstaged}
            selectedFileId={selectedFile?.id ?? null}
            onSelectFile={handleSelectFile}
            onStageFile={onStageFile}
            onUnstageFile={onUnstageFile}
            onDiscardFile={onDiscardFile}
            onStageAll={onStageAll}
            onUnstageAll={onUnstageAll}
          />
        </div>
      </div>

      <ChangeDiff
        selectedFile={selectedFile}
        narrowDrilldown={narrowDrilldown}
        onBack={() => setNarrowDrilldown(false)}
        onBringToConversation={onBringToConversation}
        appearance={appearance}
        onOpenFile={onOpenFile}
        onCopyPath={onCopyPath}
      />
    </div>
  );
}

function BranchStatus({
  currentBranch,
  aheadCount = 0,
  behindCount = 0,
}: Pick<GitChangesViewProps, "currentBranch" | "aheadCount" | "behindCount">) {
  const gt = useGT();
  return currentBranch ? (
    <div data-slot="git-branch-bar">
      <span data-slot="git-branch-bar-name">
        <GitBranch size={13} weight="light" aria-hidden="true" />
        <span data-slot="git-branch-bar-label">{currentBranch}</span>
      </span>
      {aheadCount > 0 || behindCount > 0 ? (
        <span
          data-slot="git-branch-sync"
          aria-label={gt("{ahead} ahead, {behind} behind", {
            ahead: aheadCount,
            behind: behindCount,
          })}
        >
          {aheadCount > 0 ? (
            <span data-slot="git-branch-sync-item">
              <ArrowUp size={11} aria-hidden="true" />
              {aheadCount}
            </span>
          ) : null}
          {behindCount > 0 ? (
            <span data-slot="git-branch-sync-item">
              <ArrowDown size={11} aria-hidden="true" />
              {behindCount}
            </span>
          ) : null}
        </span>
      ) : null}
    </div>
  ) : null;
}

function ChangeDiff({
  selectedFile,
  narrowDrilldown,
  onBack,
  onBringToConversation,
  appearance,
  onOpenFile,
  onCopyPath,
}: Pick<
  GitChangesViewProps,
  "appearance" | "onOpenFile" | "onCopyPath" | "onBringToConversation"
> & {
  selectedFile: GitChangeFile | null;
  narrowDrilldown: boolean;
  onBack: () => void;
}) {
  return (
    <div
      data-slot="git-changes-diff-pane"
      onKeyDown={(event) => {
        if (
          !event.defaultPrevented &&
          event.key === "Escape" &&
          narrowDrilldown &&
          event.currentTarget.contains(event.target as Node)
        ) {
          event.preventDefault();
          onBack();
        }
      }}
    >
      {selectedFile ? (
        <div data-slot="git-narrow-back-bar">
          <button type="button" data-slot="git-narrow-back-button" onClick={onBack}>
            <CaretLeft size={13} aria-hidden="true" />
            <span>
              <T>Back to changes</T>
            </span>
          </button>
          <span data-slot="git-narrow-back-file">
            {splitDisplayPath(selectedFile.path).filename}
          </span>
        </div>
      ) : null}

      <DiffSurface
        files={selectedFile ? [selectedFile] : []}
        navigation="none"
        onBringToConversation={onBringToConversation}
        appearance={appearance}
        onCopyPath={onCopyPath}
        onOpenFile={onOpenFile}
        emptyTitle={<T>Select a file to inspect changes</T>}
      />
    </div>
  );
}

function ChangeCommitForm({
  commitMessage,
  onCommitMessageChange,
  amend,
  onAmendChange,
  isCommitting,
  onCommit,
  stagedCount,
  unstagedCount,
  hasConflicts,
}: Pick<
  GitChangesViewProps,
  | "commitMessage"
  | "onCommitMessageChange"
  | "amend"
  | "onAmendChange"
  | "isCommitting"
  | "onCommit"
> & { stagedCount: number; unstagedCount: number; hasConflicts: boolean }) {
  const [internalMessage, setInternalMessage] = useState("");
  const [internalAmend, setInternalAmend] = useState(false);

  const activeMessage = commitMessage ?? internalMessage;
  const activeAmend = amend ?? internalAmend;
  const handleMessageChange = (nextMessage: string) => {
    if (commitMessage === undefined) setInternalMessage(nextMessage);
    onCommitMessageChange?.(nextMessage);
  };

  const handleAmendChange = (nextAmend: boolean) => {
    if (amend === undefined) setInternalAmend(nextAmend);
    onAmendChange?.(nextAmend);
  };

  return (
    <CommitComposer
      message={activeMessage}
      onMessageChange={handleMessageChange}
      amend={activeAmend}
      onAmendChange={handleAmendChange}
      stagedCount={stagedCount}
      unstagedCount={unstagedCount}
      hasConflicts={hasConflicts}
      isCommitting={isCommitting}
      onSubmit={onCommit}
    />
  );
}

function useChangeSelection({
  conflicts,
  staged,
  unstaged,
  selectedFileId,
  onSelectFile,
  onRequestWiden,
}: Pick<
  GitChangesViewProps,
  "conflicts" | "staged" | "unstaged" | "selectedFileId" | "onSelectFile" | "onRequestWiden"
>) {
  const allFiles = [...conflicts, ...staged, ...unstaged];

  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(
    () => allFiles[0]?.id ?? null,
  );
  const [narrowDrilldown, setNarrowDrilldown] = useState(false);
  const requestedSelectedId = selectedFileId !== undefined ? selectedFileId : internalSelectedId;
  const selectedFile =
    allFiles.find((file) => file.id === requestedSelectedId) ?? allFiles[0] ?? null;

  const { viewRef, rememberRow } = useDrilldownFocus(
    narrowDrilldown ? (selectedFile?.id ?? null) : null,
    "git-narrow-back-button",
  );
  const handleSelectFile = (file: GitChangeFile) => {
    if (selectedFileId === undefined) setInternalSelectedId(file.id);
    rememberRow(file.id);
    setNarrowDrilldown(true);
    const pane = viewRef.current?.querySelector('[data-slot="git-changes-diff-pane"]');
    if (pane && !pane.getClientRects().length) onRequestWiden?.(PREFERRED_SPLIT_WIDTH_PX);
    onSelectFile?.(file);
  };

  return { viewRef, selectedFile, narrowDrilldown, setNarrowDrilldown, handleSelectFile };
}
