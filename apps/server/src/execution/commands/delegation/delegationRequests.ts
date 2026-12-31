import { createProjectedTask, emitAppOwnedTaskCreation, subagentCount } from "./projectedTask.ts";
import { mayStartSubagentFollowup } from "../../kernel/commandScope.ts";
import {
  isProviderNativeSubagentThread,
  type ExecutionCommand,
  type ExecutionDomainEvent,
  type ExecutionRun,
  type ExecutionServerCommand,
  type ExecutionSubagent,
} from "@exodus/contracts/execution";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import type { ProviderContinuationRequest } from "@exodus/provider-core/server/ProviderContinuationRequests";
import {
  makeSubagentChildThread,
  subagentThreadTitle,
} from "@exodus/provider-core/server/subagentProjection";
import { hasPendingBackgroundSubagent } from "@exodus/shared/executionPendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import { DispatchExecutionSnapshot } from "../../binding/executionSnapshots.ts";
import { followUpOwnerRun } from "../../policy/CommandPolicy.ts";
import { isActiveRun } from "../../kernel/queue/queueOrder.ts";
import type { PendingExecutionEffect } from "../../outbox/EffectOutbox.ts";
import { isUndeliveredMailboxSteer } from "../../policy/NotificationMailbox.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import { emitCommandEvent, nextTurnItemOrdinalForProjection } from "../router/context.ts";
import {
  createCommandDispatchContext,
  finalizeCommandDispatchPlan,
  delegationTargetScope,
} from "../../kernel/commandPlan.ts";
import { contextSourcePointForRun, providerTurnForRun } from "../thread/contextTransferState.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  OrchestratorProviderAdapterError,
  OrchestratorSubagentThreadReadOnlyError,
  type OrchestratorV2Error,
} from "../../kernel/commandErrors.ts";
import {
  delegatedCompletionPlanEvents,
  hasLiveRun,
  isTerminalDelegatedTaskStatus,
  type makeCompletionCohort,
  subagentUpdatedEvent,
} from "./completionCohort.ts";
import { makeDelegationRecords } from "./delegationRecords.ts";
import { isWorkerDelegationId } from "../../binding/workerCausality.ts";

function pendingFollowupAttempt(
  pending: ReadonlyArray<ExecutionDomainEvent>,
  messageId: Extract<ExecutionCommand, { readonly type: "message.dispatch" }>["messageId"],
) {
  const message = pending
    .flatMap((event) =>
      event.type === "message.updated" && event.payload.id === messageId ? [event.payload] : [],
    )
    .at(-1);
  if (message?.runId == null) return undefined;
  // Only new attempts can own tasks; steers join an existing snapshot that cannot settle newly bound tasks.
  const startsAttempt = pending.some(
    (event) =>
      (event.type === "run.created" && event.payload.id === message.runId) ||
      (event.type === "run-attempt.created" && event.payload.runId === message.runId),
  );
  return startsAttempt ? { message, runId: message.runId } : undefined;
}

const reject = (command: Pick<ExecutionServerCommand, "commandId" | "type">, cause: string) =>
  new OrchestratorDispatchError({ commandId: command.commandId, commandType: command.type, cause });

export function makeDelegatedDeliveryOffers({
  projectionStore,
  continuationRequests,
}: {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly continuationRequests: {
    readonly offer: (request: ProviderContinuationRequest) => Effect.Effect<void>;
  };
}) {
  const offerDelegatedCompletionDelivery =
    /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
    Effect.fnUntraced(function* (threadId: ThreadId, parentRunId: RunId, recovery?: "startup") {
      const controls = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
        runIds: [parentRunId],
      });
      const parentRun = controls.runs[0];
      const cohort = parentRun?.delegatedCompletion;
      const delivery = cohort?.delivery;
      if (
        parentRun === undefined ||
        cohort?.disposition !== "open" ||
        delivery == null ||
        delivery.taskIds.length === 0 ||
        controls.thread.archivedAt !== null ||
        controls.thread.deletedAt !== null
      )
        return;
      const messages = yield* projectionStore.getThreadRecords(threadId, ["messages"], {
        messageIds: [delivery.messageId],
      });
      const message = messages.messages[0];
      if (message !== undefined) {
        if (message.delegatedCompletion === undefined || message.runId === null) return;
        const runs = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
          runIds: [message.runId],
        });
        const run = runs.runs[0];
        const turns = yield* projectionStore.getThreadRecords(threadId, ["providerTurns"], {
          providerTurnAttemptIds: run?.activeAttemptId == null ? [] : [run.activeAttemptId],
        });
        if (!isUndeliveredMailboxSteer({ ...messages, ...runs, ...turns }, delivery.messageId))
          return;
      }
      const { providerThreads } = yield* projectionStore.getThreadRecords(
        threadId,
        ["providerThreads"],
        {
          providerThreadIds:
            parentRun.providerThreadId === null ? [] : [parentRun.providerThreadId],
        },
      );
      const providerThread =
        parentRun.providerThreadId === null
          ? undefined
          : providerThreads.find((candidate) => candidate.id === parentRun.providerThreadId);
      if (providerThread === undefined) return;
      yield* continuationRequests.offer({
        ...(recovery === undefined ? {} : { recovery }),
        threadId,
        providerThreadId: providerThread.id,
        delegatedCompletion: {
          parentRunId,
          generation: delivery.generation,
          messageId: delivery.messageId,
        },
      });
    });

  const offerDelegatedCompletionDeliveries = Effect.fnUntraced(function* (threadId: ThreadId) {
    const { runs } = yield* projectionStore.getThreadRecords(threadId, ["runs"]);
    for (const run of runs) {
      if (run.delegatedCompletion?.delivery != null) {
        yield* offerDelegatedCompletionDelivery(threadId, run.id);
      }
    }
  });

  const offerChildTaskDeliveries = Effect.fnUntraced(function* (
    parentThreadId: ThreadId,
    childThreadId: ThreadId,
  ) {
    const child = yield* projectionStore.getThread(childThreadId);
    if (child.forkedFrom?.type === "node" && isWorkerDelegationId(child.forkedFrom.nodeId)) return;
    // A task's wake lives on the run that requested it; the parent's other wakes are not this child's.
    const { subagents } = yield* projectionStore.getThreadRecords(parentThreadId, ["subagents"], {
      subagentChildThreadIds: [childThreadId],
    });
    const parentRunIds = new Set<RunId>();
    for (const task of subagents) {
      if (task.runId !== null && task.completionWake !== "never") parentRunIds.add(task.runId);
    }
    for (const parentRunId of parentRunIds) {
      yield* offerDelegatedCompletionDelivery(parentThreadId, parentRunId);
    }
  });

  return {
    offerDelegatedCompletionDelivery,
    offerDelegatedCompletionDeliveries,
    offerChildTaskDeliveries,
  };
}

// Reject unsupported provider children even when their thread ids are known.
export const refuseNativeSubagentMessage = Effect.fnUntraced(function* (
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThread">,
  command: Pick<ExecutionCommand, "commandId"> & { readonly threadId: ThreadId },
) {
  const thread = yield* projectionStore
    .getThread(command.threadId)
    .pipe(mapProjectionError(command.threadId));
  if (isProviderNativeSubagentThread(thread)) {
    return yield* new OrchestratorSubagentThreadReadOnlyError({
      commandId: command.commandId,
      threadId: command.threadId,
    });
  }
});

/**
 * Thread lineage and fork origin are immutable, so this
 * is safe to read without holding either thread's dispatch lock.
 */
export const appOwnedSubagentParentThreadId = Effect.fn(
  "Orchestrator.appOwnedSubagentParentThreadId",
)(function* (
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThread">,
  childThreadId: ThreadId,
) {
  const childThread = yield* projectionStore.getThread(childThreadId);
  const lineage = childThread.lineage;
  return lineage.relationshipToParent === "subagent" &&
    lineage.parentThreadId !== null &&
    childThread.forkedFrom?.type === "node" &&
    !isWorkerDelegationId(childThread.forkedFrom.nodeId)
    ? lineage.parentThreadId
    : undefined;
});

export interface DelegationRequestDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly providerAdapters: Pick<ProviderAdapterRegistryV2["Service"], "get">;
  readonly stopReachedRun: (
    command: ExecutionServerCommand,
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<boolean, OrchestratorDispatchError>;
  readonly dispatchMessage: (
    command: Extract<ExecutionCommand, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
    effects: Ref.Ref<Array<PendingExecutionEffect>>,
  ) => Effect.Effect<unknown, OrchestratorV2Error>;
  readonly planDelegatedCompletionDelivery: ReturnType<
    typeof makeCompletionCohort
  >["planDelegatedCompletionDelivery"];
}

// A native background subagent keeps delegating after the latest run settles.
const backgroundSubagentOutlivesRun = Effect.fn("Orchestrator.backgroundSubagentOutlivesRun")(
  function* (
    projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadShell">,
    run: ExecutionRun,
  ) {
    const shell = yield* projectionStore
      .getThreadShell(run.threadId)
      .pipe(mapProjectionError(run.threadId));
    return (
      shell?.archivedAt === null &&
      shell.activeRunId === null &&
      shell.latestRunId === run.id &&
      hasPendingBackgroundSubagent(shell.pendingBackgroundTasks, run.providerInstanceId)
    );
  },
);

type Delegation = Extract<ExecutionServerCommand, { type: "delegated_task.request" }>;
function makeDelegationResolver({
  projectionStore,
  idAllocator,
  providerAdapters,
  stopReachedRun,
}: DelegationRequestDeps) {
  return Effect.fn("Execution.resolveDelegation")(function* (command: Delegation) {
    const parentProjection = yield* projectionStore
      .getRunProviderRecords(command.parentThreadId, command.parentRunId, command.parentNodeId)
      .pipe(mapProjectionError(command.parentThreadId));
    const {
      thread: parentThread,
      runs: [parentRun],
      nodes: [parentNode],
    } = parentProjection;
    const workerSnapshot = yield* DispatchExecutionSnapshot;
    if (command.completionWake === "never" && workerSnapshot === undefined) {
      return yield* reject(command, "Non-waking delegation requires an admitted Worker.");
    }
    if (
      parentRun === undefined ||
      !(
        isActiveRun(parentRun) ||
        (workerSnapshot !== undefined && parentRun.status === "completed") ||
        (yield* backgroundSubagentOutlivesRun(projectionStore, parentRun))
      )
    ) {
      return yield* reject(command, `Parent run ${command.parentRunId} is not active.`);
    }
    if (yield* stopReachedRun(command, command.parentThreadId, parentRun.id)) {
      return yield* reject(command, `Parent run ${command.parentRunId} is stopping.`);
    }
    if (parentNode?.runId !== parentRun.id || parentRun.rootNodeId === null) {
      return yield* reject(
        command,
        `Parent node ${command.parentNodeId} is not part of active run ${parentRun.id}.`,
      );
    }

    const { driver } = yield* providerAdapters.get(command.modelSelection.instanceId).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorProviderAdapterError({
            commandId: command.commandId,
            providerInstanceId: command.modelSelection.instanceId,
            cause,
          }),
      ),
    );

    const now = command.createdAt ?? (yield* DateTime.now);
    const derive = idAllocator.derive;
    const taskNodeId = derive.delegatedTaskNode({ commandId: command.commandId });
    const childThreadId = derive.delegatedTaskThread({ commandId: command.commandId });
    const taskTitle = subagentThreadTitle({
      parentTitle: parentThread.title,
      prompt: command.task,
      ...(command.title === undefined ? {} : { title: command.title }),
      ordinal:
        workerSnapshot === undefined
          ? (yield* subagentCount(projectionStore, command.parentThreadId)) + 1
          : 1,
    });
    const childThread = makeSubagentChildThread({
      parentThread,
      targetScope: delegationTargetScope(parentThread, command, workerSnapshot !== undefined),
      linkOrigin: parentThread.linkOrigin,
      childThreadId,
      parentNodeId: taskNodeId,
      activeProviderThreadId: null,
      title: taskTitle,
      now,
      createdBy: command.createdBy,
      creationSource: command.creationSource,
    });
    return {
      parentProjection,
      parentRun,
      rootNodeId: parentRun.rootNodeId,
      childThread,
      task:
        workerSnapshot === undefined
          ? createProjectedTask({ ...command, childThreadId, driver }, taskNodeId, now)
          : undefined,
      now,
      driver,
    };
  });
}

function makeRequestPlanner(deps: DelegationRequestDeps) {
  const { idAllocator, projectionStore, dispatchMessage } = deps;
  const resolveDelegation = makeDelegationResolver(deps);
  return Effect.fn("Execution.planDelegatedTaskRequest")(function* (command: Delegation) {
    const { parentProjection, parentRun, rootNodeId, childThread, task, now, driver } =
      yield* resolveDelegation(command);
    const childThreadId = childThread.id;
    const childMessageId = idAllocator.derive.delegatedTaskMessage(command);
    const taskTurnItemId = idAllocator.derive.delegatedTaskTurnItem(command);
    const context = yield* createCommandDispatchContext();
    const { events, effects } = context;
    const emitEvent = emitCommandEvent(idAllocator, events, command);
    yield* emitEvent({
      type: "thread.created",
      threadId: childThreadId,
      driver,
      providerInstanceId: command.modelSelection.instanceId,
      occurredAt: now,
      payload: childThread,
    });
    if (task !== undefined) {
      yield* emitAppOwnedTaskCreation({
        idAllocator,
        command,
        events,
        turnItemId: taskTurnItemId,
        runId: parentRun.id,
        parentNodeId: command.parentNodeId,
        rootNodeId,
        nodeProviderThreadId: null,
        itemProviderThreadId: parentRun.providerThreadId,
        providerTurnId: providerTurnForRun(parentProjection, parentRun)?.id ?? null,
        ordinal: yield* nextTurnItemOrdinalForProjection(projectionStore, parentProjection),
        title: command.title ?? childThread.title,
        prompt: command.task,
        now,
        task,
        scopeDriver: true,
      });
    }

    yield* dispatchMessage(
      {
        type: "message.dispatch",
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        commandId: command.commandId,
        threadId: childThreadId,
        senderThreadId: command.parentThreadId,
        messageId: childMessageId,
        text: command.task,
        attachments: [],
        modelSelection: command.modelSelection,
        dispatchMode:
          command.workspaceStrategy === undefined
            ? { type: "start_immediately" }
            : { type: "defer_start", workspaceStrategy: command.workspaceStrategy },
      },
      events,
      effects,
    );

    // A fresh child must contribute its own first Run to the same pending commit.
    const childRun = (yield* Ref.get(events)).find(
      (event) =>
        event.type === "run.created" &&
        event.threadId === childThreadId &&
        event.payload.userMessageId === childMessageId,
    );
    if (childRun?.type !== "run.created")
      return yield* reject(command, `Delegated child ${childThreadId} did not create a run.`);
    const spawn = {
      type: "subagent_spawn" as const,
      sourceThreadId: command.parentThreadId,
      targetThreadId: childThreadId,
    };
    const spawnTransferId = yield* idAllocator.allocate
      .contextTransfer(spawn)
      .pipe(mapDispatchError(command));
    yield* emitEvent({
      type: "context-transfer.created",
      threadId: childThreadId,
      runId: childRun.payload.id,
      providerInstanceId: command.modelSelection.instanceId,
      occurredAt: now,
      payload: {
        id: spawnTransferId,
        ...spawn,
        sourcePoint: {
          ...contextSourcePointForRun(parentProjection, parentRun),
          ...(task === undefined ? {} : { turnItemId: taskTurnItemId }),
        },
        basePoint: null,
        sourceProviderInstanceId: parentRun.providerInstanceId,
        targetProviderInstanceId: command.modelSelection.instanceId,
        targetRunId: childRun.payload.id,
        status: "consumed",
        resolution: null,
        createdBy: command.createdBy,
        error: null,
        createdAt: now,
        updatedAt: now,
        consumedAt: now,
      },
    });
    return yield* finalizeCommandDispatchPlan(context);
  });
}

function* resolveFollowup(
  projectionStore: DelegationRequestDeps["projectionStore"],
  command: Extract<ExecutionCommand, { readonly type: "message.dispatch" }>,
  events: Ref.Ref<Array<ExecutionDomainEvent>>,
) {
  if (!mayStartSubagentFollowup(command)) return;
  const pending = yield* Ref.get(events);
  const attempt = pendingFollowupAttempt(pending, command.messageId);
  if (attempt === undefined) return;
  const { message, runId } = attempt;
  const child = yield* projectionStore.getThread(command.threadId);
  const { forkedFrom, lineage } = child;
  // Product continuations belong to the admitted Attempt, including answers and restarts.
  if (forkedFrom?.type === "node" && isWorkerDelegationId(forkedFrom.nodeId)) return;
  const parentThreadId = lineage.parentThreadId;
  // A send with no sender thread comes from a client acting for the owner, like a user send.
  if (
    lineage.relationshipToParent !== "subagent" ||
    forkedFrom?.type !== "node" ||
    parentThreadId === null ||
    (command.notification === undefined &&
      command.createdBy !== "user" &&
      command.usageLimitContinuationOfRunId === undefined &&
      command.senderThreadId !== undefined &&
      command.senderThreadId !== parentThreadId)
  )
    return;
  const pendingRun = pending
    .flatMap((event) =>
      (event.type === "run.created" || event.type === "run.updated") && event.payload.id === runId
        ? [event.payload]
        : [],
    )
    .at(-1);
  if (pendingRun?.delegatedTaskId !== undefined) return;
  const childRuns =
    pendingRun === undefined || command.notification !== undefined
      ? (yield* projectionStore
          .getThreadRecords(command.threadId, ["runs"])
          .pipe(mapDispatchError(command))).runs
      : [];
  const run = pendingRun ?? childRuns.find((row) => row.id === runId);
  if (run === undefined || run.delegatedTaskId !== undefined) return;
  // A wake continues the latest follow-up while it is open, as it continues the original task.
  const latestFollowupId =
    command.notification === undefined
      ? undefined
      : childRuns
          .filter((row) => row.id !== run.id && row.delegatedTaskId !== undefined)
          .toSorted((a, b) => b.ordinal - a.ordinal)[0]?.delegatedTaskId;
  const parent = yield* projectionStore
    .getThreadRecords(parentThreadId, ["runs", "subagents"], {
      // Every run followUpOwnerRun can pick, so a long parent's history stays unread.
      runStatuses: ["preparing", "starting", "running", "waiting"],
      includeLatestExecutedRun: true,
      subagentIds: [
        forkedFrom.nodeId,
        ...(latestFollowupId === undefined ? [] : [latestFollowupId]),
      ],
    })
    .pipe(mapDispatchError(command));
  const childTasks = parent.subagents.filter(
    (task) => task.origin === "app_owned" && task.childThreadId === child.id,
  );
  const original = childTasks.find((task) => task.id === forkedFrom.nodeId);
  if (original === undefined || original.result === null) return;
  const openFollowup = childTasks.find(
    (task) =>
      task.id === latestFollowupId && task.cancelledRunId === undefined && task.result === null,
  );

  return { message, run, child, parentThreadId, parent, original, openFollowup };
}

function makeFollowupRecorder({
  projectionStore,
  idAllocator,
  providerAdapters,
}: DelegationRequestDeps) {
  // Follow-up recording shares the message dispatch span.
  return Effect.fnUntraced(function* (
    command: Extract<ExecutionCommand, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
  ) {
    const followup = yield* resolveFollowup(projectionStore, command, events);
    if (!followup) return;
    const { message, run, child, parentThreadId, parent, original, openFollowup } = followup;
    const emitEvent = emitCommandEvent(idAllocator, events, command);
    if (openFollowup !== undefined) {
      yield* emitEvent({
        type: "run.updated",
        threadId: child.id,
        runId: run.id,
        occurredAt: message.createdAt,
        payload: { ...run, delegatedTaskId: openFollowup.id },
      });
      return;
    }
    const owner = followUpOwnerRun(parent.runs);
    if (owner === null || owner.rootNodeId === null) return;
    const ownerRecords = yield* projectionStore
      .getRunProviderRecords(parentThreadId, owner.id, owner.rootNodeId)
      .pipe(mapDispatchError(command));
    const now = message.createdAt;
    const adapter = yield* providerAdapters.get(run.providerInstanceId);
    const taskId = idAllocator.derive.delegatedTaskNode({ commandId: command.commandId });
    const task: ExecutionSubagent = {
      ...original,
      createdBy: command.createdBy,
      driver: adapter.driver,
      id: taskId,
      runId: owner.id,
      parentNodeId: owner.rootNodeId,
      providerInstanceId: run.providerInstanceId,
      providerThreadId: run.providerThreadId,
      model: run.modelSelection.model,
      modelSelection: run.modelSelection,
      prompt: command.text,
      title: child.title,
      completionWake: original.completionWake === "never" ? "never" : "always",
      completionDelivery:
        original.completionWake === "never"
          ? undefined
          : { state: "pending", observedByRunId: null },
      status:
        run.status !== "queued"
          ? "running"
          : run.queueHeld === true || child.queuePause?.hold != null
            ? "idle"
            : "pending",
      progress: undefined,
      cancelledRunId: undefined,
      result: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    };
    yield* emitEvent({
      type: "run.updated",
      threadId: child.id,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, delegatedTaskId: taskId },
    });
    yield* emitAppOwnedTaskCreation({
      idAllocator,
      command,
      events,
      turnItemId: idAllocator.derive.delegatedTaskTurnItem({ commandId: command.commandId }),
      runId: owner.id,
      parentNodeId: owner.rootNodeId,
      rootNodeId: owner.rootNodeId,
      nodeProviderThreadId: run.providerThreadId,
      itemProviderThreadId: owner.providerThreadId,
      providerTurnId: providerTurnForRun(ownerRecords, owner)?.id ?? null,
      ordinal: yield* nextTurnItemOrdinalForProjection(projectionStore, parent),
      title: child.title,
      prompt: command.text,
      now,
      task,
      scopeDriver: false,
    });
  });
}

export function makeDelegationRequestCommands(deps: DelegationRequestDeps) {
  const { projectionStore, idAllocator, planDelegatedCompletionDelivery } = deps;
  const { readDelegatedCompletionPlanRecords } = makeDelegationRecords(projectionStore);

  const planDelegatedTaskRequest = makeRequestPlanner(deps);
  const recordSubagentFollowup = makeFollowupRecorder(deps);
  // After blocking waits time out, enable later completions to wake the parent.
  // Hold the parent dispatch lock shared with finalization to serialize full-row writes.
  const dispatchDelegatedTaskWakePolicy = Effect.fn("execution.dispatch.delegatedTaskWakePolicy")(
    function* (
      command: Extract<ExecutionCommand, { readonly type: "delegated_task.wake-policy" }>,
      events: Ref.Ref<Array<ExecutionDomainEvent>>,
    ) {
      const { subagents } = yield* projectionStore
        .getThreadRecords(command.parentThreadId, ["subagents"], { subagentIds: [command.taskId] })
        .pipe(mapProjectionError(command.parentThreadId));
      const task = subagents.find(
        (candidate) => candidate.id === command.taskId && candidate.origin === "app_owned",
      );
      if (task === undefined) {
        return yield* reject(
          command,
          `Delegated task ${command.taskId} is not an app-owned task of thread ${command.parentThreadId}.`,
        );
      }
      const currentWake = task.completionWake;
      const nextWake = command.completionWake;
      if (currentWake === "never" || nextWake === "never" || currentWake === nextWake)
        return yield* reject(
          command,
          `Cannot change delegated task ${task.id} wake policy from ${currentWake ?? "default"} to ${nextWake}.`,
        );
      const now = yield* DateTime.now;
      const emitEvent = emitCommandEvent(idAllocator, events, command);
      const updatedTask: ExecutionSubagent = {
        ...task,
        completionWake: command.completionWake,
        updatedAt: now,
      };
      // Finalization already offered for ended parent runs; another offer would duplicate the wake.
      const { parentRun, ...parentProjection } = yield* readDelegatedCompletionPlanRecords(
        command.parentThreadId,
        updatedTask,
      ).pipe(mapProjectionError(command.parentThreadId));
      const completionPlan =
        command.completionWake === "always" &&
        isTerminalDelegatedTaskStatus(task.status) &&
        parentRun !== undefined &&
        hasLiveRun({ runs: [parentRun] })
          ? yield* planDelegatedCompletionDelivery({
              parentProjection,
              parentRun,
              task: updatedTask,
              updatedTask,
              now,
            })
          : undefined;
      yield* emitEvent(
        subagentUpdatedEvent(
          command.parentThreadId,
          task,
          now,
          completionPlan?.task ?? updatedTask,
        ),
      );
      if (completionPlan === undefined) return;
      yield* Effect.forEach(
        delegatedCompletionPlanEvents(
          command.parentThreadId,
          completionPlan,
          parentProjection.thread.providerInstanceId,
          now,
        ),
        emitEvent,
        { discard: true },
      );
      return completionPlan.parentRun?.id;
    },
  );

  return {
    planDelegatedTaskRequest,
    recordSubagentFollowup,
    dispatchDelegatedTaskWakePolicy,
  };
}
