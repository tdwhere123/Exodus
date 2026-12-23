import {
  CheckpointId,
  type CheckpointRef,
  CheckpointScopeId,
  ProviderThreadId,
  ThreadId,
  type CommandId,
} from "@exodus/contracts/protocol/identity";
import {
  latestProviderTurnForAttempt,
  type ExecutionDomainEvent,
} from "@exodus/contracts/execution";
import { VcsProcessExitError } from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as GitWorkflowService from "../../workspace/source-control/git/workflows/GitWorkflowService.ts";
import type * as ServerConfig from "../../platform/config/ServerConfig.ts";
import type * as ServerSettings from "../../host/settings/serverSettings.ts";
import { makeIsManagedWorktreePath } from "../../workspace/files/leases/worktreesDirectory.ts";
import * as TaskFolders from "../../workspace/files/fs/TaskFolders.ts";
import {
  withCheckpointRestoreReservation,
  withWorkspaceLease,
} from "../../workspace/files/leases/workspaceLease.ts";
import * as WorkspaceFolders from "../../workspace/files/fs/WorkspaceFolders.ts";
import { CheckpointRestoreError } from "../../workspace/source-control/git/gitCheckpointRestore.ts";
import * as GitTurnCheckpointService from "../../workspace/source-control/git/GitTurnCheckpointService.ts";
import { repositoryScopesIfReadable as loadRepositoryScopesIfReadable } from "../../workspace/source-control/git/checkpoint/CheckpointScopes.ts";
import {
  isCheckpointRestoreIsolated,
  SHARED_WORKSPACE_RESTORE_MESSAGE,
} from "./CheckpointRestoreSafety.ts";
import {
  recreateManagedWorktreeWithBackup,
  resolveRepositoryRestoreTargetsWith,
} from "./rollbackWorktreeTargets.ts";
import { EventSinkV2 } from "../commit/EventSink.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import { ProjectionStoreV2 } from "../projection/ProjectionStore.ts";
import { GIT_INDEX_LOCKED_DETAIL } from "../../workspace/source-control/git/driver/VcsProcess.ts";
import * as ProjectStore from "../../workspace/project/store/ProjectStore.ts";
import type { ProviderAdapterV2RollbackTarget } from "../policy/runtime/providerRuntimeTypes.ts";
import { ProviderSessionManagerV2 } from "../sessions/ProviderSessionManager.ts";
import { ExecutionPolicy } from "../binding/executionStart.ts";
import * as ThreadCommandExecutor from "../kernel/ThreadCommandExecutor.ts";

export const ROLLBACK_FAILED_MESSAGE =
  "The provider could not roll back this conversation. Try again; if it keeps failing, check the provider and server logs.";

export class CheckpointRollbackExecutionError extends Schema.TaggedError<CheckpointRollbackExecutionError>()(
  "CheckpointRollbackExecutionError",
  {
    reason: Schema.Literals([
      "rollback-target-invalid",
      "active-provider-changed",
      "provider-turn-unavailable",
      "unexpected-failure",
      "shared-workspace",
    ]),
    threadId: ThreadId,
    providerThreadId: ProviderThreadId,
    checkpointId: CheckpointId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "rollback-target-invalid":
        return `Rollback target ${this.checkpointId} for provider thread ${this.providerThreadId} on thread ${this.threadId} is incomplete or invalid.`;
      case "active-provider-changed":
        return `Active provider changed before rollback target ${this.checkpointId} could execute on thread ${this.threadId}.`;
      case "provider-turn-unavailable":
        return `Provider turn for rollback target ${this.checkpointId} is unavailable on provider thread ${this.providerThreadId}.`;
      case "shared-workspace":
        return SHARED_WORKSPACE_RESTORE_MESSAGE;
      case "unexpected-failure":
        return ROLLBACK_FAILED_MESSAGE;
    }
  }
}

const isCheckpointRollbackExecutionError = Schema.is(CheckpointRollbackExecutionError);
const isVcsProcessExitError = Schema.is(VcsProcessExitError);
const isCheckpointRestoreError = Schema.is(CheckpointRestoreError);

/**
 * The message clients see when a rollback fails. Only a held Git index lock
 * gets its own explanation; other reasons carry internal ids or raw Git
 * output, so they fall back to the generic message.
 */
export function rollbackFailureClientMessage(error: CheckpointRollbackExecutionError): string {
  const restoreCause = isCheckpointRestoreError(error.cause) ? error.cause.cause : undefined;
  return isVcsProcessExitError(restoreCause) && restoreCause.detail === GIT_INDEX_LOCKED_DETAIL
    ? GIT_INDEX_LOCKED_DETAIL
    : ROLLBACK_FAILED_MESSAGE;
}

type RollbackContext = Effect.Success<
  ReturnType<ProjectionStoreV2["Service"]["getCheckpointRollbackContext"]>
>;

type RollbackInput = Parameters<CheckpointRollbackServiceV2Shape["execute"]>[0];

const resolveRollbackTargetWith = Effect.fnUntraced(function* (
  projections: ProjectionStoreV2["Service"],
  context: RollbackContext,
  input: RollbackInput,
) {
  const checkpoint = context.checkpoint!;
  const providerThread = context.providerThread!;
  const targetOrdinal = checkpoint.appRunOrdinal ?? 0;
  if (targetOrdinal === 0) {
    return {
      type: "thread_start" as const,
      checkpointId: checkpoint.id,
      appRunOrdinal: 0 as const,
    };
  }
  const targetAttempt = context.targetAttempt;
  const targetTurn =
    latestProviderTurnForAttempt(context.providerTurns, targetAttempt?.id) ??
    context.providerTurns.find((turn) => turn.id === targetAttempt?.providerTurnId);
  if (
    targetAttempt === undefined ||
    targetTurn === undefined ||
    targetTurn.providerThreadId !== providerThread.id
  ) {
    return yield* new CheckpointRollbackExecutionError({
      reason: "provider-turn-unavailable",
      threadId: input.threadId,
      providerThreadId: input.providerThreadId,
      checkpointId: input.checkpointId,
    });
  }
  const { attempt } = yield* projections.getProviderControlContext(input.threadId, {
    providerThreadId: providerThread.id,
    providerTurnId: targetTurn.id,
    attemptId: targetAttempt.id,
  });
  const message =
    attempt === undefined
      ? undefined
      : yield* projections.getRunMessage(input.threadId, attempt.runId);
  return {
    type: "provider_turn" as const,
    checkpointId: checkpoint.id,
    appRunOrdinal: targetOrdinal,
    providerTurn: targetTurn,
    ...(message === undefined ? {} : { message }),
  };
});

const validateRollbackContext = (
  context: RollbackContext,
  input: RollbackInput,
  restoreFiles: boolean,
  linkedProjectFolder: boolean,
): Effect.Effect<void, CheckpointRollbackExecutionError> => {
  const { providerThread, checkpoint, scope } = context;
  if (
    providerThread === undefined ||
    providerThread.providerSessionId === null ||
    checkpoint === undefined ||
    scope === undefined ||
    // A repository's checkpoints follow the thread's; they are not a place to rewind to.
    typeof scope.repositoryPath === "string" ||
    checkpoint.scopeId !== scope.id ||
    // Missing or failed snapshots support conversation rewind; missing ones also restoring a
    // task folder's repositories.
    (checkpoint.status !== "ready" &&
      !(checkpoint.status === "error" && !restoreFiles) &&
      !(checkpoint.status === "missing" && (!restoreFiles || linkedProjectFolder)))
  ) {
    return Effect.fail(
      new CheckpointRollbackExecutionError({
        reason: "rollback-target-invalid",
        threadId: input.threadId,
        providerThreadId: input.providerThreadId,
        checkpointId: input.checkpointId,
      }),
    );
  }
  if (
    providerThread.id !== context.thread.activeProviderThreadId ||
    providerThread.providerInstanceId !== context.thread.modelSelection.instanceId
  ) {
    return Effect.fail(
      new CheckpointRollbackExecutionError({
        reason: "active-provider-changed",
        threadId: input.threadId,
        providerThreadId: input.providerThreadId,
        checkpointId: input.checkpointId,
      }),
    );
  }
  return Effect.void;
};

const buildRollbackEventsWith = Effect.fnUntraced(function* (input: {
  readonly ids: IdAllocator.IdAllocatorV2["Service"];
  readonly projections: ProjectionStoreV2["Service"];
  readonly path: Path.Path;
  readonly request: RollbackInput;
  readonly context: RollbackContext;
  readonly providerThread: NonNullable<RollbackContext["providerThread"]>;
  readonly snapshotProviderThread: NonNullable<RollbackContext["providerThread"]>;
  readonly targetOrdinal: number;
  readonly unrestorable: ReadonlyArray<{ readonly label?: string | null; readonly cwd: string }>;
}) {
  const now = yield* DateTime.now;
  const makeEvent = <Event extends ExecutionDomainEvent>(event: Omit<Event, "id">) =>
    Effect.map(
      input.ids.allocate.event({ threadId: event.threadId }),
      (id) =>
        ({
          ...event,
          id,
        }) as Event,
    );
  const events: Array<ExecutionDomainEvent> = [];
  // First, so a client that sees the runs rolled back already knows what was left.
  if (input.request.requestId !== undefined && input.unrestorable.length > 0) {
    const thread = yield* input.projections.getThread(input.request.threadId);
    events.push(
      yield* makeEvent({
        type: "thread.metadata-updated",
        threadId: input.request.threadId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: now,
        payload: {
          ...thread,
          rollbackUnrestored: {
            requestId: input.request.requestId,
            repositories: input.unrestorable.map(
              (repository) => repository.label ?? input.path.basename(repository.cwd),
            ),
          },
          updatedAt: now,
        },
      }),
    );
  }
  events.push(
    yield* makeEvent({
      type: "provider-thread.updated",
      threadId: input.request.threadId,
      driver: input.providerThread.driver,
      providerInstanceId: input.providerThread.providerInstanceId,
      occurredAt: now,
      payload: {
        ...input.snapshotProviderThread,
        lastRunOrdinal: input.targetOrdinal === 0 ? null : input.targetOrdinal,
        updatedAt: now,
      },
    }),
  );
  for (const staleCheckpoint of input.context.staleCheckpoints) {
    events.push(
      yield* makeEvent({
        type: "checkpoint.captured",
        threadId: input.request.threadId,
        ...(staleCheckpoint.runId === null ? {} : { runId: staleCheckpoint.runId }),
        nodeId: staleCheckpoint.nodeId,
        providerInstanceId: input.providerThread.providerInstanceId,
        occurredAt: now,
        payload: { ...staleCheckpoint, status: "stale" },
      }),
    );
  }
  for (const run of input.context.runsToRollback) {
    const rootNode = input.context.rootNodes.find((candidate) => candidate.id === run.rootNodeId);
    events.push(
      yield* makeEvent({
        type: "run.updated",
        threadId: input.request.threadId,
        runId: run.id,
        ...(rootNode === undefined ? {} : { nodeId: rootNode.id }),
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...run, status: "rolled_back", completedAt: now },
      }),
    );
    if (rootNode !== undefined) {
      events.push(
        yield* makeEvent({
          type: "node.updated",
          threadId: input.request.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...rootNode, status: "rolled_back", completedAt: now },
        }),
      );
    }
  }
  return events;
});

const discardRolledBackCheckpointsWith = Effect.fnUntraced(function* (input: {
  readonly checkpoints: GitTurnCheckpointService.GitTurnCheckpointService["Service"];
  readonly workspaceFoldersOpt: Option.Option<WorkspaceFolders.WorkspaceFolders["Service"]>;
  readonly ids: IdAllocator.IdAllocatorV2["Service"];
  readonly context: RollbackContext;
  readonly scope: NonNullable<RollbackContext["scope"]>;
  readonly threadId: ThreadId;
  readonly worktreePath: string | null;
}) {
  const staleScopeCheckpoints = input.context.staleCheckpoints.filter(
    (stale) => stale.scopeId === input.scope.id,
  );
  if (staleScopeCheckpoints.length > 0) {
    yield* input.checkpoints.deleteRefs({
      scopeId: input.scope.id,
      cwd: input.scope.cwd,
      checkpointRefs: staleScopeCheckpoints.map((candidate) => candidate.ref),
      checkpointIds: staleScopeCheckpoints.map((candidate) => candidate.id),
      projectId: input.context.thread.projectId,
      threadId: input.threadId,
    });
  }
  const repositoryScopes =
    Option.isSome(input.workspaceFoldersOpt) && input.context.thread.projectId !== null
      ? ((yield* loadRepositoryScopesIfReadable({
          workspaceFolders: input.workspaceFoldersOpt.value,
          idAllocator: input.ids,
          rootScope: input.scope,
          projectId: input.context.thread.projectId,
          worktreePath: input.worktreePath,
        })) ?? [])
      : [];
  yield* input.checkpoints.discardScopeSnapshots({
    scopes: repositoryScopes,
    ordinals: input.context.runsToRollback.map((run) => run.ordinal),
    projectId: input.context.thread.projectId,
    threadId: input.threadId,
  });
});

const restoreRollbackWorktreeWith = Effect.fnUntraced(function* <E = never>(input: {
  readonly taskFolders: TaskFolders.TaskFolders["Service"];
  readonly projects: ProjectStore.ProjectStoreV2["Service"];
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly gitWorkflow: GitWorkflowService.GitWorkflowService["Service"];
  readonly isManagedWorktreePath: (worktreePath: string) => Effect.Effect<boolean>;
  readonly taskFolder: Effect.Success<ReturnType<TaskFolders.TaskFolders["Service"]["find"]>>;
  readonly projectId: RollbackContext["thread"]["projectId"];
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly restoreFiles: boolean;
  readonly isolated: Effect.Effect<boolean, E>;
  readonly failSharedWorkspace: () => Effect.Effect<never, CheckpointRollbackExecutionError>;
}) {
  if (input.taskFolder !== null && input.branch != null) {
    // Cleanup can remove any of the folder's checkouts; the linked project folder has none.
    const branch = input.branch;
    yield* input.taskFolders.restore({
      taskFolder: input.taskFolder,
      branch,
      recreate: (checkout) =>
        input.gitWorkflow.pruneWorktrees({ cwd: checkout.repositoryPath }).pipe(
          Effect.andThen(
            input.gitWorkflow.createWorktree({
              cwd: checkout.repositoryPath,
              refName: branch,
              path: checkout.worktreePath,
            }),
          ),
        ),
    });
  } else if (input.worktreePath != null && input.branch != null && input.projectId !== null) {
    const project = yield* input.projects.get(input.projectId);
    if (Option.isSome(project)) {
      yield* recreateManagedWorktreeWithBackup({
        fileSystem: input.fileSystem,
        path: input.path,
        gitWorkflow: input.gitWorkflow,
        isManagedWorktreePath: input.isManagedWorktreePath,
        workspaceRoot: project.value.workspaceRoot,
        worktreePath: input.worktreePath,
        branch: input.branch,
        restoreFiles: input.restoreFiles,
        isolated: input.isolated,
        failSharedWorkspace: input.failSharedWorkspace,
      });
    }
  }
});

const runProviderRollbackAndRestoreWith = Effect.fnUntraced(function* (input: {
  readonly sessions: ProviderSessionManagerV2["Service"];
  readonly runtimePolicy: ExecutionPolicy["Service"];
  readonly checkpoints: GitTurnCheckpointService.GitTurnCheckpointService["Service"];
  readonly context: RollbackContext;
  readonly providerThread: NonNullable<RollbackContext["providerThread"]>;
  readonly scope: NonNullable<RollbackContext["scope"]>;
  readonly threadId: ThreadId;
  readonly rollbackTarget: ProviderAdapterV2RollbackTarget;
  readonly restoreFiles: boolean;
  readonly restoreTargets: ReadonlyArray<{
    readonly scope: { readonly id: CheckpointScopeId; readonly cwd: string };
    readonly checkpoint: {
      readonly id?: CheckpointId;
      readonly ordinalWithinScope: number;
      readonly ref: CheckpointRef;
      readonly status: "ready" | "missing" | "stale" | "error";
    };
  }>;
  readonly repositories: ReadonlyArray<{ readonly id: CheckpointScopeId; readonly cwd: string }>;
}) {
  const { context, providerThread, scope, threadId, restoreTargets, repositories } = input;
  const modelSelection = context.thread.modelSelection;
  const resolvedRuntimePolicy = yield* input.runtimePolicy.resolve({
    thread: context.thread,
    modelSelection,
  });
  const session = yield* input.sessions.open({
    threadId,
    providerSessionId: providerThread.providerSessionId!,
    modelSelection,
    runtimePolicy: resolvedRuntimePolicy,
    ...(providerThread.nativeThreadRef?.nativeId == null
      ? {}
      : { initialNativeThreadId: providerThread.nativeThreadRef.nativeId }),
  });
  // Rolled-back turns remain in audit history but no longer exist in the provider conversation.
  const rolledBackAttemptIds = new Set(context.rolledBackAttemptIds);
  const providerThreadTurns = context.providerTurns.filter(
    (turn) =>
      turn.providerThreadId === providerThread.id &&
      (turn.runAttemptId === null || !rolledBackAttemptIds.has(turn.runAttemptId)),
  );
  const snapshot =
    context.runsToRollback.length === 0
      ? { providerThread }
      : yield* session.rollbackThread({
          providerThread,
          target: input.rollbackTarget,
          providerThreadTurns,
        });
  if (input.restoreFiles) {
    yield* input.checkpoints.restore({
      allowDirty: true,
      projectId: context.thread.projectId,
      threadId,
      targets: restoreTargets.map((target) => ({
        scopeId: target.scope.id,
        cwd: target.scope.cwd,
        ...("id" in target.checkpoint && target.checkpoint.id !== undefined
          ? { checkpointId: target.checkpoint.id }
          : {}),
        ordinalWithinScope: target.checkpoint.ordinalWithinScope,
        ref: target.checkpoint.ref,
        status: target.checkpoint.status,
      })),
      scopes: [scope, ...repositories],
    });
  }
  return snapshot;
});

interface RollbackDeps {
  readonly checkpoints: GitTurnCheckpointService.GitTurnCheckpointService["Service"];
  readonly workspaceFoldersOpt: Option.Option<WorkspaceFolders.WorkspaceFolders["Service"]>;
  readonly gitWorkflow: GitWorkflowService.GitWorkflowService["Service"];
  readonly eventSink: EventSinkV2["Service"];
  readonly ids: IdAllocator.IdAllocatorV2["Service"];
  readonly projections: ProjectionStoreV2["Service"];
  readonly sessions: ProviderSessionManagerV2["Service"];
  readonly runtimePolicy: ExecutionPolicy["Service"];
  readonly fileSystem: FileSystem.FileSystem;
  readonly projects: ProjectStore.ProjectStoreV2["Service"];
  readonly path: Path.Path;
  readonly taskFolders: TaskFolders.TaskFolders["Service"];
  readonly threadCommands: ThreadCommandExecutor.ThreadCommandExecutor["Service"];
  readonly isManagedWorktreePath: (worktreePath: string) => Effect.Effect<boolean>;
}

const executeRollback = Effect.fn("orchestrationV2.checkpointRollback.execute")(function* (
  deps: RollbackDeps,
  input: RollbackInput,
) {
  const context = yield* deps.projections.getCheckpointRollbackContext(input.threadId, input);
  if (context.thread.deletedAt !== null) return;
  const restoreFiles = input.restoreFiles !== false;
  const { worktreePath, branch } = context.thread;
  const taskFolder = worktreePath === null ? null : yield* deps.taskFolders.find(worktreePath);
  yield* validateRollbackContext(
    context,
    input,
    restoreFiles,
    taskFolder !== null && !taskFolder.projectIsWorktree,
  );

  const providerThread = context.providerThread!;
  const checkpoint = context.checkpoint!;
  const scope = context.scope!;
  const targetOrdinal = checkpoint.appRunOrdinal ?? 0;
  const rollbackTarget = yield* resolveRollbackTargetWith(deps.projections, context, input);
  const isolated = isCheckpointRestoreIsolated(context.thread, scope, taskFolder, deps);
  const sharedWorkspace = () =>
    new CheckpointRollbackExecutionError({
      reason: "shared-workspace",
      threadId: input.threadId,
      providerThreadId: input.providerThreadId,
      checkpointId: input.checkpointId,
    });
  yield* restoreRollbackWorktreeWith({
    ...deps,
    taskFolder,
    projectId: context.thread.projectId,
    worktreePath,
    branch: branch ?? null,
    restoreFiles,
    isolated,
    failSharedWorkspace: sharedWorkspace,
  });
  if (restoreFiles && !(yield* isolated)) return yield* sharedWorkspace();

  // Before the provider conversation changes: a rewind with nothing to restore is refused.
  const { repositories, repositoryTargets, unrestorable } =
    yield* resolveRepositoryRestoreTargetsWith({
      workspaceFoldersOpt: deps.workspaceFoldersOpt,
      ids: deps.ids,
      projections: deps.projections,
      threadId: input.threadId,
      projectId: context.thread.projectId,
      worktreePath,
      scope,
      checkpoint,
      targetOrdinal,
      restoreFiles,
      taskFolder,
      failUnreadableRepositories: () =>
        Effect.fail(
          new CheckpointRollbackExecutionError({
            reason: "unexpected-failure",
            threadId: input.threadId,
            providerThreadId: input.providerThreadId,
            checkpointId: input.checkpointId,
            cause: new Error("The thread's repositories could not be read."),
          }),
        ),
    });
  const restoreTargets = [
    ...(checkpoint.status === "ready" ? [{ scope, checkpoint }] : []),
    ...repositoryTargets,
  ];
  if (restoreFiles && restoreTargets.length === 0) {
    return yield* new CheckpointRollbackExecutionError({
      reason: "rollback-target-invalid",
      threadId: input.threadId,
      providerThreadId: input.providerThreadId,
      checkpointId: input.checkpointId,
    });
  }

  const snapshot = yield* runProviderRollbackAndRestoreWith({
    ...deps,
    context,
    providerThread,
    scope,
    threadId: input.threadId,
    rollbackTarget,
    restoreFiles,
    restoreTargets,
    repositories,
  });
  yield* discardRolledBackCheckpointsWith({
    ...deps,
    context,
    scope,
    threadId: input.threadId,
    worktreePath,
  });
  // Lock against full-row thread writes that could restore the old native session after rollback.
  yield* deps.threadCommands.withLock(
    input.threadId,
    buildRollbackEventsWith({
      ...deps,
      request: input,
      context,
      providerThread,
      snapshotProviderThread: snapshot.providerThread,
      targetOrdinal,
      unrestorable,
    }).pipe(Effect.flatMap((events) => deps.eventSink.write({ events }))),
  );
});

export interface CheckpointRollbackServiceV2Shape {
  readonly execute: (input: {
    readonly threadId: ThreadId;
    readonly providerThreadId: ProviderThreadId;
    readonly checkpointId: CheckpointId;
    readonly scopeId: CheckpointScopeId;
    readonly restoreFiles?: boolean;
    /** The rewind command: names the request when repositories are reported as left unrestored. */
    readonly requestId?: CommandId;
  }) => Effect.Effect<void, CheckpointRollbackExecutionError>;
}

export class CheckpointRollbackServiceV2 extends Context.Service<
  CheckpointRollbackServiceV2,
  CheckpointRollbackServiceV2Shape
>()("@exodus/server/execution/checkpoints/CheckpointRollbackService/CheckpointRollbackServiceV2") {}

export const layer: Layer.Layer<
  CheckpointRollbackServiceV2,
  never,
  | GitTurnCheckpointService.GitTurnCheckpointService
  | GitWorkflowService.GitWorkflowService
  | EventSinkV2
  | IdAllocator.IdAllocatorV2
  | ProjectionStoreV2
  | ProviderSessionManagerV2
  | ExecutionPolicy
  | FileSystem.FileSystem
  | Path.Path
  | ProjectStore.ProjectStoreV2
  | ServerConfig.ServerConfig
  | ServerSettings.ServerSettingsService
  | TaskFolders.TaskFolders
  | ThreadCommandExecutor.ThreadCommandExecutor
> = Layer.effect(
  CheckpointRollbackServiceV2,
  Effect.gen(function* () {
    const checkpoints = yield* GitTurnCheckpointService.GitTurnCheckpointService;
    const workspaceFoldersOpt = yield* Effect.serviceOption(WorkspaceFolders.WorkspaceFolders);
    const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
    const eventSink = yield* EventSinkV2;
    const ids = yield* IdAllocator.IdAllocatorV2;
    const projections = yield* ProjectionStoreV2;
    const sessions = yield* ProviderSessionManagerV2;
    const runtimePolicy = yield* ExecutionPolicy;
    const fileSystem = yield* FileSystem.FileSystem;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const path = yield* Path.Path;
    const taskFolders = yield* TaskFolders.TaskFolders;
    const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const isManagedWorktreePath = yield* makeIsManagedWorktreePath;

    const deps: RollbackDeps = {
      checkpoints,
      workspaceFoldersOpt,
      gitWorkflow,
      eventSink,
      ids,
      projections,
      sessions,
      runtimePolicy,
      fileSystem,
      projects,
      path,
      taskFolders,
      threadCommands,
      isManagedWorktreePath,
    };
    const execute = (input: RollbackInput) => executeRollback(deps, input);

    return CheckpointRollbackServiceV2.of({
      // The inner execute owns the rollback span; this wrapper selects the workspace lease.
      execute: Effect.fnUntraced(
        function* (input) {
          // Storage cleanup removes worktrees under the same lease.
          const thread = yield* projections.getThread(input.threadId);
          if (thread.worktreePath === null) return yield* execute(input);
          const worktreePath = path.resolve(thread.worktreePath);
          const rollback = withWorkspaceLease(worktreePath, execute(input));
          // Shared-workspace restores are rejected and conversation-only rewinds
          // touch no files; reserving for them would stall turn starts on the
          // slow provider rollback for nothing.
          yield* input.restoreFiles === false
            ? rollback
            : withCheckpointRestoreReservation(fileSystem, path, worktreePath, rollback);
        },
        (effect, input) =>
          effect.pipe(
            Effect.mapError((cause) =>
              isCheckpointRollbackExecutionError(cause)
                ? cause
                : new CheckpointRollbackExecutionError({
                    reason: "unexpected-failure",
                    threadId: input.threadId,
                    providerThreadId: input.providerThreadId,
                    checkpointId: input.checkpointId,
                    cause,
                  }),
            ),
          ),
      ),
    });
  }),
);
