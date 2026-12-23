import { repositoryRewindCheckpoint } from "@exodus/contracts/execution";
import type { CheckpointId, CheckpointRef, ThreadId } from "@exodus/contracts/protocol/identity";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";

import type * as WorkspaceFolders from "../../workspace/files/fs/WorkspaceFolders.ts";
import { repositoryScopesIfReadable as loadRepositoryScopesIfReadable } from "../../workspace/source-control/git/checkpoint/CheckpointScopes.ts";
import type * as GitWorkflowService from "../../workspace/source-control/git/workflows/GitWorkflowService.ts";
import type { ProjectionStoreV2 } from "../projection/ProjectionStore.ts";

export const recreateManagedWorktreeWithBackup = Effect.fnUntraced(function* <
  E = never,
  E2 = never,
>(input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly gitWorkflow: GitWorkflowService.GitWorkflowService["Service"];
  readonly isManagedWorktreePath: (worktreePath: string) => Effect.Effect<boolean>;
  readonly workspaceRoot: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly restoreFiles: boolean;
  readonly isolated: Effect.Effect<boolean, E>;
  readonly failSharedWorkspace: () => Effect.Effect<never, E2>;
}) {
  const { fileSystem, path, gitWorkflow, worktreePath, branch } = input;
  const leftover =
    input.restoreFiles &&
    (yield* fileSystem.exists(worktreePath)) &&
    !(yield* fileSystem.exists(path.join(worktreePath, ".git")));
  if (
    (!leftover && (yield* fileSystem.exists(worktreePath))) ||
    !(yield* input.isManagedWorktreePath(worktreePath))
  ) {
    return;
  }
  const recreate = gitWorkflow.pruneWorktrees({ cwd: input.workspaceRoot }).pipe(
    Effect.andThen(
      gitWorkflow.createWorktree({
        cwd: input.workspaceRoot,
        refName: branch,
        path: worktreePath,
      }),
    ),
  );
  if (!leftover) {
    yield* recreate;
    return;
  }
  if (!(yield* input.isolated)) return yield* input.failSharedWorkspace();
  // Set aside, not removed: a checkout that fails puts the folder and its files back.
  yield* Effect.acquireUseRelease(
    Effect.gen(function* () {
      const aside = yield* fileSystem.makeTempDirectory({
        directory: path.dirname(worktreePath),
        prefix: ".t3-replaced-",
      });
      yield* fileSystem.rename(worktreePath, path.join(aside, "folder"));
      return aside;
    }),
    () => recreate,
    (aside, exit) =>
      (Exit.isSuccess(exit)
        ? Effect.void
        : fileSystem
            .remove(worktreePath, { recursive: true, force: true })
            .pipe(Effect.andThen(fileSystem.rename(path.join(aside, "folder"), worktreePath)))
      ).pipe(
        Effect.andThen(fileSystem.remove(aside, { recursive: true, force: true })),
        Effect.catchCause((cause) =>
          Effect.logWarning("Edit from here left a worktree folder set aside", {
            worktreePath,
            setAside: path.join(aside, "folder"),
            cause,
          }),
        ),
      ),
  );
});

export const resolveRepositoryRestoreTargetsWith = Effect.fnUntraced(function* <E = never>(input: {
  readonly workspaceFoldersOpt: Option.Option<WorkspaceFolders.WorkspaceFolders["Service"]>;
  readonly ids: IdAllocator.IdAllocatorV2["Service"];
  readonly projections: ProjectionStoreV2["Service"];
  readonly threadId: ThreadId;
  readonly projectId: Parameters<typeof loadRepositoryScopesIfReadable>[0]["projectId"] | null;
  readonly worktreePath: string | null;
  readonly scope: Parameters<typeof loadRepositoryScopesIfReadable>[0]["rootScope"];
  readonly checkpoint: {
    readonly status: "ready" | "missing" | "stale" | "error";
    readonly id: CheckpointId;
    readonly ordinalWithinScope: number;
    readonly ref: CheckpointRef;
  };
  readonly targetOrdinal: number;
  readonly restoreFiles: boolean;
  readonly taskFolder: unknown;
  readonly failUnreadableRepositories: () => Effect.Effect<never, E>;
}) {
  const readable =
    input.restoreFiles && input.taskFolder !== null && input.projectId !== null
      ? Option.isSome(input.workspaceFoldersOpt)
        ? yield* loadRepositoryScopesIfReadable({
            workspaceFolders: input.workspaceFoldersOpt.value,
            idAllocator: input.ids,
            rootScope: input.scope,
            projectId: input.projectId,
            worktreePath: input.worktreePath,
          })
        : null
      : [];
  // Unknown repositories are not "none": the rewind would leave their changes unmentioned.
  if (readable === null) {
    return yield* input.failUnreadableRepositories();
  }
  const repositories = readable;
  const recorded =
    repositories.length === 0
      ? []
      : (yield* input.projections.getCheckpointContext(input.threadId)).checkpoints;
  const repositoryTargets = repositories.flatMap((repository) => {
    const target = repositoryRewindCheckpoint(
      recorded.filter((candidate) => candidate.scopeId === repository.id),
      input.targetOrdinal,
    );
    return target === null ? [] : [{ scope: repository, checkpoint: target }];
  });
  // Changed by a discarded run, with no snapshot of how it was before: left as it is.
  const unrestorable = repositories.filter(
    (repository) =>
      !repositoryTargets.some((target) => target.scope.id === repository.id) &&
      recorded.some(
        (candidate) =>
          candidate.scopeId === repository.id &&
          candidate.ordinalWithinScope > input.targetOrdinal &&
          (candidate.status === "ready" || candidate.runId !== null),
      ),
  );
  if (unrestorable.length > 0) {
    yield* Effect.logWarning("Edit from here cannot restore repositories without a snapshot", {
      threadId: input.threadId,
      repositories: unrestorable.map((repository) => repository.cwd),
    });
  }
  return { repositories, repositoryTargets, unrestorable };
});
