import type { MessageId, ProviderInstanceId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2Command,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DelegatedCompletionCohort,
  OrchestrationV2DelegatedCompletionDelivery,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2ServerCommand,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { IdAllocatorV2, IdAllocatorV2Error } from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import type { EventSinkV2Error } from "../../commit/EventSink.ts";
import type { ProjectionStoreV2, ProjectionStoreV2Error } from "../../projection/ProjectionStore.ts";
import { isActiveRun } from "../../policy/CommandPolicy.ts";
import { emitCommandEvent, loadCommandProjection } from "../router/context.ts";
import { isUnobservedAcknowledgement } from "../router/dispatchPlan.ts";
import {
  mapDelegatedCompletionError,
  mapDispatchError,
  OrchestratorDispatchError,
} from "../router/errors.ts";
import { checkWorkerWakeBudget, isWorkerDelegationId } from "../../../binding/workerCausality.ts";
import { DisposeSystemWake } from "../../../binding/systemWakeSnapshot.ts";

const DELEGATED_RESULT_INLINE_BYTES = 16_000;

const reject = (command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">, cause: string) =>
  new OrchestratorDispatchError({ commandId: command.commandId, commandType: command.type, cause });

const runHasLiveTurn = (run: OrchestrationV2Run): boolean =>
  run.status !== "waiting" && isActiveRun(run);

export function hasLiveRun(projection: Pick<OrchestrationV2ThreadProjection, "runs">): boolean {
  return projection.runs.some(runHasLiveTurn);
}

export function delegatedCompletionWakeDetail(
  taskIds: ReadonlyArray<string>,
  tasks: ReadonlyArray<OrchestrationV2Subagent>,
): string {
  let remainingBytes = DELEGATED_RESULT_INLINE_BYTES;
  return taskIds
    .map((taskId) => {
      if (isWorkerDelegationId(taskId)) {
        return `Worker ${taskId} reached a terminal state. Read its result with task_status.`;
      }
      const task = tasks.find((candidate) => candidate.id === taskId);
      // A follow-up gets a fresh task id; the child thread links it to the task delegate_task returned.
      const thread = task?.childThreadId == null ? "" : ` in child thread ${task.childThreadId}`;
      const label = `Delegated task ${taskId}${task?.title == null ? "" : ` (${task.title})`}${thread}${task === undefined ? " reached a terminal state" : ` [${task.status}]`}`;
      if (task?.result != null) {
        const detail = `${label}:\n${task.result}`;
        const bytes = Buffer.byteLength(detail);
        if (bytes <= remainingBytes) {
          remainingBytes -= bytes;
          return detail;
        }
      }
      return `${label}. Use task_status with taskId ${taskId} to read the result.`;
    })
    .join("\n\n");
}

export function isTerminalDelegatedTaskStatus(status: OrchestrationV2Subagent["status"]): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
  );
}

function isSettledCompletionDelivery(task: OrchestrationV2Subagent): boolean {
  const state = task.completionDelivery?.state;
  return state === "acknowledged" || state === "delivered" || state === "disposed";
}

function skipCompletionDelivery(task: OrchestrationV2Subagent) {
  return { task, parentRun: undefined, message: undefined, offer: false };
}

function withCompletionState(
  task: OrchestrationV2Subagent,
  state: "pending" | "claimed" | "delivered" | "disposed",
  updatedAt = task.updatedAt,
): OrchestrationV2Subagent {
  return { ...task, completionDelivery: { state, observedByRunId: null }, updatedAt };
}

function discardCompletion(task: OrchestrationV2Subagent) {
  return skipCompletionDelivery(withCompletionState(task, "disposed"));
}

function belongsToCompletionCohort(task: OrchestrationV2Subagent, parentRunId: RunId): boolean {
  return (
    task.origin === "app_owned" && task.runId === parentRunId && task.completionWake !== "never"
  );
}

function deliveryTargets(
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs">,
  delivery: OrchestrationV2DelegatedCompletionDelivery | null | undefined,
) {
  if (delivery == null) return { message: undefined, run: undefined };
  const message = projection.messages.find((candidate) => candidate.id === delivery.messageId);
  return {
    message,
    run: projection.runs.find((candidate) => candidate.id === message?.runId),
  };
}

function updatedWakeMessage(
  message: OrchestrationV2ConversationMessage,
  delegatedCompletion: NonNullable<OrchestrationV2ConversationMessage["delegatedCompletion"]>,
  tasks: ReadonlyArray<OrchestrationV2Subagent>,
  updatedAt: DateTime.Utc,
): OrchestrationV2ConversationMessage {
  return {
    ...message,
    text: delegatedCompletionWakeDetail(delegatedCompletion.taskIds, tasks),
    delegatedCompletion,
    updatedAt,
  };
}

const loadQueuedWakeCancellationRecords = Effect.fn("Orchestrator.loadQueuedWakeCancellationRecords")(
  function* (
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
  },
);

export function completionCohortsForMessage(runs: ReadonlyArray<OrchestrationV2Run>, messageId: MessageId) {
  return runs.flatMap((parentRun) => {
    const cohort = parentRun.delegatedCompletion;
    const delivery = cohort?.delivery;
    return cohort?.disposition === "open" && delivery?.messageId === messageId
      ? [{ parentRun, cohort, delivery }]
      : [];
  });
}

function shareableWorkerDelivery(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
) {
  return projection.runs.find((run) => {
    const delivery = run.delegatedCompletion?.delivery;
    if (run.delegatedCompletion?.disposition !== "open" ||
      delivery == null || delivery.taskIds.length === 0 ||
      !delivery.taskIds.every(isWorkerDelegationId)) return false;
    const target = deliveryTargets(projection, delivery);
    return (target.message === undefined && target.run === undefined) ||
      (target.run?.status === "queued" && target.run.startedAt === null);
  })?.delegatedCompletion?.delivery;
}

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

function allocateDeliveryMessage(
  idAllocator: IdAllocatorV2["Service"],
  projectionStore: Pick<ProjectionStoreV2["Service"], "getMessageCount">,
  threadId: ThreadId,
): Effect.Effect<MessageId, OrchestratorDispatchError> {
  return mapDelegatedCompletionError(projectionStore.getMessageCount(threadId)).pipe(
    Effect.flatMap((count) =>
      mapDelegatedCompletionError(idAllocator.allocate.message({ threadId, ordinal: count + 1 })),
    ),
  );
}

export type WriteSystemEvents = (
  events: ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">>,
  effects?: ReadonlyArray<PendingOrchestrationEffectV2>,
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

export function makeCompletionCohort({
  projectionStore,
  idAllocator,
  writeSystemEvents,
  offerDelegatedCompletionDelivery,
  emitQueuedRunCancellation,
}: CompletionCohortDeps) {
  const planDelegatedCompletionDelivery = Effect.fn(
    "orchestrationV2.planDelegatedCompletionDelivery",
  )(function* (input: {
    readonly parentProjection: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "messages" | "runs" | "subagents"
    >;
    readonly parentRun: OrchestrationV2Run | undefined;
    readonly task: OrchestrationV2Subagent;
    readonly updatedTask: OrchestrationV2Subagent;
    readonly now: DateTime.Utc;
  }) {
    if (input.task.completionWake === "never") return discardCompletion(input.updatedTask);
    if (isSettledCompletionDelivery(input.updatedTask))
      return skipCompletionDelivery(input.updatedTask);
    const cohort = input.parentRun?.delegatedCompletion;
    if (
      input.parentRun === undefined ||
      input.parentProjection.thread.archivedAt !== null ||
      input.parentProjection.thread.deletedAt !== null ||
      (cohort !== undefined && cohort.disposition !== "open")
    ) return discardCompletion(input.updatedTask);
    // settled_only relies on a blocking wait that ends with the spawning turn; later results need another delivery path.
    if (
      (input.task.completionWake ?? "settled_only") === "settled_only" &&
      runHasLiveTurn(input.parentRun)
    )
      return skipCompletionDelivery(input.updatedTask);

    const claimed = (
      nextCohort: OrchestrationV2DelegatedCompletionCohort,
      message: OrchestrationV2ConversationMessage | undefined,
      offer: boolean,
    ) => ({
      task: withCompletionState(input.updatedTask, "claimed"),
      parentRun: { ...input.parentRun!, delegatedCompletion: nextCohort },
      message,
      offer,
    });

    const owned = cohort?.delivery ?? null;
    const shared = owned === null && isWorkerDelegationId(input.task.id)
      ? shareableWorkerDelivery(input.parentProjection)
      : undefined;
    const generation = owned?.generation ?? cohort?.nextGeneration ?? 1;
    const delivery =
      owned ?? (shared == null ? null : { generation, messageId: shared.messageId, taskIds: [] });
    const { message, run: deliveryRun } = deliveryTargets(input.parentProjection, delivery);
    if (delivery !== null) {
      if (deliveryRun?.status === "queued" && isWorkerDelegationId(input.task.id)) {
        const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
        if (Option.isNone(sql)) return discardCompletion(input.updatedTask);
        const causal = yield* mapDelegatedCompletionError(
          checkWorkerWakeBudget(
            input.parentProjection.thread.id,
            delivery.messageId,
            [input.task.id],
            "completion",
            input.updatedTask.status === "cancelled" || input.updatedTask.status === "interrupted"
              ? input.updatedTask.id
              : null,
          ).pipe(Effect.provideService(SqlClient.SqlClient, sql.value)),
        );
        if (!causal.allowed) return discardCompletion(input.updatedTask);
      }
      const taskIds = Array.from(new Set([...delivery.taskIds, input.task.id]));
      const nextCohort = {
        disposition: "open" as const,
        nextGeneration: owned === null ? generation + 1 : cohort!.nextGeneration,
        delivery: { ...delivery, taskIds },
      };
      if (deliveryRun?.status === "queued" && deliveryRun.userMessageId === delivery.messageId) {
        const allTaskIds = [...new Set([
          ...completionCohortsForMessage(input.parentProjection.runs, delivery.messageId)
            .flatMap((owner) => owner.delivery.taskIds),
          ...taskIds,
        ])];
        return claimed(
          nextCohort,
          message === undefined
            ? undefined
            : updatedWakeMessage(
                message,
                {
                  parentRunId: message.delegatedCompletion?.parentRunId ?? input.parentRun.id,
                  generation: message.delegatedCompletion?.generation ?? delivery.generation,
                  taskIds: allTaskIds,
                },
                input.parentProjection.subagents.map((task) =>
                  task.id === input.updatedTask.id ? input.updatedTask : task,
                ),
                input.now,
              ),
          false,
        );
      }
      if (deliveryRun !== undefined) {
        // The terminal-run listener reserves successor wakes; keep racing siblings pending to avoid competing deliveries.
        return skipCompletionDelivery(withCompletionState(input.updatedTask, "pending"));
      }
      return claimed(nextCohort, undefined, true);
    }

    const messageId = yield* allocateDeliveryMessage(
      idAllocator,
      projectionStore,
      input.parentRun.threadId,
    );
    return claimed(
      {
        disposition: "open" as const,
        nextGeneration: generation + 1,
        delivery: { generation, messageId, taskIds: [input.task.id] },
      },
      undefined,
      true,
    );
  });

  const settleCohort = Effect.fn("Orchestrator.settleCompletionCohort")(function* (
    projection: Pick<OrchestrationV2ThreadProjection, "thread" | "subagents">,
    { parentRun, cohort, delivery }: ReturnType<typeof completionCohortsForMessage>[number],
    now: DateTime.Utc,
    resolution: "accepted" | "settled" | "cancelled",
  ) {
    const threadId = projection.thread.id;
    const parentIsLive = runHasLiveTurn(parentRun);
    const settled = resolution === "cancelled" ? "pending" as const : "delivered" as const;
    const carried = new Set(delivery.taskIds);
    const tasks = projection.subagents.filter((task) => belongsToCompletionCohort(task, parentRun.id));
    const pending = new Set(tasks.filter((task) =>
      isTerminalDelegatedTaskStatus(task.status) &&
      (task.completionDelivery?.state === "pending" ||
        (settled === "pending" && carried.has(task.id) && task.completionDelivery?.state === "claimed")) &&
      (resolution !== "accepted" || !parentIsLive || task.completionWake === "always"),
    ).map((task) => task.id));
    const nextDelivery =
      pending.size > 0 && projection.thread.archivedAt === null && projection.thread.deletedAt === null
        ? {
            generation: cohort.nextGeneration,
            messageId: yield* allocateDeliveryMessage(idAllocator, projectionStore, threadId),
            taskIds: [...pending],
          }
        : null;
    const events: Array<Omit<OrchestrationV2DomainEvent, "id">> = tasks.flatMap((task) => {
      const state = nextDelivery !== null && pending.has(task.id)
        ? "claimed"
        : carried.has(task.id) && task.completionDelivery?.state === "claimed" ? settled : undefined;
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
      const delivered = new Set(owners.flatMap((owner) => owner.delivery.taskIds));
      for (const task of projection.subagents) {
        if (!delivered.has(task.id) || task.completionDelivery?.state !== "claimed") continue;
        const deliveredTask = withCompletionState(task, "delivered", now);
        yield* emitEvent(subagentUpdatedEvent(projection.thread.id, task, now, deliveredTask));
      }
      return owners[0]?.parentRun.id;
    }
    const owner = owners.find(({ parentRun, delivery }) =>
      parentRun.id === ownership.parentRunId && delivery.generation === ownership.generation);
    if (owner === undefined) return;
    const settled = yield* settleCohort(projection, owner, now, "accepted");
    yield* Effect.forEach(settled.events, (event) => emitEvent(event), { discard: true });
    return owner.parentRun.id;
  });

  const dispatchDelegatedTaskCompletionDeliveryResolution = Effect.fn(
    "Orchestrator.dispatchDelegatedTaskCompletionDeliveryResolution",
  )(function* (
    command: CompletionDeliveryResolution,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const disposeMessageId = yield* DisposeSystemWake;
    if (command.type === "delegated_task.completion-delivery.dispose" && disposeMessageId !== undefined) {
      yield* disposeReservedWake(command, events, disposeMessageId);
      return undefined;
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
      if (
        !isTerminalDelegatedTaskStatus(task.status) ||
        task.completionDelivery?.state !== "pending" ||
        (parentRun !== undefined && runHasLiveTurn(parentRun))
      )
        return undefined;
      const records = yield* loadCommandProjection(
        projectionStore,
        command,
        ["runs", "subagents", "messages", "providerTurns"],
        { messageRoles: ["user"] },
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

    const cohort = parentRun?.delegatedCompletion;
    const delivery = cohort?.delivery;
    if (parentRun === undefined || delivery == null || !delivery.taskIds.includes(task.id)) {
      return undefined;
    }

    const { messages } = yield* loadCommandProjection(projectionStore, command, ["messages"], {
      messageRoles: ["user"],
      messageIds: [delivery.messageId],
    });
    const deliveryMessage = messages.find((candidate) => candidate.id === delivery.messageId);
    const { runs } = yield* loadCommandProjection(
      projectionStore, command, ["runs"],
      isWorkerDelegationId(task.id)
        ? undefined
        : { runIds: deliveryMessage?.runId == null ? [] : [deliveryMessage.runId] },
    );
    const remainingTaskIds = delivery.taskIds.filter((taskId) => taskId !== task.id);
    const otherOwners = completionCohortsForMessage(runs, delivery.messageId)
      .filter((owner) => owner.parentRun.id !== parentRun.id && owner.delivery.taskIds.length > 0);
    const remainingMessageTasks = [...new Set([
      ...otherOwners.flatMap((owner) => owner.delivery.taskIds),
      ...remainingTaskIds,
    ])];
    const deliveryRun = runs.find((candidate) => candidate.id === deliveryMessage?.runId);
    const clearDelivery =
      remainingTaskIds.length === 0 &&
      (deliveryRun === undefined || deliveryRun.status === "queued");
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
      const { subagents: remainingTasks } = yield* loadCommandProjection(
        projectionStore,
        command,
        ["subagents"],
        { subagentIds: remainingMessageTasks },
      );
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
    if (input.disposition === "stopped" && tasks.some((task) => isWorkerDelegationId(task.id))) {
      return;
    }
    if (cohort === undefined && tasks.length === 0) return;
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
      yield* emitQueuedRunCancellation({
        command: input.command,
        events: input.events,
        projection: input.projection,
        run: deliveryRun,
        now: input.now,
      });
    }
  });

  const disposeAllDelegatedCompletionCohorts = (input: {
    readonly command: OrchestrationV2Command;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "subagents" | "messages" | "nodes" | "attempts"
    >;
    readonly now: DateTime.Utc;
    readonly cancelQueuedDelivery?: boolean;
  }) =>
    Effect.forEach(
      Array.from(
        new Set([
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

  const disposeReservedWake = Effect.fn("Orchestrator.disposeReservedWake")(function* (
    command: Extract<OrchestrationV2Command, { type: "delegated_task.completion-delivery.dispose" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    messageId: MessageId,
  ) {
    const projection = yield* loadCommandProjection(
      projectionStore, command, ["runs", "messages", "subagents"], { messageIds: [messageId] },
    );
    const owners = completionCohortsForMessage(projection.runs, messageId);
    const now = yield* DateTime.now;
    if (owners.length === 0 || projection.messages.some((message) => message.id === messageId)) {
      return yield* emitCommandEvent(idAllocator, events, command)({
        type: "thread.metadata-updated",
        threadId: command.parentThreadId,
        occurredAt: now,
        payload: projection.thread,
      }).pipe(Effect.asVoid);
    }
    for (const { parentRun } of owners) {
      yield* disposeDelegatedCompletionCohort({
        command, events, projection: { ...projection, nodes: [], attempts: [] }, now,
        parentRunId: parentRun.id, disposition: "disposed", cancelQueuedDelivery: false,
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
      threadId, ["runs"], workerWake ? undefined : { runIds: [runId, ownership.parentRunId] },
    );
    const deliveryRun = runs.find((candidate) => candidate.id === runId);
    if (deliveryRun?.userMessageId !== message.id) return;
    const owners = completionCohortsForMessage(runs, message.id).filter(({ parentRun, delivery }) =>
      workerWake || (parentRun.id === ownership.parentRunId && delivery.generation === ownership.generation));
    if (owners.length === 0) return;
    const projection = yield* projectionStore.getThreadRecords(threadId, ["subagents"], {
      subagentRunIds: owners.map(({ parentRun }) => parentRun.id),
    });
    const now = yield* DateTime.now;
    for (const owner of owners) {
      const settled = yield* settleCohort(
        projection, owner, now, deliveryRun.status === "cancelled" ? "cancelled" : "settled",
      );
      yield* writeSystemEvents(settled.events);
      if (settled.nextDelivery !== null) {
        yield* offerDelegatedCompletionDelivery(threadId, owner.parentRun.id);
      }
    }
  });

  return {
    planDelegatedCompletionDelivery,
    acceptDelegatedCompletionDelivery,
    dispatchDelegatedTaskCompletionDeliveryResolution,
    disposeDelegatedCompletionCohort,
    disposeAllDelegatedCompletionCohorts,
    finalizeDelegatedCompletionDelivery,
  };
}
