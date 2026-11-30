import { useGT, useMessages } from "gt-react";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { TaskFolder, VcsStatusResult } from "@exodus/contracts/workspace";

import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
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
import { useGitStackedAction } from "~/state/sourceControlActions";
import { useAtomCommand } from "~/state/use-atom-command";
import { vcsEnvironment } from "~/state/vcs";

import type {
  GitBranchScope,
  GitChangeFile,
  GitCommitSubmitPayload,
  GitCommitSummary,
  GitWorkbenchProps,
  GitWorkbenchTab,
} from "../workbench/gitWorkbenchTypes";
import { partitionWorkingTreeChanges } from "./gitDiffMapping";
import {
  appendReferenceToActiveTargetDraft,
  buildGitCommitDetail,
  deriveGitWorkspaceCopies,
  formatChatCommitReference,
  formatChatFileReference,
  mapBranchCommitsToSummaries,
  mapVcsRefsToBranches,
  normalizeGitPath,
  resolveGitProjectScope,
} from "./gitProjection";

export interface UseGitWorkbenchOptions extends ViewProps<"git"> {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly interactionStore?:
    | Pick<InteractionTargetStore, "getActiveTarget" | "getDraft" | "setDraftText">
    | undefined;
  readonly spaceStore?:
    | Pick<SpaceStore, "openResourceInTemporaryLayer" | "getSnapshot" | "commitResourcesWidth">
    | undefined;
  readonly onOpenCopyWorker?: ((copyId: string) => void) | undefined;
  readonly onOpenFile?: ((filePath: string) => void) | undefined;
  readonly onRequestWiden?: ((minWidthPx: number) => void) | undefined;
}

let commitSequence = 0;

function createCommitActionId(): string {
  commitSequence += 1;
  return `git-commit-${Date.now().toString(36)}-${commitSequence}`;
}

function formatErrorDetail(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }
  return fallback;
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

  const [selectedCopyId, setSelectedCopyId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<GitWorkbenchTab>("changes");
  const [selectedChangeFileId, setSelectedChangeFileId] = useState<string | null>(null);
  const [stagedPathsByCwd, setStagedPathsByCwd] = useState<
    ReadonlyMap<string, ReadonlySet<string>>
  >(() => new Map());
  const [commitMessage, setCommitMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [branchScope, setBranchScope] = useState<GitBranchScope>("local");
  const [selectedBranchFilter, setSelectedBranchFilter] = useState<string | null>(null);
  const [selectedCommitHash, setSelectedCommitHash] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [branchPromptCommit, setBranchPromptCommit] = useState<GitCommitSummary | null>(null);
  const [branchCreating, setBranchCreating] = useState(false);
  const [branchDialogError, setBranchDialogError] = useState<string | null>(null);

  const primaryThreadWorktree =
    mainCwd === null
      ? null
      : (projectThreads.find(
          (shell) =>
            shell.worktreePath !== null &&
            normalizeGitPath(shell.worktreePath) !== normalizeGitPath(mainCwd),
        )?.worktreePath ?? null);

  const taskFolderQuery = useEnvironmentQuery(
    readyEnvId !== null && primaryThreadWorktree !== null
      ? filesystemEnvironment.taskFolder({
          environmentId: readyEnvId,
          input: { worktreePath: primaryThreadWorktree },
        })
      : null,
    resolveMessages,
  );

  const taskFoldersByPath = new Map<string, TaskFolder | null>();
  if (primaryThreadWorktree !== null && taskFolderQuery.data !== null) {
    taskFoldersByPath.set(primaryThreadWorktree, taskFolderQuery.data.taskFolder);
    taskFoldersByPath.set(normalizeGitPath(primaryThreadWorktree), taskFolderQuery.data.taskFolder);
  }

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

  const activeCopyEntry =
    copyEntries.find((entry) => entry.copy.id === selectedCopyId) ?? copyEntries[0] ?? null;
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
    readyEnvId !== null && activeCwd !== null && isGitRepo && activeTab === "graph"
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

  const refreshStatusCmd = useAtomCommand(vcsEnvironment.refreshStatus, {
    label: gt("Refresh Git status"),
    reportFailure: false,
  });
  const removeWorktreeCmd = useAtomCommand(vcsEnvironment.removeWorktree, {
    label: gt("Clean up isolated copy"),
    reportFailure: false,
  });
  const createRefCmd = useAtomCommand(vcsEnvironment.createRef, {
    label: gt("Create branch"),
    reportFailure: false,
  });
  const switchRefCmd = useAtomCommand(vcsEnvironment.switchRef, {
    label: gt("Switch branch or commit"),
    reportFailure: false,
  });
  const commitAction = useGitStackedAction({
    environmentId: readyEnvId,
    cwd: activeCwd,
  });

  const currentBranch = activeStatus?.refName ?? activeCopyEntry?.copy.branch ?? null;
  const { aheadCount, behindCount } = resolveBranchAheadBehind(activeStatus, currentBranch);
  const branches = mapVcsRefsToBranches(mainRefsQuery.data?.refs, activeStatus);

  const workingTreeSource =
    workingDiffQuery.data?.sources.find((source) => source.kind === "working-tree") ?? null;
  const activeStagedSet = activeCwd ? stagedPathsByCwd.get(activeCwd) : undefined;
  const partition = partitionWorkingTreeChanges({
    status: activeStatus,
    workingTreeSource,
    stagedPaths: activeStagedSet,
    omittedPatchLabel: gt("Patch omitted for this file"),
  });

  const commitSource =
    commitDiffQuery.data?.sources.find((source) => source.kind === "commit") ??
    commitDiffQuery.data?.sources[0] ??
    null;
  const commitDetailError =
    commitDiffQuery.error !== null
      ? formatErrorDetail(commitDiffQuery.error, gt("Unable to load commit changes."))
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
    mainRefsQuery.refresh();
    workingDiffQuery.refresh();
    if (activeTab === "graph") {
      branchCommitsQuery.refresh();
      if (effectiveSelectedCommit) {
        commitDiffQuery.refresh();
      }
    }
  };

  const handleRefresh = async () => {
    setActionError(null);
    if (readyEnvId !== null && activeCwd !== null) {
      await refreshStatusCmd({ environmentId: readyEnvId, input: { cwd: activeCwd } });
    }
    refreshAllQueries();
  };

  const updateStagedForCwd = (updater: (next: Set<string>) => void) => {
    if (!activeCwd) return;
    setStagedPathsByCwd((prev) => {
      const nextMap = new Map(prev);
      const current = new Set(prev.get(activeCwd) ?? []);
      const validPaths = new Set(partition.allPaths);
      for (const existing of current) {
        if (!validPaths.has(existing)) current.delete(existing);
      }
      updater(current);
      nextMap.set(activeCwd, current);
      return nextMap;
    });
  };

  const handleAmendChange = (nextAmend: boolean) => {
    setAmend(nextAmend);
    if (nextAmend && commitMessage.trim().length === 0 && commits[0]?.subject) {
      setCommitMessage(commits[0].subject);
    }
  };

  const handleCommit = async (payload: GitCommitSubmitPayload) => {
    const trimmed = payload.message.trim();
    if (!trimmed || readyEnvId === null || activeCwd === null || projectId === null) {
      return;
    }
    if (payload.amend) {
      setActionError(gt("Amending the previous commit is not supported by this host yet."));
      return;
    }
    setActionError(null);
    const stagedFiles = partition.staged.map((file) => file.path);
    const result = await commitAction.run({
      actionId: createCommitActionId(),
      action: "commit",
      commitMessage: trimmed,
      projectId,
      ...(stagedFiles.length > 0 ? { filePaths: stagedFiles } : {}),
    });

    if (AsyncResult.isSuccess(result)) {
      setCommitMessage("");
      setAmend(false);
      updateStagedForCwd((set) => set.clear());
      refreshAllQueries();
      return;
    }

    setActionError(
      formatErrorDetail(commitAction.error, gt("Failed to commit working tree changes.")),
    );
  };

  const handleDiscardFile = (file: GitChangeFile) => {
    setActionError(
      gt("Discarding unstaged changes for {path} is not supported by this host yet.", {
        path: file.path,
      }),
    );
  };

  const handleMergeWorkspaceCopy = (copyId: string) => {
    const target = copyEntries.find((entry) => entry.copy.id === copyId);
    setActionError(
      target
        ? gt("Merging isolated branch {branch} into main is not supported by this host yet.", {
            branch: target.copy.branch,
          })
        : gt("Merging isolated workspace copies is not supported by this host yet."),
    );
  };

  const handleCheckoutCommit = async (commit: GitCommitSummary) => {
    if (readyEnvId === null || activeCwd === null) return;
    setActionError(null);
    const result = await switchRefCmd({
      environmentId: readyEnvId,
      input: { cwd: activeCwd, refName: commit.hash },
    });
    if (AsyncResult.isSuccess(result)) {
      refreshAllQueries();
      return;
    }
    const detail =
      result._tag === "Failure"
        ? formatErrorDetail(Cause.squash(result.cause), gt("Could not check out commit."))
        : gt("Could not check out commit.");
    setActionError(detail);
  };

  const handleRequestCreateBranch = (commit: GitCommitSummary) => {
    setBranchDialogError(null);
    setBranchPromptCommit(commit);
  };

  const submitCreateBranch = async (rawBranchName: string) => {
    const branchName = rawBranchName.trim();
    if (!branchName) {
      setBranchDialogError(gt("Enter a branch name."));
      return;
    }
    if (readyEnvId === null || activeCwd === null || branchPromptCommit === null) return;
    setBranchCreating(true);
    setBranchDialogError(null);
    setActionError(null);
    const createBranch = async () => {
      if (!branchPromptCommit.isHead) {
        const checkoutResult = await switchRefCmd({
          environmentId: readyEnvId,
          input: { cwd: activeCwd, refName: branchPromptCommit.hash },
        });
        if (!AsyncResult.isSuccess(checkoutResult)) {
          const err =
            checkoutResult._tag === "Failure"
              ? formatErrorDetail(
                  Cause.squash(checkoutResult.cause),
                  gt("Could not switch to base commit before creating branch."),
                )
              : gt("Could not switch to base commit before creating branch.");
          setBranchDialogError(err);
          setActionError(err);
          return;
        }
      }
      const createResult = await createRefCmd({
        environmentId: readyEnvId,
        input: { cwd: activeCwd, refName: branchName, switchRef: true },
      });
      if (AsyncResult.isSuccess(createResult)) {
        setBranchPromptCommit(null);
        refreshAllQueries();
        return;
      }
      const err =
        createResult._tag === "Failure"
          ? formatErrorDetail(Cause.squash(createResult.cause), gt("Could not create branch."))
          : gt("Could not create branch.");
      setBranchDialogError(err);
      setActionError(err);
    };
    await createBranch().finally(() => setBranchCreating(false));
  };

  const handleCherryPick = (commit: GitCommitSummary) => {
    setActionError(
      gt("Cherry-picking commit {hash} is not supported by this host yet.", {
        hash: commit.shortHash,
      }),
    );
  };

  const handleCleanupCopy = async (copyId: string) => {
    const target = copyEntries.find((entry) => entry.copy.id === copyId);
    if (!target || !target.canCleanup || readyEnvId === null || mainCwd === null) {
      return;
    }
    setActionError(null);
    const result = await removeWorktreeCmd({
      environmentId: readyEnvId,
      input: { cwd: mainCwd, path: target.worktreePath },
    });
    if (AsyncResult.isSuccess(result)) {
      if (selectedCopyId === copyId) {
        setSelectedCopyId(copyEntries[0]?.copy.id ?? null);
      }
      mainRefsQuery.refresh();
      mainStatusQuery.refresh();
      return;
    }
    setActionError(gt("Could not remove the isolated workspace copy."));
  };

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
    const reference = formatChatFileReference(filePath);
    if (reference) appendReferenceToActiveTargetDraft(interactionStore, reference);
  };

  const handleBringCommitToConversation = (commitSha: string) => {
    const matched = commits.find((commit) => commit.hash === commitSha);
    const reference = formatChatCommitReference(commitSha, matched?.subject);
    if (reference) appendReferenceToActiveTargetDraft(interactionStore, reference);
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

  const primaryError =
    actionError ??
    (activeStatusQuery.error !== null
      ? formatErrorDetail(activeStatusQuery.error, gt("Unable to read Git repository status."))
      : workingDiffQuery.error !== null && activeTab === "changes"
        ? formatErrorDetail(workingDiffQuery.error, gt("Unable to load working tree diff."))
        : branchCommitsQuery.error !== null && activeTab === "graph"
          ? formatErrorDetail(branchCommitsQuery.error, gt("Unable to load commit history."))
          : null);

  const isLoading =
    projectScope.status === "loading" ||
    (projectScope.status === "ready" &&
      activeStatusQuery.isPending &&
      activeStatusQuery.data === null);

  const workbenchProps: Omit<GitWorkbenchProps, "emptyState" | "appearance"> = {
    workspaceCopies: copyEntries.map((entry) => entry.copy),
    ...(activeCopyEntry ? { activeWorkspaceCopyId: activeCopyEntry.copy.id } : {}),
    onSelectWorkspaceCopy: (copyId) => {
      setSelectedCopyId(copyId);
      setSelectedChangeFileId(null);
      setSelectedCommitHash(null);
    },
    onOpenCopyWorker: handleOpenCopyWorker,
    onMergeWorkspaceCopy: handleMergeWorkspaceCopy,
    ...(activeCopyEntry?.canCleanup
      ? { onCleanupWorkspaceCopy: (copyId: string) => void handleCleanupCopy(copyId) }
      : {}),
    onBringToConversation: handleBringToConversation,
    onBringCommitToConversation: handleBringCommitToConversation,
    activeTab,
    onTabChange: setActiveTab,
    currentBranch,
    aheadCount,
    behindCount,
    branches,
    isRefreshing: activeStatusQuery.isPending || mainRefsQuery.isPending,
    onRefresh: () => void handleRefresh(),
    conflicts: partition.conflicts,
    staged: partition.staged,
    unstaged: partition.unstaged,
    selectedChangeFileId,
    onSelectChangeFile: (file: GitChangeFile) => setSelectedChangeFileId(file.id),
    commitMessage,
    onCommitMessageChange: setCommitMessage,
    amend,
    onAmendChange: handleAmendChange,
    isCommitting: commitAction.isPending,
    onCommit: (payload) => void handleCommit(payload),
    onStageFile: (file) => updateStagedForCwd((set) => set.add(file.path)),
    onUnstageFile: (file) => updateStagedForCwd((set) => set.delete(file.path)),
    onDiscardFile: handleDiscardFile,
    onStageAll: () =>
      updateStagedForCwd((set) => {
        for (const path of partition.allPaths) set.add(path);
      }),
    onUnstageAll: () => updateStagedForCwd((set) => set.clear()),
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
    onCreateBranch: handleRequestCreateBranch,
    onCherryPick: handleCherryPick,
    onCheckoutCommit: (commit) => void handleCheckoutCommit(commit),
    loading: isLoading,
    error: primaryError,
    onRetry: () => {
      setActionError(null);
      refreshAllQueries();
    },
  };

  return {
    projectScope,
    isRepo: activeStatus?.isRepo,
    workbenchProps,
    branchDialog: {
      commit: branchPromptCommit,
      creating: branchCreating,
      error: branchDialogError,
      close: () => {
        setBranchDialogError(null);
        setBranchPromptCommit(null);
      },
      submit: (branchName: string) => void submitCreateBranch(branchName),
    },
  };
}
