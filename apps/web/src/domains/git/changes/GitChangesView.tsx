import { T, useGT } from "gt-react";
import { useState } from "react";

import { DiffSurface } from "../diff-surface/DiffSurface";
import {
  splitDisplayPath,
  type DiffSurfaceAppearance,
  type DiffSurfaceFile,
} from "../diff-surface/diffSurfaceTypes";
import { ArrowDown, ArrowUp, CaretDown, CaretLeft, Check, GitBranch } from "~/ui/icons";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/ui/overlays/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import type {
  GitBranchItem,
  GitChangeFile,
  GitChangePreview,
  GitCommitSubmitPayload,
} from "../workbench/gitWorkbenchTypes";
import { useDrilldownFocus } from "../workbench/listNavigation";
import { ChangesFileList } from "./ChangesFileList";
import { CommitComposer } from "./CommitComposer";
import "./git-changes.css";

const PREFERRED_SPLIT_WIDTH_PX = 620;

export interface GitChangesViewProps {
  readonly currentBranch?: string | null | undefined;
  readonly aheadCount?: number | undefined;
  readonly behindCount?: number | undefined;
  readonly hasPrimaryRemote?: boolean | undefined;
  readonly hasUpstream?: boolean | undefined;
  readonly isSyncing?: boolean | undefined;
  readonly branches?: ReadonlyArray<GitBranchItem> | undefined;
  readonly onPull?: (() => void) | undefined;
  readonly onPush?: (() => void) | undefined;
  readonly onSwitchBranch?: ((branchName: string) => void) | undefined;
  readonly conflicts: ReadonlyArray<GitChangeFile>;
  readonly staged: ReadonlyArray<GitChangeFile>;
  readonly unstaged: ReadonlyArray<GitChangeFile>;
  readonly selectedFileId?: string | null | undefined;
  readonly selectedPreview?: GitChangePreview | undefined;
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
  readonly onReleaseWidth?: (() => void) | undefined;
  readonly onRequestWiden?: ((minWidthPx: number) => void) | undefined;
  readonly appearance?: DiffSurfaceAppearance | undefined;
}

export function GitChangesView({
  currentBranch,
  aheadCount = 0,
  behindCount = 0,
  hasPrimaryRemote = false,
  hasUpstream = false,
  isSyncing = false,
  branches,
  onPull,
  onPush,
  onSwitchBranch,
  conflicts,
  staged,
  unstaged,
  selectedFileId,
  selectedPreview,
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
  onReleaseWidth,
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
          hasPrimaryRemote={hasPrimaryRemote}
          hasUpstream={hasUpstream}
          isSyncing={isSyncing}
          branches={branches}
          onPull={onPull}
          onPush={onPush}
          onSwitchBranch={onSwitchBranch}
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
        selectedPreview={selectedPreview?.fileId === selectedFile?.id ? selectedPreview : undefined}
        narrowDrilldown={narrowDrilldown}
        onBack={() => {
          setNarrowDrilldown(false);
          onReleaseWidth?.();
        }}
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
  hasPrimaryRemote = false,
  hasUpstream = false,
  isSyncing = false,
  branches,
  onPull,
  onPush,
  onSwitchBranch,
}: Pick<
  GitChangesViewProps,
  | "currentBranch"
  | "aheadCount"
  | "behindCount"
  | "hasPrimaryRemote"
  | "hasUpstream"
  | "isSyncing"
  | "branches"
  | "onPull"
  | "onPush"
  | "onSwitchBranch"
>) {
  const gt = useGT();
  if (!currentBranch) return null;

  const localBranches = (branches ?? []).filter((branch) => branch.kind === "local");
  const remoteBranches = (branches ?? []).filter((branch) => branch.kind === "remote");
  const canSwitchBranch =
    Boolean(onSwitchBranch) && (localBranches.length > 0 || remoteBranches.length > 0);
  const showPull = Boolean(onPull) && (hasUpstream || behindCount > 0);
  const showPush = Boolean(onPush) && (hasPrimaryRemote || hasUpstream || aheadCount > 0);

  return (
    <div data-slot="git-branch-bar">
      {canSwitchBranch ? (
        <Menu>
          <MenuTrigger
            render={
              <button
                type="button"
                data-slot="git-branch-bar-trigger"
                aria-label={gt("Switch branch ({branch})", { branch: currentBranch })}
                disabled={isSyncing}
              />
            }
          >
            <GitBranch size={13} weight="light" aria-hidden="true" />
            <span data-slot="git-branch-bar-label">{currentBranch}</span>
            <CaretDown size={11} aria-hidden="true" />
          </MenuTrigger>
          <MenuPopup align="start" sideOffset={4}>
            {localBranches.map((branch) => (
              <MenuItem
                key={`local:${branch.name}`}
                disabled={branch.isCurrent}
                onClick={() => onSwitchBranch?.(branch.name)}
              >
                <GitBranch size={13} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{branch.name}</span>
                {branch.isCurrent ? <Check size={13} aria-hidden="true" /> : null}
              </MenuItem>
            ))}
            {localBranches.length > 0 && remoteBranches.length > 0 ? <MenuSeparator /> : null}
            {remoteBranches.map((branch) => (
              <MenuItem key={`remote:${branch.name}`} onClick={() => onSwitchBranch?.(branch.name)}>
                <GitBranch size={13} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{branch.name}</span>
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      ) : (
        <span data-slot="git-branch-bar-name">
          <GitBranch size={13} weight="light" aria-hidden="true" />
          <span data-slot="git-branch-bar-label">{currentBranch}</span>
        </span>
      )}

      <div data-slot="git-branch-bar-actions">
        {showPull ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-slot="git-branch-sync-btn"
                  aria-label={gt("Pull changes")}
                  disabled={isSyncing}
                  onClick={onPull}
                />
              }
            >
              <ArrowDown size={11} aria-hidden="true" />
              {behindCount > 0 ? <span>{behindCount}</span> : null}
            </TooltipTrigger>
            <TooltipPopup side="bottom" sideOffset={4}>
              {behindCount > 0 ? gt("Pull ({count} behind)", { count: behindCount }) : gt("Pull")}
            </TooltipPopup>
          </Tooltip>
        ) : behindCount > 0 ? (
          <span
            data-slot="git-branch-sync-item"
            aria-label={gt("{behind} behind", { behind: behindCount })}
          >
            <ArrowDown size={11} aria-hidden="true" />
            {behindCount}
          </span>
        ) : null}

        {showPush ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-slot="git-branch-sync-btn"
                  aria-label={gt("Push changes")}
                  disabled={isSyncing}
                  onClick={onPush}
                />
              }
            >
              <ArrowUp size={11} aria-hidden="true" />
              {aheadCount > 0 ? <span>{aheadCount}</span> : null}
            </TooltipTrigger>
            <TooltipPopup side="bottom" sideOffset={4}>
              {aheadCount > 0 ? gt("Push ({count} ahead)", { count: aheadCount }) : gt("Push")}
            </TooltipPopup>
          </Tooltip>
        ) : aheadCount > 0 ? (
          <span
            data-slot="git-branch-sync-item"
            aria-label={gt("{ahead} ahead", { ahead: aheadCount })}
          >
            <ArrowUp size={11} aria-hidden="true" />
            {aheadCount}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function ChangeDiff({
  selectedFile,
  selectedPreview,
  narrowDrilldown,
  onBack,
  onBringToConversation,
  appearance,
  onOpenFile,
  onCopyPath,
}: Pick<
  GitChangesViewProps,
  "appearance" | "onOpenFile" | "onCopyPath" | "onBringToConversation" | "selectedPreview"
> & {
  selectedFile: GitChangeFile | null;
  narrowDrilldown: boolean;
  onBack: () => void;
}) {
  const diffFile = selectedPreview ? selectedPreview.file : selectedFile;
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
        files={diffFile ? [diffFile] : []}
        loading={selectedPreview?.loading}
        error={selectedPreview?.error}
        onRetry={selectedPreview?.onRetry}
        navigation="none"
        onBringToConversation={onBringToConversation}
        appearance={appearance}
        onCopyPath={onCopyPath}
        onOpenFile={onOpenFile}
        emptyTitle={
          selectedPreview ? (
            <T>No changes in this comparison</T>
          ) : (
            <T>Select a file to inspect changes</T>
          )
        }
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
