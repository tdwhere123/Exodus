import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import {
  GitCommandError,
  GitManagerError,
  VcsUnsupportedOperationError,
  type GitManagerServiceError,
  type VcsError,
  type VcsListRefsInput,
  type VcsListRefsResult,
  type VcsRepositoryIdentity,
  type VcsStatusLocalResult,
  type VcsStatusResult,
} from "@exodus/contracts/workspace";
import { withWorkspaceLease } from "../../files/leases/workspaceLease.ts";
import * as RuntimePolicy from "../../project/store/WorkspaceRuntimePolicy.ts";
import { assertCheckoutIdle } from "./admission/sharedCheckoutGuard.ts";
import {
  makeGitWorkspaceOps,
  WORK_TREE_PROBE_OPERATION,
  type GitVcsDriver as GitVcsDriverTag,
} from "./driver/GitVcsDriver.ts";
import * as GitVcsDriverContract from "./driver/GitVcsDriverContract.ts";
import { makeGitVcsDriverCore } from "./driver/GitVcsDriverCore.ts";
import type * as VcsDriver from "./driver/VcsDriver.ts";
import { GitCheckpointPort, makeGitCheckpointPort } from "./GitCheckpointPort.ts";

export type CheckoutGuardServices = Effect.Services<ReturnType<typeof assertCheckoutIdle>>;

export function nonRepositoryLocalStatus(): VcsStatusLocalResult {
  return {
    isRepo: false,
    hasPrimaryRemote: false,
    isDefaultRef: false,
    refName: null,
    hasWorkingTreeChanges: false,
    workingTree: { files: [], insertions: 0, deletions: 0 },
  };
}

export function nonRepositoryStatus(): VcsStatusResult {
  return {
    ...nonRepositoryLocalStatus(),
    hasUpstream: false,
    aheadCount: 0,
    behindCount: 0,
    aheadOfDefaultCount: 0,
    pr: null,
  };
}

function nonRepositoryListRefs(): VcsListRefsResult {
  return {
    refs: [],
    isRepo: false,
    hasPrimaryRemote: false,
    nextCursor: null,
    totalCount: 0,
  };
}

export interface GitWorkflowOpsDeps {
  readonly fileSystem: FileSystem.FileSystem;
  readonly git: GitVcsDriverTag["Service"];
  readonly scopeServices: RuntimePolicy.ProjectScopeServices;
  readonly detectRepository: (cwd: string) => Effect.Effect<VcsRepositoryIdentity | null, VcsError>;
  readonly resolveRepository: (cwd: string) => Effect.Effect<VcsRepositoryIdentity, VcsError>;
}

function makeGitCommandGuard(deps: GitWorkflowOpsDeps) {
  const { fileSystem, scopeServices, detectRepository, resolveRepository } = deps;
  const isProjectlessCwd = (cwd: string) => RuntimePolicy.isProjectlessCwd(cwd, scopeServices);

  const ensureGitManager = (operation: string, cwd: string) =>
    resolveRepository(cwd).pipe(
      Effect.mapError(
        (cause) =>
          new GitManagerError({
            operation,
            cwd,
            detail: "Failed to resolve the VCS driver for this Git workflow.",
            cause,
          }),
      ),
    );

  const ensureGitCommand = (operation: string, cwd: string) =>
    resolveRepository(cwd).pipe(
      Effect.mapError(
        (cause) =>
          new GitCommandError({
            operation,
            command: "vcs-route",
            cwd,
            detail: "Failed to resolve the VCS driver for this Git command.",
            cause,
          }),
      ),
    );

  const detectForStatus = Effect.fn("GitService.detectForStatus")(function* (
    operation: string,
    cwd: string,
  ) {
    if (yield* isProjectlessCwd(cwd)) return false;
    return (
      (yield* detectRepository(cwd).pipe(
        Effect.mapError(
          (cause) =>
            new GitManagerError({
              operation,
              cwd,
              detail: "Failed to detect a VCS repository for this Git workflow.",
              cause,
            }),
        ),
      )) !== null
    );
  });

  const detectForCommand = Effect.fn("GitService.detectForCommand")(function* (
    operation: string,
    cwd: string,
  ) {
    if (yield* isProjectlessCwd(cwd)) return false;
    return (
      (yield* detectRepository(cwd).pipe(
        Effect.mapError(
          (cause) =>
            new GitCommandError({
              operation,
              command: "vcs-route",
              cwd,
              detail: "Failed to detect a VCS repository for this Git command.",
              cause,
            }),
        ),
      )) !== null
    );
  });

  const withCheckoutLease = <A, E, R>(rootPath: string, effect: Effect.Effect<A, E, R>) =>
    fileSystem.realPath(rootPath).pipe(
      Effect.orElseSucceed(() => rootPath),
      Effect.flatMap((cwd) => withWorkspaceLease(cwd, effect)),
    );

  return {
    isProjectlessCwd,
    ensureGitManager,
    ensureGitCommand,
    detectForStatus,
    detectForCommand,
    withCheckoutLease,
  };
}

export function makeGitWorkflowOps(deps: GitWorkflowOpsDeps) {
  const { fileSystem, git, detectRepository } = deps;
  const guard = makeGitCommandGuard(deps);

  const repositoryRoot = Effect.fn("GitService.repositoryRoot")(function* (
    cwd: string,
    options?: { readonly bypassProjectlessGuard?: boolean },
  ) {
    if (!options?.bypassProjectlessGuard && (yield* guard.isProjectlessCwd(cwd))) return null;
    return yield* detectRepository(cwd).pipe(
      Effect.map((repo) => repo?.rootPath ?? null),
      Effect.mapError(
        (cause) =>
          new GitManagerError({
            operation: "GitWorkflowService.repositoryRoot",
            cwd,
            detail: "Failed to detect a VCS repository for this Git workflow.",
            cause,
          }),
      ),
    );
  });

  const mutateCheckout = <A, R>(
    operation: string,
    cwd: string,
    mutate: (root: string) => Effect.Effect<A, GitCommandError, R>,
  ) =>
    guard
      .ensureGitCommand(operation, cwd)
      .pipe(
        Effect.flatMap((repo) => guard.withCheckoutLease(repo.rootPath, mutate(repo.rootPath))),
      );

  const idleMutateCheckout = <Input extends { readonly cwd: string }, A>(
    operation: string,
    fn: (input: Input) => Effect.Effect<A, GitCommandError>,
  ) =>
    Effect.fn(operation)((input: Input) =>
      mutateCheckout(operation, input.cwd, (cwd) =>
        assertCheckoutIdle(operation, input.cwd, repositoryRoot, cwd).pipe(
          Effect.andThen(fn({ ...input, cwd } as Input)),
        ),
      ),
    );

  const guarded = <Input extends { readonly cwd: string }, A>(
    operation: string,
    fn: (input: Input) => Effect.Effect<A, GitCommandError>,
  ) =>
    Effect.fn(operation)((input: Input) =>
      guard.ensureGitCommand(operation, input.cwd).pipe(Effect.andThen(fn(input))),
    );

  return {
    guard,
    repositoryRoot,
    hasCommit: Effect.fn("GitWorkflowService.hasCommit")(function (input: {
      readonly cwd: string;
      readonly refName: string;
    }) {
      return guard.ensureGitCommand("GitWorkflowService.hasCommit", input.cwd).pipe(
        Effect.andThen(
          git.execute({
            operation: "GitWorkflowService.hasCommit",
            cwd: input.cwd,
            args: ["rev-parse", "--verify", `${input.refName}^{commit}`],
            allowNonZeroExit: true,
          }),
        ),
        Effect.map((result) => result.exitCode === 0),
      );
    }),
    hasRefNamed: Effect.fn("GitWorkflowService.hasRefNamed")(function (input: {
      readonly cwd: string;
      readonly refName: string;
    }) {
      return /[*?[\\]/.test(input.refName)
        ? Effect.succeed(false)
        : guard.ensureGitCommand("GitWorkflowService.hasRefNamed", input.cwd).pipe(
            Effect.andThen(
              git.execute({
                operation: "GitWorkflowService.hasRefNamed",
                cwd: input.cwd,
                args: [
                  "for-each-ref",
                  "--count=1",
                  "--format=%(refname)",
                  `refs/**/${input.refName}`,
                ],
              }),
            ),
            Effect.map((result) => result.stdout.trim().length > 0),
          );
    }),
    currentBranch: Effect.fn("GitWorkflowService.currentBranch")(function* (cwd: string) {
      if (!(yield* guard.detectForStatus("GitWorkflowService.currentBranch", cwd))) return null;
      const result = yield* git.execute({
        operation: "GitWorkflowService.currentBranch",
        cwd,
        args: ["symbolic-ref", "--quiet", "HEAD"],
        allowNonZeroExit: true,
        timeoutMs: 5_000,
      });
      if (result.exitCode === 0) return result.stdout.trim().replace(/^refs\/heads\//, "") || null;
      if (result.exitCode === 1) return null;
      return yield* new GitCommandError({
        operation: "GitWorkflowService.currentBranch",
        command: "git symbolic-ref",
        cwd,
        argumentCount: 3,
        ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
        stdoutLength: result.stdout.length,
        stderrLength: result.stderr.length,
        detail: "Failed to read the checked-out branch.",
      });
    }),
    upstreamDivergence: Effect.fn("GitWorkflowService.upstreamDivergence")(function* (cwd: string) {
      if (yield* guard.isProjectlessCwd(cwd)) return null;
      const details = yield* git.statusDetailsRemote(cwd, { refreshUpstream: false });
      return details.hasUpstream && details.branch !== null
        ? {
            refName: details.branch,
            aheadCount: details.aheadCount,
            behindCount: details.behindCount,
            details,
          }
        : null;
    }),
    readLocalStatusRefSnapshot: Effect.fn("GitWorkflowService.readLocalStatusRefSnapshot")(
      function* (cwd: string) {
        return (yield* guard.isProjectlessCwd(cwd))
          ? null
          : yield* git.readLocalStatusRefSnapshot(cwd);
      },
    ),
    readRefSnapshot: Effect.fn("GitWorkflowService.readRefSnapshot")(function* (
      cwd: string,
      targetRef?: string,
    ) {
      return (yield* guard.isProjectlessCwd(cwd))
        ? null
        : yield* git.readRefSnapshot(cwd, targetRef);
    }),
    headPath: Effect.fn("GitWorkflowService.headPath")(function* (cwd: string) {
      if (yield* guard.isProjectlessCwd(cwd)) return null;
      if (!(yield* fileSystem.exists(cwd).pipe(Effect.orElseSucceed(() => true)))) return null;
      return yield* git
        .execute({
          operation: "GitWorkflowService.headPath",
          cwd,
          args: ["rev-parse", "--path-format=absolute", "--git-path", "HEAD"],
          allowNonZeroExit: true,
        })
        .pipe(
          Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() || null : null)),
          Effect.orElseSucceed(() => null),
        );
    }),
    pullCurrentBranch: (cwd: string) =>
      guard
        .ensureGitCommand("GitWorkflowService.pullCurrentBranch", cwd)
        .pipe(Effect.andThen(git.pullCurrentBranch(cwd))),
    stageFiles: Effect.fn("GitWorkflowService.stageFiles")(
      (input: Parameters<GitVcsDriverContract.GitVcsDriver["Service"]["stageFiles"]>[0]) =>
        mutateCheckout("GitWorkflowService.stageFiles", input.cwd, (cwd) =>
          git.stageFiles({ ...input, cwd }),
        ),
    ),
    unstageFiles: Effect.fn("GitWorkflowService.unstageFiles")(
      (input: Parameters<GitVcsDriverContract.GitVcsDriver["Service"]["unstageFiles"]>[0]) =>
        mutateCheckout("GitWorkflowService.unstageFiles", input.cwd, (cwd) =>
          git.unstageFiles({ ...input, cwd }),
        ),
    ),
    discardFiles: idleMutateCheckout("GitWorkflowService.discardFiles", git.discardFiles),
    cherryPick: idleMutateCheckout("GitWorkflowService.cherryPick", git.cherryPick),
    mergeBranch: idleMutateCheckout("GitWorkflowService.mergeBranch", git.mergeBranch),
    listRefs: Effect.fn("GitWorkflowService.listRefs")(function (input: VcsListRefsInput) {
      return guard
        .detectForCommand("GitWorkflowService.listRefs", input.cwd)
        .pipe(
          Effect.flatMap((isRepo) =>
            isRepo ? git.listRefs(input) : Effect.succeed(nonRepositoryListRefs()),
          ),
        );
    }),
    listLocalBranchNames: (cwd: string) =>
      guard
        .ensureGitCommand("GitWorkflowService.listLocalBranchNames", cwd)
        .pipe(Effect.andThen(git.listLocalBranchNames(cwd))),
    fetchRemote: guarded("GitWorkflowService.fetchRemote", git.fetchRemote),
    remoteExists: guarded("GitWorkflowService.remoteExists", git.remoteExists),
    remoteBranchExists: guarded("GitWorkflowService.remoteBranchExists", git.remoteBranchExists),
    resolvePrimaryRemoteName: (cwd: string) =>
      guard
        .ensureGitCommand("GitWorkflowService.resolvePrimaryRemoteName", cwd)
        .pipe(Effect.andThen(git.resolvePrimaryRemoteName(cwd))),
    resolveRemoteTrackingCommit: guarded(
      "GitWorkflowService.resolveRemoteTrackingCommit",
      git.resolveRemoteTrackingCommit,
    ),
    resolveWorktreeBaseRemote: guarded(
      "GitWorkflowService.resolveWorktreeBaseRemote",
      git.resolveWorktreeBaseRemote,
    ),
    fetchWorktreeBaseCommit: guarded(
      "GitWorkflowService.fetchWorktreeBaseCommit",
      git.fetchWorktreeBaseCommit,
    ),
    resolveDefaultBranchName: (cwd: string, remoteName: string) =>
      guard
        .ensureGitCommand("GitWorkflowService.resolveDefaultBranchName", cwd)
        .pipe(Effect.andThen(git.resolveDefaultBranchName(cwd, remoteName))),
    removeWorktree: guarded("GitWorkflowService.removeWorktree", git.removeWorktree),
    pruneWorktrees: guarded("GitWorkflowService.pruneWorktrees", git.pruneWorktrees),
    deleteLocalBranch: guarded("GitWorkflowService.deleteLocalBranch", git.deleteLocalBranch),
    createRef: Effect.fn("GitWorkflowService.createRef")(function (
      input: Parameters<GitVcsDriverContract.GitVcsDriver["Service"]["createRef"]>[0],
    ) {
      return guard
        .ensureGitCommand("GitWorkflowService.createRef", input.cwd)
        .pipe(
          Effect.flatMap((repo) =>
            input.switchRef
              ? guard.withCheckoutLease(repo.rootPath, git.createRef(input))
              : git.createRef(input),
          ),
        );
    }),
    switchRef: Effect.fn("GitWorkflowService.switchRef")(function (
      input: Parameters<GitVcsDriverContract.GitVcsDriver["Service"]["switchRef"]>[0],
    ) {
      return guard
        .ensureGitCommand("GitWorkflowService.switchRef", input.cwd)
        .pipe(
          Effect.flatMap((repo) =>
            guard.withCheckoutLease(repo.rootPath, Effect.scoped(git.switchRef(input))),
          ),
        );
    }),
    renameBranch: Effect.fn("GitWorkflowService.renameBranch")(function (input: {
      readonly exactName?: boolean;
      readonly cwd: string;
      readonly oldBranch: string;
      readonly newBranch: string;
    }): Effect.Effect<{ readonly branch: string }, GitManagerServiceError> {
      return guard
        .ensureGitManager("GitWorkflowService.renameBranch", input.cwd)
        .pipe(Effect.andThen(git.renameBranch(input)));
    }),
  };
}

export type GitWorkflowOps = Omit<ReturnType<typeof makeGitWorkflowOps>, "guard">;

export type GitServiceShape = Omit<VcsDriver.VcsDriver["Service"], "execute" | "checkpoints"> &
  Omit<GitVcsDriverContract.GitVcsDriver["Service"], keyof GitWorkflowOps | "execute"> &
  GitWorkflowOps & {
    readonly execute: VcsDriver.VcsDriver["Service"]["execute"];
    readonly checkpoints: VcsDriver.VcsCheckpointOps;
    readonly core: GitVcsDriverContract.GitVcsDriver["Service"];
  };

/** Authoritative Git service unifying workspace probing, checkpoints, core commands, and leased workflows. */
export class GitService extends Context.Service<GitService, GitServiceShape>()(
  "@exodus/server/workspace/source-control/git/GitService",
) {}

export const make = Effect.gen(function* () {
  const workspace = yield* makeGitWorkspaceOps();
  const checkpoints = GitCheckpointPort.of(yield* makeGitCheckpointPort(workspace));
  const core = yield* makeGitVcsDriverCore();
  const scopeServices = yield* RuntimePolicy.captureProjectScopeServices();

  const detectRepository = (cwd: string) =>
    workspace.detectRepository(cwd).pipe(
      Effect.catchTags({
        VcsProcessExitError: (error) =>
          error.operation === WORK_TREE_PROBE_OPERATION ? Effect.succeed(null) : Effect.fail(error),
      }),
    );

  const resolveRepository = Effect.fn("GitService.resolveRepository")(function* (cwd: string) {
    const repo = yield* detectRepository(cwd);
    if (repo) return repo;
    return yield* new VcsUnsupportedOperationError({
      operation: "GitService.resolveRepository",
      kind: "git",
      detail: `No Git repository was detected at ${cwd}.`,
    });
  });

  const { guard: _guard, ...workflow } = makeGitWorkflowOps({
    fileSystem: workspace.fileSystem,
    git: core,
    scopeServices,
    detectRepository,
    resolveRepository,
  });

  return GitService.of({
    ...core,
    detectRepository: workspace.detectRepository,
    isInsideWorkTree: workspace.isInsideWorkTree,
    listWorkspaceFiles: workspace.listWorkspaceFiles,
    listRemotes: workspace.listRemotes,
    filterIgnoredPaths: workspace.filterIgnoredPaths,
    initRepository: workspace.initRepository,
    ...workflow,
    execute: workspace.execute,
    checkpoints,
    core,
  });
});

export const layer = Layer.effect(GitService, make);
