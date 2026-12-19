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
  repositoryRewindCheckpoint,
  type OrchestrationV2DomainEvent,
} from "@exodus/contracts/execution";
import { VcsProcessExitError } from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as GitWorkflowService from "../../../workspace/source-control/git/workflows/GitWorkflowService.ts";
import type * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import type * as ServerSettings from "../../../host/settings/serverSettings.ts";
import { makeIsManagedWorktreePath } from "../../../workspace/files/leases/worktreesDirectory.ts";
import * as TaskFolders from "../../../workspace/files/fs/TaskFolders.ts";
import {
  withCheckpointRestoreReservation,
  withWorkspaceLease,
} from "../../../workspace/files/leases/workspaceLease.ts";
import * as WorkspaceFolders from "../../../workspace/files/fs/WorkspaceFolders.ts";
import { CheckpointRestoreError } from "../../../workspace/source-control/git/gitCheckpointRestore.ts";
import * as GitTurnCheckpointService from "../../../workspace/source-control/git/GitTurnCheckpointService.ts";
import { repositoryScopesIfReadable as loadRepositoryScopesIfReadable } from "../../../workspace/source-control/git/checkpoint/CheckpointScopes.ts";
import {
  isCheckpointRestoreIsolated,
  SHARED_WORKSPACE_RESTORE_MESSAGE,
} from "./CheckpointRestoreSafety.ts";
import { EventSinkV2 } from "../commit/EventSink.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import { ProjectionStoreV2 } from "../projection/ProjectionStore.ts";
import { GIT_INDEX_LOCKED_DETAIL } from "../../../workspace/source-control/git/driver/VcsProcess.ts";
import * as ProjectStore from "../../../workspace/project/store/ProjectStore.ts";
import type { ProviderAdapterV2RollbackTarget } from "../policy/runtime/providerRuntimeTypes.ts";
import { ProviderSessionManagerV2 } from "../sessions/ProviderSessionManager.ts";
import { RuntimePolicyV2 } from "../projects/RuntimePolicy.ts";
import * as ThreadCommandExecutor from "../../kernel/ThreadCommandExecutor.ts";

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

const recreateManagedWorktreeWithBackup = Effect.fnUntraced(function* <E = never>(input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly gitWorkflow: GitWorkflowService.GitWorkflowService["Service"];
  readonly isManagedWorktreePath: (worktreePath: string) => Effect.Effect<boolean>;
  readonly workspaceRoot: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly restoreFiles: boolean;
  readonly isolated: Effect.Effect<boolean, E>;
  readonly failSharedWorkspace: () => Effect.Effect<never, CheckpointRollbackExecutionError>;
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

const resolveRepositoryRestoreTargetsWith = Effect.fnUntraced(function* (input: {
  readonly workspaceFoldersOpt: Option.Option<WorkspaceFolders.WorkspaceFolders["Service"]>;
  readonly ids: IdAllocator.IdAllocatorV2["Service"];
  readonly projections: ProjectionStoreV2["Service"];
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly checkpointId: CheckpointId;
  readonly projectId: Parameters<typeof loadRepositoryScopesIfReadable>[0]["projectId"];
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
}) {
  const readable =
    input.restoreFiles && input.taskFolder !== null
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
    return yield* new CheckpointRollbackExecutionError({
      reason: "unexpected-failure",
      threadId: input.threadId,
      providerThreadId: input.providerThreadId,
      checkpointId: input.checkpointId,
      cause: new Error("The thread's repositories could not be read."),
    });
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
>()(
  "@exodus/server/execution/engine/checkpoints/CheckpointRollbackService/CheckpointRollbackServiceV2",
) {}

export const layer: Layer.Layer<
  CheckpointRollbackServiceV2,
  never,
  | GitTurnCheckpointService.GitTurnCheckpointService
  | GitWorkflowService.GitWorkflowService
  | EventSinkV2
  | IdAllocator.IdAllocatorV2
  | ProjectionStoreV2
  | ProviderSessionManagerV2
  | RuntimePolicyV2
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
    const runtimePolicy = yield* RuntimePolicyV2;
    const fileSystem = yield* FileSystem.FileSystem;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const path = yield* Path.Path;
    const taskFolders = yield* TaskFolders.TaskFolders;
    const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const isManagedWorktreePath = yield* makeIsManagedWorktreePath;

    const execute = Effect.fn("orchestrationV2.checkpointRollback.execute")(function* (input: {
      readonly threadId: ThreadId;
      readonly providerThreadId: ProviderThreadId;
      readonly checkpointId: CheckpointId;
      readonly scopeId: CheckpointScopeId;
      readonly restoreFiles?: boolean;
      readonly requestId?: CommandId;
    }) {
      const context = yield* projections.getCheckpointRollbackContext(input.threadId, input);
      if (context.thread.deletedAt !== null) return;
      const { providerThread, checkpoint, scope, targetAttempt, runsToRollback, staleCheckpoints } =
        context;
      const restoreFiles = input.restoreFiles !== false;
      const { worktreePath, branch } = context.thread;
      const taskFolder = worktreePath === null ? null : yield* taskFolders.find(worktreePath);
      // A linked project folder is not a repository: it has no snapshot, by design.
      const linkedProjectFolder = taskFolder !== null && !taskFolder.projectIsWorktree;
      const invalidTarget = () =>
        new CheckpointRollbackExecutionError({
          reason: "rollback-target-invalid",
          threadId: input.threadId,
          providerThreadId: input.providerThreadId,
          checkpointId: input.checkpointId,
        });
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
        return yield* invalidTarget();
      }
      if (
        providerThread.id !== context.thread.activeProviderThreadId ||
        providerThread.providerInstanceId !== context.thread.modelSelection.instanceId
      ) {
        return yield* new CheckpointRollbackExecutionError({
          reason: "active-provider-changed",
          threadId: input.threadId,
          providerThreadId: input.providerThreadId,
          checkpointId: input.checkpointId,
        });
      }

      const targetOrdinal = checkpoint.appRunOrdinal ?? 0;
      const rollbackTarget: ProviderAdapterV2RollbackTarget =
        targetOrdinal === 0
          ? {
              type: "thread_start",
              checkpointId: checkpoint.id,
              appRunOrdinal: 0,
            }
          : yield* Effect.gen(function* () {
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

      const isolated = isCheckpointRestoreIsolated(context.thread, scope, taskFolder, {
        fileSystem,
        projections,
        projects,
        path,
      });
      const sharedWorkspace = () =>
        new CheckpointRollbackExecutionError({
          reason: "shared-workspace",
          threadId: input.threadId,
          providerThreadId: input.providerThreadId,
          checkpointId: input.checkpointId,
        });

      if (taskFolder !== null && branch != null) {
        // Cleanup can remove any of the folder's checkouts; the linked project folder has none.
        yield* taskFolders.restore({
          taskFolder,
          branch,
          recreate: (checkout) =>
            gitWorkflow.pruneWorktrees({ cwd: checkout.repositoryPath }).pipe(
              Effect.andThen(
                gitWorkflow.createWorktree({
                  cwd: checkout.repositoryPath,
                  refName: branch,
                  path: checkout.worktreePath,
                }),
              ),
            ),
        });
      } else if (worktreePath != null && branch != null) {
        const project = yield* projects.get(context.thread.projectId);
        if (Option.isSome(project)) {
          yield* recreateManagedWorktreeWithBackup({
            fileSystem,
            path,
            gitWorkflow,
            isManagedWorktreePath,
            workspaceRoot: project.value.workspaceRoot,
            worktreePath,
            branch,
            restoreFiles,
            isolated,
            failSharedWorkspace: sharedWorkspace,
          });
        }
      }

      if (restoreFiles && !(yield* isolated)) return yield* sharedWorkspace();

      // Before the provider conversation changes: a rewind with nothing to restore is refused.
      const { repositories, repositoryTargets, unrestorable } =
        yield* resolveRepositoryRestoreTargetsWith({
          workspaceFoldersOpt,
          ids,
          projections,
          threadId: input.threadId,
          providerThreadId: input.providerThreadId,
          checkpointId: input.checkpointId,
          projectId: context.thread.projectId,
          worktreePath,
          scope,
          checkpoint,
          targetOrdinal,
          restoreFiles,
          taskFolder,
        });
      const restoreTargets = [
        ...(checkpoint.status === "ready" ? [{ scope, checkpoint }] : []),
        ...repositoryTargets,
      ];
      if (restoreFiles && restoreTargets.length === 0) return yield* invalidTarget();

      const modelSelection = context.thread.modelSelection;
      const resolvedRuntimePolicy = yield* runtimePolicy.resolve({
        thread: context.thread,
        modelSelection,
      });
      const existingSession = context.providerSession;
      const session = yield* sessions.open({
        threadId: input.threadId,
        providerSessionId: providerThread.providerSessionId,
        modelSelection,
        runtimePolicy: resolvedRuntimePolicy,
        ...(existingSession === undefined ? {} : { resumeFromSession: existingSession }),
        ...(providerThread.nativeThreadRef?.nativeId == null
          ? {}
          : { initialNativeThreadId: providerThread.nativeThreadRef.nativeId }),
        ...(providerThread.nativeMetadata?.itemIdentityVersion === undefined
          ? {}
          : {
              initialProviderItemIdentityVersion: providerThread.nativeMetadata.itemIdentityVersion,
            }),
      });

      // Rolled-back turns remain in audit history but no longer exist in the provider conversation.
      const rolledBackAttemptIds = new Set(context.rolledBackAttemptIds);
      const providerThreadTurns = context.providerTurns.filter(
        (turn) =>
          turn.providerThreadId === providerThread.id &&
          (turn.runAttemptId === null || !rolledBackAttemptIds.has(turn.runAttemptId)),
      );

      const snapshot =
        runsToRollback.length === 0
          ? { providerThread }
          : yield* session.rollbackThread({
              providerThread,
              target: rollbackTarget,
              providerThreadTurns,
            });
      if (restoreFiles) {
        yield* checkpoints.restore({
          allowDirty: true,
          projectId: context.thread.projectId,
          threadId: input.threadId,
          targets: restoreTargets.map((target) => ({
            scopeId: target.scope.id,
            cwd: target.scope.cwd,
            ...("id" in target.checkpoint ? { checkpointId: target.checkpoint.id } : {}),
            ordinalWithinScope: target.checkpoint.ordinalWithinScope,
            ref: target.checkpoint.ref,
            status: target.checkpoint.status,
          })),
          scopes: [scope, ...repositories],
        });
      }
      const staleScopeCheckpoints = staleCheckpoints.filter((stale) => stale.scopeId === scope.id);
      if (staleScopeCheckpoints.length > 0) {
        yield* checkpoints.deleteRefs({
          scopeId: scope.id,
          cwd: scope.cwd,
          checkpointRefs: staleScopeCheckpoints.map((candidate) => candidate.ref),
          checkpointIds: staleScopeCheckpoints.map((candidate) => candidate.id),
          projectId: context.thread.projectId,
          threadId: input.threadId,
        });
      }
      const repositoryScopes = Option.isSome(workspaceFoldersOpt)
        ? ((yield* loadRepositoryScopesIfReadable({
            workspaceFolders: workspaceFoldersOpt.value,
            idAllocator: ids,
            rootScope: scope,
            projectId: context.thread.projectId,
            worktreePath,
          })) ?? [])
        : [];
      yield* checkpoints.discardScopeSnapshots({
        scopes: repositoryScopes,
        ordinals: runsToRollback.map((run) => run.ordinal),
        projectId: context.thread.projectId,
        threadId: input.threadId,
      });

      // Lock against full-row thread writes that could restore the old native session after rollback.
      yield* threadCommands.withLock(
        input.threadId,
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const makeEvent = <Event extends OrchestrationV2DomainEvent>(event: Omit<Event, "id">) =>
            Effect.map(
              ids.allocate.event({ threadId: event.threadId }),
              (id) =>
                ({
                  ...event,
                  id,
                }) as Event,
            );
          const events: Array<OrchestrationV2DomainEvent> = [];
          // First, so a client that sees the runs rolled back already knows what was left.
          if (input.requestId !== undefined && unrestorable.length > 0) {
            const thread = yield* projections.getThread(input.threadId);
            events.push(
              yield* makeEvent({
                type: "thread.metadata-updated",
                threadId: input.threadId,
                providerInstanceId: thread.providerInstanceId,
                occurredAt: now,
                payload: {
                  ...thread,
                  rollbackUnrestored: {
                    requestId: input.requestId,
                    repositories: unrestorable.map(
                      (repository) => repository.label ?? path.basename(repository.cwd),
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
              threadId: input.threadId,
              driver: providerThread.driver,
              providerInstanceId: providerThread.providerInstanceId,
              occurredAt: now,
              payload: {
                ...snapshot.providerThread,
                lastRunOrdinal: targetOrdinal === 0 ? null : targetOrdinal,
                updatedAt: now,
              },
            }),
          );
          for (const staleCheckpoint of staleCheckpoints) {
            events.push(
              yield* makeEvent({
                type: "checkpoint.captured",
                threadId: input.threadId,
                ...(staleCheckpoint.runId === null ? {} : { runId: staleCheckpoint.runId }),
                nodeId: staleCheckpoint.nodeId,
                providerInstanceId: providerThread.providerInstanceId,
                occurredAt: now,
                payload: { ...staleCheckpoint, status: "stale" },
              }),
            );
          }
          for (const run of runsToRollback) {
            const rootNode = context.rootNodes.find((candidate) => candidate.id === run.rootNodeId);
            events.push(
              yield* makeEvent({
                type: "run.updated",
                threadId: input.threadId,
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
                  threadId: input.threadId,
                  runId: run.id,
                  nodeId: rootNode.id,
                  providerInstanceId: run.providerInstanceId,
                  occurredAt: now,
                  payload: { ...rootNode, status: "rolled_back", completedAt: now },
                }),
              );
            }
          }
          yield* eventSink.write({ events });
        }),
      );
    });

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
