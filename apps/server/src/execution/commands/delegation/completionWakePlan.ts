import type {
  MessageId,
  ThreadId,
  NodeId,
  ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import type {
  ExecutionConversationMessage,
  ExecutionDomainEvent,
  ExecutionDelegatedCompletionCohort,
  ExecutionDelegatedCompletionDelivery,
  ExecutionRun,
  ExecutionSubagent,
  ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { isWorkerDelegationId } from "../../binding/workerCausality.ts";
import { isActiveRun } from "../../kernel/queue/queueOrder.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import {
  mapDelegatedCompletionError,
  type OrchestratorDispatchError,
} from "../../kernel/commandErrors.ts";
import { completionCohortsForMessage } from "./delegatedWakeOwnership.ts";

const DELEGATED_RESULT_INLINE_BYTES = 16_000;

export const runHasLiveTurn = (run: ExecutionRun): boolean =>
  run.status !== "waiting" && isActiveRun(run);

export function delegatedCompletionWakeDetail(
  taskIds: ReadonlyArray<string>,
  tasks: ReadonlyArray<ExecutionSubagent>,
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

export function isSettledCompletionDelivery(task: ExecutionSubagent): boolean {
  const state = task.completionDelivery?.state;
  return state === "acknowledged" || state === "delivered" || state === "disposed";
}

function skipCompletionDelivery(task: ExecutionSubagent) {
  return { task, parentRun: undefined, message: undefined, offer: false };
}

export function withCompletionState(
  task: ExecutionSubagent,
  state: "pending" | "claimed" | "delivered" | "disposed",
  updatedAt = task.updatedAt,
): ExecutionSubagent {
  return { ...task, completionDelivery: { state, observedByRunId: null }, updatedAt };
}

function discardCompletion(task: ExecutionSubagent) {
  return skipCompletionDelivery(withCompletionState(task, "disposed"));
}

export function deliveryTargets(
  projection: Pick<ExecutionThreadProjection, "messages" | "runs">,
  delivery: ExecutionDelegatedCompletionDelivery | null | undefined,
) {
  if (delivery == null) return { message: undefined, run: undefined };
  const message = projection.messages.find((candidate) => candidate.id === delivery.messageId);
  return {
    message,
    run: projection.runs.find((candidate) => candidate.id === message?.runId),
  };
}

export function updatedWakeMessage(
  message: ExecutionConversationMessage,
  delegatedCompletion: NonNullable<ExecutionConversationMessage["delegatedCompletion"]>,
  tasks: ReadonlyArray<ExecutionSubagent>,
  updatedAt: DateTime.Utc,
): ExecutionConversationMessage {
  return {
    ...message,
    text: delegatedCompletionWakeDetail(delegatedCompletion.taskIds, tasks),
    delegatedCompletion,
    updatedAt,
  };
}

// Losing access to one target must not discard siblings or replay the denied
// task on restart. Only closure of the origin retires the whole cohort.
export function dismissWorkerCompletion(
  cohort: ExecutionDelegatedCompletionCohort | undefined,
  taskId: NodeId,
  closed: boolean,
): ExecutionDelegatedCompletionCohort {
  return {
    disposition: closed ? "disposed" : "open",
    nextGeneration: cohort?.nextGeneration ?? 1,
    delivery: closed ? null : (cohort?.delivery ?? null),
    dismissedTaskIds: [...(cohort?.dismissedTaskIds ?? []), taskId],
  };
}

export function shareableWorkerDelivery(
  projection: Pick<ExecutionThreadProjection, "runs" | "messages">,
) {
  return projection.runs.find((run) => {
    const delivery = run.delegatedCompletion?.delivery;
    if (
      run.delegatedCompletion?.disposition !== "open" ||
      delivery == null ||
      delivery.taskIds.length === 0 ||
      !delivery.taskIds.every(isWorkerDelegationId)
    )
      return false;
    const target = deliveryTargets(projection, delivery);
    return (
      (target.message === undefined && target.run === undefined) ||
      (target.run?.status === "queued" && target.run.startedAt === null)
    );
  })?.delegatedCompletion?.delivery;
}

export function allocateDeliveryMessage(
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

export function contributingTaskIds(
  runs: ReadonlyArray<ExecutionRun>,
  messageId: MessageId,
  taskIds: ExecutionDelegatedCompletionDelivery["taskIds"],
): ExecutionDelegatedCompletionDelivery["taskIds"] {
  return [
    ...new Set([
      ...completionCohortsForMessage(runs, messageId).flatMap((owner) => owner.delivery.taskIds),
      ...taskIds,
    ]),
  ];
}

function selectCompletionDelivery(cohort: ExecutionDelegatedCompletionCohort | undefined) {
  const owned = cohort?.delivery ?? null;
  const generation = owned?.generation ?? cohort?.nextGeneration ?? 1;
  return { owned, generation, delivery: owned };
}

export const makeCompletionWakePlan = (
  idAllocator: IdAllocatorV2["Service"],
  projectionStore: ProjectionStoreV2["Service"],
) =>
  Effect.fn("execution.planDelegatedCompletionDelivery")(function* (input: {
    readonly parentProjection: Pick<
      ExecutionThreadProjection,
      "thread" | "messages" | "runs" | "subagents"
    >;
    readonly parentRun: ExecutionRun | undefined;
    readonly task: ExecutionSubagent;
    readonly updatedTask: ExecutionSubagent;
    readonly now: DateTime.Utc;
  }) {
    // Product Worker completion is owned by WorkAttempt and the persistent Run cohort.
    if (isWorkerDelegationId(input.task.id)) return skipCompletionDelivery(input.updatedTask);
    if (input.task.completionWake === "never") return discardCompletion(input.updatedTask);
    if (isSettledCompletionDelivery(input.updatedTask))
      return skipCompletionDelivery(input.updatedTask);
    const cohort = input.parentRun?.delegatedCompletion;
    if (
      input.parentRun === undefined ||
      input.parentProjection.thread.archivedAt !== null ||
      input.parentProjection.thread.deletedAt !== null ||
      (cohort !== undefined && cohort.disposition !== "open")
    )
      return discardCompletion(input.updatedTask);
    // settled_only relies on a blocking wait that ends with the spawning turn; later results need another delivery path.
    if (
      (input.task.completionWake ?? "settled_only") === "settled_only" &&
      runHasLiveTurn(input.parentRun)
    )
      return skipCompletionDelivery(input.updatedTask);

    const claimed = (
      nextCohort: ExecutionDelegatedCompletionCohort,
      message: ExecutionConversationMessage | undefined,
      offer: boolean,
    ) => ({
      task: withCompletionState(input.updatedTask, "claimed"),
      parentRun: { ...input.parentRun!, delegatedCompletion: nextCohort },
      message,
      offer,
    });

    const { owned, generation, delivery } = selectCompletionDelivery(cohort);
    const { message, run: deliveryRun } = deliveryTargets(input.parentProjection, delivery);
    if (delivery !== null) {
      const taskIds = Array.from(new Set([...delivery.taskIds, input.task.id]));
      const nextCohort = {
        ...cohort,
        disposition: "open" as const,
        nextGeneration: owned === null ? generation + 1 : cohort!.nextGeneration,
        delivery: { ...delivery, taskIds },
      };
      if (deliveryRun?.status === "queued" && deliveryRun.userMessageId === delivery.messageId) {
        const allTaskIds = contributingTaskIds(input.parentProjection.runs, delivery.messageId, [
          ...new Set([...taskIds, ...(message?.delegatedCompletion?.taskIds ?? [])]),
        ]);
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
        ...cohort,
        disposition: "open" as const,
        nextGeneration: generation + 1,
        delivery: { generation, messageId, taskIds: [input.task.id] },
      },
      undefined,
      true,
    );
  });

export function cohortRunUpdatedEvent(
  threadId: ThreadId,
  parentRun: ExecutionRun,
  occurredAt: DateTime.Utc,
  payload: ExecutionRun = parentRun,
): Omit<Extract<ExecutionDomainEvent, { readonly type: "run.updated" }>, "id"> {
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
    readonly parentRun: ExecutionRun | undefined;
    readonly message: ExecutionThreadProjection["messages"][number] | undefined;
  },
  threadProviderInstanceId: ProviderInstanceId,
  occurredAt: DateTime.Utc,
): ReadonlyArray<Omit<ExecutionDomainEvent, "id">> {
  const events: Array<Omit<ExecutionDomainEvent, "id">> = [];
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
  task: ExecutionSubagent,
  occurredAt: DateTime.Utc,
  payload: ExecutionSubagent,
): Omit<Extract<ExecutionDomainEvent, { readonly type: "subagent.updated" }>, "id"> {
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
