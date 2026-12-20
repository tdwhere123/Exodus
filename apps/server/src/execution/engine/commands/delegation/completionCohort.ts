import type {
  MessageId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2Command,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2ServerCommand,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { IdAllocatorV2, IdAllocatorV2Error } from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import type { PendingExecutionEffect } from "../../../outbox/EffectOutbox.ts";
import type { EventSinkV2Error } from "../../commit/EventSink.ts";
import type {
  ProjectionStoreV2,
  ProjectionStoreV2Error,
} from "../../projection/ProjectionStore.ts";
import { emitCommandEvent, loadCommandProjection } from "../router/context.ts";
import { isUnobservedAcknowledgement } from "../../../kernel/commandScope.ts";
import {
  mapDelegatedCompletionError,
  mapDispatchError,
  OrchestratorDispatchError,
} from "../../../kernel/commandErrors.ts";
import { checkWorkerWakeBudget, isWorkerDelegationId } from "../../../binding/workerCausality.ts";
import { DisposeSystemWake } from "../../../binding/systemWakeSnapshot.ts";
import { completionCohortsForMessage, remainingWakeOwnership } from "./delegatedWakeOwnership.ts";
import { makeDelegationRecords } from "./delegationRecords.ts";
import {
  hasWorkerCompletionOwner,
  readWorkerCompletionParent,
  readWorkerCompletions,
  workerCompletionParents,
} from "./workerCompletionEvidence.ts";

import {
  allocateDeliveryMessage,
  deliveryTargets,
  isSettledCompletionDelivery,
  makeCompletionWakePlan,
  runHasLiveTurn,
  updatedWakeMessage,
  withCompletionState,
  shareableWorkerDelivery,
  dismissWorkerCompletion,
  contributingTaskIds,
} from "./completionWakePlan.ts";

export { delegatedCompletionWakeDetail } from "./completionWakePlan.ts";
export { completionCohortsForMessage } from "./delegatedWakeOwnership.ts";

const reject = (command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">, cause: string) =>
  new OrchestratorDispatchError({ commandId: command.commandId, commandType: command.type, cause });

export function hasLiveRun(projection: Pick<OrchestrationV2ThreadProjection, "runs">): boolean {
  return projection.runs.some(runHasLiveTurn);
}

export function isTerminalDelegatedTaskStatus(status: OrchestrationV2Subagent["status"]): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
  );
}

function belongsToCompletionCohort(task: OrchestrationV2Subagent, parentRunId: RunId): boolean {
  return (
    task.origin === "app_owned" &&
    !isWorkerDelegationId(task.id) &&
    task.runId === parentRunId &&
    task.completionWake !== "never"
  );
}

const loadQueuedWakeCancellationRecords = Effect.fn(
  "Orchestrator.loadQueuedWakeCancellationRecords",
)(function* (
  projectionStore: ProjectionStoreV2["Service"],
  command: OrchestrationV2Command,
  run: OrchestrationV2Run,
) {
  const filter = { nodeIds: run.rootNodeId === null ? [] : [run.rootNodeId] };
  if (run.activeAttemptId !== null) {
    return yield* loadCommandProjection(projectionStore, command, ["nodes", "attempts"], filter);
  }
  const records = yield* loadCommandProjection(projectionStore, command, ["nodes"], filter);
  return { ...records, attempts: [] };
});

function cohortRunUpdatedEvent(
  threadId: ThreadId,
  parentRun: OrchestrationV2Run,
  occurredAt: DateTime.Utc,
  payload: OrchestrationV2Run = parentRun,
): Omit<Extract<OrchestrationV2DomainEvent, { readonly type: "run.updated" }>, "id"> {
  return {
    type: "run.updated",
    threadId,
    runId: parentRun.id,
    ...(parentRun.rootNodeId === null ? {} : { nodeId: parentRun.rootNodeId }),
    providerInstanceId: parentRun.providerInstanceId,
    occurredAt,
    payload,
  };
}

export function delegatedCompletionPlanEvents(
  threadId: ThreadId,
  plan: {
    readonly parentRun: OrchestrationV2Run | undefined;
    readonly message: OrchestrationV2ThreadProjection["messages"][number] | undefined;
  },
  threadProviderInstanceId: ProviderInstanceId,
  occurredAt: DateTime.Utc,
): ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> {
  const events: Array<Omit<OrchestrationV2DomainEvent, "id">> = [];
  if (plan.parentRun !== undefined) {
    events.push(cohortRunUpdatedEvent(threadId, plan.parentRun, occurredAt));
  }
  if (plan.message !== undefined) {
    events.push({
      type: "message.updated",
      threadId,
      ...(plan.message.runId === null ? {} : { runId: plan.message.runId }),
      ...(plan.message.nodeId === null ? {} : { nodeId: plan.message.nodeId }),
      providerInstanceId: plan.parentRun?.providerInstanceId ?? threadProviderInstanceId,
      occurredAt,
      payload: plan.message,
    });
  }
  return events;
}

export function subagentUpdatedEvent(
  threadId: ThreadId,
  task: OrchestrationV2Subagent,
  occurredAt: DateTime.Utc,
  payload: OrchestrationV2Subagent,
): Omit<Extract<OrchestrationV2DomainEvent, { readonly type: "subagent.updated" }>, "id"> {
  return {
    type: "subagent.updated",
    threadId,
    ...(task.runId === null ? {} : { runId: task.runId }),
    nodeId: task.id,
    driver: task.driver,
    providerInstanceId: task.providerInstanceId,
    occurredAt,
    payload,
  };
}

export type WriteSystemEvents = (
  events: ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">>,
  effects?: ReadonlyArray<PendingExecutionEffect>,
  options?: { readonly updateDelegatedCompletionOnly?: boolean },
) => Effect.Effect<void, IdAllocatorV2Error | EventSinkV2Error>;

type CompletionDeliveryResolution = Extract<
  OrchestrationV2Command,
  {
    readonly type:
      | "delegated_task.completion-delivery.acknowledge"
      | "delegated_task.completion-delivery.dispose";
  }
>;

export interface CompletionCohortDeps {
  readonly executionSql?: SqlClient.SqlClient;
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly writeSystemEvents: WriteSystemEvents;
  readonly offerDelegatedCompletionDelivery: (
    threadId: ThreadId,
    parentRunId: RunId,
  ) => Effect.Effect<void, ProjectionStoreV2Error>;
  readonly emitQueuedRunCancellation: (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "attempts">;
    readonly run: OrchestrationV2Run;
    readonly now: DateTime.Utc;
  }) => Effect.Effect<void, OrchestratorDispatchError>;
}

function canOfferAfterUnobservedWait(
  task: OrchestrationV2Subagent,
  parentRun: OrchestrationV2Run | undefined,
): boolean {
  return (
    isTerminalDelegatedTaskStatus(task.status) &&
    task.completionDelivery?.state === "pending" &&
    (parentRun === undefined || !runHasLiveTurn(parentRun))
  );
}

function makeWorkerReservations({
  executionSql,
  projectionStore,
  idAllocator,
  writeSystemEvents,
  offerDelegatedCompletionDelivery,
}: CompletionCohortDeps) {
  // The caller holds the parent thread lock. Reservation and queued-message changes
  // commit together through the existing system event writer before the outbox offer.
  return Effect.fn("Execution.reserveWorkerCompletions")(function* (threadId: ThreadId) {
    if (executionSql === undefined) return;
    const candidates = yield* readWorkerCompletions(executionSql, { parentThreadId: threadId });
    for (const candidate of candidates) {
      const { runs, thread } = yield* projectionStore.getThreadRecords(threadId, ["runs"]);
      const messageIds = runs.flatMap((run) => run.delegatedCompletion?.delivery?.messageId ?? []);
      const { messages } = yield* projectionStore.getThreadRecords(threadId, ["messages"], {
        messageIds,
      });
      const projection = { runs, thread, messages };
      const parentRun = projection.runs.find((run) => run.id === candidate.parentRunId);
      if (parentRun === undefined) continue;
      const cohort = parentRun.delegatedCompletion;
      if (cohort !== undefined && cohort.disposition !== "open") continue;
      const owned = cohort?.delivery;
      const shared = owned == null ? shareableWorkerDelivery(projection) : undefined;
      const generation = owned?.generation ?? cohort?.nextGeneration ?? 1;
      const delivery =
        owned ??
        (shared == null ? undefined : { generation, messageId: shared.messageId, taskIds: [] });
      const target = deliveryTargets(projection, delivery);
      // A running wake has frozen its input. Its terminal listener reserves late siblings.
      if (target.run !== undefined && target.run.status !== "queued") continue;
      const now = yield* DateTime.now;
      const messageId =
        delivery?.messageId ??
        (yield* allocateDeliveryMessage(idAllocator, projectionStore, threadId));
      const closed = thread.archivedAt !== null || thread.deletedAt !== null;
      let unavailable = closed;
      if (!unavailable) {
        unavailable = !(yield* checkWorkerWakeBudget(
          threadId,
          messageId,
          [candidate.taskId],
          "completion",
        ).pipe(
          Effect.provideService(SqlClient.SqlClient, executionSql),
          mapDelegatedCompletionError,
        )).allowed;
      }
      const taskIds = [...new Set([...(delivery?.taskIds ?? []), candidate.taskId])];
      const nextRun = {
        ...parentRun,
        delegatedCompletion: unavailable
          ? dismissWorkerCompletion(cohort, candidate.taskId, closed)
          : {
              ...cohort,
              disposition: "open" as const,
              nextGeneration: owned == null ? generation + 1 : cohort!.nextGeneration,
              delivery: { generation, messageId, taskIds },
            },
      };
      const message =
        !unavailable && target.message !== undefined
          ? updatedWakeMessage(
              target.message,
              {
                parentRunId: target.message.delegatedCompletion?.parentRunId ?? parentRun.id,
                generation: target.message.delegatedCompletion?.generation ?? generation,
                taskIds: contributingTaskIds(projection.runs, messageId, taskIds),
              },
              [],
              now,
            )
          : undefined;
      yield* writeSystemEvents(
        delegatedCompletionPlanEvents(
          threadId,
          { parentRun: nextRun, message },
          projection.thread.providerInstanceId,
          now,
        ),
      );
      if (!unavailable) yield* offerDelegatedCompletionDelivery(threadId, parentRun.id);
    }
  });
}

function makeDeliveryRelease({
  projectionStore,
  idAllocator,
  emitQueuedRunCancellation,
}: CompletionCohortDeps) {
  return Effect.fn("Execution.releaseDelivery")(function* (
    command: CompletionDeliveryResolution,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    parentRun: OrchestrationV2Run | undefined,
    now: DateTime.Utc,
  ) {
    const emitEvent = emitCommandEvent(idAllocator, events, command);
    const cohort = parentRun?.delegatedCompletion;
    const delivery = cohort?.delivery;
    if (parentRun === undefined || delivery == null || !delivery.taskIds.includes(command.taskId)) {
      return undefined;
    }

    const { messages } = yield* loadCommandProjection(projectionStore, command, ["messages"], {
      messageRoles: ["user"],
      messageIds: [delivery.messageId],
    });
    const deliveryMessage = messages.find((candidate) => candidate.id === delivery.messageId);
    const { runs } = yield* loadCommandProjection(
      projectionStore,
      command,
      ["runs"],
      isWorkerDelegationId(command.taskId)
        ? undefined
        : { runIds: deliveryMessage?.runId == null ? [] : [deliveryMessage.runId] },
    );
    const { remainingTaskIds, otherOwners, remainingMessageTasks, deliveryRun, clearDelivery } =
      remainingWakeOwnership(runs, parentRun.id, delivery, command.taskId, deliveryMessage?.runId);
    yield* emitEvent(
      cohortRunUpdatedEvent(command.parentThreadId, parentRun, now, {
        ...parentRun,
        delegatedCompletion: {
          ...cohort!,
          delivery: clearDelivery ? null : { ...delivery, taskIds: remainingTaskIds },
        },
      }),
    );

    if (deliveryRun?.status !== "queued") return parentRun.id;
    if (remainingMessageTasks.length === 0) {
      yield* emitQueuedRunCancellation({
        command,
        events,
        projection: yield* loadQueuedWakeCancellationRecords(projectionStore, command, deliveryRun),
        run: deliveryRun,
        now,
      });
    } else if (deliveryMessage !== undefined) {
      const remainingTasks = isWorkerDelegationId(command.taskId)
        ? []
        : (yield* loadCommandProjection(projectionStore, command, ["subagents"], {
            subagentIds: remainingMessageTasks,
          })).subagents;
      const primary = remainingTaskIds.length === 0 ? otherOwners[0] : undefined;
      const ownership = {
        parentRunId: primary?.parentRun.id ?? parentRun.id,
        generation: primary?.delivery.generation ?? delivery.generation,
        taskIds: remainingMessageTasks,
      };
      yield* emitEvent({
        type: "message.updated",
        threadId: command.parentThreadId,
        runId: deliveryRun.id,
        ...(deliveryRun.rootNodeId === null ? {} : { nodeId: deliveryRun.rootNodeId }),
        providerInstanceId: deliveryRun.providerInstanceId,
        occurredAt: now,
        payload: updatedWakeMessage(deliveryMessage, ownership, remainingTasks, now),
      });
    }
    return parentRun.id;
  });
}

export function makeCompletionCohort(deps: CompletionCohortDeps) {
  const { projectionStore, idAllocator, writeSystemEvents } = deps;
  const { readDelegatedCompletionPlanRecords } = makeDelegationRecords(projectionStore);
  const reserveWorkerCompletions = makeWorkerReservations(deps);
  const releaseDelivery = makeDeliveryRelease(deps);
  const planDelegatedCompletionDelivery = makeCompletionWakePlan(idAllocator, projectionStore);

  const settleCohort = Effect.fn("Orchestrator.settleCompletionCohort")(function* (
    projection: Pick<OrchestrationV2ThreadProjection, "thread" | "subagents">,
    { parentRun, cohort, delivery }: ReturnType<typeof completionCohortsForMessage>[number],
    now: DateTime.Utc,
    resolution: "accepted" | "settled" | "cancelled",
  ) {
    const threadId = projection.thread.id;
    const parentIsLive = runHasLiveTurn(parentRun);
    const settled = resolution === "cancelled" ? ("pending" as const) : ("delivered" as const);
    const carried = new Set(delivery.taskIds);
    const tasks = projection.subagents.filter((task) =>
      belongsToCompletionCohort(task, parentRun.id),
    );
    const pending = new Set(
      tasks
        .filter(
          (task) =>
            isTerminalDelegatedTaskStatus(task.status) &&
            (task.completionDelivery?.state === "pending" ||
              (settled === "pending" &&
                carried.has(task.id) &&
                task.completionDelivery?.state === "claimed")) &&
            (resolution !== "accepted" || !parentIsLive || task.completionWake === "always"),
        )
        .map((task) => task.id),
    );
    const nextDelivery =
      pending.size > 0 &&
      projection.thread.archivedAt === null &&
      projection.thread.deletedAt === null
        ? {
            generation: cohort.nextGeneration,
            messageId: yield* allocateDeliveryMessage(idAllocator, projectionStore, threadId),
            taskIds: [...pending],
          }
        : null;
    const events: Array<Omit<OrchestrationV2DomainEvent, "id">> = tasks.flatMap((task) => {
      const state =
        nextDelivery !== null && pending.has(task.id)
          ? "claimed"
          : carried.has(task.id) && task.completionDelivery?.state === "claimed"
            ? settled
            : undefined;
      if (state === undefined) return [];
      return [subagentUpdatedEvent(threadId, task, now, withCompletionState(task, state, now))];
    });
    events.push(
      cohortRunUpdatedEvent(threadId, parentRun, now, {
        ...parentRun,
        delegatedCompletion: {
          ...cohort,
          nextGeneration: cohort.nextGeneration + (nextDelivery === null ? 0 : 1),
          delivery: nextDelivery,
        },
      }),
    );
    return { nextDelivery, events };
  });

  const acceptDelegatedCompletionDelivery = Effect.fn(
    "Orchestrator.acceptDelegatedCompletionDelivery",
  )(function* (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "runs" | "messages" | "subagents"
    >;
    readonly messageId: OrchestrationV2ConversationMessage["id"];
    readonly now: DateTime.Utc;
  }) {
    const { projection, now } = input;
    const ownership = projection.messages.find(
      (row) => row.id === input.messageId,
    )?.delegatedCompletion;
    if (ownership === undefined) return;
    const owners = completionCohortsForMessage(projection.runs, input.messageId);
    const emitEvent = emitCommandEvent(idAllocator, input.events, input.command);
    if (ownership.taskIds.some(isWorkerDelegationId)) {
      // Every contributing cohort retains ownership until the shared run settles.
      return owners[0]?.parentRun.id;
    }
    const owner = owners.find(
      ({ parentRun, delivery }) =>
        parentRun.id === ownership.parentRunId && delivery.generation === ownership.generation,
    );
    if (owner === undefined) return;
    const settled = yield* settleCohort(projection, owner, now, "accepted");
    yield* Effect.forEach(settled.events, (event) => emitEvent(event), { discard: true });
    return owner.parentRun.id;
  });

  const resolveWorkerCompletion = Effect.fn("Execution.resolveWorkerCompletion")(function* (
    command: CompletionDeliveryResolution,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const owner = yield* readWorkerCompletionParent(
      deps.executionSql,
      command.parentThreadId,
      command.taskId,
    );
    if (owner === undefined)
      return yield* reject(command, "Worker Attempt does not belong to this parent.");
    const { parentRunId } = owner;
    const projection = yield* loadCommandProjection(projectionStore, command, ["runs"], {
      runIds: [parentRunId],
    });
    const parentRun = projection.runs.find((run) => run.id === parentRunId);
    const delivery = parentRun?.delegatedCompletion?.delivery;
    const now = yield* DateTime.now;
    const emitEvent = emitCommandEvent(idAllocator, events, command);
    // Authorized Work result reads already persist observation on WorkDelivery.
    // This command removes only the reserved notification; it never changes execution outcome.
    if (
      parentRun === undefined ||
      delivery == null ||
      !delivery.taskIds.includes(command.taskId) ||
      owner.observed === 0 ||
      isUnobservedAcknowledgement(command)
    ) {
      yield* emitEvent({
        type: "thread.metadata-updated",
        threadId: command.parentThreadId,
        occurredAt: now,
        payload: projection.thread,
      });
      return;
    }
    return yield* releaseDelivery(command, events, parentRun, now);
  });

  const dispatchDelegatedTaskCompletionDeliveryResolution = Effect.fn(
    "Orchestrator.dispatchDelegatedTaskCompletionDeliveryResolution",
  )(function* (
    command: CompletionDeliveryResolution,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const disposeMessageId = yield* DisposeSystemWake;
    if (
      command.type === "delegated_task.completion-delivery.dispose" &&
      disposeMessageId !== undefined
    ) {
      yield* disposeReservedWake(command, events, disposeMessageId);
      return undefined;
    }
    if (isWorkerDelegationId(command.taskId)) {
      if (command.type === "delegated_task.completion-delivery.dispose") {
        return yield* reject(command, "Product Worker cancellation is owned by Work.cancel.");
      }
      return yield* resolveWorkerCompletion(command, events);
    }
    const projection = yield* loadCommandProjection(projectionStore, command, ["subagents"], {
      subagentIds: [command.taskId],
    });
    const task = projection.subagents.find(
      (candidate) => candidate.id === command.taskId && candidate.origin === "app_owned",
    );
    const acknowledging = command.type === "delegated_task.completion-delivery.acknowledge";
    if (task === undefined || (acknowledging && task.completionWake === "never")) {
      return yield* reject(
        command,
        `Delegated task ${command.taskId} has no eligible parent completion delivery on thread ${command.parentThreadId}.`,
      );
    }
    const state = acknowledging ? "acknowledged" : "disposed";
    const now = yield* DateTime.now;
    const emitEvent = emitCommandEvent(idAllocator, events, command);
    const {
      runs: [parentRun],
    } = yield* loadCommandProjection(projectionStore, command, ["runs"], {
      runIds: task.runId === null ? [] : [task.runId],
    });
    // A late wait can arrive after finalization held the result for its still-live spawning run.
    if (isUnobservedAcknowledgement(command)) {
      if (!canOfferAfterUnobservedWait(task, parentRun)) return undefined;
      const records = yield* readDelegatedCompletionPlanRecords(command.parentThreadId, task).pipe(
        mapDispatchError(command),
      );
      const plan = yield* planDelegatedCompletionDelivery({
        parentProjection: records,
        parentRun,
        task,
        updatedTask: task,
        now,
      }).pipe(mapDispatchError(command));
      if (plan.task.completionDelivery?.state === "pending") return undefined;
      yield* emitEvent(subagentUpdatedEvent(command.parentThreadId, task, now, plan.task));
      const planEvents = delegatedCompletionPlanEvents(
        command.parentThreadId,
        plan,
        projection.thread.providerInstanceId,
        now,
      );
      yield* Effect.forEach(planEvents, (event) => emitEvent(event), { discard: true });
      return plan.parentRun?.id;
    }
    // task_status and exodus_thread_read use distinct command IDs, so two
    // valid observations can race after their read preflight. Re-emit the
    // existing task row so the second dispatch is a successful idempotent
    // no-op rather than "already acknowledged/disposed" or empty-events.
    if (
      task.completionDelivery?.state === state ||
      (acknowledging && task.completionDelivery?.state === "disposed")
    ) {
      yield* emitEvent(subagentUpdatedEvent(command.parentThreadId, task, now, task));
      return undefined;
    }
    yield* emitEvent(
      subagentUpdatedEvent(command.parentThreadId, task, now, {
        ...task,
        completionDelivery: {
          state,
          observedByRunId: acknowledging ? command.observedByRunId : null,
        },
        updatedAt: now,
      }),
    );

    return yield* releaseDelivery(command, events, parentRun, now);
  });

  const disposeDelegatedCompletionCohort = Effect.fn(
    "Orchestrator.disposeDelegatedCompletionCohort",
  )(function* (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "subagents" | "messages" | "nodes" | "attempts"
    >;
    readonly parentRunId: RunId;
    readonly disposition: "stopped" | "disposed";
    readonly now: DateTime.Utc;
    readonly cancelQueuedDelivery?: boolean;
    // An interrupted wake can leave siblings pending for the terminal listener.
    readonly interruptedWakeTaskIds?: ReadonlyArray<OrchestrationV2Subagent["id"]>;
  }) {
    const parentRun = input.projection.runs.find((candidate) => candidate.id === input.parentRunId);
    if (parentRun === undefined) return;
    const cohort = parentRun.delegatedCompletion;
    const tasks = input.projection.subagents.filter((task) =>
      belongsToCompletionCohort(task, input.parentRunId),
    );
    const workerOwner = yield* hasWorkerCompletionOwner(
      deps.executionSql,
      parentRun.threadId,
      parentRun.id,
    );
    if (input.disposition === "stopped" && workerOwner) return;
    if (cohort === undefined && tasks.length === 0 && !workerOwner) return;
    const emitEvent = emitCommandEvent(idAllocator, input.events, input.command);
    const wakeTaskIds = input.interruptedWakeTaskIds;
    const keptTaskIds = new Set(
      wakeTaskIds !== undefined && cohort?.disposition === "open"
        ? tasks
            .filter((task) => !wakeTaskIds.includes(task.id) && !isSettledCompletionDelivery(task))
            .map((task) => task.id)
        : [],
    );
    const nextCohort =
      keptTaskIds.size > 0
        ? cohort!
        : ({
            disposition: cohort?.disposition === "disposed" ? "disposed" : input.disposition,
            nextGeneration: cohort?.nextGeneration ?? 1,
            delivery: null,
          } as const);
    yield* emitEvent(
      cohortRunUpdatedEvent(parentRun.threadId, parentRun, input.now, {
        ...parentRun,
        delegatedCompletion: nextCohort,
      }),
    );
    for (const task of tasks) {
      if (keptTaskIds.has(task.id) || isSettledCompletionDelivery(task)) continue;
      const disposedTask = withCompletionState(task, "disposed", input.now);
      yield* emitEvent(subagentUpdatedEvent(parentRun.threadId, task, input.now, disposedTask));
    }
    const { run: deliveryRun } = deliveryTargets(input.projection, cohort?.delivery ?? null);
    if (
      keptTaskIds.size === 0 &&
      input.cancelQueuedDelivery !== false &&
      deliveryRun?.status === "queued"
    ) {
      yield* deps.emitQueuedRunCancellation({
        command: input.command,
        events: input.events,
        projection: input.projection,
        run: deliveryRun,
        now: input.now,
      });
    }
  });

  const disposeAllDelegatedCompletionCohorts = Effect.fn("Execution.disposeAllCompletionCohorts")(
    function* (input: {
      readonly command: OrchestrationV2Command;
      readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
      readonly projection: Pick<
        OrchestrationV2ThreadProjection,
        "runs" | "subagents" | "messages" | "nodes" | "attempts"
      >;
      readonly now: DateTime.Utc;
      readonly cancelQueuedDelivery?: boolean;
    }) {
      const workerParents = yield* workerCompletionParents(
        deps.executionSql,
        input.projection.runs[0]?.threadId,
      );
      yield* Effect.forEach(
        Array.from(
          new Set([
            ...workerParents.map((row) => row.parentRunId),
            ...input.projection.runs.flatMap((run) =>
              run.delegatedCompletion === undefined ? [] : [run.id],
            ),
            ...input.projection.subagents.flatMap((task) =>
              task.origin === "app_owned" && task.runId !== null ? [task.runId] : [],
            ),
          ]),
        ),
        (parentRunId) =>
          disposeDelegatedCompletionCohort({ ...input, parentRunId, disposition: "disposed" }),
        { concurrency: 1, discard: true },
      );
    },
  );

  const disposeReservedWake = Effect.fn("Orchestrator.disposeReservedWake")(function* (
    command: Extract<
      OrchestrationV2Command,
      { type: "delegated_task.completion-delivery.dispose" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    messageId: MessageId,
  ) {
    const projection = yield* loadCommandProjection(
      projectionStore,
      command,
      ["runs", "messages", "subagents"],
      { messageIds: [messageId] },
    );
    const owners = completionCohortsForMessage(projection.runs, messageId);
    const now = yield* DateTime.now;
    if (owners.length === 0 || projection.messages.some((message) => message.id === messageId)) {
      return yield* emitCommandEvent(
        idAllocator,
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.parentThreadId,
        occurredAt: now,
        payload: projection.thread,
      }).pipe(Effect.asVoid);
    }
    for (const { parentRun } of owners) {
      yield* disposeDelegatedCompletionCohort({
        command,
        events,
        projection: { ...projection, nodes: [], attempts: [] },
        now,
        parentRunId: parentRun.id,
        disposition: "disposed",
        cancelQueuedDelivery: false,
      });
    }
  });

  const finalizeDelegatedCompletionDelivery = Effect.fn(
    "Orchestrator.finalizeDelegatedCompletionDelivery",
  )(function* (threadId: ThreadId, runId: RunId) {
    const message = yield* projectionStore.getRunMessage(threadId, runId);
    if (message?.delegatedCompletion === undefined) return;
    const ownership = message.delegatedCompletion;
    const workerWake = ownership.taskIds.some(isWorkerDelegationId);
    const { runs } = yield* projectionStore.getThreadRecords(
      threadId,
      ["runs"],
      workerWake ? undefined : { runIds: [runId, ownership.parentRunId] },
    );
    const deliveryRun = runs.find((candidate) => candidate.id === runId);
    if (deliveryRun?.userMessageId !== message.id) return;
    const owners = completionCohortsForMessage(runs, message.id).filter(
      ({ parentRun, delivery }) =>
        workerWake ||
        (parentRun.id === ownership.parentRunId && delivery.generation === ownership.generation),
    );
    if (owners.length === 0) return;
    const projection = yield* projectionStore.getThreadRecords(threadId, ["subagents"], {
      subagentRunIds: owners.map(({ parentRun }) => parentRun.id),
    });
    const now = yield* DateTime.now;
    for (const owner of owners) {
      const settled = yield* settleCohort(
        projection,
        owner,
        now,
        deliveryRun.status === "cancelled" ? "cancelled" : "settled",
      );
      yield* writeSystemEvents(settled.events);
      if (settled.nextDelivery !== null) {
        yield* deps.offerDelegatedCompletionDelivery(threadId, owner.parentRun.id);
      }
    }
    if (workerWake) yield* reserveWorkerCompletions(threadId);
  });

  return {
    reserveWorkerCompletions,
    planDelegatedCompletionDelivery,
    acceptDelegatedCompletionDelivery,
    dispatchDelegatedTaskCompletionDeliveryResolution,
    disposeDelegatedCompletionCohort,
    disposeAllDelegatedCompletionCohorts,
    finalizeDelegatedCompletionDelivery,
  };
}
