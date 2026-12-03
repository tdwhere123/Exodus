import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { makeGitVcsDriverCore } from "./GitVcsDriverCore.ts";
import {
  AwaitStatusFetch,
  BackgroundGitWork,
  GitNothingToCommitError,
  GitVcsDriver,
  type CreateWorktreeOptions,
  type CreateWorktreeProgress,
  type ExecuteGitInput,
  type ExecuteGitProgress,
  type ExecuteGitResult,
  type GitCommitOptions,
  type GitCommitProgress,
  type GitCreateBranchInput,
  type GitDeleteLocalBranchInput,
  type GitEnsureRemoteInput,
  type GitFetchRefInput,
  type GitFetchRemoteBranchInput,
  type GitFetchRemoteInput,
  type GitFetchRemoteTrackingBranchInput,
  type GitFetchWorktreeBaseCommitInput,
  type GitLocalStatusOptions,
  type GitPreparedCommitContext,
  type GitPushResult,
  type GitPushTarget,
  type GitRangeContext,
  type GitRefreshCheckedOutBranchInput,
  type GitRefreshCheckedOutBranchResult,
  type GitRemoteBranchExistsInput,
  type GitRemoteExistsInput,
  type GitRemoteStatusDetails,
  type GitRemoteStatusOptions,
  type GitRenameBranchInput,
  type GitRenameBranchResult,
  type GitResolveCommitInput,
  type GitResolveCommitResult,
  type GitResolveRemoteTrackingCommitInput,
  type GitResolveRemoteTrackingCommitResult,
  type GitSetBranchUpstreamInput,
  type GitStatusDetails,
  type GitWorktreeBaseRemote,
  type GitWriteConfigValueInput,
} from "./GitVcsDriverContract.ts";
import * as CheckoutCloner from "../worktrees/CheckoutCloner.ts";
import * as VcsDriver from "./VcsDriver.ts";
import { makeGitVcsWorkspace } from "./GitVcsWorkspace.ts";
import { makeGitVcsCheckpoints } from "./GitVcsCheckpointCapture.ts";

export { WORK_TREE_PROBE_OPERATION } from "./GitVcsWorkspace.ts";

export {
  AwaitStatusFetch,
  BackgroundGitWork,
  GitNothingToCommitError,
  GitVcsDriver,
  type CreateWorktreeOptions,
  type CreateWorktreeProgress,
  type ExecuteGitInput,
  type ExecuteGitProgress,
  type ExecuteGitResult,
  type GitCommitOptions,
  type GitCommitProgress,
  type GitCreateBranchInput,
  type GitDeleteLocalBranchInput,
  type GitEnsureRemoteInput,
  type GitFetchRefInput,
  type GitFetchRemoteBranchInput,
  type GitFetchRemoteInput,
  type GitFetchRemoteTrackingBranchInput,
  type GitFetchWorktreeBaseCommitInput,
  type GitLocalStatusOptions,
  type GitPreparedCommitContext,
  type GitPushResult,
  type GitPushTarget,
  type GitRangeContext,
  type GitRefreshCheckedOutBranchInput,
  type GitRefreshCheckedOutBranchResult,
  type GitRemoteBranchExistsInput,
  type GitRemoteExistsInput,
  type GitRemoteStatusDetails,
  type GitRemoteStatusOptions,
  type GitRenameBranchInput,
  type GitRenameBranchResult,
  type GitResolveCommitInput,
  type GitResolveCommitResult,
  type GitResolveRemoteTrackingCommitInput,
  type GitResolveRemoteTrackingCommitResult,
  type GitSetBranchUpstreamInput,
  type GitStatusDetails,
  type GitWorktreeBaseRemote,
  type GitWriteConfigValueInput,
};

export const makeVcsDriverShape = Effect.fn("makeGitVcsDriverShape")(function* () {
  const workspace = yield* makeGitVcsWorkspace();
  const checkpoints = yield* makeGitVcsCheckpoints(workspace);
  return {
    execute: workspace.execute,
    checkpoints,
    detectRepository: workspace.detectRepository,
    isInsideWorkTree: workspace.isInsideWorkTree,
    listWorkspaceFiles: workspace.listWorkspaceFiles,
    listRemotes: workspace.listRemotes,
    filterIgnoredPaths: workspace.filterIgnoredPaths,
    initRepository: workspace.initRepository,
  };
});

export const makeVcsDriver = Effect.gen(function* () {
  const driver = yield* makeVcsDriverShape();
  return VcsDriver.VcsDriver.of(driver);
});

export const make = Effect.gen(function* () {
  const git = yield* makeGitVcsDriverCore();
  return GitVcsDriver.of(git);
});

export const layerVcs = Layer.effect(VcsDriver.VcsDriver, makeVcsDriver);
export const layer = Layer.effect(GitVcsDriver, make).pipe(Layer.provide(CheckoutCloner.layer));
