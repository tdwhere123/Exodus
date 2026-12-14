import type { VcsStatusResult } from "@exodus/contracts/workspace";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { defaultSpaceStore } from "~/space/spaceStore";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { reviewEnvironment, vcsEnvironment } from "~/environments/workspace/sourceControl";
import type { useGitWorkspace, UseGitWorkbenchOptions } from "./useGitWorkspace";

import type {
  GitBranchScope,
  GitChangeFile,
  GitWorkbenchProps,
} from "../workbench/gitWorkbenchTypes";
import {
  partitionWorkingTreeChanges,
  resolveWorkingTreeFilePreview,
  workingTreeFilePreviewInput,
} from "./gitDiffMapping";
import {
  attachCommitReferenceToActiveTargetDraft,
  attachFileReferenceToActiveTargetDraft,
  attachHistoricalFileToActiveTargetDraft,
  buildGitCommitDetail,
  mapBranchCommitsToSummaries,
  mapVcsRefsToBranches,
  normalizeGitPath,
} from "./gitProjection";
import { formatGitErrorDetail, useGitWorkbenchActions } from "./useGitWorkbenchActions";

function copyTextToClipboard(text: string): void {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return;
  }
  void navigator.clipboard.writeText(text);
}

function resolveBranchAheadBehind(
  status: VcsStatusResult | null | undefined,
  currentBranch: string | null,
): { readonly aheadCount: number; readonly behindCount: number } {
  if (!status || !status.hasUpstream) {
    return { aheadCount: 0, behindCount: 0 };
  }
  if (currentBranch && status.refName && status.refName !== currentBranch) {
    return { aheadCount: 0, behindCount: 0 };
  }
  return {
    aheadCount: status.aheadCount,
    behindCount: status.behindCount,
  };
}

/** Mounted with copyKey so dialogs and in-flight actions never follow a different worktree. */
export function useGitWorkbench(
  options: UseGitWorkbenchOptions,
  workspace: ReturnType<typeof useGitWorkspace>,
) {
  const gt = useGT();
  const resolveMessages = useMessages();
  const interactionStore = options.interactionStore ?? defaultInteractionTargetStore;
  const spaceStore = options.spaceStore ?? defaultSpaceStore;
  const {
    projectScope,
    readyEnvId,
    projectId,
    mainCwd,
    activeCwd,
    copyEntries,
    activeCopyEntry,
    mainStatusQuery,
    mainRefsQuery,
    activeTab,
    setActiveTab,
    selectCopy,
    commitMessage,
    setCommitMessage,
  } = workspace;
  const [selectedChangeFileId, setSelectedChangeFileId] = useState<string | null>(null);
  const [amend, setAmend] = useState(false);
  const [branchScope, setBranchScope] = useState<GitBranchScope>("local");
  const [selectedBranchFilter, setSelectedBranchFilter] = useState<string | null>(null);
  const [selectedCommitHash, setSelectedCommitHash] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const isMainCopySelected =
    activeCwd !== null &&
    mainCwd !== null &&
    normalizeGitPath(activeCwd) === normalizeGitPath(mainCwd);

  const copyStatusQuery = useEnvironmentQuery(
    readyEnvId !== null && activeCwd !== null && !isMainCopySelected
      ? vcsEnvironment.status({
          environmentId: readyEnvId,
          input: { cwd: activeCwd, includeRemote: true },
        })
      : null,
    resolveMessages,
  );

  const copyStatus = copyStatusQuery.data;
  const copyRootPath = copyStatus?.workingTree.rootPath;
  // The status atom follows one selected path. Never attribute a neighboring repo's result to it.
  const activeCopyChangedFilesCount =
    copyStatusQuery.isSuccess &&
    copyStatus?.isRepo &&
    copyRootPath !== undefined &&
    activeCopyEntry?.copy.kind === "isolated" &&
    normalizeGitPath(copyRootPath) === normalizeGitPath(activeCopyEntry.worktreePath)
      ? copyStatus.workingTree.files.length
      : null;

  const activeStatusQuery = isMainCopySelected ? mainStatusQuery : copyStatusQuery;
  const activeStatus = activeStatusQuery.data;
  const isGitRepo = activeStatus?.isRepo ?? mainRefsQuery.data?.isRepo ?? true;

  const workingDiffQuery = useEnvironmentQuery(
    readyEnvId !== null && activeCwd !== null && isGitRepo && activeTab === "changes"
      ? reviewEnvironment.diffPreview({
          environmentId: readyEnvId,
          input: { cwd: activeCwd, sourceKind: "working-tree" },
        })
      : null,
    resolveMessages,
  );

  const branchCommitsQuery = useEnvironmentQuery(
    readyEnvId !== null && activeCwd !== null && isGitRepo && activeTab === "graph"
      ? reviewEnvironment.branchCommits({
          environmentId: readyEnvId,
          input: {
            cwd: activeCwd,
            history: {
              scope: branchScope,
              ...(selectedBranchFilter ? { branch: selectedBranchFilter } : {}),
            },
          },
        })
      : null,
    resolveMessages,
  );

  const commits = mapBranchCommitsToSummaries(
    branchCommitsQuery.data,
    activeStatus?.refName ?? activeCopyEntry?.copy.branch ?? null,
  );
  const effectiveSelectedCommit =
    commits.find((commit) => commit.hash === selectedCommitHash) ?? null;

  const commitDiffQuery = useEnvironmentQuery(
    readyEnvId !== null &&
      activeCwd !== null &&
      isGitRepo &&
      activeTab === "graph" &&
      effectiveSelectedCommit !== null
      ? reviewEnvironment.diffPreview({
          environmentId: readyEnvId,
          input: { cwd: activeCwd, commitSha: effectiveSelectedCommit.hash },
        })
      : null,
    resolveMessages,
  );

  const currentBranch = activeStatus?.refName ?? activeCopyEntry?.copy.branch ?? null;
  const { aheadCount, behindCount } = resolveBranchAheadBehind(activeStatus, currentBranch);
  const branches = mapVcsRefsToBranches(mainRefsQuery.data?.refs, activeStatus);

  const workingTreeSource =
    workingDiffQuery.data?.sources.find((source) => source.kind === "working-tree") ?? null;
  const partition = partitionWorkingTreeChanges({
    status: activeStatus,
    workingTreeSource,
    omittedPatchLabel: gt("Patch omitted for this file"),
  });

  const changeFiles = [...partition.conflicts, ...partition.staged, ...partition.unstaged];
  const selectedChange =
    changeFiles.find((file) => file.id === selectedChangeFileId) ?? changeFiles[0] ?? null;
  const selectedChangeRequest =
    activeCwd !== null && isGitRepo ? workingTreeFilePreviewInput(activeCwd, selectedChange) : null;
  const scopedChangeQuery = useEnvironmentQuery(
    options.visible && activeTab === "changes" && readyEnvId !== null && selectedChangeRequest
      ? reviewEnvironment.diffFilePatch({
          environmentId: readyEnvId,
          input: {
            request: selectedChangeRequest,
            cacheKey: JSON.stringify(selectedChangeRequest),
            preview: { cwd: selectedChangeRequest.cwd, sourceKind: "working-tree" },
          },
        })
      : null,
    resolveMessages,
  );
  const scopedChangeResult =
    selectedChangeRequest && scopedChangeQuery.isSuccess && !scopedChangeQuery.isPending
      ? resolveWorkingTreeFilePreview(
          selectedChangeRequest,
          scopedChangeQuery.data,
          gt("Patch omitted for this file"),
        )
      : null;
  const selectedChangePreview =
    selectedChangeRequest && selectedChange
      ? {
          fileId: selectedChange.id,
          file: typeof scopedChangeResult === "object" ? scopedChangeResult : null,
          loading:
            scopedChangeQuery.isPending ||
            (!scopedChangeQuery.isSuccess && scopedChangeQuery.error === null),
          error:
            scopedChangeQuery.error !== null
              ? formatGitErrorDetail(
                  scopedChangeQuery.error,
                  gt("Unable to load working tree diff."),
                )
              : scopedChangeResult === "unavailable"
                ? gt("This comparison is not available. Refresh or update the host.")
                : null,
          onRetry: scopedChangeQuery.refresh,
        }
      : undefined;

  const commitSource =
    commitDiffQuery.data?.sources.find(
      (source) => source.kind === "commit" && source.headRef === effectiveSelectedCommit?.hash,
    ) ?? null;
  const commitDetailError =
    commitDiffQuery.error !== null
      ? formatGitErrorDetail(commitDiffQuery.error, gt("Unable to load commit changes."))
      : commitDiffQuery.data && !commitSource
        ? gt("Unable to load commit changes.")
        : null;
  const commitDetail =
    effectiveSelectedCommit !== null
      ? buildGitCommitDetail({
          commit: effectiveSelectedCommit,
          source: commitSource,
          loading: commitDiffQuery.isPending && commitDiffQuery.data === null,
          error: commitDetailError,
          omittedPatchLabel: gt("Patch omitted for this file"),
        })
      : null;

  const refreshAllQueries = () => {
    activeStatusQuery.refresh();
    if (!isMainCopySelected) {
      mainStatusQuery.refresh();
    }
    mainRefsQuery.refresh();
    if (activeTab === "changes") {
      workingDiffQuery.refresh();
    }
    if (activeTab === "graph") {
      branchCommitsQuery.refresh();
      if (effectiveSelectedCommit) {
        commitDiffQuery.refresh();
      }
    }
  };

  const gitActions = useGitWorkbenchActions({
    readyEnvId,
    mainCwd,
    activeCwd,
    projectId,
    mainBranch: mainStatusQuery.data?.refName ?? null,
    copyEntries,
    activeCopyId: activeCopyEntry?.copy.id ?? null,
    stagedCount: partition.staged.length,
    setActionError,
    resetCommitDraft: () => {
      setCommitMessage("");
      setAmend(false);
    },
    onResetActiveCopy: () => selectCopy(copyEntries[0]?.copy.id ?? null),
    refreshAllQueries,
    refreshMainQueries: () => {
      mainRefsQuery.refresh();
      mainStatusQuery.refresh();
    },
  });

  const handleOpenCopyWorker = (copyId: string) => {
    if (options.onOpenCopyWorker) {
      options.onOpenCopyWorker(copyId);
      return;
    }
    const target = copyEntries.find((entry) => entry.copy.id === copyId);
    if (!target?.workItemId) return;
    spaceStore.openResourceInTemporaryLayer({
      kind: "background-work",
      filter: { workItemId: target.workItemId },
    });
  };

  const handleOpenFile = (file: { readonly path: string }) => {
    if (options.onOpenFile) {
      options.onOpenFile(file.path);
      return;
    }
    if (projectId === null) return;
    spaceStore.openResourceInTemporaryLayer({
      kind: "file",
      projectId,
      path: file.path,
    });
  };

  const handleBringToConversation = (filePath: string) => {
    if (activeTab === "graph") {
      if (projectId && effectiveSelectedCommit) {
        attachHistoricalFileToActiveTargetDraft(
          interactionStore,
          projectId,
          { kind: "commit", commitSha: effectiveSelectedCommit.hash },
          filePath,
        );
      }
      return;
    }
    attachFileReferenceToActiveTargetDraft(interactionStore, projectId, filePath);
  };

  const handleBringCommitToConversation = (commitSha: string) => {
    const matched = commits.find((commit) => commit.hash === commitSha);
    attachCommitReferenceToActiveTargetDraft(
      interactionStore,
      projectId,
      commitSha,
      matched?.subject,
    );
  };

  const handleRequestWiden = (minWidthPx: number) => {
    if (options.onRequestWiden) {
      options.onRequestWiden(minWidthPx);
      return;
    }
    const snapshot = spaceStore.getSnapshot();
    if (snapshot.activeSpace.saved.resources.preferredWidthPx < minWidthPx) {
      spaceStore.commitResourcesWidth(snapshot.revision, minWidthPx);
    }
  };

  // Fatal repository load errors replace the panel; transient action errors stay non-destructive.
  const fatalError =
    activeStatusQuery.error !== null && activeStatusQuery.data === null
      ? formatGitErrorDetail(activeStatusQuery.error, gt("Unable to read Git repository status."))
      : null;

  const secondaryQueryError =
    activeStatusQuery.error !== null && activeStatusQuery.data !== null
      ? formatGitErrorDetail(
          activeStatusQuery.error,
          gt("Unable to refresh Git repository status."),
        )
      : workingDiffQuery.error !== null && activeTab === "changes"
        ? formatGitErrorDetail(workingDiffQuery.error, gt("Unable to load working tree diff."))
        : mainRefsQuery.error !== null && isGitRepo
          ? formatGitErrorDetail(
              mainRefsQuery.error,
              gt("Unable to refresh Git repository status."),
            )
          : null;

  const inlineActionError = actionError ?? secondaryQueryError;

  const isLoading =
    projectScope.status === "loading" ||
    (projectScope.status === "ready" &&
      activeStatusQuery.isPending &&
      activeStatusQuery.data === null);

  const workbenchProps: Omit<GitWorkbenchProps, "emptyState" | "appearance"> = {
    workspaceCopies: copyEntries.map((entry) =>
      entry === activeCopyEntry && entry.copy.kind === "isolated"
        ? { ...entry.copy, changedFilesCount: activeCopyChangedFilesCount }
        : entry.copy,
    ),
    ...(activeCopyEntry ? { activeWorkspaceCopyId: activeCopyEntry.copy.id } : {}),
    onSelectWorkspaceCopy: selectCopy,
    onOpenCopyWorker: handleOpenCopyWorker,
    onMergeWorkspaceCopy: (copyId) => void gitActions.handleMergeWorkspaceCopy(copyId),
    ...(activeCopyEntry?.canCleanup
      ? { onCleanupWorkspaceCopy: (copyId: string) => void gitActions.handleCleanupCopy(copyId) }
      : {}),
    // File resource references resolve relative to the registered project root only.
    onBringToConversation: isMainCopySelected ? handleBringToConversation : undefined,
    onBringCommitToConversation: handleBringCommitToConversation,
    activeTab,
    onTabChange: setActiveTab,
    currentBranch,
    aheadCount,
    behindCount,
    hasPrimaryRemote: activeStatus?.hasPrimaryRemote ?? false,
    hasUpstream: activeStatus?.hasUpstream ?? false,
    isSyncing: gitActions.isSyncing,
    onPull: () => void gitActions.handlePull(),
    onPush: () => void gitActions.handlePush(),
    onSwitchBranch: (branchName) => void gitActions.handleSwitchBranch(branchName),
    branches,
    isRefreshing: activeStatusQuery.isPending || mainRefsQuery.isPending,
    onRefresh: () => void gitActions.handleRefresh(),
    conflicts: partition.conflicts,
    staged: partition.staged,
    unstaged: partition.unstaged,
    selectedChangeFileId: selectedChange?.id ?? null,
    selectedChangePreview,
    onSelectChangeFile: (file: GitChangeFile) => setSelectedChangeFileId(file.id),
    commitMessage,
    onCommitMessageChange: setCommitMessage,
    amend,
    onAmendChange: setAmend,
    isCommitting: gitActions.isCommitting,
    onCommit: (payload) => void gitActions.handleCommit(payload),
    onStageFile: (file) => void gitActions.handleStageFile(file),
    onUnstageFile: (file) => void gitActions.handleUnstageFile(file),
    onDiscardFile: gitActions.handleRequestDiscardFile,
    onStageAll: () => void gitActions.handleStageAll(),
    onUnstageAll: () => void gitActions.handleUnstageAll(),
    onOpenFile: isMainCopySelected || options.onOpenFile ? handleOpenFile : undefined,
    onCopyPath: (file) => copyTextToClipboard(file.path),
    onRequestWiden: handleRequestWiden,
    commits,
    historyLoading: branchCommitsQuery.isPending && branchCommitsQuery.data === null,
    historyError:
      branchCommitsQuery.error !== null
        ? formatGitErrorDetail(branchCommitsQuery.error, gt("Unable to load commit history."))
        : null,
    historyTruncated: branchCommitsQuery.data?.truncated ?? false,
    branchScope,
    onBranchScopeChange: (scope) => {
      setBranchScope(scope);
      setSelectedBranchFilter(null);
      setSelectedCommitHash(null);
    },
    selectedBranchFilter,
    onSelectBranchFilter: (branch) => {
      setSelectedBranchFilter(branch);
      setSelectedCommitHash(null);
    },
    selectedCommitHash: effectiveSelectedCommit?.hash ?? null,
    onSelectCommit: (hash: string | null) => setSelectedCommitHash(hash),
    commitDetail,
    onCreateBranch: gitActions.handleRequestCreateBranch,
    onCherryPick: (commit) => void gitActions.handleCherryPick(commit),
    onCheckoutCommit: (commit) => void gitActions.handleCheckoutCommit(commit),
    loading: isLoading,
    error: fatalError,
    actionError: inlineActionError,
    ...(actionError ? { onDismissActionError: () => setActionError(null) } : {}),
    onRetry: () => {
      setActionError(null);
      refreshAllQueries();
    },
  };

  return {
    projectScope,
    isRepo: activeStatus?.isRepo,
    workbenchProps,
    branchDialog: gitActions.branchDialog,
    discardDialog: gitActions.discardDialog,
  };
}
