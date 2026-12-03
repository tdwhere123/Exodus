import { CommandId, type RunId, type ThreadId } from "@exodus/contracts/protocol/identity";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import {
  flattenTemporaryWorktreeBranchName,
  isTemporaryWorktreeBranch,
} from "@exodus/shared/git";
import type * as GitVcsDriver from "../../../../workspace/source-control/git/driver/GitVcsDriver.ts";
import { parseGitCloneProgressLine } from "../../../../workspace/project/clone/gitCloneProgress.ts";
import { type PreparationInput, ThreadLaunchBaseRefError } from "../threadLaunchContract.ts";
import type { captureThreadLaunchDependencies } from "./threadLaunchDependencies.ts";
import type { makeWorktreeFallbackBase } from "../threadWorkspacePreparation.ts";
import type { LaunchWorkspaceClaim } from "./threadLaunchWorkspaceAbandon.ts";

type LaunchDeps = Pick<
  Effect.Success<ReturnType<typeof captureThreadLaunchDependencies>>,
  "git" | "setupTracker" | "taskFolders" | "threads" | "mapError"
>;

type LaunchProject = {
  readonly id: PreparationInput["projectId"];
  readonly title: string;
  readonly workspaceRoot: string;
};

const resolveLaunchWorktreeBase = Effect.fnUntraced(function* (input: {
  readonly deps: LaunchDeps;
  readonly worktreeFallbackBase: ReturnType<typeof makeWorktreeFallbackBase>;
  readonly preparation: PreparationInput;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string;
  readonly requestedBaseRef: string;
  readonly projectIsRepository: boolean;
}) {
  const { git, setupTracker, mapError } = input.deps;
  let startRef = input.requestedBaseRef;
  let baseRefName = input.requestedBaseRef;
  const remote =
    input.preparation.workspaceStrategy.type === "worktree" &&
    input.preparation.workspaceStrategy.startFromOrigin === true &&
    input.projectIsRepository
      ? yield* git
          .resolveWorktreeBaseRemote({
            cwd: input.workspaceRoot,
            refName: input.requestedBaseRef,
          })
          .pipe(Effect.mapError(mapError(input.preparation, "provision-worktree", input.threadId)))
      : null;
  const shouldFetch = remote !== null;
  yield* setupTracker.stageStatus(input.threadId, "fetch", shouldFetch ? "running" : "skipped");
  let fetchedBase = false;
  if (remote !== null) {
    const remoteBase = yield* git
      .fetchWorktreeBaseCommit({
        cwd: input.workspaceRoot,
        refName: input.requestedBaseRef,
        remote,
      })
      .pipe(Effect.mapError(mapError(input.preparation, "provision-worktree", input.threadId)));
    if (remoteBase !== null) {
      startRef = remoteBase.commitSha;
      baseRefName = `refs/remotes/${remoteBase.remoteRefName}`;
      fetchedBase = true;
    }
  }
  if (shouldFetch) yield* setupTracker.stageStatus(input.threadId, "fetch", "done");
  // `:/text` bases are commit searches, not refs; `hasCommit` treats the appended
  // `^{commit}` as part of the pattern (same guard as checkWorktreeBase).
  const recordedBaseResolves =
    !input.projectIsRepository ||
    fetchedBase ||
    startRef.startsWith(":") ||
    (yield* git
      .hasCommit({
        cwd: input.workspaceRoot,
        // `git worktree add` reads `-` as the previous checkout.
        refName: startRef === "-" ? "@{-1}" : startRef,
      })
      .pipe(Effect.mapError(mapError(input.preparation, "provision-worktree", input.threadId))));
  if (!recordedBaseResolves) {
    const remoteName =
      remote?.remoteName ??
      (yield* git.resolvePrimaryRemoteName(input.workspaceRoot).pipe(Effect.orElseSucceed(() => null)));
    const fallback = yield* input.worktreeFallbackBase(input.workspaceRoot, remoteName).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (fallback !== null) {
      startRef = fallback.startRef;
      baseRefName = fallback.baseRefName;
      yield* setupTracker.update(input.threadId, (snapshot) => ({
        ...snapshot,
        baseRef: fallback.baseRefName,
      }));
    }
  }
  return { startRef, baseRefName };
});

const flattenCollidingTemporaryBranch = Effect.fnUntraced(function* (input: {
  readonly git: LaunchDeps["git"];
  readonly mapError: LaunchDeps["mapError"];
  readonly preparation: PreparationInput;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string;
  readonly branch: string;
  readonly generatedTemporaryBranch: boolean;
  readonly projectIsRepository: boolean;
}) {
  if (
    !input.projectIsRepository ||
    !(input.generatedTemporaryBranch || isTemporaryWorktreeBranch(input.branch))
  ) {
    return input.branch;
  }
  const parts = input.branch.split("/");
  for (let depth = 1; depth < parts.length; depth++) {
    if (
      yield* input.git
        .hasCommit({
          cwd: input.workspaceRoot,
          refName: `refs/heads/${parts.slice(0, depth).join("/")}`,
        })
        .pipe(Effect.mapError(input.mapError(input.preparation, "provision-worktree", input.threadId)))
    ) {
      return input.generatedTemporaryBranch
        ? input.branch.replaceAll("/", "-")
        : flattenTemporaryWorktreeBranchName(input.branch);
    }
  }
  return input.branch;
});

const createLaunchWorktree = Effect.fnUntraced(function* (input: {
  readonly deps: LaunchDeps;
  readonly claim: LaunchWorkspaceClaim;
  readonly preparation: PreparationInput;
  readonly threadId: ThreadId;
  readonly project: LaunchProject;
  readonly branch: string;
  readonly startRef: string;
  readonly baseRefName: string;
  readonly requestedBaseRef: string;
  readonly taskPlan: Effect.Success<ReturnType<LaunchDeps["taskFolders"]["plan"]>>;
}) {
  const { git, setupTracker, taskFolders, mapError } = input.deps;
  let submoduleProgressReportedAt = Number.NEGATIVE_INFINITY;
  const progress: GitVcsDriver.CreateWorktreeProgress = {
    onWorktreeClaimed: (path) =>
      Effect.sync(() => {
        input.claim.createdWorktreePath = path;
        // A task folder has already claimed the name its repositories share.
        input.claim.createdBranch ??= input.branch;
      }),
    onCheckoutProgress: (progress) =>
      setupTracker.stage(input.threadId, "checkout", { percent: progress.percent }),
    onSubmodulesStarted: () =>
      setupTracker
        .stageStatus(input.threadId, "checkout", "done")
        .pipe(Effect.andThen(setupTracker.stageStatus(input.threadId, "submodules", "running"))),
    onSubmodulesDisabled: ({ source }) =>
      setupTracker.stageStatus(input.threadId, "submodules", "skipped", `disabled in ${source}`),
    onSubmoduleLine: (line) => {
      // Paths may contain quotes; git closes the path with "': ".
      const submodulePath = /^\s*Submodule path '(.+)': /.exec(line)?.[1];
      if (submodulePath !== undefined) {
        return setupTracker.stage(input.threadId, "submodules", { detail: submodulePath });
      }
      if (parseGitCloneProgressLine(line) === null) return Effect.void;
      // Git redraws on every percent; hold the websocket to one update a second.
      return Effect.flatMap(Clock.currentTimeMillis, (now) => {
        if (now - submoduleProgressReportedAt < 1000) return Effect.void;
        submoduleProgressReportedAt = now;
        return setupTracker.stage(input.threadId, "submodules", {
          detail: line.trim().replace(/\s+/g, " "),
        });
      });
    },
    onSubmodulesFinished: ({ ok, detail }) =>
      setupTracker.stageStatus(
        input.threadId,
        "submodules",
        ok ? "done" : "warning",
        ok ? undefined : (detail ?? "submodule checkout failed"),
      ),
  };
  if (input.taskPlan === null) {
    return (
      yield* git
        .createWorktree(
          {
            cwd: input.project.workspaceRoot,
            refName: input.startRef,
            newRefName: input.branch,
            baseRefName: input.baseRefName,
            path: null,
          },
          { progress },
        )
        .pipe(
          Effect.catchIf(
            (error) => error.reason === "ref_not_found",
            (cause) =>
              Effect.fail(
                new ThreadLaunchBaseRefError({
                  projectId: input.project.id,
                  projectTitle: input.project.title,
                  workspaceRoot: input.project.workspaceRoot,
                  baseRef: input.requestedBaseRef,
                  cause,
                }),
              ),
          ),
          Effect.mapError(mapError(input.preparation, "provision-worktree", input.threadId)),
        )
    ).worktree;
  }
  return yield* taskFolders
    .create({
      plan: input.taskPlan,
      branch: input.branch,
      projectStart: { refName: input.startRef, baseRefName: input.baseRefName },
      baseBranch: input.requestedBaseRef,
      startFromOrigin:
        input.preparation.workspaceStrategy.type === "worktree" &&
        input.preparation.workspaceStrategy.startFromOrigin === true,
      projectProgress: progress,
      onClaimed: (taskFolder, claimedBranch) =>
        Effect.sync(() => {
          input.claim.createdTaskFolder = taskFolder.root;
          input.claim.createdWorktreePath = taskFolder.projectPath;
          input.claim.createdBranch = claimedBranch;
        }),
      onRepository: ({ name, done, total }) =>
        setupTracker.stage(input.threadId, "checkout", {
          detail: `${name} (${done} of ${total})`,
        }),
    })
    .pipe(
      Effect.map((created) => ({
        path: created.taskFolder.projectPath,
        refName: created.branch,
      })),
      Effect.mapError(mapError(input.preparation, "provision-worktree", input.threadId)),
    );
});

export const provisionLaunchWorktree = Effect.fnUntraced(function* (input: {
  readonly deps: LaunchDeps;
  readonly worktreeFallbackBase: ReturnType<typeof makeWorktreeFallbackBase>;
  readonly claim: LaunchWorkspaceClaim;
  readonly preparation: PreparationInput;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly project: LaunchProject;
  readonly branch: string | null;
}) {
  if (input.preparation.workspaceStrategy.type !== "worktree") {
    return {
      worktreePath:
        input.preparation.workspaceStrategy.type === "existing_worktree"
          ? input.preparation.workspaceStrategy.worktreePath
          : null,
      branch: input.branch,
    };
  }
  const { taskFolders, threads, setupTracker, mapError } = input.deps;
  const taskPlan = yield* taskFolders
    .plan({
      projectId: input.project.id,
      repositories: input.preparation.workspaceStrategy.repositories,
    })
    .pipe(Effect.mapError(mapError(input.preparation, "provision-worktree", input.threadId)));
  // A plain project folder has no branch of its own to fetch or start from.
  const projectIsRepository = taskPlan === null || taskPlan.projectIsRepository;
  if (input.runId !== null) {
    yield* threads
      .dispatch({
        type: "prepared-run.progress",
        commandId: CommandId.make(`${input.preparation.commandId}:progress:worktree`),
        threadId: input.threadId,
        runId: input.runId,
        phase: "worktree",
      })
      .pipe(Effect.mapError(mapError(input.preparation, "update-thread", input.threadId)));
  }
  const requestedBaseRef = input.preparation.workspaceStrategy.baseRef;
  const { startRef, baseRefName } = yield* resolveLaunchWorktreeBase({
    deps: input.deps,
    worktreeFallbackBase: input.worktreeFallbackBase,
    preparation: input.preparation,
    threadId: input.threadId,
    workspaceRoot: input.project.workspaceRoot,
    requestedBaseRef,
    projectIsRepository,
  });
  const branch = yield* flattenCollidingTemporaryBranch({
    git: input.deps.git,
    mapError,
    preparation: input.preparation,
    threadId: input.threadId,
    workspaceRoot: input.project.workspaceRoot,
    branch: input.branch!,
    generatedTemporaryBranch: input.preparation.workspaceStrategy.branch === undefined,
    projectIsRepository,
  });
  yield* setupTracker.stageStatus(input.threadId, "checkout", "running");
  const worktree = yield* createLaunchWorktree({
    deps: input.deps,
    claim: input.claim,
    preparation: input.preparation,
    threadId: input.threadId,
    project: input.project,
    branch,
    startRef,
    baseRefName,
    requestedBaseRef,
    taskPlan,
  });
  input.claim.createdWorktreePath = worktree.path;
  input.claim.createdBranch = worktree.refName;
  yield* setupTracker.update(input.threadId, (snapshot) => ({
    ...snapshot,
    worktreePath: worktree.path,
    branch: worktree.refName,
    stages: snapshot.stages.map((stage) =>
      stage.id === "submodules" && stage.status === "pending"
        ? { ...stage, status: "skipped", detail: "none" }
        : stage,
    ),
  }));
  yield* setupTracker.stageStatus(input.threadId, "checkout", "done");
  return { worktreePath: worktree.path, branch: worktree.refName };
});
