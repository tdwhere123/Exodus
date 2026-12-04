import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { TaskFolder, VcsStatusResult } from "@exodus/contracts/workspace";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import {
  useAllEnvironmentProjectSnapshotsReady,
  useProjects,
  useQuietThreadShells,
} from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useExodusDomainProjection } from "~/state/exodus";
import { filesystemEnvironment } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import { reviewEnvironment } from "~/state/review";
import { vcsEnvironment } from "~/state/vcs";

import type {
  GitBranchScope,
  GitChangeFile,
  GitWorkbenchProps,
  GitWorkbenchTab,
} from "../workbench/gitWorkbenchTypes";
import { partitionWorkingTreeChanges } from "./gitDiffMapping";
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

/**
 * Fixed-slot query helper so up to 8 active Worker worktrees resolve their
 * TaskFolder metadata concurrently while preserving a static hook call order.
 */
function useWorkerTaskFolders(
  environmentId: EnvironmentId | null,
  worktreePaths: ReadonlyArray<string>,
  resolveMessages: ReturnType<typeof useMessages>,
): ReadonlyMap<string, TaskFolder | null> {
  const slot0 = worktreePaths[0] ?? null;
  const slot1 = worktreePaths[1] ?? null;
  const slot2 = worktreePaths[2] ?? null;
  const slot3 = worktreePaths[3] ?? null;
  const slot4 = worktreePaths[4] ?? null;
  const slot5 = worktreePaths[5] ?? null;
  const slot6 = worktreePaths[6] ?? null;
  const slot7 = worktreePaths[7] ?? null;

  const q0 = useEnvironmentQuery(
    environmentId !== null && slot0 !== null
      ? filesystemEnvironment.taskFolder({ environmentId, input: { worktreePath: slot0 } })
      : null,
    resolveMessages,
  );
  const q1 = useEnvironmentQuery(
    environmentId !== null && slot1 !== null
      ? filesystemEnvironment.taskFolder({ environmentId, input: { worktreePath: slot1 } })
      : null,
    resolveMessages,
  );
  const q2 = useEnvironmentQuery(
    environmentId !== null && slot2 !== null
      ? filesystemEnvironment.taskFolder({ environmentId, input: { worktreePath: slot2 } })
      : null,
    resolveMessages,
  );
  const q3 = useEnvironmentQuery(
    environmentId !== null && slot3 !== null
      ? filesystemEnvironment.taskFolder({ environmentId, input: { worktreePath: slot3 } })
      : null,
    resolveMessages,
  );
  const q4 = useEnvironmentQuery(
    environmentId !== null && slot4 !== null
      ? filesystemEnvironment.taskFolder({ environmentId, input: { worktreePath: slot4 } })
      : null,
    resolveMessages,
  );
  const q5 = useEnvironmentQuery(
    environmentId !== null && slot5 !== null
      ? filesystemEnvironment.taskFolder({ environmentId, input: { worktreePath: slot5 } })
      : null,
    resolveMessages,
  );
  const q6 = useEnvironmentQuery(
    environmentId !== null && slot6 !== null
      ? filesystemEnvironment.taskFolder({ environmentId, input: { worktreePath: slot6 } })
      : null,
    resolveMessages,
  );
  const q7 = useEnvironmentQuery(
    environmentId !== null && slot7 !== null
      ? filesystemEnvironment.taskFolder({ environmentId, input: { worktreePath: slot7 } })
      : null,
    resolveMessages,
  );

  const pairs = [
    [slot0, q0.data],
    [slot1, q1.data],
    [slot2, q2.data],
    [slot3, q3.data],
    [slot4, q4.data],
    [slot5, q5.data],
    [slot6, q6.data],
    [slot7, q7.data],
  ] as const;

  const map = new Map<string, TaskFolder | null>();
  for (const [path, data] of pairs) {
    if (path !== null && data !== null) {
      map.set(path, data.taskFolder);
      map.set(normalizeGitPath(path), data.taskFolder);
    }
  }
  return map;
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

  const taskFoldersByPath = useWorkerTaskFolders(readyEnvId, workerWorktrees, resolveMessages);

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

  const mainChangedFilesCount = mainStatusQuery.data?.workingTree.files.length ?? 0;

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
    workspaceCopies: copyEntries.map((entry) => entry.copy),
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
    selectedChangeFileId,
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
