import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import {
  CommandId,
  type ProjectId,
  type ThreadId,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import type { ProjectScript } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import { buildTemporaryWorktreeBranchName, formatGeneratedBranchName } from "@exodus/shared/git";
import { randomUuidV4 } from "@exodus/provider-core/server/randomUuid";
import { type PreparationInput } from "../threadLaunchContract.ts";
import {
  makeCheckWorktreeBase,
  makeIsNonGitProject,
  makeWorktreeFallbackBase,
  makeFailPreparedRun,
  makeBranchNameGenerator,
} from "../threadWorkspacePreparation.ts";
import type { captureThreadLaunchDependencies } from "./threadLaunchDependencies.ts";
import { forkLaunchBranchRename } from "./threadLaunchBranchRename.ts";
import { runLaunchSetupScript } from "./threadLaunchSetupScript.ts";
import { provisionLaunchWorktree } from "./threadLaunchWorktree.ts";
import {
  abandonLaunchWorkspace,
  type LaunchWorkspaceClaim,
} from "./threadLaunchWorkspaceAbandon.ts";

type LaunchPreparationDeps = Pick<
  Effect.Success<ReturnType<typeof captureThreadLaunchDependencies>>,
  | "worktreeIsShared"
  | "projects"
  | "setupTracker"
  | "terminals"
  | "git"
  | "checkpointStore"
  | "setupScripts"
  | "providerRegistry"
  | "serverSettings"
  | "textGeneration"
  | "receipts"
  | "threads"
  | "managedFolders"
  | "taskFolders"
  | "launchBranch"
  | "mapError"
  | "recordBranchRenameFailure"
> & { readonly preparationScope: Scope.Closeable };

type LaunchWorkspaceTrackers = {
  readonly launchDeps: {
    readonly git: LaunchPreparationDeps["git"];
    readonly setupTracker: LaunchPreparationDeps["setupTracker"];
    readonly taskFolders: LaunchPreparationDeps["taskFolders"];
    readonly threads: LaunchPreparationDeps["threads"];
    readonly mapError: LaunchPreparationDeps["mapError"];
    readonly setupScripts: LaunchPreparationDeps["setupScripts"];
    readonly recordBranchRenameFailure: LaunchPreparationDeps["recordBranchRenameFailure"];
  };
  readonly worktreeFallbackBase: ReturnType<typeof makeWorktreeFallbackBase>;
  readonly generateBranchNameFor: ReturnType<typeof makeBranchNameGenerator>;
};

const resolveLaunchBranchName = Effect.fnUntraced(function* (input: {
  readonly deps: LaunchPreparationDeps;
  readonly preparation: PreparationInput;
  readonly workspaceRoot: string;
  readonly generatedTemporaryBranch: boolean;
}) {
  if (!input.generatedTemporaryBranch) {
    return yield* input.deps.launchBranch(input.preparation.workspaceStrategy, input.workspaceRoot);
  }
  const uuid = yield* randomUuidV4;
  let branch = buildTemporaryWorktreeBranchName(() => uuid.replaceAll("-", ""));
  const settings = yield* input.deps.serverSettings.getSettings.pipe(
    Effect.map(
      (settings) => resolveProjectSettings(settings, input.preparation.projectId).settings,
    ),
    Effect.orElseSucceed(() => null),
  );
  if (settings?.branchNamingMode === "static") {
    branch = formatGeneratedBranchName(branch.slice(-8), {
      mode: "static",
      prefix: settings.branchNamePrefix,
      instructions: "",
    });
  }
  return branch;
});

const completeLaunchWorkspace = Effect.fnUntraced(function* ({
  deps,
  trackers,
  input,
  threadId,
  runId,
  project,
  reused,
  claim,
  releaseWorkspace,
}: {
  readonly releaseWorkspace: Effect.Effect<void>;
  readonly deps: LaunchPreparationDeps;
  readonly trackers: LaunchWorkspaceTrackers;
  readonly input: PreparationInput;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly project: {
    readonly id: ProjectId;
    readonly title: string;
    readonly workspaceRoot: string;
    readonly scripts: ReadonlyArray<ProjectScript>;
  };
  readonly reused: PreparationInput["reusedWorktree"];
  readonly claim: LaunchWorkspaceClaim;
}) {
  const generatedTemporaryBranch =
    input.workspaceStrategy.type === "worktree" && input.workspaceStrategy.branch === undefined;
  let branch = yield* resolveLaunchBranchName({
    deps,
    preparation: input,
    workspaceRoot: project.workspaceRoot,
    generatedTemporaryBranch,
  });
  const provisioned = yield* provisionLaunchWorktree({
    deps: trackers.launchDeps,
    worktreeFallbackBase: trackers.worktreeFallbackBase,
    claim,
    preparation: input,
    threadId,
    runId,
    project,
    branch,
  });
  const worktreePath = provisioned.worktreePath;
  branch = provisioned.branch;

  // Do not rewrite reused worktrees; that could undo the original branch rename.
  if (reused === undefined) {
    yield* deps.threads
      .dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`${input.commandId}:workspace`),
        threadId,
        branch,
        worktreePath,
      })
      .pipe(
        Effect.mapError(deps.mapError(input, "update-thread", threadId)),
        Effect.tap(() =>
          Effect.sync(() => {
            claim.workspaceRecorded = true;
          }),
        ),
        Effect.uninterruptible,
      );
  } else {
    claim.workspaceRecorded = true;
  }

  if (worktreePath !== null && branch !== null) {
    yield* forkLaunchBranchRename({
      deps: trackers.launchDeps,
      generateBranchNameFor: trackers.generateBranchNameFor,
      preparationScope: deps.preparationScope,
      claim,
      preparation: input,
      threadId,
      runId,
      worktreePath,
      branch,
      generatedTemporaryBranch,
    });
  }
  const awaitAsyncSetup = yield* runLaunchSetupScript({
    deps: trackers.launchDeps,
    claim,
    preparation: input,
    threadId,
    runId,
    tracked: input.workspaceStrategy.type === "worktree" || reused !== undefined,
    worktreePath,
    workspaceRoot: project.workspaceRoot,
    project,
  });
  // The agent must start on the branch name the thread will show.
  if (claim.branchRename !== null) yield* Fiber.join(claim.branchRename);
  yield* deps.setupTracker.markUncancellable(threadId);
  yield* deps.setupTracker.stageStatus(threadId, "agent", "running");
  yield* Effect.gen(function* () {
    if (runId !== null)
      yield* deps.threads
        .dispatch({
          type: "prepared-run.release",
          commandId: CommandId.make(`${input.commandId}:release`),
          threadId,
          runId,
        })
        .pipe(Effect.mapError(deps.mapError(input, "release-run", threadId)));
    claim.workspaceReleased = true;
    yield* releaseWorkspace;
  }).pipe(Effect.uninterruptible);
  yield* deps.setupTracker.stageStatus(threadId, "agent", "done");
  yield* awaitAsyncSetup;
  yield* deps.setupTracker.finish(threadId, "done");
});

const prepareInBackground = Effect.fn("ThreadLaunchService.prepareInBackground")(function* ({
  deps,
  trackers,
  input,
  threadId,
  runId,
  releaseWorkspace,
}: {
  readonly releaseWorkspace: Effect.Effect<void>;
  readonly deps: LaunchPreparationDeps;
  readonly trackers: LaunchWorkspaceTrackers;
  readonly input: PreparationInput;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
}) {
  if (input.projectId === null) {
    // Native Scratch threads have no project setup scripts or Git worktrees;
    // release the prepared run immediately so the turn starts in the allocated scratch folder.
    yield* Effect.gen(function* () {
      if (runId !== null)
        yield* deps.threads
          .dispatch({
            type: "prepared-run.release",
            commandId: CommandId.make(`${input.commandId}:release`),
            threadId,
            runId,
          })
          .pipe(Effect.mapError(deps.mapError(input, "release-run", threadId)));
      yield* releaseWorkspace;
    }).pipe(Effect.uninterruptible);
    return;
  }
  const project = yield* deps.projects.getById(input.projectId).pipe(
    Effect.mapError(deps.mapError(input, "resolve-project", threadId)),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(
            deps.mapError(input, "resolve-project", threadId)("Project no longer exists."),
          ),
        onSome: Effect.succeed,
      }),
    ),
  );

  const reused = input.reusedWorktree;
  const tracked = input.workspaceStrategy.type === "worktree" || reused !== undefined;
  const claim: LaunchWorkspaceClaim = {
    createdWorktreePath: null,
    createdBranch: null,
    createdTaskFolder: null,
    setupTerminalId: null,
    workspaceRecorded: false,
    workspaceReleased: false,
    // Stop background renames before forgetting worktrees; completed renames record them again.
    branchRename: null,
  };
  if (input.workspaceStrategy.type === "worktree") {
    yield* deps.setupTracker.begin({
      threadId,
      branch: input.workspaceStrategy.branch ?? null,
      baseRef: input.workspaceStrategy.baseRef,
      stages: ["fetch", "checkout", "submodules", "setup-script", "agent"],
      fiber: yield* Effect.fiber,
    });
  } else if (reused !== undefined) {
    yield* deps.setupTracker.begin({
      threadId,
      branch: input.workspaceStrategy.branch ?? null,
      baseRef: reused.baseRef,
      stages: ["setup-script", "agent"],
      fiber: yield* Effect.fiber,
    });
  }
  yield* completeLaunchWorkspace({
    deps,
    trackers,
    input,
    threadId,
    runId,
    project,
    reused,
    claim,
    releaseWorkspace,
  }).pipe(
    Effect.onError((cause) =>
      abandonLaunchWorkspace({
        cause,
        tracked,
        claim,
        threadId,
        commandId: input.commandId,
        workspaceRoot: project.workspaceRoot,
        setupTracker: deps.setupTracker,
        terminals: deps.terminals,
        git: deps.git,
        taskFolders: deps.taskFolders,
        threads: deps.threads,
        worktreeIsShared: deps.worktreeIsShared,
      }),
    ),
  );
});

export const makeThreadLaunchPreparation = (deps: LaunchPreparationDeps) => {
  const checkWorktreeBase = makeCheckWorktreeBase(
    deps.git,
    deps.projects,
    deps.managedFolders,
    deps.receipts,
    deps.taskFolders,
  );
  const isNonGitProject = makeIsNonGitProject(deps.projects, deps.checkpointStore);
  const worktreeFallbackBase = makeWorktreeFallbackBase(deps.git);
  const failPreparedRun = makeFailPreparedRun(deps.threads);
  const generateBranchNameFor = makeBranchNameGenerator(
    deps.serverSettings,
    deps.providerRegistry,
    deps.textGeneration,
  );
  const trackers: LaunchWorkspaceTrackers = {
    launchDeps: {
      git: deps.git,
      setupTracker: deps.setupTracker,
      taskFolders: deps.taskFolders,
      threads: deps.threads,
      mapError: deps.mapError,
      setupScripts: deps.setupScripts,
      recordBranchRenameFailure: deps.recordBranchRenameFailure,
    },
    worktreeFallbackBase,
    generateBranchNameFor,
  };

  return {
    checkWorktreeBase,
    isNonGitProject,
    failPreparedRun,
    prepareInBackground: (input: PreparationInput, threadId: ThreadId, runId: RunId | null) =>
      Effect.acquireUseRelease(
        input.workspaceStrategy.type === "worktree"
          ? deps.setupTracker.holdWorkspace(threadId)
          : Effect.succeed(Effect.void),
        (releaseWorkspace) =>
          prepareInBackground({ deps, trackers, input, threadId, runId, releaseWorkspace }),
        (releaseWorkspace) => releaseWorkspace,
      ),
  };
};
