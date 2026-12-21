import {
  repositoryRewindCheckpoint,
  type ExecutionCommand,
  type ExecutionDomainEvent,
  type ExecutionInternalCommand,
  type ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Ref from "effect/Ref";

import type * as TaskFolderStore from "../../../workspace/files/fs/TaskFolderStore.ts";
import {
  isCheckpointRestoreIsolated,
  SHARED_WORKSPACE_RESTORE_MESSAGE,
} from "../../checkpoints/CheckpointRestoreSafety.ts";
import type { CommandPolicyV2 } from "../../policy/CommandPolicy.ts";
import type { PendingExecutionEffect } from "../../outbox/EffectOutbox.ts";
import type * as ProjectStore from "../../../workspace/project/store/ProjectStore.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import { emitCommandEvent, loadCommandProjection } from "../router/context.ts";
import { providerTurnForRun } from "../thread/contextTransferState.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  OrchestratorProviderAdapterError,
} from "../../kernel/commandErrors.ts";

interface RollbackDeps {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly providerAdapters: Pick<ProviderAdapterRegistryV2["Service"], "get">;
  readonly commandPolicy: Pick<CommandPolicyV2["Service"], "ensureRollback">;
  readonly taskFolderStore: Pick<TaskFolderStore.TaskFolderStore["Service"], "findContaining">;
  readonly projects: ProjectStore.ProjectStoreV2["Service"];
  readonly path: Path.Path;
  readonly fileSystem: FileSystem.FileSystem;
}
type RollbackCommand = Extract<ExecutionCommand, { readonly type: "checkpoint.rollback" }>;

function* loadRollbackProvider(
  { projectionStore, providerAdapters, commandPolicy }: RollbackDeps,
  command: RollbackCommand,
) {
  const projection = yield* loadCommandProjection(
    projectionStore,
    command,
    ["providerThreads", "checkpoints", "checkpointScopes", "runs", "providerTurns", "attempts"],
    { turnItemTypes: [], messageRoles: ["user"] },
  );
  if (projection.thread.deletedAt !== null) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Thread ${command.threadId} is deleted.`,
    });
  }
  const providerThread = projection.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  );
  if (providerThread === undefined) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: "No active provider thread exists for rollback.",
    });
  }
  if (providerThread.providerSessionId === null) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Provider thread ${providerThread.id} has no provider session.`,
    });
  }

  const modelSelection = projection.thread.modelSelection;
  const capabilities = yield* providerAdapters.get(modelSelection.instanceId).pipe(
    Effect.flatMap((adapter) => adapter.getCapabilities()),
    Effect.mapError(
      (cause) =>
        new OrchestratorProviderAdapterError({
          commandId: command.commandId,
          providerInstanceId: modelSelection.instanceId,
          cause,
        }),
    ),
  );
  yield* mapDispatchError(command)(
    commandPolicy.ensureRollback({
      commandId: command.commandId,
      threadId: command.threadId,
      providerInstanceId: modelSelection.instanceId,
      capabilities,
    }),
  );

  return { projection, providerThread, modelSelection };
}

function* resolveRollbackTarget(
  { taskFolderStore, projects, path, fileSystem, projectionStore }: RollbackDeps,
  command: RollbackCommand,
  projection: Pick<ExecutionThreadProjection, "thread" | "checkpoints" | "checkpointScopes">,
) {
  const targetCheckpoint = projection.checkpoints.find(
    (candidate) => candidate.id === command.checkpointId,
  );
  if (targetCheckpoint === undefined) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Checkpoint ${command.checkpointId} was not found.`,
    });
  }
  const worktreePath = projection.thread.worktreePath;
  const taskFolder =
    command.restoreFiles === false || worktreePath === null
      ? null
      : yield* taskFolderStore.findContaining(worktreePath).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        );
  // A task folder's linked project folder has no snapshot; its repositories can still restore.
  const restoresRepositories =
    taskFolder !== null &&
    !taskFolder.projectIsWorktree &&
    projection.checkpointScopes.some(
      (scope) =>
        typeof scope.repositoryPath === "string" &&
        repositoryRewindCheckpoint(
          projection.checkpoints.filter((candidate) => candidate.scopeId === scope.id),
          targetCheckpoint.appRunOrdinal ?? 0,
        ) !== null,
    );
  // Missing or failed snapshots otherwise support conversation rewind only.
  if (
    targetCheckpoint.status !== "ready" &&
    !(targetCheckpoint.status === "error" && command.restoreFiles === false) &&
    !(
      targetCheckpoint.status === "missing" &&
      (command.restoreFiles === false || restoresRepositories)
    )
  ) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Checkpoint ${command.checkpointId} is ${targetCheckpoint.status} and cannot be restored.`,
    });
  }
  const targetScope = projection.checkpointScopes.find(
    (candidate) => candidate.id === targetCheckpoint.scopeId,
  );
  if (targetScope === undefined) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Checkpoint scope ${targetCheckpoint.scopeId} was not found.`,
    });
  }
  if (targetScope.id !== command.scopeId) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Checkpoint ${command.checkpointId} belongs to scope ${targetScope.id}, not ${command.scopeId}.`,
    });
  }
  // A repository's checkpoints follow the thread's; they are not a place to rewind to.
  if (typeof targetScope.repositoryPath === "string") {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `Checkpoint ${command.checkpointId} belongs to a tracked repository; roll back to the thread's own checkpoint instead.`,
    });
  }
  if (command.restoreFiles !== false) {
    const isolated = yield* isCheckpointRestoreIsolated(
      projection.thread,
      targetScope,
      taskFolder,
      {
        projects,
        path,
        fileSystem,
        projections: projectionStore,
      },
    ).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause,
          }),
      ),
    );
    if (!isolated)
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: SHARED_WORKSPACE_RESTORE_MESSAGE,
      });
  }

  return { targetCheckpoint, targetScope };
}

function makeRollbackFailure({ projectionStore, idAllocator }: RollbackDeps) {
  return Effect.fn("Orchestrator.dispatchCheckpointRollbackFail")(function* (
    command: Extract<ExecutionInternalCommand, { readonly type: "checkpoint.rollback.fail" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
  ) {
    const thread = yield* projectionStore
      .getThread(command.threadId)
      .pipe(mapDispatchError(command));
    if (thread.deletedAt !== null) return;
    if (thread.rollbackRequestId !== command.requestId) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Rollback ${command.requestId} is no longer the thread's current rollback.`,
      });
    }
    const now = yield* DateTime.now;
    yield* emitCommandEvent(
      idAllocator,
      events,
      command,
    )({
      type: "thread.metadata-updated",
      threadId: command.threadId,
      providerInstanceId: thread.providerInstanceId,
      occurredAt: now,
      payload: {
        ...thread,
        rollbackFailure: { requestId: command.requestId, message: command.message },
        updatedAt: now,
      },
    });
  });
}

export function makeCheckpointRollbackCommands(deps: RollbackDeps) {
  const { idAllocator } = deps;
  const dispatchCheckpointRollback = Effect.fn("Orchestrator.dispatchCheckpointRollback")(
    function* (
      command: Extract<ExecutionCommand, { readonly type: "checkpoint.rollback" }>,
      events: Ref.Ref<Array<ExecutionDomainEvent>>,
      effects: Ref.Ref<Array<PendingExecutionEffect>>,
    ) {
      const { projection, providerThread, modelSelection } = yield* loadRollbackProvider(
        deps,
        command,
      );
      const { targetCheckpoint, targetScope } = yield* resolveRollbackTarget(
        deps,
        command,
        projection,
      );
      const targetOrdinal = targetCheckpoint.appRunOrdinal ?? 0;
      if (targetOrdinal > 0) {
        const targetRun = projection.runs.find((run) => run.ordinal === targetOrdinal);
        const targetProviderTurn =
          targetRun === undefined ? undefined : providerTurnForRun(projection, targetRun);
        if (
          targetRun === undefined ||
          targetRun.status === "rolled_back" ||
          targetProviderTurn === undefined
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Cannot roll back to checkpoint ${targetCheckpoint.id}: its provider turn is unavailable.`,
          });
        }
        if (targetProviderTurn.providerThreadId !== providerThread.id) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Cannot roll back provider thread ${providerThread.id} to checkpoint ${targetCheckpoint.id}: target provider turn ${targetProviderTurn.id} belongs to provider thread ${targetProviderTurn.providerThreadId}.`,
          });
        }
      }

      const now = yield* DateTime.now;
      yield* emitCommandEvent(
        idAllocator,
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        providerInstanceId: projection.thread.providerInstanceId,
        occurredAt: now,
        payload: {
          ...projection.thread,
          rollbackRequestId: command.commandId,
          rollbackFailure: null,
          rollbackUnrestored: null,
          updatedAt: now,
        },
      });
      yield* emitCommandEvent(
        idAllocator,
        events,
        command,
      )({
        type: "checkpoint.rollback-requested",
        threadId: command.threadId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: {
          scopeId: targetScope.id,
          checkpointId: targetCheckpoint.id,
          requestedAt: now,
        },
      });
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:provider-thread.rollback:${providerThread.id}:${targetCheckpoint.id}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "provider-thread.rollback",
            ...(command.restoreFiles === undefined ? {} : { restoreFiles: command.restoreFiles }),
            providerThreadId: providerThread.id,
            checkpointId: targetCheckpoint.id,
            scopeId: targetScope.id,
          },
        } satisfies PendingExecutionEffect,
      ]);
    },
  );

  const dispatchCheckpointRollbackFail = makeRollbackFailure(deps);
  return { dispatchCheckpointRollback, dispatchCheckpointRollbackFail };
}
