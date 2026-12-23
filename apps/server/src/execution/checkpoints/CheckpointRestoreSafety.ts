import {
  isLiveSubagentShell,
  type ExecutionAppThread,
  type ExecutionCheckpointScope,
  type ExecutionThreadShell,
} from "@exodus/contracts/execution";
import type { TaskFolder } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import type { ProjectionStoreV2 } from "../projection/ProjectionStore.ts";
import type * as ProjectStore from "../../workspace/project/store/ProjectStore.ts";

const isDescendantTask = (
  candidate: ExecutionThreadShell,
  threadId: ExecutionAppThread["id"],
  threadsById: ReadonlyMap<ExecutionThreadShell["id"], ExecutionThreadShell>,
) => {
  const seen = new Set<string>();
  let current: ExecutionThreadShell | undefined = candidate;
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.lineage.relationshipToParent !== "subagent") return false;
    const parentId: ExecutionAppThread["id"] | null = current.lineage.parentThreadId;
    if (parentId === null) return false;
    if (parentId === threadId) return true;
    current = threadsById.get(parentId);
  }
  return false;
};

const UNFINISHED_RUN_STATUSES = new Set(["queued", "preparing", "starting", "running", "waiting"]);

interface RestoreSafetyDependencies {
  readonly fileSystem: FileSystem.FileSystem;
  readonly projections: ProjectionStoreV2["Service"];
  readonly projects: ProjectStore.ProjectStoreV2["Service"];
  readonly path: Path.Path;
}

const pathContains = (path: Path.Path, parent: string, child: string) => {
  const relative = path.relative(parent, child);
  return (
    relative === "" ||
    (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`))
  );
};

// Storage cleanup may have removed the worktree; rollback recreates it.
const resolveOrFallback = (fileSystem: FileSystem.FileSystem, path: Path.Path, target: string) =>
  fileSystem.realPath(target).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed(path.resolve(target)),
    ),
  );

const isIdleSideChat = Effect.fnUntraced(function* (
  projections: ProjectionStoreV2["Service"],
  otherThread: ExecutionThreadShell,
  worktreePath: string,
) {
  if (
    otherThread.lineage.sideChat !== true ||
    otherThread.activeRunId !== null ||
    otherThread.worktreePath !== worktreePath
  ) {
    return false;
  }
  const { turnItems } = yield* projections.getThreadRecords(otherThread.id, ["turnItems"], {
    turnItemTypes: ["command_execution", "file_change", "dynamic_tool"],
  });
  return turnItems.length === 0;
});

const isCompletedAppOwnedSubagent = Effect.fnUntraced(function* (
  projections: ProjectionStoreV2["Service"],
  otherThread: ExecutionThreadShell,
  threadId: ExecutionAppThread["id"],
  worktreePath: string,
  threadsById: ReadonlyMap<ExecutionThreadShell["id"], ExecutionThreadShell>,
  runs: ReadonlyArray<{ readonly status: string }>,
) {
  if (
    otherThread.worktreePath !== worktreePath ||
    otherThread.status !== "completed" ||
    otherThread.activeRunId !== null ||
    isLiveSubagentShell(otherThread) ||
    !isDescendantTask(otherThread, threadId, threadsById) ||
    runs.some((run) => UNFINISHED_RUN_STATUSES.has(run.status)) ||
    otherThread.lineage.parentThreadId === null ||
    otherThread.forkedFrom?.type !== "node"
  ) {
    return false;
  }
  const taskNodeId = otherThread.forkedFrom.nodeId;
  const { subagents } = yield* projections.getThreadRecords(
    otherThread.lineage.parentThreadId,
    ["subagents"],
    { subagentIds: [taskNodeId] },
  );
  const task = subagents.find(
    (candidate) => candidate.id === taskNodeId && candidate.childThreadId === otherThread.id,
  );
  return task?.status === "completed" && task.origin === "app_owned";
});

const checkOtherThreadOverlap = Effect.fnUntraced(function* (
  dependencies: RestoreSafetyDependencies,
  otherThread: ExecutionThreadShell,
  other: Effect.Success<ReturnType<ProjectionStoreV2["Service"]["getCheckpointContext"]>>,
  restored: ReadonlyArray<string>,
  checkedPaths: Set<string>,
) {
  const { fileSystem, projections, projects, path } = dependencies;
  const providerContext = yield* projections.getThreadProviderContext(otherThread.id);
  const paths = [
    otherThread.worktreePath,
    ...other.checkpointScopes.map((candidate) => candidate.cwd),
    // Errored sessions can still stream.
    ...providerContext.providerSessions
      .filter((session) => session.status !== "stopped")
      .map((session) => session.cwd),
  ].filter((value): value is string => value !== null);
  if (otherThread.worktreePath === null && otherThread.projectId !== null) {
    const project = yield* projects.get(otherThread.projectId, { includeDeleted: true });
    if (Option.isNone(project)) return "missing-project";
    paths.push(project.value.workspaceRoot);
  }
  for (const candidate of paths) {
    if (checkedPaths.has(candidate)) continue;
    checkedPaths.add(candidate);
    const otherCwd = yield* fileSystem.realPath(candidate).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
    if (
      otherCwd !== null &&
      restored.some(
        (folder) => pathContains(path, folder, otherCwd) || pathContains(path, otherCwd, folder),
      )
    ) {
      return "overlap";
    }
  }
  return "clear";
});

export const SHARED_WORKSPACE_RESTORE_MESSAGE =
  "File restore requires an isolated worktree. This workspace may contain changes from another thread or a side chat. Rewind the conversation without restoring files instead, or delete side chats you no longer need.";

// Check isolation at admission and rollback; checkpoints restore whole checkouts, which may become shared.
export const isCheckpointRestoreIsolated = Effect.fn("orchestrationV2.isCheckpointRestoreIsolated")(
  function* (
    thread: Pick<ExecutionAppThread, "id" | "worktreePath">,
    scope: Pick<ExecutionCheckpointScope, "cwd">,
    /** The task folder the thread works in: a file restore reaches its repository worktrees too. */
    taskFolder: Pick<TaskFolder, "repositories"> | null,
    dependencies: RestoreSafetyDependencies,
  ) {
    const { fileSystem, projections, path } = dependencies;
    const worktreePath = thread.worktreePath;
    if (worktreePath == null) return false;
    const cwd = yield* resolveOrFallback(fileSystem, path, scope.cwd);
    const worktreeCwd = yield* resolveOrFallback(fileSystem, path, worktreePath);
    if (cwd !== worktreeCwd) return false;

    const restored = [
      cwd,
      ...(yield* Effect.forEach(taskFolder?.repositories ?? [], (repository) =>
        resolveOrFallback(fileSystem, path, repository.worktreePath),
      )),
    ];
    const shell = yield* projections.getShellSnapshot();
    const threads = [...shell.threads, ...shell.archivedThreads];
    const threadsById = new Map(threads.map((candidate) => [candidate.id, candidate]));
    const checkedPaths = new Set<string>();
    for (const otherThread of threads) {
      if (otherThread.id === thread.id || otherThread.deletedAt !== null) continue;
      // An idle side chat that only answered questions never touched the shared worktree.
      if (yield* isIdleSideChat(projections, otherThread, worktreePath)) continue;
      const other = yield* projections.getCheckpointContext(otherThread.id);
      if (
        yield* isCompletedAppOwnedSubagent(
          projections,
          otherThread,
          thread.id,
          worktreePath,
          threadsById,
          other.runs,
        )
      ) {
        continue;
      }
      const overlap = yield* checkOtherThreadOverlap(
        dependencies,
        otherThread,
        other,
        restored,
        checkedPaths,
      );
      if (overlap === "missing-project") return false;
      if (overlap === "overlap") return false;
    }
    return true;
  },
);
