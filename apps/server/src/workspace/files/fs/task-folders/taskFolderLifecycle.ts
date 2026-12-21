import {
  TaskFolderError,
  type GitCommandError,
  type TaskFolder,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

import type * as GitWorkflowService from "../../../source-control/git/workflows/GitWorkflowService.ts";
import type * as TaskFolderStore from "../TaskFolderStore.ts";
import { isWithinRoot } from "../WorkspacePaths.ts";
import {
  REPOSITORY_CONCURRENCY,
  failTaskFolder,
  failureDetail,
  freeBranchName,
  pathDepth,
  type TaskFolderCheckout,
  type TaskFolderFs,
  type TaskFolderRemoval,
} from "./taskFolderPaths.ts";

export interface TaskFolderLifecycleDeps {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly git: GitWorkflowService.GitWorkflowService["Service"];
  readonly store: TaskFolderStore.TaskFolderStore["Service"];
  readonly fsChecks: TaskFolderFs;
  readonly branchNames: (
    cwds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<ReadonlyArray<string>>, GitCommandError>;
  readonly runLayoutCommand: (
    operation: TaskFolderError["operation"],
    command: string,
    taskFolder: Pick<TaskFolder, "root" | "projectRoot" | "projectPath">,
    branch: string,
    baseBranch: string | undefined,
    repositories: ReadonlyArray<string>,
  ) => Effect.Effect<unknown, TaskFolderError>;
  readonly readProject: (
    operation: TaskFolderError["operation"],
    projectId: TaskFolder["projectId"],
  ) => Effect.Effect<
    {
      readonly workspaceRoot: string;
      readonly trackedFolders: ReadonlyArray<{ readonly name: string; readonly path: string }>;
    },
    TaskFolderError
  >;
  readonly trackedFolders: (project: {
    readonly workspaceRoot: string;
    readonly trackedFolders: ReadonlyArray<{ readonly name: string; readonly path: string }>;
  }) => Effect.Effect<ReadonlyArray<{ readonly name: string; readonly path: string }>>;
  readonly requireTaskFolder: (
    operation: TaskFolderError["operation"],
    target: string,
  ) => Effect.Effect<TaskFolder, TaskFolderError>;
}

export const removeTaskCheckout = Effect.fnUntraced(function* (
  git: GitWorkflowService.GitWorkflowService["Service"],
  checkout: TaskFolderCheckout,
  force: boolean,
  deleteBranch: string | undefined,
) {
  yield* git.removeWorktree({
    cwd: checkout.repositoryPath,
    path: checkout.worktreePath,
    force,
  });
  if (deleteBranch !== undefined) {
    yield* git
      .deleteLocalBranch({ cwd: checkout.repositoryPath, refName: deleteBranch, force: true })
      .pipe(Effect.ignoreCause({ log: true }));
  }
});

interface RemoveTaskFolderInput {
  readonly force: boolean;
  readonly forget: boolean;
  readonly deleteBranch?: string | undefined;
  readonly inspect?: (
    checkout: TaskFolderCheckout,
  ) => Effect.Effect<{ readonly keep: string | null; readonly force: boolean }>;
}

const runTeardownLayout = Effect.fnUntraced(function* (
  deps: TaskFolderLifecycleDeps,
  taskFolder: TaskFolder,
  input: RemoveTaskFolderInput,
  verdicts: Map<string, { readonly keep: string | null; readonly force: boolean }>,
  verdict: (
    checkout: TaskFolderCheckout,
  ) => Effect.Effect<{ readonly keep: string | null; readonly force: boolean }>,
) {
  // The project's own teardown goes first; what it leaves is removed below as usual. Only when
  // every checkout may go: the command cannot be told which ones to keep.
  const layout = yield* deps.fsChecks.worktreeLayout(taskFolder.projectRoot);
  if (layout?.remove === undefined) return;
  const checkouts = [
    ...taskFolder.repositories,
    ...(taskFolder.projectIsWorktree
      ? [{ worktreePath: taskFolder.projectPath, repositoryPath: taskFolder.projectRoot }]
      : []),
  ];
  for (const checkout of checkouts) {
    if (!(yield* deps.fsChecks.exists(checkout.worktreePath))) continue;
    if ((yield* verdict(checkout)).keep !== null) return;
  }
  yield* deps
    .runLayoutCommand(
      "remove",
      layout.remove,
      taskFolder,
      input.deleteBranch ?? "",
      undefined,
      taskFolder.repositories.map((repository) => repository.repositoryPath),
    )
    .pipe(Effect.ignoreCause({ log: true }));
  // The command took its time: what it left is looked at again before it is removed.
  verdicts.clear();
});

const cleanupProjectPath = Effect.fnUntraced(function* (
  deps: TaskFolderLifecycleDeps,
  taskFolder: TaskFolder,
  input: RemoveTaskFolderInput,
  kept: ReadonlyArray<{ readonly path: string; readonly reason: string }>,
  removeOne: (checkout: TaskFolderCheckout) => Effect.Effect<boolean>,
) {
  const projectPath = taskFolder.projectPath;
  const projectHoldsKept = kept.some((entry) => isWithinRoot(deps.path, entry.path, projectPath));
  if (taskFolder.projectIsWorktree) {
    if (projectHoldsKept) {
      if (yield* deps.fsChecks.exists(projectPath)) {
        return {
          keptEntry: { path: projectPath, reason: "holds a repository that was kept" },
          removedPath: null,
        };
      }
      return { keptEntry: null, removedPath: null };
    }
    yield* removeOne({ worktreePath: projectPath, repositoryPath: taskFolder.projectRoot });
    return { keptEntry: null, removedPath: null };
  }
  if (projectHoldsKept) return { keptEntry: null, removedPath: null };
  // A folder that stays keeps its links: restoring relinks only a folder that is gone.
  let projectGone = yield* deps.fsChecks.holdsOnlyLinks(projectPath).pipe(
    Effect.flatMap((onlyLinks) =>
      onlyLinks ? deps.fsChecks.removeLinks(projectPath) : Effect.succeed(false),
    ),
    Effect.orElseSucceed(() => false),
  );
  if (!projectGone && input.force && input.inspect === undefined) {
    // Forced: what is left are files the thread wrote beside the links.
    projectGone = yield* deps.fileSystem.remove(projectPath, { recursive: true, force: true }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  }
  return projectGone
    ? { keptEntry: null, removedPath: projectPath }
    : {
        keptEntry: { path: projectPath, reason: "has files that exist only in this folder" },
        removedPath: null,
      };
});

const removeLockedFor = Effect.fn("TaskFolders.remove")(function* (
  deps: TaskFolderLifecycleDeps,
  taskFolder: TaskFolder,
  input: RemoveTaskFolderInput,
  /** Repositories whose `deleteBranch` is not this folder's to delete. */
  keepBranchIn: ReadonlySet<string> = new Set(),
  /** False when the folder never got as far as its layout command: nothing to tear down. */
  laidOut = true,
) {
  const { fileSystem, path, git, store, fsChecks } = deps;
  const removed: string[] = [];
  const kept: Array<{ path: string; reason: string }> = [];
  let remaining = taskFolder.repositories;
  const verdicts = new Map<string, { readonly keep: string | null; readonly force: boolean }>();
  const verdict = Effect.fnUntraced(function* (checkout: TaskFolderCheckout) {
    const known = verdicts.get(checkout.worktreePath);
    if (known !== undefined) return known;
    const decided =
      input.inspect === undefined
        ? { keep: null, force: input.force }
        : yield* input.inspect(checkout);
    verdicts.set(checkout.worktreePath, decided);
    return decided;
  });
  if (laidOut) yield* runTeardownLayout(deps, taskFolder, input, verdicts, verdict);
  const removeOne = Effect.fnUntraced(function* (checkout: TaskFolderCheckout) {
    if (!(yield* fsChecks.exists(checkout.worktreePath))) {
      yield* git
        .pruneWorktrees({ cwd: checkout.repositoryPath })
        .pipe(Effect.ignoreCause({ log: true }));
      return true;
    }
    const { keep, force } = yield* verdict(checkout);
    if (keep !== null) {
      kept.push({ path: checkout.worktreePath, reason: keep });
      return false;
    }
    return yield* removeTaskCheckout(
      git,
      checkout,
      force,
      keepBranchIn.has(checkout.repositoryPath) ? undefined : input.deleteBranch,
    ).pipe(
      Effect.as(true),
      Effect.tap(() => Effect.sync(() => removed.push(checkout.worktreePath))),
      Effect.catch((cause) =>
        Effect.sync(() => {
          kept.push({ path: checkout.worktreePath, reason: failureDetail(cause) });
          return false;
        }),
      ),
    );
  });
  // Children first: a worktree nested in another must go before the one that holds it.
  for (const repository of taskFolder.repositories.toSorted(
    (left, right) => pathDepth(path, right.worktreePath) - pathDepth(path, left.worktreePath),
  )) {
    if (kept.some((entry) => isWithinRoot(path, entry.path, repository.worktreePath))) {
      kept.push({ path: repository.worktreePath, reason: "holds a repository that was kept" });
      continue;
    }
    if (!(yield* removeOne(repository))) continue;
    remaining = remaining.filter((entry) => entry.worktreePath !== repository.worktreePath);
    // After each one, so a crash leaves a record that matches the disk.
    if (input.forget) yield* store.put({ ...taskFolder, repositories: remaining });
  }
  const projectResult = yield* cleanupProjectPath(deps, taskFolder, input, kept, removeOne);
  if (projectResult.keptEntry !== null) kept.push(projectResult.keptEntry);
  if (projectResult.removedPath !== null) removed.push(projectResult.removedPath);
  if (kept.length === 0) {
    let rootGone = yield* fsChecks
      .removeLinks(taskFolder.root)
      .pipe(Effect.orElseSucceed(() => false));
    if (!rootGone && input.force && input.inspect === undefined) {
      rootGone = yield* fileSystem.remove(taskFolder.root, { recursive: true, force: true }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
    }
    if (!rootGone) {
      kept.push({ path: taskFolder.root, reason: "has files that exist only in this folder" });
    } else if (input.forget) yield* store.remove(taskFolder.root);
  }
  return { removed, kept } satisfies TaskFolderRemoval;
});

const renameBranchFor = Effect.fn("TaskFolders.renameBranch")(function* (
  deps: TaskFolderLifecycleDeps,
  input: {
    readonly root: string;
    readonly oldBranch: string;
    readonly newBranch: string;
    readonly exactName?: boolean;
  },
) {
  const taskFolder = yield* deps.requireTaskFolder("create", input.root);
  const cwds = [
    ...(taskFolder.projectIsWorktree ? [taskFolder.projectPath] : []),
    ...taskFolder.repositories.map((repository) => repository.worktreePath),
  ];
  if (cwds.length === 0 || input.oldBranch === input.newBranch) return { branch: input.oldBranch };
  const renameFailed = failTaskFolder("create", "Could not rename the branch");
  const branch =
    input.exactName === true
      ? input.newBranch
      : yield* freeBranchName(
          "create",
          input.newBranch,
          (yield* deps.branchNames(cwds).pipe(Effect.mapError(renameFailed))).map((list) =>
            list.filter((existing) => existing !== input.oldBranch),
          ),
        );
  const renamed: string[] = [];
  yield* Effect.forEach(
    cwds,
    (cwd) =>
      deps.git
        .renameBranch({ cwd, oldBranch: input.oldBranch, newBranch: branch, exactName: true })
        .pipe(Effect.tap(() => Effect.sync(() => renamed.push(cwd)))),
    { discard: true },
  ).pipe(
    // One name everywhere or the old one everywhere.
    Effect.onError(() =>
      Effect.forEach(
        renamed,
        (cwd) =>
          deps.git
            .renameBranch({ cwd, oldBranch: branch, newBranch: input.oldBranch, exactName: true })
            .pipe(Effect.ignoreCause({ log: true })),
        { discard: true },
      ),
    ),
    Effect.mapError(renameFailed),
  );
  return { branch };
});

const restoreFor = Effect.fn("TaskFolders.restore")(function* <E>(
  deps: TaskFolderLifecycleDeps,
  {
    taskFolder,
    branch,
    recreate,
  }: {
    readonly taskFolder: TaskFolder;
    readonly branch: string;
    readonly recreate: (checkout: TaskFolderCheckout) => Effect.Effect<void, E>;
  },
): Effect.fn.Return<void, TaskFolderError | E> {
  const { fileSystem, path, fsChecks } = deps;
  const restoreFailed = failTaskFolder("create", "Could not restore the worktrees");
  // A project that lays its own folder out rebuilds it; whatever is still missing after that
  // comes back as a plain checkout below.
  const layout = yield* fsChecks.worktreeLayout(taskFolder.projectRoot);
  const present = yield* Effect.forEach(
    [taskFolder.projectPath, ...taskFolder.repositories.map((entry) => entry.worktreePath)],
    fsChecks.exists,
  );
  if (layout !== null && present.includes(false)) {
    yield* fileSystem
      .makeDirectory(taskFolder.root, { recursive: true })
      .pipe(Effect.mapError(restoreFailed));
    yield* deps
      .runLayoutCommand(
        "create",
        layout.create,
        taskFolder,
        branch,
        undefined,
        taskFolder.repositories.map((repository) => repository.repositoryPath),
      )
      .pipe(Effect.ignoreCause({ log: true }));
  }
  const recreateMissing = Effect.fnUntraced(function* (checkout: TaskFolderCheckout) {
    if (yield* fsChecks.isRepository(checkout.worktreePath)) {
      // Another checkout in its place is not the thread's: resuming there would work on it.
      if ((yield* fsChecks.linkedGitDir(checkout)) !== null) return;
      return yield* new TaskFolderError({
        operation: "create",
        detail: `${checkout.worktreePath} holds a checkout that is not a worktree of ${checkout.repositoryPath}. Move it away to restore the thread's worktree.`,
      });
    }
    yield* fileSystem
      .makeDirectory(path.dirname(checkout.worktreePath), { recursive: true })
      .pipe(Effect.mapError(restoreFailed));
    yield* recreate(checkout);
  });
  if (taskFolder.projectIsWorktree) {
    yield* recreateMissing({
      worktreePath: taskFolder.projectPath,
      repositoryPath: taskFolder.projectRoot,
    });
  } else if (!(yield* fsChecks.exists(taskFolder.projectPath))) {
    const project = yield* deps.readProject("create", taskFolder.projectId);
    const tracked = yield* Effect.filter(
      (yield* deps.trackedFolders(project)).map((folder) => path.resolve(folder.path)),
      fsChecks.isRepository,
    );
    // A recorded repository the project no longer tracks still gets its worktree, never a link.
    yield* fsChecks
      .linkFolder(taskFolder.projectRoot, taskFolder.projectPath, [
        ...tracked,
        ...taskFolder.repositories.map((repository) => repository.repositoryPath),
      ])
      .pipe(Effect.mapError(restoreFailed));
  }
  for (const repository of taskFolder.repositories.toSorted(
    (left, right) => pathDepth(path, left.worktreePath) - pathDepth(path, right.worktreePath),
  )) {
    yield* recreateMissing(repository);
  }
});

export const makeTaskFolderLifecycle = (deps: TaskFolderLifecycleDeps) => ({
  removeLocked: (
    taskFolder: TaskFolder,
    input: RemoveTaskFolderInput,
    keepBranchIn?: ReadonlySet<string>,
    laidOut?: boolean,
  ) => removeLockedFor(deps, taskFolder, input, keepBranchIn, laidOut),
  renameBranch: (input: {
    readonly root: string;
    readonly oldBranch: string;
    readonly newBranch: string;
    readonly exactName?: boolean;
  }) => renameBranchFor(deps, input),
  restore: <E>(input: {
    readonly taskFolder: TaskFolder;
    readonly branch: string;
    readonly recreate: (checkout: TaskFolderCheckout) => Effect.Effect<void, E>;
  }) => restoreFor(deps, input),
  concurrency: REPOSITORY_CONCURRENCY,
});
