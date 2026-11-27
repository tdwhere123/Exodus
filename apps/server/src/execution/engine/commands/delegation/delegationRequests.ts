import {
  isProviderNativeSubagentThread,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type {
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import type { ProviderContinuationRequest } from "@exodus/provider-core/server/ProviderContinuationRequests";
import {
  makeSubagentChildThread,
  subagentThreadTitle,
} from "@exodus/provider-core/server/subagentProjection";
import { hasPendingBackgroundSubagent } from "@exodus/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import { DispatchExecutionSnapshot } from "../../../binding/executionSnapshots.ts";
import { followUpOwnerRun, isActiveRun } from "../../policy/CommandPolicy.ts";
import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import { isUndeliveredMailboxSteer } from "../../policy/NotificationMailbox.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import {
  emitCommandEvent,
  getProjectionWithPendingCommandEvents,
  nextTurnItemOrdinalForProjection,
} from "../router/context.ts";
import { contextSourcePointForRun, providerTurnForRun } from "../thread/contextTransferState.ts";
import { delegationTargetScope, mayStartSubagentFollowup } from "../router/dispatchPlan.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  OrchestratorProviderAdapterError,
  OrchestratorSubagentThreadReadOnlyError,
  type OrchestratorV2Error,
} from "../router/errors.ts";
import {
  delegatedCompletionPlanEvents,
  hasLiveRun,
  isTerminalDelegatedTaskStatus,
  type makeCompletionCohort,
  subagentUpdatedEvent,
} from "./completionCohort.ts";

const reject = (command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">, cause: string) =>
  new OrchestratorDispatchError({ commandId: command.commandId, commandType: command.type, cause });

export const emitAppOwnedTaskCreation = Effect.fnUntraced(function* (input: {
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly command: OrchestrationV2ServerCommand;
  readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
  readonly turnItemId: TurnItemId;
  readonly runId: RunId;
  readonly parentNodeId: NodeId;
  readonly rootNodeId: NodeId;
  readonly nodeProviderThreadId: ProviderThreadId | null;
  readonly itemProviderThreadId: ProviderThreadId | null;
  readonly providerTurnId: ProviderTurnId | null;
  readonly ordinal: number;
  readonly title: string;
  readonly prompt: string;
  readonly now: DateTime.Utc;
  readonly task: OrchestrationV2Subagent;
  readonly scopeDriver: boolean;
}) {
  const { task, now } = input;
  const scope = {
    threadId: task.threadId,
    runId: input.runId,
    nodeId: task.id,
    ...(input.scopeDriver
      ? { driver: task.driver, providerInstanceId: task.providerInstanceId }
      : {}),
    occurredAt: now,
  };
  const nodePayload: OrchestrationV2ExecutionNode = {
    id: task.id,
    threadId: task.threadId,
    runId: input.runId,
    parentNodeId: input.parentNodeId,
    rootNodeId: input.rootNodeId,
    kind: "subagent",
    status: task.status,
    countsForRun: false,
    providerThreadId: input.nodeProviderThreadId,
    providerTurnId: null,
    nativeItemRef: null,
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt: now,
    completedAt: null,
  };
  const turnItemPayload: OrchestrationV2TurnItem = {
    id: input.turnItemId,
    threadId: task.threadId,
    runId: input.runId,
    nodeId: task.id,
    providerThreadId: input.itemProviderThreadId,
    providerTurnId: input.providerTurnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.ordinal,
    status: task.status,
    title: input.title,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    type: "subagent",
    subagentId: task.id,
    origin: "app_owned",
    driver: task.driver,
    providerInstanceId: task.providerInstanceId,
    childThreadId: task.childThreadId,
    ...(task.remoteChild === undefined ? {} : { remoteChild: task.remoteChild }),
    prompt: input.prompt,
    result: null,
  };
  const emitEvent = emitCommandEvent(input.idAllocator, input.events, input.command);
  yield* emitEvent({ ...scope, type: "node.updated", payload: nodePayload });
  yield* emitEvent({ ...scope, type: "subagent.updated", payload: task });
  yield* emitEvent({ ...scope, type: "turn-item.updated", payload: turnItemPayload });
});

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
    Effect.fnUntraced(function* (threadId: ThreadId, parentRunId: RunId) {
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
        threadId,
        providerThreadId: providerThread.id,
        driver: providerThread.driver,
        detail: null,
        delivery: "message_text",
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

// Providers own native subagent conversations; messages cannot target them, and adapters ask questions on the parent.
export const refuseNativeSubagentMessage = Effect.fnUntraced(function* (
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThread">,
  command: Pick<OrchestrationV2Command, "commandId"> & { readonly threadId: ThreadId },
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

export function subagentCount(
  projectionStore: Pick<ProjectionStoreV2["Service"], "getSubagentCount">,
  threadId: ThreadId,
) {
  return projectionStore.getSubagentCount(threadId).pipe(mapProjectionError(threadId));
}

/** Writes a parent's app-owned task, and sets its node and turn items to the task's status. */
export const writeAppOwnedTask = Effect.fn("Orchestrator.writeAppOwnedTask")(function* (
  idAllocator: IdAllocatorV2["Service"],
  input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.stop" | "subagent.stop" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly task: OrchestrationV2Subagent;
    readonly nodes: ReadonlyArray<OrchestrationV2ExecutionNode>;
    readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly now: DateTime.Utc;
  },
) {
  const { command, task, now } = input;
  const emitEvent = emitCommandEvent(idAllocator, input.events, command);
  yield* emitEvent({
    type: "subagent.updated",
    threadId: command.threadId,
    nodeId: task.id,
    occurredAt: now,
    payload: task,
  });
  const node = input.nodes.find((candidate) => candidate.id === task.id);
  if (node !== undefined)
    yield* emitEvent({
      type: "node.updated",
      threadId: command.threadId,
      nodeId: node.id,
      occurredAt: now,
      payload: { ...node, status: task.status, completedAt: task.completedAt },
    });
  for (const item of input.turnItems) {
    if (item.type !== "subagent" || item.subagentId !== task.id) continue;
    yield* emitEvent({
      type: "turn-item.updated",
      threadId: command.threadId,
      nodeId: task.id,
      occurredAt: now,
      payload: { ...item, status: task.status, completedAt: task.completedAt, updatedAt: now },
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
    childThread.forkedFrom?.type === "node"
    ? lineage.parentThreadId
    : undefined;
});

export interface DelegationRequestDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly providerAdapters: Pick<ProviderAdapterRegistryV2["Service"], "get">;
  readonly stopReachedRun: (
    command: OrchestrationV2ServerCommand,
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<boolean, OrchestratorDispatchError>;
  readonly dispatchMessage: (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) => Effect.Effect<unknown, OrchestratorV2Error>;
  readonly planDelegatedCompletionDelivery: ReturnType<
    typeof makeCompletionCohort
  >["planDelegatedCompletionDelivery"];
}

export function makeDelegationRequestCommands({
  projectionStore,
  idAllocator,
  providerAdapters,
  stopReachedRun,
  dispatchMessage,
  planDelegatedCompletionDelivery,
}: DelegationRequestDeps) {
  // A native background subagent keeps delegating after the latest run settles.
  const backgroundSubagentOutlivesRun = Effect.fn("Orchestrator.backgroundSubagentOutlivesRun")(
    function* (run: OrchestrationV2Run) {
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

  const dispatchDelegatedTaskRequest = Effect.fn("orchestrationV2.dispatch.delegatedTaskRequest")(
    function* (
      command: Extract<OrchestrationV2ServerCommand, { readonly type: "delegated_task.request" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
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
          (yield* backgroundSubagentOutlivesRun(parentRun))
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

      const targetAdapter = yield* providerAdapters.get(command.modelSelection.instanceId).pipe(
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
      const childMessageId = derive.delegatedTaskMessage({ commandId: command.commandId });
      const taskTurnItemId = derive.delegatedTaskTurnItem({ commandId: command.commandId });
      const taskTitle = subagentThreadTitle({
        parentTitle: parentThread.title,
        prompt: command.task,
        ...(command.title === undefined ? {} : { title: command.title }),
        ordinal: (yield* subagentCount(projectionStore, command.parentThreadId)) + 1,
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
      const task: OrchestrationV2Subagent = {
        id: taskNodeId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        parentNodeId: command.parentNodeId,
        origin: "app_owned",
        createdBy: command.createdBy,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: command.task,
        title: command.title ?? null,
        model: command.modelSelection.model,
        modelSelection: command.modelSelection,
        ...(command.completionWake === undefined ? {} : { completionWake: command.completionWake }),
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      };
      const emitEvent = emitCommandEvent(idAllocator, events, command);
      yield* emitEvent({
        type: "thread.created",
        threadId: childThreadId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: childThread,
      });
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
        providerTurnId: providerTurnForRun(parentProjection, parentRun)?.id ?? null,
        ordinal: yield* nextTurnItemOrdinalForProjection(projectionStore, parentProjection),
        title: command.title ?? taskTitle,
        prompt: command.task,
        now,
        task,
        scopeDriver: true,
      });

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

      const childProjection = yield* getProjectionWithPendingCommandEvents(
        projectionStore,
        childThreadId,
        events,
      );
      const childRun = childProjection.runs[0];
      if (childRun === undefined)
        return yield* reject(command, `Delegated child ${childThreadId} did not create a run.`);
      const spawnTransferId = yield* mapDispatchError(command)(
        idAllocator.allocate.contextTransfer({
          sourceThreadId: command.parentThreadId,
          targetThreadId: childThreadId,
          type: "subagent_spawn",
        }),
      );
      yield* emitEvent({
        type: "context-transfer.created",
        threadId: childThreadId,
        runId: childRun.id,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: {
          id: spawnTransferId,
          type: "subagent_spawn",
          sourceThreadId: command.parentThreadId,
          targetThreadId: childThreadId,
          sourcePoint: {
            ...contextSourcePointForRun(parentProjection, parentRun),
            turnItemId: taskTurnItemId,
          },
          basePoint: null,
          sourceProviderInstanceId: parentRun.providerInstanceId,
          targetProviderInstanceId: command.modelSelection.instanceId,
          targetRunId: childRun.id,
          status: "consumed",
          resolution: null,
          createdBy: command.createdBy,
          error: null,
          createdAt: now,
          updatedAt: now,
          consumedAt: now,
        },
      });
    },
  );

  const recordSubagentFollowup = Effect.fnUntraced(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    if (!mayStartSubagentFollowup(command)) return;
    const pending = yield* Ref.get(events);
    const message = pending
      .flatMap((event) =>
        event.type === "message.updated" && event.payload.id === command.messageId
          ? [event.payload]
          : [],
      )
      .at(-1);
    if (message?.runId == null) return;
    // Only new attempts can own tasks; steers join an existing snapshot that cannot settle newly bound tasks.
    const startsAttempt = pending.some(
      (event) =>
        (event.type === "run.created" && event.payload.id === message.runId) ||
        (event.type === "run-attempt.created" && event.payload.runId === message.runId),
    );
    if (!startsAttempt) return;
    const child = yield* projectionStore.getThread(command.threadId);
    const { forkedFrom, lineage } = child;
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
    const run =
      pending
        .flatMap((event) =>
          (event.type === "run.created" || event.type === "run.updated") &&
          event.payload.id === message.runId
            ? [event.payload]
            : [],
        )
        .at(-1) ??
      (yield* projectionStore.getThreadRecords(command.threadId, ["runs"])).runs.find(
        (row) => row.id === message.runId,
      );
    if (run === undefined || run.delegatedTaskId !== undefined) return;
    // A wake continues the latest follow-up while it is open, as it continues the original task.
    const latestFollowupId =
      command.notification === undefined
        ? undefined
        : (yield* projectionStore
            .getThreadRecords(command.threadId, ["runs"])
            .pipe(mapDispatchError(command))).runs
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
    const task: OrchestrationV2Subagent = {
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
      status: run.status !== "queued" ? "running" : run.queueHeld === true || child.queuePause?.hold != null ? "idle" : "pending",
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

  // After blocking waits time out, enable later completions to wake the parent.
  // Hold the parent dispatch lock shared with finalization to serialize full-row writes.
  const dispatchDelegatedTaskWakePolicy = Effect.fn(
    "orchestrationV2.dispatch.delegatedTaskWakePolicy",
  )(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "delegated_task.wake-policy" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    // Delivery planning reads only this task and the undelivered tasks of the queued delivery.
    const parentProjection = yield* projectionStore
      .getThreadRecords(
        command.parentThreadId,
        ["subagents", "runs", "messages", "providerTurns"],
        { omitSettledSubagents: { except: [command.taskId] } },
      )
      .pipe(mapProjectionError(command.parentThreadId));
    const task = parentProjection.subagents.find(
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
    const updatedTask: OrchestrationV2Subagent = {
      ...task,
      completionWake: command.completionWake,
      updatedAt: now,
    };
    // Finalization already offered for ended parent runs; another offer would duplicate the wake.
    const parentRun =
      task.runId === null
        ? undefined
        : parentProjection.runs.find((candidate) => candidate.id === task.runId);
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
      subagentUpdatedEvent(command.parentThreadId, task, now, completionPlan?.task ?? updatedTask),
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
  });

  return {
    dispatchDelegatedTaskRequest,
    recordSubagentFollowup,
    dispatchDelegatedTaskWakePolicy,
  };
}
