import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { TaskFolder, VcsStatusResult } from "@exodus/contracts/workspace";
import { Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import {
  useAllEnvironmentProjectSnapshotsReady,
  useProjects,
  useQuietThreadShells,
} from "~/environments/entities";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { filesystemEnvironment } from "~/environments/workspace/filesystem";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { reviewEnvironment } from "~/environments/workspace/sourceControl";
import { vcsEnvironment } from "~/environments/workspace/sourceControl";

import type {
  GitBranchScope,
  GitChangeFile,
  GitWorkbenchProps,
  GitWorkbenchTab,
} from "../workbench/gitWorkbenchTypes";
import {
  partitionWorkingTreeChanges,
  resolveWorkingTreeFilePreview,
  workingTreeFilePreviewInput,
} from "./gitDiffMapping";
import {
  attachCommitReferenceToActiveTargetDraft,
  attachFileReferenceToActiveTargetDraft,
  buildGitCommitDetail,
  deriveGitWorkspaceCopies,
  mapBranchCommitsToSummaries,
  mapVcsRefsToBranches,
  normalizeGitPath,
  resolveGitProjectScope,
  type DraftReferenceStore,
} from "./gitProjection";
import { formatGitErrorDetail, useGitWorkbenchActions } from "./useGitWorkbenchActions";

export interface UseGitWorkbenchOptions extends ViewProps<"git"> {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly focusedWorktreePath?: string | null | undefined;
  readonly interactionStore?: DraftReferenceStore | undefined;
  readonly spaceStore?:
    | Pick<SpaceStore, "openResourceInTemporaryLayer" | "getSnapshot" | "commitResourcesWidth">
    | undefined;
  readonly onOpenCopyWorker?: ((copyId: string) => void) | undefined;
  readonly onOpenFile?: ((filePath: string) => void) | undefined;
  readonly onRequestWiden?: ((minWidthPx: number) => void) | undefined;
}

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

const workerTaskFoldersAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const folders = new Map<string, TaskFolder | null>();
    if (key.length === 0) return folders;
    const parsed = JSON.parse(key) as {
      readonly environmentId: EnvironmentId;
      readonly paths: readonly string[];
    };
    for (const path of parsed.paths) {
      const result = get(
        filesystemEnvironment.taskFolder({
          environmentId: parsed.environmentId,
          input: { worktreePath: path },
        }),
      );
      if (result._tag !== "Success") continue;
      folders.set(path, result.value.taskFolder);
      folders.set(normalizeGitPath(path), result.value.taskFolder);
    }
    return folders;
  }).pipe(Atom.withLabel(`git-workbench:task-folders:${key}`)),
);

function useWorkerTaskFolders(
  environmentId: EnvironmentId | null,
  worktreePaths: ReadonlyArray<string>,
): ReadonlyMap<string, TaskFolder | null> {
  const key =
    environmentId === null || worktreePaths.length === 0
      ? ""
      : JSON.stringify({ environmentId, paths: worktreePaths });
  return useAtomValue(workerTaskFoldersAtom(key));
}

/** Connects GitWorkbench state and side-effectful commands to real client-runtime atoms. */
export function useGitWorkbench(options: UseGitWorkbenchOptions) {
  const gt = useGT();
  const resolveMessages = useMessages();
  const projects = useProjects();
  const projectsReady = useAllEnvironmentProjectSnapshotsReady();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const allThreadShells = useQuietThreadShells();

  const interactionStore = options.interactionStore ?? defaultInteractionTargetStore;
  const spaceStore = options.spaceStore ?? defaultSpaceStore;

  const projectScope = resolveGitProjectScope({
    projectId: options.resource.projectId,
    projects,
    projectsReady,
    environmentId: options.environmentId ?? primaryEnvironmentId,
  });

  const readyEnvId = projectScope.status === "ready" ? projectScope.environmentId : null;
  const mainCwd = projectScope.status === "ready" ? projectScope.cwd : null;
  const projectId = projectScope.status === "ready" ? projectScope.project.id : null;

  const domainProjection = useExodusDomainProjection(readyEnvId);
  const projectThreads =
    projectId === null ? [] : allThreadShells.filter((shell) => shell.projectId === projectId);

  const [selectedCopyState, setSelectedCopyState] = useState<{
    readonly requestedWorktreePath: string | null;
    readonly copyId: string | null;
  }>({
    requestedWorktreePath: options.focusedWorktreePath ?? null,
    copyId: null,
  });
  const [activeTab, setActiveTab] = useState<GitWorkbenchTab>("changes");
  const [selectedChangeFileId, setSelectedChangeFileId] = useState<string | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [branchScope, setBranchScope] = useState<GitBranchScope>("local");
  const [selectedBranchFilter, setSelectedBranchFilter] = useState<string | null>(null);
  const [selectedCommitHash, setSelectedCommitHash] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const workerWorktrees: string[] = [];
  if (mainCwd !== null) {
    const normalizedMain = normalizeGitPath(mainCwd);
    const seen = new Set<string>([normalizedMain]);
    for (const shell of projectThreads) {
      if (shell.worktreePath === null) continue;
      const normalized = normalizeGitPath(shell.worktreePath);
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      workerWorktrees.push(shell.worktreePath);
    }
  }

  const taskFoldersByPath = useWorkerTaskFolders(readyEnvId, workerWorktrees);

  const mainStatusQuery = useEnvironmentQuery(
    readyEnvId !== null && mainCwd !== null
      ? vcsEnvironment.status({
          environmentId: readyEnvId,
          input: { cwd: mainCwd, includeRemote: true },
        })
      : null,
    resolveMessages,
  );

  const mainRefsQuery = useEnvironmentQuery(
    readyEnvId !== null && mainCwd !== null
      ? vcsEnvironment.listRefs({
          environmentId: readyEnvId,
          input: { cwd: mainCwd, refKind: "all", includeMatchingRemoteRefs: true },
        })
      : null,
    resolveMessages,
  );

  const mainStatus = mainStatusQuery.data;
  const mainChangedFilesCount =
    mainStatusQuery.isSuccess && mainStatus?.isRepo
      ? mainStatus.workingTree.files.length
      : undefined;

  const copyEntries =
    projectId !== null && mainCwd !== null
      ? deriveGitWorkspaceCopies({
          projectId,
          mainCwd,
          mainBranch: mainStatusQuery.data?.refName ?? null,
          mainChangedFilesCount,
          vcsRefs: mainRefsQuery.data?.refs ?? null,
          domainState: domainProjection.state,
          threadShells: projectThreads,
          taskFoldersByPath,
          resolve: resolveMessages,
        })
      : [];

  const requestedFocusPath = options.focusedWorktreePath ?? null;
  const userSelectedCopyId =
    selectedCopyState.requestedWorktreePath === requestedFocusPath
      ? selectedCopyState.copyId
      : null;

  const focusedCopyEntry =
    requestedFocusPath !== null
      ? (copyEntries.find(
          (entry) => normalizeGitPath(entry.worktreePath) === normalizeGitPath(requestedFocusPath),
        ) ?? null)
      : null;

  const activeCopyEntry =
    (userSelectedCopyId !== null
      ? copyEntries.find((entry) => entry.copy.id === userSelectedCopyId)
      : focusedCopyEntry) ??
    copyEntries[0] ??
    null;
  const activeCwd = activeCopyEntry?.worktreePath ?? mainCwd;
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
    readyEnvId !== null && activeCwd !== null && isGitRepo
      ? reviewEnvironment.diffPreview({
          environmentId: readyEnvId,
          input: { cwd: activeCwd, sourceKind: "working-tree" },
        })
      : null,
    resolveMessages,
  );

  const branchCommitsQuery = useEnvironmentQuery(
    readyEnvId !== null && activeCwd !== null && isGitRepo && (activeTab === "graph" || amend)
      ? reviewEnvironment.branchCommits({
          environmentId: readyEnvId,
          input: { cwd: activeCwd },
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
    commitDiffQuery.data?.sources.find((source) => source.kind === "commit") ??
    commitDiffQuery.data?.sources[0] ??
    null;
  const commitDetailError =
    commitDiffQuery.error !== null
      ? formatGitErrorDetail(commitDiffQuery.error, gt("Unable to load commit changes."))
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
    workingDiffQuery.refresh();
    if (activeTab === "graph" || amend) {
      branchCommitsQuery.refresh();
      if (effectiveSelectedCommit) {
        commitDiffQuery.refresh();
      }
    }
  };

  const handleAmendChange = (nextAmend: boolean) => {
    setAmend(nextAmend);
    if (nextAmend && commitMessage.trim().length === 0 && commits[0]?.subject) {
      setCommitMessage(commits[0].subject);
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
    onResetActiveCopy: () => {
      setSelectedCopyState({
        requestedWorktreePath: requestedFocusPath,
        copyId: copyEntries[0]?.copy.id ?? null,
      });
    },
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
        : branchCommitsQuery.error !== null && activeTab === "graph"
          ? formatGitErrorDetail(branchCommitsQuery.error, gt("Unable to load commit history."))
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
    onSelectWorkspaceCopy: (copyId) => {
      setSelectedCopyState({ requestedWorktreePath: requestedFocusPath, copyId });
      setSelectedChangeFileId(null);
      setSelectedCommitHash(null);
      setActionError(null);
    },
    onOpenCopyWorker: handleOpenCopyWorker,
    onMergeWorkspaceCopy: (copyId) => void gitActions.handleMergeWorkspaceCopy(copyId),
    ...(activeCopyEntry?.canCleanup
      ? { onCleanupWorkspaceCopy: (copyId: string) => void gitActions.handleCleanupCopy(copyId) }
      : {}),
    onBringToConversation: handleBringToConversation,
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
    onAmendChange: handleAmendChange,
    isCommitting: gitActions.isCommitting,
    onCommit: (payload) => void gitActions.handleCommit(payload),
    onStageFile: (file) => void gitActions.handleStageFile(file),
    onUnstageFile: (file) => void gitActions.handleUnstageFile(file),
    onDiscardFile: gitActions.handleRequestDiscardFile,
    onStageAll: () => void gitActions.handleStageAll(),
    onUnstageAll: () => void gitActions.handleUnstageAll(),
    onOpenFile: handleOpenFile,
    onCopyPath: (file) => copyTextToClipboard(file.path),
    onRequestWiden: handleRequestWiden,
    commits,
    branchScope,
    onBranchScopeChange: setBranchScope,
    selectedBranchFilter,
    onSelectBranchFilter: setSelectedBranchFilter,
    selectedCommitHash: effectiveSelectedCommit?.hash ?? null,
    onSelectCommit: (hash: string | null) => setSelectedCommitHash(hash),
    commitDetail,
    onCopySha: (commit) => copyTextToClipboard(commit.hash),
    onCreateBranch: gitActions.handleRequestCreateBranch,
    onCherryPick: (commit) => void gitActions.handleCherryPick(commit),
    onCheckoutCommit: (commit) => void gitActions.handleCheckoutCommit(commit),
    loading: isLoading,
    error: fatalError,
    actionError: inlineActionError,
    onDismissActionError: () => setActionError(null),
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
