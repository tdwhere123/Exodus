import type {
  ExecutionDomainEvent,
  ExecutionInternalCommand,
  ExecutionRemoteTaskChild,
  ExecutionServerCommand,
  ExecutionSubagent,
} from "@exodus/contracts/execution";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import { subagentThreadTitle } from "@exodus/provider-core/server/subagentProjection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as Ref from "effect/Ref";

import { makeDelegationRecords } from "./delegationRecords.ts";
import { followUpOwnerRun } from "../../policy/CommandPolicy.ts";
import { isActiveRun } from "../../kernel/queue/queueOrder.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { emitCommandEvent, nextTurnItemOrdinalForProjection } from "../router/context.ts";
import { providerTurnForRun } from "../thread/contextTransferState.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
} from "../../kernel/commandErrors.ts";
import { delegatedCompletionPlanEvents, type makeCompletionCohort } from "./completionCohort.ts";
import { createProjectedTask, emitAppOwnedTaskCreation, subagentCount } from "./projectedTask.ts";

const reject = (command: Pick<ExecutionServerCommand, "commandId" | "type">, cause: string) =>
  new OrchestratorDispatchError({ commandId: command.commandId, commandType: command.type, cause });

const REMOTE_WORKER_UNSUPPORTED =
  "Remote peer delegation does not support non-waking workers (completionWake: never).";

const rejectUnsupportedRemoteWorker = (
  command: Extract<ExecutionInternalCommand, { readonly type: "delegated_task.remote.request" }>,
  subagents: ReadonlyArray<ExecutionSubagent> = [],
) =>
  command.completionWake === "never" ||
  subagents.some(
    (task) =>
      task.remoteChild?.environmentId === command.remoteChild.environmentId &&
      task.remoteChild.threadId === command.remoteChild.threadId &&
      task.completionWake === "never",
  )
    ? reject(command, REMOTE_WORKER_UNSUPPORTED)
    : Effect.void;

const requireSupportedRemoteParent = Effect.fn("execution.requireSupportedRemoteParent")(function* (
  projectionStore: ProjectionStoreV2["Service"],
  command: Extract<ExecutionInternalCommand, { readonly type: "delegated_task.remote.request" }>,
) {
  yield* rejectUnsupportedRemoteWorker(command);
  const parentProjection = yield* projectionStore
    .getThreadRecords(command.parentThreadId, ["runs", "subagents"], {
      runStatuses: ["preparing", "starting", "running", "waiting"],
      includeLatestExecutedRun: true,
    })
    .pipe(mapProjectionError(command.parentThreadId));
  yield* rejectUnsupportedRemoteWorker(command, parentProjection.subagents);
  return parentProjection;
});

export interface RemoteDelegationDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly stopReachedRun: (
    command: ExecutionServerCommand,
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<boolean, OrchestratorDispatchError>;
  readonly planDelegatedCompletionDelivery: ReturnType<
    typeof makeCompletionCohort
  >["planDelegatedCompletionDelivery"];
}

function makeRemoteRequest({ projectionStore, idAllocator, stopReachedRun }: RemoteDelegationDeps) {
  /**
   * Records a task that runs in a linked environment on its parent: the
   * task, its node and its turn item, as a local delegation does, but no child
   * thread here. The parent's own checks are the local request's.
   */
  return Effect.fn("execution.dispatch.remoteDelegatedTaskRequest")(function* (
    command: Extract<ExecutionInternalCommand, { readonly type: "delegated_task.remote.request" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
  ) {
    const parentProjection = yield* requireSupportedRemoteParent(projectionStore, command);
    const parentRun = parentProjection.runs.find(
      (candidate) => candidate.id === command.parentRunId,
    );
    // A follow-up to a finished task there binds as one to a child here does.
    const followsUp = parentProjection.subagents.some(
      (task) =>
        task.result !== null &&
        task.remoteChild?.environmentId === command.remoteChild.environmentId &&
        task.remoteChild.threadId === command.remoteChild.threadId,
    );
    if (
      parentRun === undefined ||
      (followsUp
        ? parentRun.id !== followUpOwnerRun(parentProjection.runs)?.id
        : !isActiveRun(parentRun)) ||
      parentRun.rootNodeId === null
    ) {
      return yield* reject(command, `Parent run ${command.parentRunId} is not active.`);
    }
    if (yield* stopReachedRun(command, command.parentThreadId, parentRun.id)) {
      return yield* reject(command, `Parent run ${command.parentRunId} is stopping.`);
    }
    const now = yield* DateTime.now;
    const taskNodeId = idAllocator.derive.delegatedTaskNode({ commandId: command.commandId });
    const taskTurnItemId = idAllocator.derive.delegatedTaskTurnItem({
      commandId: command.commandId,
    });
    const taskTitle = subagentThreadTitle({
      parentTitle: parentProjection.thread.title,
      prompt: command.task,
      ...(command.title === undefined ? {} : { title: command.title }),
      ordinal: (yield* subagentCount(projectionStore, command.parentThreadId)) + 1,
    });
    const providerRecords = yield* projectionStore
      .getRunProviderRecords(command.parentThreadId, parentRun.id, command.parentNodeId)
      .pipe(mapProjectionError(command.parentThreadId));
    yield* emitAppOwnedTaskCreation({
      idAllocator,
      command,
      events,
      turnItemId: taskTurnItemId,
      runId: parentRun.id,
      parentNodeId: command.parentNodeId,
      rootNodeId: parentRun.rootNodeId,
      nodeProviderThreadId: null,
      itemProviderThreadId: parentRun.providerThreadId,
      providerTurnId: providerTurnForRun(providerRecords, parentRun)?.id ?? null,
      ordinal: yield* nextTurnItemOrdinalForProjection(projectionStore, parentProjection),
      title: command.title ?? taskTitle,
      prompt: command.task,
      now,
      task: createProjectedTask(command, taskNodeId, now),
      scopeDriver: true,
    });
  });
}

function makeRemoteCompletion(
  { projectionStore, idAllocator, planDelegatedCompletionDelivery }: RemoteDelegationDeps,
  emitRemoteStopOwed: ReturnType<typeof makeRemoteStopOwed>,
) {
  const { readDelegatedCompletionPlanRecords } = makeDelegationRecords(projectionStore);

  /**
   * Completes a task that ran in a linked environment: the parent half of
   * `finalizeAppOwnedSubagent`, with the result its thread there ended with.
   * It runs under the parent's lock, so it never interleaves with a wake
   * policy change or a delivery on the same task.
   */
  return Effect.fn("execution.dispatch.remoteDelegatedTaskComplete")(function* (
    command: Extract<ExecutionInternalCommand, { readonly type: "delegated_task.remote.complete" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
  ) {
    const { subagents } = yield* projectionStore
      .getThreadRecords(command.parentThreadId, ["subagents"], { subagentIds: [command.taskId] })
      .pipe(mapProjectionError(command.parentThreadId));
    const task = subagents.find(
      (candidate) =>
        candidate.id === command.taskId &&
        candidate.origin === "app_owned" &&
        candidate.remoteChild !== undefined,
    );
    if (task === undefined) {
      return yield* reject(
        command,
        `Delegated task ${command.taskId} is not a remote task of thread ${command.parentThreadId}.`,
      );
    }
    if (
      command.stoppedThere === "stopped" &&
      (command.stopCount ?? 0) !== (task.remoteChild?.stopCount ?? 0)
    )
      return;
    const remoteChild =
      command.stoppedThere === undefined
        ? task.remoteChild
        : { ...task.remoteChild!, stoppedThere: true };
    // The first result stands; a repeated follower report records nothing, which
    // the dispatcher refuses. A stop there after the result is still recorded, but
    // a run that ended by itself does not settle a stop the task here still owes.
    if (task.result !== null) {
      // A Stop or cancel here that lost the race to the result still owes its stop.
      if (command.stoppedThere === undefined) {
        return yield* emitRemoteStopOwed(events, command, task, task.remoteChild!);
      }
      const owesStop =
        task.status === "cancelled" ||
        task.status === "interrupted" ||
        task.remoteChild?.stoppedThere === false;
      if (
        task.remoteChild?.stoppedThere === true ||
        (owesStop && command.stoppedThere !== "stopped")
      )
        return;
      const now = yield* DateTime.now;
      yield* emitCommandEvent(
        idAllocator,
        events,
        command,
      )({
        type: "subagent.updated",
        threadId: command.parentThreadId,
        ...(task.runId === null ? {} : { runId: task.runId }),
        nodeId: task.id,
        driver: task.driver,
        occurredAt: now,
        payload: { ...task, remoteChild, updatedAt: now },
      });
      return;
    }
    const now = yield* DateTime.now;
    const updatedTask: ExecutionSubagent = {
      ...task,
      remoteChild,
      status: command.status,
      result: command.result,
      ...(command.executedModel === undefined ? {} : { executedModel: command.executedModel }),
      completedAt: now,
      updatedAt: now,
    };
    const { parentRun, ...parentProjection } = yield* readDelegatedCompletionPlanRecords(
      command.parentThreadId,
      task,
    ).pipe(mapProjectionError(command.parentThreadId));
    const plan = yield* planDelegatedCompletionDelivery({
      parentProjection,
      parentRun,
      task,
      updatedTask,
      now,
    }).pipe(mapDispatchError(command));
    const emitEvent = emitCommandEvent(idAllocator, events, command);
    yield* emitEvent({
      type: "subagent.updated",
      threadId: command.parentThreadId,
      ...(task.runId === null ? {} : { runId: task.runId }),
      nodeId: task.id,
      driver: task.driver,
      occurredAt: now,
      payload: plan.task,
    });
    for (const event of delegatedCompletionPlanEvents(
      command.parentThreadId,
      plan,
      parentProjection.thread.providerInstanceId,
      now,
    )) {
      yield* emitEvent(event);
    }
  });
}

function makeRemoteStopOwed({ idAllocator }: RemoteDelegationDeps) {
  return Effect.fn("execution.dispatch.remoteStopOwed")(function* (
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
    command: Extract<
      ExecutionInternalCommand,
      { readonly type: "delegated_task.remote.complete" | "delegated_task.remote.stop" }
    >,
    task: ExecutionSubagent,
    remoteChild: ExecutionRemoteTaskChild,
  ) {
    const now = yield* DateTime.now;
    yield* emitCommandEvent(
      idAllocator,
      events,
      command,
    )({
      type: "subagent.updated",
      threadId: command.parentThreadId,
      ...(task.runId === null ? {} : { runId: task.runId }),
      nodeId: task.id,
      driver: task.driver,
      occurredAt: now,
      payload: {
        ...task,
        remoteChild: {
          ...remoteChild,
          stoppedThere: false,
          stopCount: (remoteChild.stopCount ?? 0) + 1,
        },
        updatedAt: now,
      },
    });
  });
}

export function makeRemoteDelegationCommands(deps: RemoteDelegationDeps) {
  const { projectionStore } = deps;
  const emitRemoteStopOwed = makeRemoteStopOwed(deps);
  const dispatchRemoteDelegatedTaskRequest = makeRemoteRequest(deps);
  const dispatchRemoteDelegatedTaskComplete = makeRemoteCompletion(deps, emitRemoteStopOwed);
  /**
   * Owes a stop to the thread there of a remote task that already has its
   * result. Only `remoteChild.stoppedThere` changes, so the result and its
   * delivery stand; the follower sends the stop and clears it.
   */
  const dispatchRemoteDelegatedTaskStop = Effect.fn("execution.dispatch.remoteDelegatedTaskStop")(
    function* (
      command: Extract<ExecutionInternalCommand, { readonly type: "delegated_task.remote.stop" }>,
      events: Ref.Ref<Array<ExecutionDomainEvent>>,
    ) {
      const { subagents } = yield* projectionStore
        .getThreadRecords(command.parentThreadId, ["subagents"], { subagentIds: [command.taskId] })
        .pipe(mapProjectionError(command.parentThreadId));
      const task = subagents.find(
        (candidate) =>
          candidate.id === command.taskId &&
          candidate.origin === "app_owned" &&
          candidate.remoteChild !== undefined &&
          candidate.result !== null,
      );
      if (task?.remoteChild === undefined) {
        return yield* reject(
          command,
          `Delegated task ${command.taskId} is not a finished remote task of thread ${command.parentThreadId}.`,
        );
      }
      yield* emitRemoteStopOwed(events, command, task, task.remoteChild);
    },
  );

  return {
    dispatchRemoteDelegatedTaskRequest,
    dispatchRemoteDelegatedTaskComplete,
    dispatchRemoteDelegatedTaskStop,
  };
}
