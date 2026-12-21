import {
  EXECUTION_WORKSPACE_PREPARATION_FAILURE_CODE,
  type ExecutionCommand,
  type ExecutionDomainEvent,
  type ExecutionServerCommand,
  type ExecutionThreadProjection,
  type ExecutionTurnItem,
} from "@exodus/contracts/execution";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import { latestExecutedRun } from "@exodus/shared/executionThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import { prepareRootRunScope } from "../../../workspace/source-control/git/checkpoint/CheckpointScopes.ts";
import { isActiveRun } from "../../kernel/queue/queueOrder.ts";
import { runStartFailureEvents } from "../../kernel/queue/startFailure.ts";
import type { PendingExecutionEffect } from "../../outbox/EffectOutbox.ts";
import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionStoreV2,
} from "../../projection/ProjectionStore.ts";
import type { ExecutionPolicy } from "../../binding/executionStart.ts";
import {
  emitCommandEvent,
  loadCommandProjection,
  nextTurnItemOrdinalForProjection,
} from "../router/context.ts";
import type { CommandDispatchContext } from "../../kernel/commandPlan.ts";
import { mapDispatchError, OrchestratorDispatchError } from "../../kernel/commandErrors.ts";
import { withoutPreparationResult } from "./queueMutations.ts";
import { WORKSPACE_PREPARATION_INPUT } from "../thread/threadLifecycle.ts";

const preparedRunState = (
  command: Extract<
    ExecutionCommand,
    {
      readonly type:
        | "prepared-run.release"
        | "prepared-run.progress"
        | "prepared-run.fail"
        | "prepared-run.retry";
    }
  >,
  projection: Pick<
    ExecutionThreadProjection,
    "runs" | "attempts" | "nodes" | "providerThreads" | "turnItems"
  >,
) => {
  const run = projection.runs.find((candidate) => candidate.id === command.runId);
  const attempt = projection.attempts.find((candidate) => candidate.id === run?.activeAttemptId);
  const rootNode = projection.nodes.find((candidate) => candidate.id === run?.rootNodeId);
  const providerThread = projection.providerThreads.find(
    (candidate) => candidate.id === run?.providerThreadId,
  );
  const preparationItem = projection.turnItems.find(
    (candidate): candidate is Extract<ExecutionTurnItem, { readonly type: "command_execution" }> =>
      candidate.runId === command.runId &&
      candidate.type === "command_execution" &&
      candidate.input === WORKSPACE_PREPARATION_INPUT,
  );
  if (
    run?.status !== (command.type === "prepared-run.retry" ? "failed" : "preparing") ||
    attempt === undefined ||
    rootNode === undefined ||
    providerThread === undefined ||
    preparationItem === undefined
  ) {
    return null;
  }
  return { run, attempt, rootNode, providerThread, preparationItem } as const;
};

interface PreparedRunDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly runtimePolicy: Pick<ExecutionPolicy["Service"], "resolve">;
}

function preparedRunContext({ projectionStore, idAllocator, runtimePolicy }: PreparedRunDeps) {
  const emit = (events: CommandDispatchContext["events"], command: ExecutionServerCommand) =>
    emitCommandEvent(idAllocator, events, command);
  const loadProjectionForCommand = <K extends ProjectionRecordField>(
    command: ExecutionCommand,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) => loadCommandProjection(projectionStore, command, fields, filter);
  return { emit, loadProjectionForCommand, projectionStore, idAllocator, runtimePolicy };
}

type PreparedRunContext = ReturnType<typeof preparedRunContext>;
function makeDispatchPreparedRunProgress({ emit, loadProjectionForCommand }: PreparedRunContext) {
  const dispatchPreparedRunProgress = Effect.fn("Orchestrator.dispatchPreparedRunProgress")(
    function* (
      command: Extract<ExecutionCommand, { readonly type: "prepared-run.progress" }>,
      events: Ref.Ref<Array<ExecutionDomainEvent>>,
    ) {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
        { turnItemTypes: ["command_execution"], turnItemRunId: command.runId },
      );
      const state = preparedRunState(command, projection);
      if (state === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not awaiting workspace preparation.`,
        });
      }
      const now = yield* DateTime.now;
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: {
          ...state.preparationItem,
          title: command.phase === "worktree" ? "Preparing worktree" : "Starting setup script",
          updatedAt: now,
        },
      });
    },
  );
  return dispatchPreparedRunProgress;
}

function makeDispatchPreparedRunRelease({
  emit,
  loadProjectionForCommand,
  runtimePolicy,
  idAllocator,
}: PreparedRunContext) {
  const dispatchPreparedRunRelease = Effect.fn("Orchestrator.dispatchPreparedRunRelease")(
    function* (
      command: Extract<ExecutionCommand, { readonly type: "prepared-run.release" }>,
      events: Ref.Ref<Array<ExecutionDomainEvent>>,
      effects: Ref.Ref<Array<PendingExecutionEffect>>,
    ) {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
        { turnItemTypes: ["command_execution"], turnItemRunId: command.runId },
      );
      const state = preparedRunState(command, projection);
      if (state === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not awaiting workspace preparation.`,
        });
      }
      const now = yield* DateTime.now;
      const resolvedRuntimePolicy = yield* runtimePolicy
        .resolve({ thread: projection.thread, modelSelection: state.run.modelSelection })
        .pipe(mapDispatchError(command));
      const checkpointScope = yield* prepareRootRunScope(idAllocator, {
        threadId: command.threadId,
        runId: state.run.id,
        rootNodeId: state.rootNode.id,
        providerThreadId: state.providerThread.id,
        cwd: resolvedRuntimePolicy.cwd ?? projection.thread.worktreePath ?? process.cwd(),
        createdAt: now,
      }).pipe(mapDispatchError(command));
      const emitEvent = emit(events, command);
      yield* emitEvent({
        type: "checkpoint-scope.created",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: checkpointScope,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: { ...state.rootNode, checkpointScopeId: checkpointScope.id },
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: {
          ...state.preparationItem,
          status: "completed",
          title: "Workspace ready",
          output: "Workspace preparation completed.",
          exitCode: 0,
          completedAt: now,
          updatedAt: now,
        },
      });
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: { ...state.run, status: "starting" },
      });
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:provider-turn.start:${state.run.id}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: { type: "provider-turn.start", runId: state.run.id },
        } satisfies PendingExecutionEffect,
      ]);
    },
  );
  return dispatchPreparedRunRelease;
}

function makeDispatchPreparedRunFail({
  emit,
  loadProjectionForCommand,
  projectionStore,
  idAllocator,
}: PreparedRunContext) {
  const dispatchPreparedRunFail = Effect.fn("Orchestrator.dispatchPreparedRunFail")(function* (
    command: Extract<ExecutionCommand, { readonly type: "prepared-run.fail" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
  ) {
    const projection = yield* loadProjectionForCommand(
      command,
      ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
      { turnItemTypes: ["command_execution"], turnItemRunId: command.runId },
    );
    const state = preparedRunState(command, projection);
    if (state === null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Run ${command.runId} is not awaiting workspace preparation.`,
      });
    }
    const now = yield* DateTime.now;
    const failureEvents = runStartFailureEvents({
      ...state,
      now,
      items: [
        {
          ...state.preparationItem,
          title: "Workspace preparation failed",
          output: command.failure.message,
          exitCode: 1,
        },
      ],
      error: {
        id: idAllocator.derive.turnItemFromProviderItem({
          driver: state.providerThread.driver,
          nativeItemId: `workspace-preparation-failure:${state.run.id}`,
        }),
        ordinal: yield* nextTurnItemOrdinalForProjection(projectionStore, projection),
        title: "Workspace preparation failed",
        failure: {
          ...command.failure,
          code: EXECUTION_WORKSPACE_PREPARATION_FAILURE_CODE,
        },
      },
    });
    const emitEvent = emit(events, command);
    for (const event of failureEvents) yield* emitEvent(event);
  });
  return dispatchPreparedRunFail;
}

function makeDispatchPreparedRunRetry({ emit, loadProjectionForCommand }: PreparedRunContext) {
  const dispatchPreparedRunRetry = Effect.fn("Orchestrator.dispatchPreparedRunRetry")(function* (
    command: Extract<ExecutionCommand, { readonly type: "prepared-run.retry" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
  ) {
    const projection = yield* loadProjectionForCommand(
      command,
      ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
      { turnItemTypes: ["command_execution", "error"], turnItemRunId: command.runId },
    );
    const state = preparedRunState(command, projection);
    const failureItem = projection.turnItems.find(
      (candidate): candidate is Extract<ExecutionTurnItem, { readonly type: "error" }> =>
        candidate.type === "error" &&
        candidate.status === "failed" &&
        candidate.failure.code === EXECUTION_WORKSPACE_PREPARATION_FAILURE_CODE,
    );
    if (
      state === null ||
      state.run.workspacePreparation === undefined ||
      failureItem === undefined ||
      projection.thread.archivedAt !== null ||
      projection.thread.deletedAt !== null
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Run ${command.runId} has no failed workspace preparation to retry.`,
      });
    }
    if (projection.runs.some((run) => run.id !== state.run.id && isActiveRun(run))) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Another run is active on this thread.",
      });
    }
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const scope = {
      threadId: command.threadId,
      runId: state.run.id,
      nodeId: state.rootNode.id,
      providerInstanceId: state.run.providerInstanceId,
      occurredAt: now,
    };
    yield* emitEvent({
      ...scope,
      type: "turn-item.updated",
      payload: { ...failureItem, status: "cancelled", updatedAt: now },
    });
    yield* emitEvent({
      ...scope,
      type: "turn-item.updated",
      payload: {
        ...withoutPreparationResult(state.preparationItem),
        status: "running",
        title: WORKSPACE_PREPARATION_INPUT,
        completedAt: null,
        updatedAt: now,
      },
    });
    yield* emitEvent({
      ...scope,
      type: "run-attempt.updated",
      payload: { ...state.attempt, status: "pending", completedAt: null },
    });
    yield* emitEvent({
      ...scope,
      type: "node.updated",
      payload: { ...state.rootNode, status: "pending", completedAt: null },
    });
    yield* emitEvent({
      ...scope,
      type: "run.updated",
      payload: { ...state.run, status: "preparing", completedAt: null },
    });
    // Messages held when this preparation failed follow the run again. A hold
    // from a later run (a stop, say) is not this failure's to release.
    const failureOwnsQueue = latestExecutedRun(projection.runs)?.id === state.run.id;
    for (const run of projection.runs) {
      if (!failureOwnsQueue || run.status !== "queued" || run.queueHeld !== true) continue;
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...run, queueHeld: false },
      });
    }
  });
  return dispatchPreparedRunRetry;
}

export function makePreparedRunCommands(deps: PreparedRunDeps) {
  const context = preparedRunContext(deps);
  return {
    dispatchPreparedRunProgress: makeDispatchPreparedRunProgress(context),
    dispatchPreparedRunRelease: makeDispatchPreparedRunRelease(context),
    dispatchPreparedRunFail: makeDispatchPreparedRunFail(context),
    dispatchPreparedRunRetry: makeDispatchPreparedRunRetry(context),
  };
}
