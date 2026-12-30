import {
  TaskFolderError,
  type GitCommandError,
  type ProjectTrackedFolder,
  type TaskFolder,
  type TaskFolderRepository,
} from "@exodus/contracts/workspace";
import type { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import { flattenTemporaryWorktreeBranchName, isTemporaryWorktreeBranch } from "@exodus/shared/git";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";

import type * as ServerSettings from "../../../../host/settings/serverSettings.ts";
import type * as ServerConfig from "../../../../platform/config/ServerConfig.ts";
import type * as GitVcsDriver from "../../../source-control/git/driver/GitVcsDriver.ts";
import { removeEmptyDirectory } from "../../../source-control/git/worktrees/removeEmptyDirectory.ts";
import type * as GitWorkflowService from "../../../source-control/git/workflows/GitWorkflowService.ts";
import type { WorkspaceThreadRecords } from "../../../project/store/workspaceThreadPorts.ts";
import { resolveWorktreesDirectory } from "../../leases/worktreesDirectory.ts";
import { withWorkspaceLease } from "../../leases/workspaceLease.ts";
import type * as TaskFolderStore from "../TaskFolderStore.ts";
import { isWithinRoot } from "../WorkspacePaths.ts";
import { removeTaskCheckout } from "./taskFolderLifecycle.ts";
import {
  REPOSITORY_CONCURRENCY,
  collidesBranchName,
  failTaskFolder,
  freeBranchName,
  isGitCommandError,
  isTaskFolderError,
  mappedTaskPath,
  type TaskFolderFs,
  type TaskFolderPlan,
  type TaskFolderRemoval,
} from "./taskFolderPaths.ts";

export interface TaskFolderCreationDeps {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly digest: Digest.Digest["Service"];
  readonly config: ServerConfig.ServerConfig["Service"];
  readonly settings: ServerSettings.ServerSettingsService["Service"];
  readonly git: GitWorkflowService.GitWorkflowService["Service"];
  readonly gitDriver: GitVcsDriver.GitVcsDriver["Service"];
  readonly store: TaskFolderStore.TaskFolderStore["Service"];
  readonly projections: WorkspaceThreadRecords["Service"];
  readonly fsChecks: TaskFolderFs;
  readonly branchNames: (
    cwds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<ReadonlyArray<string>>, GitCommandError>;
  readonly startsFromOrigin: (
    operation: TaskFolderError["operation"],
    projectId: ProjectId,
  ) => Effect.Effect<boolean, TaskFolderError>;
  readonly readProject: (
    operation: TaskFolderError["operation"],
    projectId: ProjectId,
  ) => Effect.Effect<
    {
      readonly workspaceRoot: string;
      readonly trackedFolders: ReadonlyArray<ProjectTrackedFolder>;
    },
    TaskFolderError
  >;
  readonly trackedFolders: (project: {
    readonly workspaceRoot: string;
    readonly trackedFolders: ReadonlyArray<ProjectTrackedFolder>;
  }) => Effect.Effect<ReadonlyArray<ProjectTrackedFolder>>;
  readonly requireTaskFolder: (
    operation: TaskFolderError["operation"],
    target: string,
  ) => Effect.Effect<TaskFolder, TaskFolderError>;
  readonly runLayoutCommand: (
    operation: TaskFolderError["operation"],
    command: string,
    taskFolder: Pick<TaskFolder, "root" | "projectRoot" | "projectPath">,
    branch: string,
    baseBranch: string | undefined,
    repositories: ReadonlyArray<string>,
  ) => Effect.Effect<unknown, TaskFolderError>;
  readonly removeLocked: (
    taskFolder: TaskFolder,
    input: {
      readonly force: boolean;
      readonly forget: boolean;
      readonly deleteBranch?: string | undefined;
    },
    keepBranchIn?: ReadonlySet<string>,
    laidOut?: boolean,
  ) => Effect.Effect<TaskFolderRemoval, TaskFolderError>;
}

export interface CreateTaskFolderInput {
  readonly plan: TaskFolderPlan;
  readonly branch: string;
  readonly projectStart: { readonly refName: string; readonly baseRefName: string };
  readonly baseBranch?: string | undefined;
  readonly startFromOrigin: boolean;
  readonly projectProgress?: GitVcsDriver.CreateWorktreeProgress;
  readonly onClaimed?: (taskFolder: TaskFolder, branch: string) => Effect.Effect<void>;
  readonly onRepository?: (progress: {
    readonly name: string;
    readonly done: number;
    readonly total: number;
  }) => Effect.Effect<void>;
}

/**
 * Where a repository's branch starts: `baseBranch` when the repository has it, else its
 * default branch. The remote commit of either when starting from origin.
 */
const repositoryStart = Effect.fn("TaskFolders.repositoryStart")(function* (
  deps: TaskFolderCreationDeps,
  cwd: string,
  startFromOrigin: boolean,
  baseBranch?: string,
) {
  // Clients send `HEAD` when no base was chosen; as a name it would match `origin/HEAD`.
  const wanted = baseBranch?.replace(/^refs\/heads\//, "").replace(/^origin\//, "");
  const defaultBranch =
    wanted !== undefined &&
    wanted !== "" &&
    wanted !== "HEAD" &&
    ((yield* deps.git.hasCommit({ cwd, refName: `refs/heads/${wanted}` })) ||
      (yield* deps.git.hasCommit({ cwd, refName: `refs/remotes/origin/${wanted}` })))
      ? wanted
      : ((yield* deps.gitDriver.resolveDefaultBranchName(cwd, "origin")) ??
        (yield* deps.git.currentBranch(cwd)));
  let baseRef = "HEAD";
  if (defaultBranch !== null) {
    if (yield* deps.git.hasCommit({ cwd, refName: `refs/heads/${defaultBranch}` }))
      baseRef = defaultBranch;
    else if (yield* deps.git.hasCommit({ cwd, refName: `refs/remotes/origin/${defaultBranch}` }))
      baseRef = `origin/${defaultBranch}`;
  }
  const remoteBase =
    startFromOrigin && baseRef !== "HEAD"
      ? yield* deps.git.fetchWorktreeBaseCommit({ cwd, refName: baseRef })
      : null;
  return remoteBase === null
    ? { refName: baseRef, baseRefName: baseRef }
    : { refName: remoteBase.commitSha, baseRefName: `refs/remotes/${remoteBase.remoteRefName}` };
});

const allocateRoot = Effect.fn("TaskFolders.allocateRoot")(function* (
  deps: TaskFolderCreationDeps,
  taskPlan: TaskFolderPlan,
  branch: string,
) {
  const { fileSystem, path } = deps;
  const parent = resolveWorktreesDirectory(
    (yield* deps.settings.getSettings.pipe(
      Effect.orElseSucceed(() => ({ worktreesDirectory: "" })),
    )).worktreesDirectory,
    deps.config.worktreesDir,
    path,
    yield* HostProcess.HomeDirectory,
    { cwd: taskPlan.anchor, platform: yield* HostProcess.Platform },
  );
  if (parent === null) {
    return yield* new TaskFolderError({
      operation: "create",
      detail:
        "The worktree location must be an absolute folder on this machine, not a drive root. Change it in Settings → Worktrees.",
    });
  }
  const hash = yield* deps.digest.digest(
    Digest.sha256,
    new TextEncoder().encode(`${taskPlan.projectId}\0${taskPlan.anchor}\0${branch}`),
  );
  // UTF-8 bytes bound UTF-16 length too, leaving room for files on Windows.
  let prefix = "";
  for (const character of branch.replace(/\//g, "-")) {
    if (Buffer.byteLength(prefix + character) > 23) break;
    prefix += character;
  }
  const base = path.join(
    parent,
    path.basename(taskPlan.anchor) || "workspace",
    `${prefix}-${Hex.encode(hash).slice(0, 16)}`,
  );
  const allocateFailed = failTaskFolder("create", "Could not create the worktree folder");
  yield* fileSystem
    .makeDirectory(path.dirname(base), { recursive: true })
    .pipe(Effect.mapError(allocateFailed));
  // Made here, not just found free: two creations on one branch must not share a folder.
  for (let suffix = 1; ; suffix++) {
    const root = suffix === 1 ? base : `${base}-${suffix}`;
    const claimed = yield* fileSystem.makeDirectory(root).pipe(
      Effect.as(true),
      Effect.catchIf(
        (cause) => cause.reason._tag === "AlreadyExists",
        () => Effect.succeed(false),
      ),
      Effect.mapError(allocateFailed),
    );
    if (claimed) return root;
  }
});

const createRepositoryWorktree = Effect.fnUntraced(function* (
  deps: TaskFolderCreationDeps,
  taskFolder: TaskFolder,
  repository: ProjectTrackedFolder,
  branch: string,
  startFromOrigin: boolean,
  baseBranch: string | undefined,
  recordBranch: <A, E>(exit: Exit.Exit<A, E>) => Effect.Effect<void>,
) {
  const worktreePath = mappedTaskPath(deps.path, taskFolder, repository.path);
  // The project's own checkout (a post-checkout hook, say) already provided this repository.
  // A link counts even to an empty folder: Git would write the worktree through it.
  if (
    Option.isSome(yield* deps.fileSystem.readLink(worktreePath).pipe(Effect.option)) ||
    (yield* deps.fsChecks.occupied(worktreePath))
  )
    return null;
  yield* deps.fileSystem.makeDirectory(deps.path.dirname(worktreePath), { recursive: true });
  const start = yield* repositoryStart(deps, repository.path, startFromOrigin, baseBranch);
  yield* deps.git
    .createWorktree({
      cwd: repository.path,
      refName: start.refName,
      newRefName: branch,
      baseRefName: start.baseRefName,
      path: worktreePath,
    })
    .pipe(Effect.onExit(recordBranch));
  return {
    repository: {
      repositoryPath: repository.path,
      worktreePath,
      name: repository.name,
    } satisfies TaskFolderRepository,
    fromOrigin: start.refName !== start.baseRefName,
  };
});

const createWithLayout = Effect.fnUntraced(function* (
  deps: TaskFolderCreationDeps,
  input: CreateTaskFolderInput,
  empty: TaskFolder,
  branch: string,
  layoutCommand: string,
  checkedOutFrom: ReadonlyArray<string>,
  created: TaskFolderRepository[],
  hadBranch: Set<string>,
  setBranchMadeIn: (paths: string[]) => void,
  current: () => TaskFolder,
) {
  const { path, store, fsChecks } = deps;
  const taskPlan = input.plan;
  const listFailed = failTaskFolder("create", "Could not list branches");
  const before = yield* deps.branchNames(checkedOutFrom).pipe(Effect.mapError(listFailed));
  for (const [index, repositoryPath] of checkedOutFrom.entries()) {
    if (before[index]!.includes(branch)) hadBranch.add(repositoryPath);
  }
  setBranchMadeIn(checkedOutFrom.filter((repositoryPath) => !hadBranch.has(repositoryPath)));
  const ran = yield* Effect.exit(
    deps.runLayoutCommand(
      "create",
      layoutCommand,
      empty,
      branch,
      input.baseBranch,
      taskPlan.repositories.map((repository) => repository.path),
    ),
  );
  // Whatever the command checked out where a repository belongs is the thread's. Adopted
  // even when the command failed, so the rollback removes it instead of leaking it.
  const refused: string[] = [];
  for (const repositoryPath of taskPlan.trackedRepositories) {
    const checkout = { repositoryPath, worktreePath: mappedTaskPath(path, empty, repositoryPath) };
    if (!(yield* fsChecks.isRepository(checkout.worktreePath))) continue;
    const reason = yield* fsChecks.unadoptable(checkout, branch);
    if (reason === null) created.push({ ...checkout, name: path.basename(repositoryPath) });
    else refused.push(reason);
  }
  if (Exit.isFailure(ran)) return yield* Effect.failCause(ran.cause);
  if (!(yield* fsChecks.exists(empty.projectPath))) {
    return yield* new TaskFolderError({
      operation: "create",
      detail: `The project's worktree layout command left no folder at ${empty.projectPath}.`,
    });
  }
  if (taskPlan.projectIsRepository && (yield* fsChecks.isRepository(empty.projectPath))) {
    const reason = yield* fsChecks.unadoptable(
      { repositoryPath: taskPlan.projectRoot, worktreePath: empty.projectPath },
      branch,
    );
    if (reason !== null) refused.push(reason);
  }
  if (refused.length > 0) {
    return yield* new TaskFolderError({
      operation: "create",
      detail: `The project's worktree layout command must make each checkout with git worktree add on the thread's branch: ${refused.join("; ")}.`,
    });
  }
  const taskFolder: TaskFolder = {
    ...current(),
    projectIsWorktree:
      taskPlan.projectIsRepository && (yield* fsChecks.isRepository(empty.projectPath)),
  };
  yield* store.put(taskFolder);
  return { taskFolder, branch, laidOutByProject: true, repositoriesStartedFromOrigin: false };
});

const createStandard = Effect.fnUntraced(function* (
  deps: TaskFolderCreationDeps,
  input: CreateTaskFolderInput,
  empty: TaskFolder,
  branch: string,
  created: TaskFolderRepository[],
  recordBranch: (cwd: string) => <A, E>(exit: Exit.Exit<A, E>) => Effect.Effect<void>,
  current: () => TaskFolder,
) {
  const { fileSystem, path, git, store, fsChecks } = deps;
  const taskPlan = input.plan;
  if (taskPlan.projectIsRepository) {
    yield* fileSystem.makeDirectory(path.dirname(empty.projectPath), { recursive: true });
    yield* git
      .createWorktree(
        {
          cwd: taskPlan.projectRoot,
          refName: input.projectStart.refName,
          newRefName: branch,
          baseRefName: input.projectStart.baseRefName,
          path: empty.projectPath,
        },
        input.projectProgress === undefined ? {} : { progress: input.projectProgress },
      )
      .pipe(Effect.onExit(recordBranch(taskPlan.projectRoot)));
  } else {
    yield* fsChecks.linkFolder(
      taskPlan.projectRoot,
      empty.projectPath,
      taskPlan.trackedRepositories,
    );
  }
  let finished = 0;
  let repositoriesStartedFromOrigin = false;
  // Whatever the project put at a skipped path also stands for the repositories inside it.
  const skipped: string[] = [];
  // A repository inside another waits for the one that holds it.
  const levels = Map.groupBy(
    taskPlan.repositories,
    (repository) =>
      taskPlan.repositories.filter(
        (other) =>
          other.path !== repository.path && isWithinRoot(path, repository.path, other.path),
      ).length,
  );
  for (const level of [...levels.keys()].toSorted((left, right) => left - right)) {
    // Every checkout runs to its end: one stopped halfway is registered in its repository
    // without being known here, so nothing would remove it.
    const exits = yield* Effect.forEach(
      levels.get(level)!,
      (repository) =>
        (skipped.some((outer) => isWithinRoot(path, repository.path, outer))
          ? Effect.succeed(null)
          : createRepositoryWorktree(
              deps,
              empty,
              repository,
              branch,
              input.startFromOrigin,
              input.baseBranch,
              recordBranch(repository.path),
            )
        ).pipe(
          Effect.tap((worktree) =>
            Effect.suspend(() => {
              finished += 1;
              if (worktree === null) skipped.push(repository.path);
              else {
                created.push(worktree.repository);
                repositoriesStartedFromOrigin ||= worktree.fromOrigin;
              }
              return (
                input.onRepository?.({
                  name: repository.name,
                  done: finished,
                  total: taskPlan.repositories.length,
                }) ?? Effect.void
              );
            }),
          ),
          Effect.mapError(
            failTaskFolder("create", `Could not create the ${repository.name} worktree`),
          ),
          Effect.exit,
        ),
      { concurrency: REPOSITORY_CONCURRENCY },
    ).pipe(Effect.uninterruptible);
    const failed = exits.find(Exit.isFailure);
    if (failed !== undefined) return yield* Effect.failCause(failed.cause);
  }
  const taskFolder = current();
  yield* store.put(taskFolder);
  return { taskFolder, branch, laidOutByProject: false, repositoriesStartedFromOrigin };
});

const rollbackCreatedFolder = (
  deps: TaskFolderCreationDeps,
  folder: TaskFolder,
  branch: string,
  hadBranch: ReadonlySet<string>,
  layoutStarted: boolean,
  checkedOutFrom: ReadonlyArray<string>,
  branchMadeIn: ReadonlyArray<string>,
) =>
  // Recorded first: a checkout the rollback cannot remove must still be known afterwards.
  deps.store.put(folder).pipe(
    Effect.ignoreCause({ log: true }),
    Effect.andThen(
      deps.removeLocked(
        folder,
        { force: true, forget: true, deleteBranch: branch },
        hadBranch,
        layoutStarted,
      ),
    ),
    Effect.tap(({ kept }) =>
      kept.length === 0
        ? Effect.void
        : Effect.logWarning("A failed task folder was not fully removed", {
            root: folder.root,
            kept,
          }),
    ),
    Effect.ignoreCause({ log: true }),
    // A checkout the layout command made and this service refused was deleted as files.
    Effect.andThen(
      Effect.forEach(
        checkedOutFrom,
        (cwd) => deps.git.pruneWorktrees({ cwd }).pipe(Effect.ignoreCause({ log: true })),
        { concurrency: REPOSITORY_CONCURRENCY, discard: true },
      ),
    ),
    // Only now that no checkout is registered on it; most went with their checkout.
    Effect.andThen(
      Effect.forEach(
        branchMadeIn,
        (cwd) =>
          deps.git.deleteLocalBranch({ cwd, refName: branch, force: true }).pipe(Effect.ignore),
        { concurrency: REPOSITORY_CONCURRENCY, discard: true },
      ),
    ),
  );

const resolveTargetBranch = Effect.fnUntraced(function* (
  deps: TaskFolderCreationDeps,
  taskPlan: TaskFolderPlan,
  requestedBranch: string,
) {
  const listFailed = failTaskFolder("create", "Could not list branches");
  const names = yield* deps
    .branchNames(taskPlan.repositories.map((repository) => repository.path))
    .pipe(Effect.mapError(listFailed));
  const projectNames = taskPlan.projectIsRepository
    ? yield* deps.git.listLocalBranchNames(taskPlan.projectRoot).pipe(Effect.mapError(listFailed))
    : [];
  // A temporary name nests under its prefix, which a repository may hold as a branch.
  const requested =
    isTemporaryWorktreeBranch(requestedBranch) &&
    [...names, projectNames].some((list) =>
      list.some((existing) => requestedBranch.startsWith(`${existing}/`)),
    )
      ? flattenTemporaryWorktreeBranchName(requestedBranch)
      : requestedBranch;
  // A name the project folder already has is Git's to refuse, as for a single worktree.
  const branch = projectNames.some((existing) => collidesBranchName(existing, requested))
    ? requested
    : yield* freeBranchName("create", requested, [...names, projectNames]);
  return { names, projectNames, branch };
});

const createTaskFolder = Effect.fn("TaskFolders.create")(function* (
  deps: TaskFolderCreationDeps,
  input: CreateTaskFolderInput,
) {
  const taskPlan = input.plan;
  const { names, projectNames, branch } = yield* resolveTargetBranch(deps, taskPlan, input.branch);
  const root = yield* allocateRoot(deps, taskPlan, branch);
  const empty: TaskFolder = {
    root,
    projectId: taskPlan.projectId,
    projectRoot: taskPlan.projectRoot,
    anchor: taskPlan.anchor,
    projectPath: deps.path.join(root, deps.path.relative(taskPlan.anchor, taskPlan.projectRoot)),
    projectIsWorktree: taskPlan.projectIsRepository,
    repositories: [],
  };
  const created: TaskFolderRepository[] = [];
  const current = (): TaskFolder => ({ ...empty, repositories: [...created] });
  const checkedOutFrom = [
    ...(taskPlan.projectIsRepository ? [taskPlan.projectRoot] : []),
    ...taskPlan.trackedRepositories,
  ];
  const hadBranch = new Set<string>();
  let layoutStarted = false;
  const branchMissingIn = new Set([
    ...taskPlan.repositories
      .filter((_, index) => !names[index]!.includes(branch))
      .map((repository) => repository.path),
    ...(taskPlan.projectIsRepository && !projectNames.includes(branch)
      ? [taskPlan.projectRoot]
      : []),
  ]);
  let branchMadeIn: string[] = [];
  const recordBranch =
    (cwd: string) =>
    <A, E>(exit: Exit.Exit<A, E>) =>
      Effect.sync(() => {
        const refused =
          Exit.isFailure(exit) &&
          exit.cause.reasons.some(
            (reason) =>
              Cause.isFailReason(reason) &&
              isGitCommandError(reason.error) &&
              reason.error.operation === "GitVcsDriver.createWorktree.createBranch",
          );
        if (branchMissingIn.has(cwd) && !refused) branchMadeIn.push(cwd);
      });
  return yield* Effect.gen(function* () {
    yield* deps.fileSystem.makeDirectory(root, { recursive: true });
    // Recorded before any checkout, so an interrupted creation is still found and removed.
    yield* deps.store.put(empty);
    if (input.onClaimed !== undefined) yield* input.onClaimed(empty, branch);
    const layout = yield* deps.fsChecks.worktreeLayout(taskPlan.projectRoot);
    if (layout !== null) {
      layoutStarted = true;
      return yield* createWithLayout(
        deps,
        input,
        empty,
        branch,
        layout.create,
        checkedOutFrom,
        created,
        hadBranch,
        (paths) => {
          branchMadeIn = paths;
        },
        current,
      );
    }
    return yield* createStandard(deps, input, empty, branch, created, recordBranch, current);
  }).pipe(
    Effect.onError(() =>
      rollbackCreatedFolder(
        deps,
        current(),
        branch,
        hadBranch,
        layoutStarted,
        checkedOutFrom,
        branchMadeIn,
      ),
    ),
    Effect.mapError((cause) =>
      isTaskFolderError(cause)
        ? cause
        : failTaskFolder("create", "Could not create the worktrees")(cause),
    ),
  );
});

const mountAddedRepository = Effect.fnUntraced(function* (
  deps: TaskFolderCreationDeps,
  found: TaskFolder,
  recordedBranch: string,
  repositoryInput: string,
  startFromOrigin: boolean,
) {
  const { fileSystem, path, git, store, fsChecks } = deps;
  const refuse = (detail: string) => new TaskFolderError({ operation: "add-repository", detail });
  // Read again under the lease: another add may have landed.
  const taskFolder = yield* deps.requireTaskFolder("add-repository", found.root);
  // The thread's record lags a rename of its branch, so a checkout says which one it is.
  const checkedOut = taskFolder.projectIsWorktree
    ? taskFolder.projectPath
    : taskFolder.repositories[0]?.worktreePath;
  const branch =
    (checkedOut === undefined
      ? null
      : yield* git.currentBranch(checkedOut).pipe(Effect.orElseSucceed(() => null))) ??
    recordedBranch;
  const project = yield* deps.readProject("add-repository", taskFolder.projectId);
  const repositoryPath = path.resolve(repositoryInput);
  const folder = (yield* deps.trackedFolders(project)).find(
    (candidate) => path.resolve(candidate.path) === repositoryPath,
  );
  if (folder === undefined)
    return yield* refuse(`"${repositoryInput}" is not a tracked folder of the project.`);
  if (!(yield* fsChecks.isRepository(repositoryPath)))
    return yield* refuse(`"${repositoryInput}" is not a Git repository.`);
  if (yield* fsChecks.isSubmodule(repositoryPath))
    return yield* refuse(`${folder.name} is a submodule, so it comes with its repository.`);
  if (taskFolder.repositories.some((entry) => entry.repositoryPath === repositoryPath))
    return yield* refuse(`${folder.name} already has a worktree in this thread.`);
  if (!isWithinRoot(path, repositoryPath, taskFolder.anchor))
    return yield* refuse(
      `${folder.name} lies outside the folders this thread's worktree was laid out for. Start a new worktree thread to include it.`,
    );
  const worktreePath = mappedTaskPath(path, taskFolder, repositoryPath);
  const insideLinkedProject =
    !taskFolder.projectIsWorktree &&
    isWithinRoot(path, repositoryPath, taskFolder.projectRoot) &&
    repositoryPath !== taskFolder.projectRoot;
  const wasLinked =
    insideLinkedProject &&
    Option.isSome(yield* fileSystem.readLink(worktreePath).pipe(Effect.option));
  const opened = insideLinkedProject
    ? yield* fsChecks
        .openLinkedPath(
          taskFolder.projectRoot,
          taskFolder.projectPath,
          path.relative(taskFolder.projectRoot, repositoryPath),
        )
        .pipe(Effect.mapError(failTaskFolder("add-repository", "Could not prepare the folder")))
    : true;
  if (!opened || (yield* fsChecks.occupied(worktreePath)))
    return yield* refuse(`${worktreePath} already holds files, so no worktree can go there.`);
  // The link the worktree took the place of comes back when the worktree does not stay.
  const relink = wasLinked
    ? removeEmptyDirectory(worktreePath).pipe(
        Effect.ignore,
        Effect.andThen(fileSystem.symlink(repositoryPath, worktreePath)),
        Effect.ignoreCause({ log: true }),
      )
    : Effect.void;
  const existing = (yield* git
    .listLocalBranchNames(repositoryPath)
    .pipe(Effect.mapError(failTaskFolder("add-repository", "Could not list branches")))).includes(
    branch,
  );
  yield* Effect.gen(function* () {
    yield* fileSystem.makeDirectory(path.dirname(worktreePath), { recursive: true });
    if (existing) {
      yield* git.createWorktree({ cwd: repositoryPath, refName: branch, path: worktreePath });
    } else {
      const start = yield* repositoryStart(deps, repositoryPath, startFromOrigin);
      yield* git.createWorktree({
        cwd: repositoryPath,
        refName: start.refName,
        newRefName: branch,
        baseRefName: start.baseRefName,
        path: worktreePath,
      });
    }
  }).pipe(
    Effect.onError(() => relink),
    Effect.mapError(
      failTaskFolder("add-repository", `Could not create the ${folder.name} worktree`),
    ),
  );
  const updated: TaskFolder = {
    ...taskFolder,
    repositories: [...taskFolder.repositories, { repositoryPath, worktreePath, name: folder.name }],
  };
  yield* store
    .put(updated)
    .pipe(
      Effect.onError(() =>
        removeTaskCheckout(
          git,
          { repositoryPath, worktreePath },
          true,
          existing ? undefined : branch,
        ).pipe(Effect.ignoreCause({ log: true }), Effect.andThen(relink)),
      ),
    );
  return updated;
});

const addRepositoryFor = Effect.fn("TaskFolders.addRepository")(function* (
  deps: TaskFolderCreationDeps,
  input: {
    readonly threadId: ThreadId;
    readonly repositoryPath: string;
    readonly startFromOrigin?: boolean | undefined;
  },
) {
  const thread = yield* deps.projections
    .getThreadShell(input.threadId)
    .pipe(Effect.mapError(failTaskFolder("add-repository", "Could not read the thread")));
  if (
    thread === null ||
    thread.projectId === null ||
    thread.worktreePath === null ||
    thread.branch === null
  ) {
    return yield* new TaskFolderError({
      operation: "add-repository",
      detail: "This thread does not work in a worktree.",
    });
  }
  const startFromOrigin =
    input.startFromOrigin ?? (yield* deps.startsFromOrigin("add-repository", thread.projectId));
  const found = yield* deps.requireTaskFolder("add-repository", thread.worktreePath);
  // The same lease storage cleanup and file rewind take: the thread's worktree path.
  return yield* withWorkspaceLease(
    deps.path.resolve(found.projectPath),
    mountAddedRepository(deps, found, thread.branch, input.repositoryPath, startFromOrigin),
  );
});

export const makeTaskFolderCreation = (deps: TaskFolderCreationDeps) => ({
  create: (input: CreateTaskFolderInput) => createTaskFolder(deps, input),
  addRepository: (input: {
    readonly threadId: ThreadId;
    readonly repositoryPath: string;
    readonly startFromOrigin?: boolean | undefined;
  }) => addRepositoryFor(deps, input),
});
