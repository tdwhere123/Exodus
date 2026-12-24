import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ProjectionStore from "../../projection/ProjectionStore.ts";
import { isWithinRoot } from "../../../platform/filesystem/rootPath.ts";
import * as WorktreeSetupTracker from "../../../workspace/project/worktrees/WorktreeSetupTracker.ts";
import * as ProjectCloneTracker from "../../../workspace/project/clone/ProjectCloneTracker.ts";
import * as TerminalManager from "../../../workspace/terminal/Manager.ts";
import type { CommandId, ThreadId, RunId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as CheckpointStore from "../../../workspace/source-control/git/checkpoint/CheckpointStore.ts";
import * as GitWorkflow from "../../../workspace/source-control/git/workflows/GitWorkflowService.ts";
import * as ProjectService from "../../../workspace/project/store/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../../../workspace/project/worktrees/ProjectSetupScriptRunner.ts";
import * as ManagedProjectFolders from "../../../workspace/project/store/ManagedProjectFolders.ts";
import * as ProviderRegistry from "../../provider/registry/ProviderRegistry.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import * as TextGeneration from "../../provider/text-generation/TextGeneration.ts";
import * as CommandReceiptStore from "../../../protocol/command/UnifiedCommandReceiptStore.ts";
import * as EventSink from "../../commit/EventSink.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ThreadManagement from "../ThreadManagementService.ts";
import * as TaskFolders from "../../../workspace/files/fs/TaskFolders.ts";
import {
  type ThreadLaunchWorkspaceStrategy,
  type ThreadLaunchInput,
  type PreparationInput,
  ThreadLaunchError,
} from "../threadLaunchContract.ts";

const makeWorktreeSharingCheck = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const canonical = (value: string) =>
    fs.realPath(value).pipe(Effect.orElseSucceed(() => path.resolve(value)));
  return Effect.fn("ThreadLaunchService.worktreeIsShared")(function* (
    root: string,
    owner: ThreadId,
  ) {
    const checkout = yield* canonical(root);
    const bindings = yield* projections.getThreadWorktreePaths({ includeArchived: true });
    for (const binding of bindings) {
      if (binding.threadId === owner) continue;
      if (isWithinRoot(path, yield* canonical(binding.worktreePath), checkout)) return true;
    }
    return false;
  });
});

// A project-folder launch that names no branch records the folder's checkout, as the composer does.
const makeLaunchBranch =
  (git: GitWorkflow.GitWorkflowService["Service"]) =>
  (strategy: ThreadLaunchWorkspaceStrategy, workspaceRoot: string) =>
    strategy.type === "root" && strategy.branch === undefined
      ? git.currentBranch(workspaceRoot).pipe(Effect.orElseSucceed(() => null))
      : Effect.succeed(strategy.branch ?? null);

const mapError =
  (input: PreparationInput, operation: ThreadLaunchError["operation"], threadId?: ThreadId) =>
  (cause: unknown) =>
    new ThreadLaunchError({
      operation,
      commandId: input.commandId,
      projectId: input.projectId,
      ...(threadId === undefined ? {} : { threadId }),
      cause,
    });

const makeBranchRenameFailureRecorder = (
  eventSink: EventSink.EventSinkV2["Service"],
  ids: IdAllocator.IdAllocatorV2["Service"],
) =>
  Effect.fn("ThreadLaunchService.recordBranchRenameFailure")(
    function* (threadId: ThreadId, runId: RunId, branch: string, cause: Cause.Cause<unknown>) {
      const error = Cause.squash(cause);
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: yield* ids.allocate.event({ threadId }),
            type: "turn-item.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: {
              id: ids.derive.runSignalTurnItem({ runId, signal: "branch-rename" }),
              threadId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              // EventSink allocates the real position, after the run's existing items.
              ordinal: 0,
              status: "completed",
              title: "Branch not renamed",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              message: `Could not rename the worktree branch, so it stays ${branch}. ${error instanceof Error ? error.message : String(error)}`,
            },
          },
        ],
      });
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not record the branch rename failure", { cause }),
    ),
  );

// Captured once during launch service construction.
export const captureThreadLaunchDependencies = Effect.fnUntraced(function* ({
  preparationScope,
}: {
  readonly preparationScope: Scope.Closeable;
}) {
  const projects = yield* ProjectService.ProjectService;
  const setupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
  const cloneTracker = yield* ProjectCloneTracker.ProjectCloneTracker;
  const terminals = yield* TerminalManager.TerminalManager;
  const git = yield* GitWorkflow.GitWorkflowService;
  const checkpointStore = yield* CheckpointStore.CheckpointStore;
  const setupScripts = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const receipts = yield* CommandReceiptStore.UnifiedCommandReceiptStore;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const eventSink = yield* EventSink.EventSinkV2;
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const taskFolders = yield* TaskFolders.TaskFolders;
  yield* Effect.addFinalizer(() => Scope.close(preparationScope, Exit.void));

  const readReceipt = (input: ThreadLaunchInput, commandId: CommandId) =>
    receipts
      .getByCommandId(commandId)
      .pipe(Effect.mapError(mapError(input, "read-receipt", input.threadId)));

  const validateReusableThread = Effect.fn("ThreadLaunchService.validateReusableThread")(function* (
    input: ThreadLaunchInput,
    threadId: ThreadId,
  ) {
    const rejected = mapError(input, "prepare-launch", threadId);
    const projection = yield* projections
      .getThreadRecords(threadId, ["runs"])
      .pipe(Effect.mapError(rejected));
    if (
      projection.thread.projectId !== input.projectId ||
      projection.thread.archivedAt !== null ||
      projection.thread.deletedAt !== null ||
      (yield* projections.getMessageCount(threadId).pipe(Effect.mapError(rejected))) > 0 ||
      projection.runs.length > 0
    ) {
      return yield* rejected(
        "Only an empty active thread in the target project can change workspace during launch.",
      );
    }
  });

  return {
    projects,
    setupTracker,
    cloneTracker,
    terminals,
    git,
    checkpointStore,
    setupScripts,
    providerRegistry,
    serverSettings,
    textGeneration,
    receipts,
    ids,
    threads,
    eventSink,
    managedFolders,
    taskFolders,
    worktreeIsShared: yield* makeWorktreeSharingCheck,
    launchBranch: makeLaunchBranch(git),
    preparationScope,
    mapError,
    recordBranchRenameFailure: makeBranchRenameFailureRecorder(eventSink, ids),
    readReceipt,
    validateReusableThread,
  };
});
