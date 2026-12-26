import type { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { useState } from "react";

import { withUiCleanup } from "~/ui/withUiCleanup";
import { useGitStackedAction } from "~/environments/workspace/sourceControl";
import { useAtomCommand } from "~/rpc/atomHooks";
import { vcsEnvironment } from "~/environments/workspace/sourceControl";
import { toastManager } from "~/ui/layout/toast";

import type {
  GitChangeFile,
  GitCommitSubmitPayload,
  GitCommitSummary,
  GitDiscardScope,
} from "../workbench/gitWorkbenchTypes";

export interface GitWorkspaceCopyTarget {
  readonly copy: { readonly id: string; readonly branch: string };
  readonly worktreePath: string;
  readonly canCleanup: boolean;
}

let commitSequence = 0;

function createGitActionId(prefix = "git-commit"): string {
  commitSequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${commitSequence}`;
}

export function formatGitErrorDetail(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }
  if (
    error !== null &&
    typeof error === "object" &&
    "detail" in error &&
    typeof error.detail === "string" &&
    error.detail.trim().length > 0
  ) {
    return error.detail;
  }
  if (
    error !== null &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.trim().length > 0
  ) {
    return error.message;
  }
  return fallback;
}

function extractCommandFailure(
  result: { readonly _tag: string; readonly cause?: Cause.Cause<unknown> },
  fallback: string,
): string {
  if (result._tag === "Failure" && result.cause !== undefined) {
    return formatGitErrorDetail(Cause.squash(result.cause), fallback);
  }
  return fallback;
}

export interface UseGitWorkbenchActionsOptions {
  readonly readyEnvId: EnvironmentId | null;
  readonly mainCwd: string | null;
  readonly activeCwd: string | null;
  readonly projectId: ProjectId | null;
  readonly mainBranch: string | null;
  readonly copyEntries: ReadonlyArray<GitWorkspaceCopyTarget>;
  readonly activeCopyId: string | null;
  readonly stagedCount: number;
  readonly setActionError: (error: string | null) => void;
  readonly resetCommitDraft: () => void;
  readonly onResetActiveCopy: () => void;
  readonly refreshAllQueries: () => void;
  readonly refreshMainQueries: () => void;
}

export function useGitWorkbenchActions(options: UseGitWorkbenchActionsOptions) {
  const gt = useGT();
  const {
    readyEnvId,
    mainCwd,
    activeCwd,
    projectId,
    mainBranch,
    copyEntries,
    activeCopyId,
    stagedCount,
    setActionError,
    resetCommitDraft,
    onResetActiveCopy,
    refreshAllQueries,
    refreshMainQueries,
  } = options;

  const [isSyncing, setIsSyncing] = useState(false);
  const [branchPromptCommit, setBranchPromptCommit] = useState<GitCommitSummary | null>(null);
  const [branchCreating, setBranchCreating] = useState(false);
  const [branchDialogError, setBranchDialogError] = useState<string | null>(null);
  const [discardTargetFile, setDiscardTargetFile] = useState<GitChangeFile | null>(null);
  const [discarding, setDiscarding] = useState(false);

  const refreshStatusCmd = useAtomCommand(vcsEnvironment.refreshStatus, {
    label: gt("Refresh Git status"),
    reportFailure: false,
  });
  const stageFilesCmd = useAtomCommand(vcsEnvironment.stageFiles, {
    label: gt("Stage changes"),
    reportFailure: false,
  });
  const unstageFilesCmd = useAtomCommand(vcsEnvironment.unstageFiles, {
    label: gt("Unstage changes"),
    reportFailure: false,
  });
  const discardFilesCmd = useAtomCommand(vcsEnvironment.discardFiles, {
    label: gt("Discard changes"),
    reportFailure: false,
  });
  const cherryPickCmd = useAtomCommand(vcsEnvironment.cherryPick, {
    label: gt("Cherry-pick commit"),
    reportFailure: false,
  });
  const mergeBranchCmd = useAtomCommand(vcsEnvironment.mergeBranch, {
    label: gt("Merge branch"),
    reportFailure: false,
  });
  const pullCmd = useAtomCommand(vcsEnvironment.pull, {
    label: gt("Pull changes"),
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

  const handleRefresh = async () => {
    setActionError(null);
    if (readyEnvId !== null && activeCwd !== null) {
      await refreshStatusCmd({ environmentId: readyEnvId, input: { cwd: activeCwd } });
    }
    refreshAllQueries();
  };

  const handleStageFile = async (file: GitChangeFile) => {
    if (readyEnvId === null || activeCwd === null) return;
    setActionError(null);
    const result = await stageFilesCmd({
      environmentId: readyEnvId,
      input: { cwd: activeCwd, filePaths: [file.path] },
    });
    if (AsyncResult.isSuccess(result)) {
      refreshAllQueries();
      return;
    }
    setActionError(
      extractCommandFailure(result, gt("Could not stage {path}.", { path: file.path })),
    );
  };

  const handleUnstageFile = async (file: GitChangeFile) => {
    if (readyEnvId === null || activeCwd === null) return;
    setActionError(null);
    const result = await unstageFilesCmd({
      environmentId: readyEnvId,
      input: { cwd: activeCwd, filePaths: [file.path] },
    });
    if (AsyncResult.isSuccess(result)) {
      refreshAllQueries();
      return;
    }
    setActionError(
      extractCommandFailure(result, gt("Could not unstage {path}.", { path: file.path })),
    );
  };

  const handleStageAll = async () => {
    if (readyEnvId === null || activeCwd === null) return;
    setActionError(null);
    const result = await stageFilesCmd({
      environmentId: readyEnvId,
      input: { cwd: activeCwd },
    });
    if (AsyncResult.isSuccess(result)) {
      refreshAllQueries();
      return;
    }
    setActionError(extractCommandFailure(result, gt("Could not stage all changes.")));
  };

  const handleUnstageAll = async () => {
    if (readyEnvId === null || activeCwd === null) return;
    setActionError(null);
    const result = await unstageFilesCmd({
      environmentId: readyEnvId,
      input: { cwd: activeCwd },
    });
    if (AsyncResult.isSuccess(result)) {
      refreshAllQueries();
      return;
    }
    setActionError(extractCommandFailure(result, gt("Could not unstage all changes.")));
  };

  const handleCommit = async (payload: GitCommitSubmitPayload) => {
    const trimmed = payload.message.trim();
    if (readyEnvId === null || activeCwd === null || projectId === null) {
      return;
    }
    if (!trimmed && !payload.amend) {
      return;
    }
    setActionError(null);
    const useStagedOnly = stagedCount > 0;
    const result = await commitAction.run({
      actionId: createGitActionId("git-commit"),
      action: "commit",
      ...(trimmed ? { commitMessage: trimmed } : {}),
      projectId,
      ...(payload.amend ? { amend: true } : {}),
      ...(useStagedOnly ? { useStagedOnly: true } : {}),
    });

    if (AsyncResult.isSuccess(result)) {
      resetCommitDraft();
      refreshAllQueries();
      return;
    }

    setActionError(
      extractCommandFailure(
        result,
        formatGitErrorDetail(commitAction.error, gt("Failed to commit working tree changes.")),
      ),
    );
  };

  const handlePull = async () => {
    if (readyEnvId === null || activeCwd === null || isSyncing) return;
    setActionError(null);
    setIsSyncing(true);
    return withUiCleanup(
      async () => {
        const result = await pullCmd({
          environmentId: readyEnvId,
          input: { cwd: activeCwd },
        });
        if (AsyncResult.isSuccess(result)) {
          const pullResult = result.value;
          toastManager.add({
            type: "success",
            title:
              pullResult.status === "skipped_up_to_date"
                ? gt("Branch is already up to date.")
                : gt("Pulled latest changes for {branch}.", { branch: pullResult.refName }),
          });
          refreshAllQueries();
          return;
        }
        setActionError(extractCommandFailure(result, gt("Could not pull remote changes.")));
      },
      () => {
        setIsSyncing(false);
      },
    );
  };

  const handlePush = async () => {
    if (readyEnvId === null || activeCwd === null || projectId === null || isSyncing) return;
    setActionError(null);
    setIsSyncing(true);
    return withUiCleanup(
      async () => {
        const result = await commitAction.run({
          actionId: createGitActionId("git-push"),
          action: "push",
          projectId,
        });
        if (AsyncResult.isSuccess(result)) {
          toastManager.add({
            type: "success",
            title: result.value.toast.title,
          });
          refreshAllQueries();
          return;
        }
        setActionError(
          extractCommandFailure(
            result,
            formatGitErrorDetail(commitAction.error, gt("Could not push branch to remote.")),
          ),
        );
      },
      () => {
        setIsSyncing(false);
      },
    );
  };

  const handleSwitchBranch = async (branchName: string) => {
    if (readyEnvId === null || activeCwd === null) return;
    setActionError(null);
    const result = await switchRefCmd({
      environmentId: readyEnvId,
      input: { cwd: activeCwd, refName: branchName },
    });
    if (AsyncResult.isSuccess(result)) {
      toastManager.add({
        type: "success",
        title: gt("Switched to branch {branch}.", { branch: branchName }),
      });
      refreshAllQueries();
      return;
    }
    setActionError(
      extractCommandFailure(
        result,
        gt("Could not switch to branch {branch}.", { branch: branchName }),
      ),
    );
  };

  const handleRequestDiscardFile = (file: GitChangeFile) => {
    setActionError(null);
    setDiscardTargetFile(file);
  };

  const confirmDiscardFile = async (scope: GitDiscardScope) => {
    const target = discardTargetFile;
    if (!target || readyEnvId === null || activeCwd === null || discarding) return;
    if (!target.stateDigest) {
      setDiscardTargetFile(null);
      refreshAllQueries();
      setActionError(
        gt(
          "Could not verify the current state of {path}. Status was refreshed; review the changes and try again.",
          { path: target.path },
        ),
      );
      return;
    }
    setDiscarding(true);
    setActionError(null);
    return withUiCleanup(
      async () => {
        const result = await discardFilesCmd({
          environmentId: readyEnvId,
          input: {
            cwd: activeCwd,
            filePaths: [target.path],
            scope,
            expectedStates: [{ path: target.path, stateDigest: target.stateDigest! }],
          },
        });
        if (AsyncResult.isSuccess(result)) {
          setDiscardTargetFile(null);
          refreshAllQueries();
          return;
        }
        setDiscardTargetFile(null);
        refreshAllQueries();
        setActionError(
          extractCommandFailure(
            result,
            scope === "all"
              ? gt("Could not discard all changes for {path}.", { path: target.path })
              : gt("Could not discard unstaged changes for {path}.", { path: target.path }),
          ),
        );
      },
      () => {
        setDiscarding(false);
      },
    );
  };

  const handleMergeWorkspaceCopy = async (copyId: string) => {
    const target = copyEntries.find((entry) => entry.copy.id === copyId);
    if (!target || readyEnvId === null || mainCwd === null) {
      return;
    }
    setActionError(null);
    const result = await mergeBranchCmd({
      environmentId: readyEnvId,
      input: {
        cwd: mainCwd,
        sourceBranch: target.copy.branch,
        ...(mainBranch ? { targetBranch: mainBranch } : {}),
      },
    });
    if (AsyncResult.isSuccess(result)) {
      const merged = result.value;
      toastManager.add({
        type: "success",
        title: merged.alreadyUpToDate
          ? gt("{target} is already up to date with {source}.", {
              target: merged.targetBranch,
              source: merged.mergedBranch,
            })
          : gt("Merged {source} into {target}.", {
              source: merged.mergedBranch,
              target: merged.targetBranch,
            }),
      });
      refreshAllQueries();
      return;
    }
    setActionError(
      extractCommandFailure(
        result,
        gt("Could not merge branch {branch} into main.", { branch: target.copy.branch }),
      ),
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
    setActionError(extractCommandFailure(result, gt("Could not check out commit.")));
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
          const err = extractCommandFailure(
            checkoutResult,
            gt("Could not switch to base commit before creating branch."),
          );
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
      const err = extractCommandFailure(createResult, gt("Could not create branch."));
      setBranchDialogError(err);
      setActionError(err);
    };
    await createBranch().finally(() => setBranchCreating(false));
  };

  const handleCherryPick = async (commit: GitCommitSummary) => {
    if (readyEnvId === null || activeCwd === null) return;
    setActionError(null);
    const result = await cherryPickCmd({
      environmentId: readyEnvId,
      input: { cwd: activeCwd, commitSha: commit.hash },
    });
    if (AsyncResult.isSuccess(result)) {
      toastManager.add({
        type: "success",
        title: gt("Cherry-picked {hash}.", { hash: commit.shortHash }),
      });
      refreshAllQueries();
      return;
    }
    setActionError(
      extractCommandFailure(
        result,
        gt("Could not cherry-pick commit {hash}.", { hash: commit.shortHash }),
      ),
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
      if (activeCopyId === copyId) {
        onResetActiveCopy();
      }
      refreshMainQueries();
      return;
    }
    setActionError(
      extractCommandFailure(result, gt("Could not remove the isolated workspace copy.")),
    );
  };

  return {
    isSyncing: isSyncing || commitAction.isPending,
    isCommitting: commitAction.isPending,
    handleRefresh,
    handleStageFile,
    handleUnstageFile,
    handleStageAll,
    handleUnstageAll,
    handleCommit,
    handlePull,
    handlePush,
    handleSwitchBranch,
    handleRequestDiscardFile,
    handleMergeWorkspaceCopy,
    handleCheckoutCommit,
    handleRequestCreateBranch,
    handleCherryPick,
    handleCleanupCopy,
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
    discardDialog: {
      file: discardTargetFile,
      discarding,
      close: () => {
        if (!discarding) setDiscardTargetFile(null);
      },
      confirm: (scope: GitDiscardScope) => void confirmDiscardFile(scope),
    },
  };
}
