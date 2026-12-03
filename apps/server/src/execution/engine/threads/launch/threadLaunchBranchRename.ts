import { CommandId, type RunId, type ThreadId } from "@exodus/contracts/protocol/identity";
import {
  TaskFolderError,
  type GitManagerServiceError,
} from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import { isTemporaryWorktreeBranch } from "@exodus/shared/git";
import type { captureThreadLaunchDependencies } from "./threadLaunchDependencies.ts";
import type { PreparationInput } from "../threadLaunchContract.ts";
import type { makeBranchNameGenerator } from "../threadWorkspacePreparation.ts";
import type { LaunchWorkspaceClaim } from "./threadLaunchWorkspaceAbandon.ts";

export const forkLaunchBranchRename = Effect.fnUntraced(function* (input: {
  readonly deps: Pick<
    Effect.Success<ReturnType<typeof captureThreadLaunchDependencies>>,
    "git" | "taskFolders" | "threads" | "recordBranchRenameFailure"
  >;
  readonly generateBranchNameFor: ReturnType<typeof makeBranchNameGenerator>;
  readonly preparationScope: Scope.Closeable;
  readonly claim: LaunchWorkspaceClaim;
  readonly preparation: PreparationInput;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly worktreePath: string;
  readonly branch: string;
  readonly generatedTemporaryBranch: boolean;
}) {
  if (
    input.preparation.reusedWorktree !== undefined ||
    input.preparation.initialMessage === undefined ||
    !(input.generatedTemporaryBranch || isTemporaryWorktreeBranch(input.branch))
  ) {
    return;
  }
  const oldBranch = input.branch;
  const worktreeCwd = input.worktreePath;
  input.claim.branchRename = yield* input
    .generateBranchNameFor(input.preparation.projectId, worktreeCwd, input.preparation.initialMessage)
    .pipe(
      Effect.flatMap(({ branch: newBranch, exactName }) =>
        Effect.suspend(
          (): Effect.Effect<
            { readonly branch: string },
            GitManagerServiceError | TaskFolderError
          > =>
            input.claim.createdTaskFolder === null
              ? input.deps.git.renameBranch({
                  cwd: worktreeCwd,
                  oldBranch,
                  newBranch,
                  ...(exactName ? { exactName: true } : {}),
                })
              : input.deps.taskFolders.renameBranch({
                  root: input.claim.createdTaskFolder,
                  oldBranch,
                  newBranch,
                  ...(exactName ? { exactName: true } : {}),
                }),
        ).pipe(
          // A cancel must see the renamed branch, or its cleanup deletes the old name.
          Effect.tap((renamed) =>
            Effect.sync(() => {
              input.claim.createdBranch = renamed.branch;
            }),
          ),
          Effect.uninterruptible,
        ),
      ),
      Effect.flatMap((renamed) => fanOutRenamedBranch({
        threads: input.deps.threads,
        preparation: input.preparation,
        threadId: input.threadId,
        worktreeCwd,
        oldBranch,
        newBranch: renamed.branch,
      })),
      Effect.catchCause((cause) =>
        Effect.logWarning("Thread worktree branch rename failed", {
          commandId: input.preparation.commandId,
          threadId: input.threadId,
          oldBranch,
          cause,
        }).pipe(
          Effect.andThen(
            input.runId === null || Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : input.deps.recordBranchRenameFailure(
                  input.threadId,
                  input.runId,
                  oldBranch,
                  cause,
                ),
          ),
        ),
      ),
      Effect.forkIn(input.preparationScope),
    );
});

const fanOutRenamedBranch = Effect.fnUntraced(function* (input: {
  readonly threads: Effect.Success<
    ReturnType<typeof captureThreadLaunchDependencies>
  >["threads"];
  readonly preparation: PreparationInput;
  readonly threadId: ThreadId;
  readonly worktreeCwd: string;
  readonly oldBranch: string;
  readonly newBranch: string;
}) {
  yield* input.threads
    .dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make(`${input.preparation.commandId}:branch-rename`),
      threadId: input.threadId,
      branch: input.newBranch,
      worktreePath: input.worktreeCwd,
      expectedBranch: input.oldBranch,
      expectedWorktreePath: input.worktreeCwd,
    })
    .pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Parent thread worktree branch update failed", {
          threadId: input.threadId,
          cause,
        }),
      ),
    );
  // Update parents first so children inherit names; reread each pass for newly updated descendants.
  const visited = new Set([input.threadId]);
  while (true) {
    const snapshot = yield* input.threads.getShellSnapshot({ worktreePath: input.worktreeCwd });
    const sharing = [...snapshot.threads, ...snapshot.archivedThreads].filter(
      (thread) => !visited.has(thread.id) && thread.branch === input.oldBranch,
    );
    if (sharing.length === 0) break;
    for (const thread of sharing) {
      visited.add(thread.id);
      yield* input.threads
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`${input.preparation.commandId}:branch-rename:${thread.id}`),
          threadId: thread.id,
          branch: input.newBranch,
          expectedBranch: input.oldBranch,
          expectedWorktreePath: input.worktreeCwd,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Shared thread worktree branch update failed", {
              threadId: thread.id,
              cause,
            }),
          ),
        );
    }
  }
});
