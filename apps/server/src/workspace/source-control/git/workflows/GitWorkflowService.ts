import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import {
  type GitCommandError,
  type GitManagerServiceError,
  type GitPreparePullRequestThreadInput,
  type GitPreparePullRequestThreadResult,
  type GitPullRequestRefInput,
  type GitResolvePullRequestResult,
  type GitRunStackedActionInput,
  type GitRunStackedActionResult,
  type VcsCreateRefInput,
  type VcsCreateRefResult,
  type VcsCreateWorktreeInput,
  type VcsCreateWorktreeResult,
  type VcsListRefsInput,
  type VcsListRefsResult,
  type VcsPullResult,
  type VcsRemoveWorktreeInput,
  type VcsStatusInput,
  type VcsStatusLocalResult,
  type VcsStatusRemoteResult,
  type VcsStatusResult,
  type VcsSwitchRefInput,
  type VcsSwitchRefResult,
} from "@exodus/contracts/workspace";

import * as RuntimePolicy from "../../../project/store/WorkspaceRuntimePolicy.ts";
import * as GitVcsDriver from "../driver/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../driver/VcsDriverRegistry.ts";
import {
  makeGitWorkflowOps,
  nonRepositoryLocalStatus,
  nonRepositoryStatus,
  type CheckoutGuardServices,
} from "../GitService.ts";
import * as GitManager from "./GitManager.ts";

type GitDriver = GitVcsDriver.GitVcsDriver["Service"];

export class GitWorkflowService extends Context.Service<
  GitWorkflowService,
  {
    readonly repositoryRoot: (
      cwd: string,
      options?: { readonly bypassProjectlessGuard?: boolean },
    ) => Effect.Effect<string | null, GitManagerServiceError>;
    readonly hasCommit: (input: {
      readonly cwd: string;
      readonly refName: string;
    }) => Effect.Effect<boolean, GitCommandError>;
    readonly hasRefNamed: (input: {
      readonly cwd: string;
      readonly refName: string;
    }) => Effect.Effect<boolean, GitCommandError>;
    readonly status: (
      input: VcsStatusInput,
    ) => Effect.Effect<VcsStatusResult, GitManagerServiceError>;
    readonly localStatus: (
      input: VcsStatusInput,
      options?: GitManager.GitLocalStatusOptions,
    ) => Effect.Effect<VcsStatusLocalResult, GitManagerServiceError>;
    readonly currentBranch: (cwd: string) => Effect.Effect<string | null, GitManagerServiceError>;
    readonly upstreamDivergence: (cwd: string) => Effect.Effect<
      {
        readonly refName: string;
        readonly aheadCount: number;
        readonly behindCount: number;
        readonly details: GitVcsDriver.GitRemoteStatusDetails;
      } | null,
      GitManagerServiceError
    >;
    readonly remoteStatus: (
      input: VcsStatusInput,
      options?: GitManager.GitRemoteStatusOptions,
    ) => Effect.Effect<VcsStatusRemoteResult | null, GitManagerServiceError>;
    readonly invalidateLocalStatus: (cwd: string) => Effect.Effect<void, never>;
    readonly invalidateRemoteStatus: (cwd: string) => Effect.Effect<void, never>;
    readonly invalidateLocalStatusReads: (cwd: string) => Effect.Effect<void, never>;
    readonly invalidateRemoteStatusReads: (cwd: string) => Effect.Effect<void, never>;
    readonly readLocalStatusRefSnapshot: GitDriver["readLocalStatusRefSnapshot"];
    readonly readRefSnapshot: GitDriver["readRefSnapshot"];
    readonly invalidateStatus: (cwd: string) => Effect.Effect<void, never>;
    readonly invalidateStatusReads: (cwd: string) => Effect.Effect<void, never>;
    /** The checkout's own HEAD file, inside a linked worktree's admin directory when there is one. */
    readonly headPath: (cwd: string) => Effect.Effect<string | null, never>;
    readonly pullCurrentBranch: (cwd: string) => Effect.Effect<VcsPullResult, GitCommandError>;
    readonly stageFiles: GitDriver["stageFiles"];
    readonly unstageFiles: GitDriver["unstageFiles"];
    readonly discardFiles: (
      input: Parameters<GitDriver["discardFiles"]>[0],
    ) => Effect.Effect<void, GitCommandError, CheckoutGuardServices>;
    readonly cherryPick: (
      input: Parameters<GitDriver["cherryPick"]>[0],
    ) => Effect.Effect<
      import("@exodus/contracts/workspace").GitCherryPickResult,
      GitCommandError,
      CheckoutGuardServices
    >;
    readonly mergeBranch: (
      input: Parameters<GitDriver["mergeBranch"]>[0],
    ) => Effect.Effect<
      import("@exodus/contracts/workspace").GitMergeBranchResult,
      GitCommandError,
      CheckoutGuardServices
    >;
    readonly runStackedAction: (
      input: GitRunStackedActionInput,
      options?: GitManager.GitRunStackedActionOptions,
    ) => Effect.Effect<GitRunStackedActionResult, GitManagerServiceError>;
    readonly resolvePullRequest: (
      input: GitPullRequestRefInput,
    ) => Effect.Effect<GitResolvePullRequestResult, GitManagerServiceError>;
    readonly preparePullRequestThread: (
      input: GitPreparePullRequestThreadInput,
    ) => Effect.Effect<GitPreparePullRequestThreadResult, GitManagerServiceError>;
    readonly listRefs: (
      input: VcsListRefsInput,
    ) => Effect.Effect<VcsListRefsResult, GitCommandError>;
    readonly createWorktree: (
      input: VcsCreateWorktreeInput,
      options?: GitVcsDriver.CreateWorktreeOptions,
    ) => Effect.Effect<VcsCreateWorktreeResult, GitCommandError>;
    readonly listLocalBranchNames: (cwd: string) => Effect.Effect<string[], GitCommandError>;
    readonly fetchRemote: (input: {
      readonly cwd: string;
      readonly remoteName: string;
      readonly refName?: string;
    }) => Effect.Effect<void, GitCommandError>;
    readonly remoteExists: (input: {
      readonly cwd: string;
      readonly remoteName: string;
    }) => Effect.Effect<boolean, GitCommandError>;
    readonly remoteBranchExists: (input: {
      readonly cwd: string;
      readonly remoteName: string;
      readonly refName: string;
    }) => Effect.Effect<boolean, GitCommandError>;
    readonly resolvePrimaryRemoteName: (cwd: string) => Effect.Effect<string, GitCommandError>;
    readonly resolveRemoteTrackingCommit: (input: {
      readonly cwd: string;
      readonly refName: string;
      readonly fallbackRemoteName: string;
    }) => Effect.Effect<
      { readonly commitSha: string; readonly remoteRefName: string },
      GitCommandError
    >;
    readonly resolveWorktreeBaseRemote: GitDriver["resolveWorktreeBaseRemote"];
    readonly fetchWorktreeBaseCommit: (input: {
      readonly cwd: string;
      readonly refName: string;
      readonly remote?: GitVcsDriver.GitWorktreeBaseRemote;
    }) => Effect.Effect<
      { readonly commitSha: string; readonly remoteRefName: string } | null,
      GitCommandError
    >;
    readonly resolveDefaultBranchName: (
      cwd: string,
      remoteName: string,
    ) => Effect.Effect<string | null, GitCommandError>;
    readonly removeWorktree: (
      input: VcsRemoveWorktreeInput,
    ) => Effect.Effect<void, GitCommandError>;
    readonly pruneWorktrees: (input: {
      readonly cwd: string;
    }) => Effect.Effect<void, GitCommandError>;
    readonly deleteLocalBranch: (
      input: GitVcsDriver.GitDeleteLocalBranchInput,
    ) => Effect.Effect<void, GitCommandError>;
    readonly createRef: (
      input: VcsCreateRefInput,
    ) => Effect.Effect<VcsCreateRefResult, GitCommandError>;
    readonly switchRef: (
      input: VcsSwitchRefInput,
    ) => Effect.Effect<VcsSwitchRefResult, GitCommandError>;
    readonly renameBranch: (input: {
      readonly exactName?: boolean;
      readonly cwd: string;
      readonly oldBranch: string;
      readonly newBranch: string;
    }) => Effect.Effect<{ readonly branch: string }, GitManagerServiceError>;
  }
>()("@exodus/server/workspace/source-control/git/workflows/GitWorkflowService") {}

/** @public */
export const make = Effect.gen(function* () {
  const registry = yield* VcsDriverRegistry.VcsDriverRegistry;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const gitManager = yield* GitManager.GitManager;
  const fileSystem = yield* FileSystem.FileSystem;
  const scopeServices = yield* RuntimePolicy.captureProjectScopeServices();

  const { guard, ...gitOps } = makeGitWorkflowOps({
    fileSystem,
    git,
    scopeServices,
    detectRepository: (cwd) =>
      registry.detect({ cwd }).pipe(Effect.map((handle) => handle?.repository ?? null)),
    resolveRepository: (cwd) =>
      registry.resolve({ cwd }).pipe(Effect.map((handle) => handle.repository)),
  });

  return GitWorkflowService.of({
    ...gitOps,
    status: Effect.fn("GitWorkflowService.status")(function (input) {
      return guard
        .detectForStatus("GitWorkflowService.status", input.cwd)
        .pipe(
          Effect.flatMap((isRepo) =>
            isRepo ? gitManager.status(input) : Effect.succeed(nonRepositoryStatus()),
          ),
        );
    }),
    localStatus: Effect.fn("GitWorkflowService.localStatus")(function (input, options) {
      return guard
        .detectForStatus("GitWorkflowService.localStatus", input.cwd)
        .pipe(
          Effect.flatMap((isRepo) =>
            isRepo
              ? gitManager.localStatus(input, options)
              : Effect.succeed(nonRepositoryLocalStatus()),
          ),
        );
    }),
    remoteStatus: Effect.fn("GitWorkflowService.remoteStatus")(function (input, options) {
      return guard
        .detectForStatus("GitWorkflowService.remoteStatus", input.cwd)
        .pipe(
          Effect.flatMap((isRepo) =>
            isRepo ? gitManager.remoteStatus(input, options) : Effect.succeed(null),
          ),
        );
    }),
    invalidateLocalStatus: gitManager.invalidateLocalStatus,
    invalidateRemoteStatus: gitManager.invalidateRemoteStatus,
    invalidateLocalStatusReads: gitManager.invalidateLocalStatusReads,
    invalidateRemoteStatusReads: gitManager.invalidateRemoteStatusReads,
    invalidateStatus: gitManager.invalidateStatus,
    invalidateStatusReads: gitManager.invalidateStatusReads,
    runStackedAction: Effect.fn("GitWorkflowService.runStackedAction")(function (input, options) {
      return guard
        .ensureGitManager("GitWorkflowService.runStackedAction", input.cwd)
        .pipe(
          Effect.flatMap((repo) =>
            guard.withCheckoutLease(repo.rootPath, gitManager.runStackedAction(input, options)),
          ),
        );
    }),
    resolvePullRequest: Effect.fn("GitWorkflowService.resolvePullRequest")(function (input) {
      return guard
        .ensureGitManager("GitWorkflowService.resolvePullRequest", input.cwd)
        .pipe(Effect.andThen(gitManager.resolvePullRequest(input)));
    }),
    preparePullRequestThread: Effect.fn("GitWorkflowService.preparePullRequestThread")(
      function (input) {
        return guard
          .ensureGitManager("GitWorkflowService.preparePullRequestThread", input.cwd)
          .pipe(
            Effect.flatMap((repo) =>
              input.mode === "local"
                ? guard.withCheckoutLease(repo.rootPath, gitManager.preparePullRequestThread(input))
                : gitManager.preparePullRequestThread(input),
            ),
          );
      },
    ),
    createWorktree: Effect.fn("GitWorkflowService.createWorktree")(function (input, options) {
      return guard
        .ensureGitCommand("GitWorkflowService.createWorktree", input.cwd)
        .pipe(Effect.andThen(gitManager.createWorktree(input, options)));
    }),
  });
});

export const layer = Layer.effect(GitWorkflowService, make);
