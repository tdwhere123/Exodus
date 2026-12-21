import {
  TASK_FOLDER_DEFAULT_REPOSITORIES_MAX,
  TaskFolderError,
  type ProjectTrackedFolder,
  type TaskFolder,
  type VcsCreateWorktreeInput,
  type VcsCreateWorktreeResult,
} from "@exodus/contracts/workspace";
import type { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import * as ProjectStore from "../../project/store/ProjectStore.ts";
import { WorkspaceThreadRecords } from "../../project/store/workspaceThreadPorts.ts";
import * as GitVcsDriver from "../../source-control/git/driver/GitVcsDriver.ts";
import * as VcsProcess from "../../source-control/git/driver/VcsProcess.ts";
import * as GitWorkflowService from "../../source-control/git/workflows/GitWorkflowService.ts";
import * as TaskFolderStore from "./TaskFolderStore.ts";
import { projectFolders } from "./WorkspaceFolders.ts";
import { makeTaskFolderCreation } from "./task-folders/taskFolderCreation.ts";
import { makeTaskFolderLifecycle } from "./task-folders/taskFolderLifecycle.ts";
import {
  LAYOUT_COMMAND_TIMEOUT_MS,
  REPOSITORY_CONCURRENCY,
  commonAncestor,
  failTaskFolder,
  layoutAnchor,
  makeTaskFolderFs,
  type TaskFolderCheckout,
  type TaskFolderPlan,
  type TaskFolderRemoval,
} from "./task-folders/taskFolderPaths.ts";

export { commonAncestor, layoutAnchor, type TaskFolderPlan };

export class TaskFolders extends Context.Service<
  TaskFolders,
  {
    /**
     * Null when the project tracks no Git folder: its worktree is then a single checkout, made as
     * it always was. Omitted `repositories` selects every tracked Git folder up to
     * `TASK_FOLDER_DEFAULT_REPOSITORIES_MAX`, and none beyond that.
     */
    readonly plan: (input: {
      readonly projectId: ProjectId;
      readonly repositories?: ReadonlyArray<{ readonly path: string }> | undefined;
    }) => Effect.Effect<TaskFolderPlan | null, TaskFolderError>;
    /**
     * Creates the folder and every worktree on one branch name, which is `branch` unless a
     * selected repository already has it. A failure removes what this call created.
     */
    readonly create: (input: {
      readonly plan: TaskFolderPlan;
      readonly branch: string;
      /** Where the project folder's branch starts; unused when it is not a repository. */
      readonly projectStart: { readonly refName: string; readonly baseRefName: string };
      /**
       * The branch the thread starts from. A repository that has it starts there; one that does
       * not starts from its own default branch.
       */
      readonly baseBranch?: string | undefined;
      readonly startFromOrigin: boolean;
      readonly projectProgress?: GitVcsDriver.CreateWorktreeProgress;
      /** As soon as the folder is recorded, so a cancelled caller knows what to remove. */
      readonly onClaimed?: (taskFolder: TaskFolder, branch: string) => Effect.Effect<void>;
      readonly onRepository?: (progress: {
        readonly name: string;
        readonly done: number;
        readonly total: number;
      }) => Effect.Effect<void>;
    }) => Effect.Effect<
      {
        readonly taskFolder: TaskFolder;
        readonly branch: string;
        /** The project's own command made the checkouts, from whatever start it chose. */
        readonly laidOutByProject: boolean;
        /** A repository's worktree starts from the commit just fetched from its remote. */
        readonly repositoriesStartedFromOrigin: boolean;
      },
      TaskFolderError
    >;
    /**
     * The worktree an existing thread asks for in its project folder: a task folder with the
     * default repositories when the project there tracks Git folders. Null otherwise, and for a
     * request that names its path or checks out an existing branch, which stay a single worktree.
     */
    readonly createForProjectFolder: (
      input: VcsCreateWorktreeInput,
    ) => Effect.Effect<VcsCreateWorktreeResult | null, TaskFolderError>;
    /**
     * Gives a tracked Git folder its worktree in a thread's task folder, on the thread's branch.
     * `startFromOrigin` defaults to the project's setting for new worktrees.
     */
    readonly addRepository: (input: {
      readonly threadId: ThreadId;
      readonly repositoryPath: string;
      readonly startFromOrigin?: boolean | undefined;
    }) => Effect.Effect<TaskFolder, TaskFolderError>;
    /** The task folder that is, or contains, `target`. */
    readonly find: (target: string) => Effect.Effect<TaskFolder | null, TaskFolderError>;
    /**
     * Removes repository worktrees, then the project folder, then the links and the folder.
     * `inspect` may keep a checkout, with the reason to report, or allow forcing it; without it
     * every checkout is removed with `force`. `forget` drops the record, shrinking it to what was
     * kept; otherwise the record stays so the folder can be restored when its thread resumes.
     */
    readonly remove: (input: {
      readonly root: string;
      readonly force: boolean;
      readonly forget: boolean;
      readonly deleteBranch?: string | undefined;
      readonly inspect?: (
        checkout: TaskFolderCheckout,
      ) => Effect.Effect<{ readonly keep: string | null; readonly force: boolean }>;
    }) => Effect.Effect<TaskFolderRemoval, TaskFolderError>;
    /**
     * Removes the task folder `path` is the root or the project folder of, for good. False when
     * it is neither, and a failure naming what could not be removed.
     */
    readonly removeIfTaskFolder: (input: {
      readonly path: string;
      readonly force: boolean;
    }) => Effect.Effect<boolean, TaskFolderError>;
    /** Renames the branch in every checkout to one name free in all of them. */
    readonly renameBranch: (input: {
      readonly root: string;
      readonly oldBranch: string;
      readonly newBranch: string;
      readonly exactName?: boolean;
    }) => Effect.Effect<{ readonly branch: string }, TaskFolderError>;
    /** Puts back whatever is missing; `recreate` checks a branch out again at a path. */
    readonly restore: <E>(input: {
      readonly taskFolder: TaskFolder;
      /** The thread's branch, for a project that lays its folder out with its own command. */
      readonly branch: string;
      readonly recreate: (checkout: TaskFolderCheckout) => Effect.Effect<void, E>;
    }) => Effect.Effect<void, TaskFolderError | E>;
  }
>()("@exodus/server/workspace/files/fs/TaskFolders") {}

interface PlanContext {
  readonly path: Path.Path;
  readonly git: GitWorkflowService.GitWorkflowService["Service"];
  readonly fsChecks: ReturnType<typeof makeTaskFolderFs>;
  readonly readProject: (
    operation: TaskFolderError["operation"],
    projectId: ProjectId,
  ) => Effect.Effect<
    {
      readonly projectId: ProjectId;
      readonly title: string;
      readonly workspaceRoot: string;
      readonly trackedFolders: ReadonlyArray<ProjectTrackedFolder>;
    },
    TaskFolderError
  >;
  readonly trackedFolders: (project: {
    readonly workspaceRoot: string;
    readonly trackedFolders: ReadonlyArray<ProjectTrackedFolder>;
  }) => Effect.Effect<ReadonlyArray<ProjectTrackedFolder>>;
}

const planTaskFolder = Effect.fn("TaskFolders.plan")(function* (
  ctx: PlanContext,
  input: {
    readonly projectId: ProjectId;
    readonly repositories?: ReadonlyArray<{ readonly path: string }> | undefined;
  },
) {
  const project = yield* ctx.readProject("plan", input.projectId);
  const projectRoot = ctx.path.resolve(project.workspaceRoot);
  const classified = yield* Effect.forEach(
    yield* ctx.trackedFolders(project),
    (folder) => {
      const folderPath = ctx.path.resolve(folder.path);
      return Effect.all([
        ctx.fsChecks.isRepository(folderPath),
        ctx.fsChecks.isSubmodule(folderPath),
      ]).pipe(
        Effect.map(([isGit, submodule]) => ({
          name: folder.name,
          path: folderPath,
          git: isGit,
          submodule,
        })),
      );
    },
    { concurrency: 8 },
  );
  const tracked = classified.filter(
    (folder) => folder.git && !folder.submodule && folder.path !== projectRoot,
  );
  // A project that lays its own thread folder out gets one even with nothing else to check out.
  if (
    tracked.length === 0 &&
    (input.repositories ?? []).length === 0 &&
    (yield* ctx.fsChecks.worktreeLayout(projectRoot)) === null
  )
    return null;
  // A repository on another Windows drive has no place in the folder; only choosing it fails.
  const { anchor, unreachable } = layoutAnchor(
    ctx.path,
    projectRoot,
    tracked.map((folder) => folder.path),
  );
  const reachable = tracked.filter((folder) => !unreachable.includes(folder.path));
  let repositories: ReadonlyArray<ProjectTrackedFolder>;
  if (input.repositories === undefined) {
    repositories = reachable.length <= TASK_FOLDER_DEFAULT_REPOSITORIES_MAX ? reachable : [];
  } else {
    const selected = new Map<string, ProjectTrackedFolder>();
    for (const requested of input.repositories) {
      const requestedPath = ctx.path.resolve(requested.path);
      const folder = classified.find((candidate) => candidate.path === requestedPath);
      // A submodule comes with its repository's worktree; clients cannot tell one apart.
      if (folder?.submodule === true) continue;
      if (folder === undefined || !folder.git || folder.path === projectRoot) {
        return yield* new TaskFolderError({
          operation: "plan",
          detail:
            folder === undefined
              ? `"${requested.path}" is not a tracked folder of project "${project.title}".`
              : `"${requested.path}" is not a Git repository, so it cannot get a worktree.`,
        });
      }
      if (unreachable.includes(folder.path)) {
        return yield* new TaskFolderError({
          operation: "plan",
          detail: `"${folder.path}" shares no common root with the project folder ${projectRoot}, so the two cannot be laid out in one worktree folder.`,
        });
      }
      selected.set(folder.path, folder);
    }
    repositories = [...selected.values()];
  }
  // A repository with no commit yet has nothing to branch from, so it is left out.
  repositories = yield* Effect.filter(
    repositories,
    (folder) =>
      ctx.git
        .hasCommit({ cwd: folder.path, refName: "HEAD" })
        .pipe(Effect.orElseSucceed(() => true)),
    { concurrency: REPOSITORY_CONCURRENCY },
  );
  return {
    projectId: project.projectId,
    projectRoot,
    projectIsRepository: yield* ctx.fsChecks.isRepository(projectRoot),
    anchor,
    repositories: repositories.map(({ name, path: folderPath }) => ({ name, path: folderPath })),
    trackedRepositories: reachable.map((folder) => folder.path),
  };
});

interface LayoutRunnerDeps {
  readonly layoutLocks: KeyedLock.KeyedLock<string>;
  readonly processes: VcsProcess.VcsProcess["Service"];
  readonly hostEnvironment: NodeJS.ProcessEnv;
  readonly hostPlatform: NodeJS.Platform;
  readonly onWindows: boolean;
}

const makeLayoutRunner =
  (deps: LayoutRunnerDeps) =>
  (
    operation: TaskFolderError["operation"],
    command: string,
    taskFolder: Pick<TaskFolder, "root" | "projectRoot" | "projectPath">,
    branch: string,
    baseBranch: string | undefined,
    repositories: ReadonlyArray<string>,
  ) =>
    deps.layoutLocks.withLock(
      taskFolder.projectRoot,
      deps.processes
        .run({
          operation: "TaskFolders.worktreeLayout",
          command: deps.onWindows ? "cmd.exe" : "sh",
          args: deps.onWindows ? ["/d", "/s", "/c", command] : ["-c", command],
          cwd: taskFolder.projectRoot,
          env: {
            // A `GIT_DIR` the server inherited would point the command's Git at another repository.
            ...VcsProcess.unsetInheritedRepositoryEnv(deps.hostEnvironment, deps.hostPlatform),
            EXODUS_PROJECT_ROOT: taskFolder.projectRoot,
            EXODUS_WORKTREE_ROOT: taskFolder.root,
            EXODUS_WORKTREE_PROJECT_PATH: taskFolder.projectPath,
            EXODUS_WORKTREE_BRANCH: branch,
            EXODUS_WORKTREE_BASE: baseBranch ?? "",
            EXODUS_WORKTREE_REPOSITORIES: repositories.join("\n"),
          },
          timeoutMs: LAYOUT_COMMAND_TIMEOUT_MS,
        })
        .pipe(
          Effect.mapError(
            failTaskFolder(operation, "The project's worktree layout command failed"),
          ),
        ),
    );

const createForProjectFolderWith = (
  projects: ProjectStore.ProjectStoreV2["Service"],
  plan: TaskFolders["Service"]["plan"],
  create: TaskFolders["Service"]["create"],
  startsFromOrigin: (
    operation: TaskFolderError["operation"],
    projectId: ProjectId,
  ) => Effect.Effect<boolean, TaskFolderError>,
): TaskFolders["Service"]["createForProjectFolder"] =>
  Effect.fn("TaskFolders.createForProjectFolder")(function* (input) {
    if (input.path !== null || input.newRefName === undefined) return null;
    const project = yield* projects
      .findActiveByWorkspaceRoot(input.cwd)
      .pipe(Effect.mapError(failTaskFolder("plan", "Could not read the project")));
    if (Option.isNone(project)) return null;
    const taskPlan = yield* plan({ projectId: project.value.projectId });
    if (taskPlan === null) return null;
    const { taskFolder, branch } = yield* create({
      plan: taskPlan,
      branch: input.newRefName,
      projectStart: { refName: input.refName, baseRefName: input.baseRefName ?? input.refName },
      baseBranch: input.baseRefName ?? input.refName,
      startFromOrigin: yield* startsFromOrigin("create", project.value.projectId),
    });
    return { worktree: { path: taskFolder.projectPath, refName: branch } };
  });

const removeIfTaskFolderWith = (
  path: Path.Path,
  store: TaskFolderStore.TaskFolderStore["Service"],
  removeLocked: ReturnType<typeof makeTaskFolderLifecycle>["removeLocked"],
): TaskFolders["Service"]["removeIfTaskFolder"] =>
  Effect.fn("TaskFolders.removeIfTaskFolder")(function* (input) {
    const taskFolder = yield* store.findContaining(input.path);
    const target = path.resolve(input.path);
    if (taskFolder === null || (target !== taskFolder.root && target !== taskFolder.projectPath))
      return false;
    const { kept } = yield* removeLocked(taskFolder, { force: input.force, forget: true });
    if (kept.length > 0) {
      return yield* new TaskFolderError({
        operation: "remove",
        detail: `Kept ${kept.map((entry) => `${entry.path} (${entry.reason})`).join(", ")}.`,
      });
    }
    return true;
  });

const makeTaskFolderSupport = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  projects: ProjectStore.ProjectStoreV2["Service"],
  store: TaskFolderStore.TaskFolderStore["Service"],
  git: GitWorkflowService.GitWorkflowService["Service"],
  settings: ServerSettings.ServerSettingsService["Service"],
) => ({
  trackedFolders: (project: {
    readonly workspaceRoot: string;
    readonly trackedFolders: ReadonlyArray<ProjectTrackedFolder>;
  }) =>
    projectFolders(project).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    ),
  readProject: Effect.fn("TaskFolders.readProject")(function* (
    operation: TaskFolderError["operation"],
    projectId: ProjectId,
  ) {
    const row = yield* projects
      .get(projectId)
      .pipe(Effect.mapError(failTaskFolder(operation, "Could not read the project")));
    if (Option.isNone(row)) {
      return yield* new TaskFolderError({
        operation,
        detail: `Project ${projectId} was not found.`,
      });
    }
    return row.value;
  }),
  requireTaskFolder: Effect.fnUntraced(function* (
    operation: TaskFolderError["operation"],
    target: string,
  ) {
    const taskFolder = yield* store.findContaining(target);
    if (taskFolder === null) {
      return yield* new TaskFolderError({
        operation,
        detail: `"${target}" is not inside a task folder.`,
      });
    }
    return taskFolder;
  }),
  branchNames: (cwds: ReadonlyArray<string>) =>
    Effect.forEach(cwds, (cwd) => git.listLocalBranchNames(cwd), {
      concurrency: REPOSITORY_CONCURRENCY,
    }),
  /** The project's setting for where new worktrees start. */
  startsFromOrigin: (operation: TaskFolderError["operation"], projectId: ProjectId) =>
    settings.getSettings.pipe(
      Effect.mapError(failTaskFolder(operation, "Could not read settings")),
      Effect.map(
        (current) =>
          resolveProjectSettings(current, projectId).settings.newWorktreesStartFromOrigin,
      ),
    ),
});

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const git = yield* GitWorkflowService.GitWorkflowService;
  const gitDriver = yield* GitVcsDriver.GitVcsDriver;
  const store = yield* TaskFolderStore.TaskFolderStore;
  const processes = yield* VcsProcess.VcsProcess;
  const hostEnvironment = yield* HostProcess.Environment;
  const hostPlatform = yield* HostProcess.Platform;
  const onWindows = yield* HostProcess.isWindows;
  const projections = yield* WorkspaceThreadRecords;
  const fsChecks = makeTaskFolderFs(fileSystem, path);
  // One at a time per project: the commands share the project folder, and its workspace files.
  const layoutLocks = yield* KeyedLock.make<string>();
  const runLayoutCommand = makeLayoutRunner({
    layoutLocks,
    processes,
    hostEnvironment,
    hostPlatform,
    onWindows,
  });
  const support = makeTaskFolderSupport(fileSystem, path, projects, store, git, settings);
  const plan: TaskFolders["Service"]["plan"] = (input) =>
    planTaskFolder(
      {
        path,
        git,
        fsChecks,
        readProject: support.readProject,
        trackedFolders: support.trackedFolders,
      },
      input,
    );
  const lifecycle = makeTaskFolderLifecycle({
    fileSystem,
    path,
    git,
    store,
    fsChecks,
    runLayoutCommand,
    ...support,
  });
  const creation = makeTaskFolderCreation({
    fileSystem,
    path,
    digest,
    config,
    settings,
    git,
    gitDriver,
    store,
    projections,
    fsChecks,
    runLayoutCommand,
    removeLocked: lifecycle.removeLocked,
    ...support,
  });
  return TaskFolders.of({
    plan,
    create: creation.create,
    createForProjectFolder: createForProjectFolderWith(
      projects,
      plan,
      creation.create,
      support.startsFromOrigin,
    ),
    addRepository: creation.addRepository,
    find: store.findContaining,
    remove: Effect.fnUntraced(function* (input) {
      const taskFolder = yield* store.findContaining(input.root);
      if (taskFolder === null || taskFolder.root !== input.root) return { removed: [], kept: [] };
      return yield* lifecycle.removeLocked(taskFolder, input);
    }),
    removeIfTaskFolder: removeIfTaskFolderWith(path, store, lifecycle.removeLocked),
    renameBranch: lifecycle.renameBranch,
    restore: lifecycle.restore,
  });
});

export const layer = Layer.effect(TaskFolders, make);
