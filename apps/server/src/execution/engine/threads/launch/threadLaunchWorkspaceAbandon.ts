import { CommandId, type ThreadId } from "@exodus/contracts/protocol/identity";
import { TaskFolderError, type GitCommandError } from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import type * as GitWorkflow from "../../../../workspace/source-control/git/workflows/GitWorkflowService.ts";
import type * as TaskFolders from "../../../../workspace/files/fs/TaskFolders.ts";
import type * as TerminalManager from "../../../../workspace/terminal/Manager.ts";
import type * as WorktreeSetupTracker from "../../../../workspace/project/worktrees/WorktreeSetupTracker.ts";
import type * as ThreadManagement from "../ThreadManagementService.ts";
import { failureDetail } from "../threadWorkspacePreparation.ts";
import type { captureThreadLaunchDependencies } from "./threadLaunchDependencies.ts";
import type { PreparationInput } from "../threadLaunchContract.ts";

export type LaunchWorkspaceClaim = {
  createdWorktreePath: string | null;
  createdBranch: string | null;
  createdTaskFolder: string | null;
  setupTerminalId: string | null;
  workspaceRecorded: boolean;
  workspaceReleased: boolean;
  branchRename: Fiber.Fiber<unknown> | null;
};

export const shouldAbandonLaunchWorkspace = (
  tracked: boolean,
  claim: Pick<
    LaunchWorkspaceClaim,
    "createdWorktreePath" | "workspaceReleased" | "workspaceRecorded"
  >,
  cancelled: boolean,
) =>
  tracked &&
  Boolean(claim.createdWorktreePath) &&
  ((cancelled && !claim.workspaceReleased) || !claim.workspaceRecorded);

export const abandonLaunchWorkspace = Effect.fnUntraced(function* (input: {
  readonly cause: Cause.Cause<unknown>;
  readonly tracked: boolean;
  readonly claim: LaunchWorkspaceClaim;
  readonly worktreeIsShared: Effect.Success<
    ReturnType<typeof captureThreadLaunchDependencies>
  >["worktreeIsShared"];
  readonly threadId: ThreadId;
  readonly commandId: PreparationInput["commandId"];
  readonly workspaceRoot: string;
  readonly setupTracker: WorktreeSetupTracker.WorktreeSetupTracker["Service"];
  readonly terminals: Pick<TerminalManager.TerminalManager["Service"], "close">;
  readonly git: Pick<
    GitWorkflow.GitWorkflowService["Service"],
    "removeWorktree" | "deleteLocalBranch"
  >;
  readonly taskFolders: Pick<TaskFolders.TaskFolders["Service"], "remove">;
  readonly threads: Pick<ThreadManagement.ThreadManagementService["Service"], "dispatch">;
}) {
  const cancelled = Cause.hasInterruptsOnly(input.cause);
  yield* input.setupTracker.finish(
    input.threadId,
    cancelled ? "cancelled" : "failed",
    cancelled ? null : failureDetail(Cause.squash(input.cause)),
  );
  if (cancelled && input.claim.setupTerminalId)
    yield* input.terminals
      .close({
        threadId: input.threadId,
        terminalId: input.claim.setupTerminalId,
        deleteHistory: true,
      })
      .pipe(Effect.ignore);
  if (!shouldAbandonLaunchWorkspace(input.tracked, input.claim, cancelled)) return;
  if (input.claim.branchRename !== null) yield* Fiber.interrupt(input.claim.branchRename);
  const removedPath = input.claim.createdWorktreePath!;
  const removedBranch = input.claim.createdBranch;
  const removedTaskFolder = input.claim.createdTaskFolder;
  // Forget worktrees only after removal succeeds; failed removals must not reuse partially written checkouts.
  const remove = Effect.suspend((): Effect.Effect<void, GitCommandError | TaskFolderError> =>
    removedTaskFolder === null
      ? input.git.removeWorktree({ cwd: input.workspaceRoot, path: removedPath, force: true }).pipe(
          Effect.andThen(
            removedBranch === null
              ? Effect.void
              : input.git
                  .deleteLocalBranch({
                    cwd: input.workspaceRoot,
                    refName: removedBranch,
                    force: true,
                  })
                  .pipe(Effect.ignoreCause({ log: true })),
          ),
        )
      : input.taskFolders
          .remove({
            root: removedTaskFolder,
            force: true,
            forget: true,
            deleteBranch: removedBranch ?? undefined,
          })
          .pipe(
            Effect.flatMap(({ kept }) =>
              kept.length === 0
                ? Effect.void
                : Effect.fail(
                    new TaskFolderError({
                      operation: "remove",
                      detail: `Kept ${kept.map((entry) => entry.path).join(", ")}.`,
                    }),
                  ),
            ),
          ),
  );
  yield* Effect.gen(function* () {
    // A second thread can already own the root or one repository inside a task folder.
    if (yield* input.worktreeIsShared(removedTaskFolder ?? removedPath, input.threadId)) return;
    yield* remove;
    yield* input.threads
      .dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`${input.commandId}:cancel-workspace`),
        threadId: input.threadId,
        expectedWorktreePath: input.claim.workspaceRecorded ? removedPath : null,
        worktreePath: null,
        branch: null,
      })
      .pipe(Effect.ignore);
  }).pipe(
    Effect.catchCause((removeCause) =>
      Effect.logWarning("Failed to remove an abandoned thread worktree", {
        commandId: input.commandId,
        threadId: input.threadId,
        path: removedPath,
        cause: removeCause,
      }),
    ),
  );
});
