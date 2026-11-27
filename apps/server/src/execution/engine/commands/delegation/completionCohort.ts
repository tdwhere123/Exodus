import type {
  MessageId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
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
import type * as Ref from "effect/Ref";

import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import type { EventSinkV2Error } from "../../commit/EventSink.ts";
import type {
  ProjectionStoreV2,
  ProjectionStoreV2Error,
} from "../../projection/ProjectionStore.ts";
import { emitCommandEvent, loadCommandProjection } from "../router/context.ts";
import { isUnobservedAcknowledgement } from "../router/dispatchPlan.ts";
import {
  mapDelegatedCompletionError,
  mapDispatchError,
  OrchestratorDispatchError,
} from "../router/errors.ts";
import type { makeQueuedRunStart } from "../queue/queuedRunStart.ts";
import { isLiveRun } from "../stop/threadStop.ts";

const DELEGATED_RESULT_INLINE_BYTES = 16_000;

const reject = (command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">, cause: string) =>
  new OrchestratorDispatchError({ commandId: command.commandId, commandType: command.type, cause });

export function hasLiveRun(projection: Pick<OrchestrationV2ThreadProjection, "runs">): boolean {
  return projection.runs.some(isLiveRun);
}

export function delegatedCompletionWakeDetail(
  taskIds: ReadonlyArray<string>,
  tasks: ReadonlyArray<OrchestrationV2Subagent>,
): string {
  let remainingBytes = DELEGATED_RESULT_INLINE_BYTES;
  return taskIds
    .map((taskId) => {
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

/** Parent run and wake message events that commit a planDelegatedCompletionDelivery result. */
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

export interface CompletionCohortDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly writeSystemEvents: WriteSystemEvents;
  readonly offerDelegatedCompletionDelivery: (
    threadId: ThreadId,
    parentRunId: RunId,
  ) => Effect.Effect<void, ProjectionStoreV2Error>;
  readonly emitQueuedRunCancellation: ReturnType<
    typeof makeQueuedRunStart
  >["emitQueuedRunCancellation"];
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
    if (input.task.completionWake === "never") {
      return skipCompletionDelivery({
        ...input.updatedTask,
        completionDelivery: { state: "disposed" as const, observedByRunId: null },
      });
    }
    if (isSettledCompletionDelivery(input.updatedTask))
      return skipCompletionDelivery(input.updatedTask);
    const cohort = input.parentRun?.delegatedCompletion;
    if (
      input.parentRun === undefined ||
      input.parentProjection.thread.archivedAt !== null ||
      input.parentProjection.thread.deletedAt !== null ||
      (cohort !== undefined && cohort.disposition !== "open")
    ) {
      return skipCompletionDelivery({
        ...input.updatedTask,
        completionDelivery: { state: "disposed" as const, observedByRunId: null },
      });
    }
    // settled_only relies on a blocking wait that ends with the spawning turn; later results need another delivery path.
    if (
      (input.task.completionWake ?? "settled_only") === "settled_only" &&
      hasLiveRun({ runs: [input.parentRun] })
    )
      return skipCompletionDelivery(input.updatedTask);

    const claimed = (
      nextCohort: OrchestrationV2DelegatedCompletionCohort,
      message: OrchestrationV2ConversationMessage | undefined,
      offer: boolean,
    ) => ({
      task: {
        ...input.updatedTask,
        completionDelivery: { state: "claimed" as const, observedByRunId: null },
      },
      parentRun: { ...input.parentRun!, delegatedCompletion: nextCohort },
      message,
      offer,
    });

    const delivery = cohort?.delivery ?? null;
    const { message, run: deliveryRun } = deliveryTargets(input.parentProjection, delivery);
    if (delivery !== null) {
      const taskIds = Array.from(new Set([...delivery.taskIds, input.task.id]));
      if (deliveryRun?.status === "queued" && deliveryRun.userMessageId === delivery.messageId) {
        return claimed(
          { ...cohort!, delivery: { ...delivery, taskIds } },
          message === undefined
            ? undefined
            : {
                ...message,
                text: delegatedCompletionWakeDetail(
                  taskIds,
                  input.parentProjection.subagents.map((task) =>
                    task.id === input.updatedTask.id ? input.updatedTask : task,
                  ),
                ),
                delegatedCompletion: {
                  parentRunId: input.parentRun.id,
                  generation: delivery.generation,
                  taskIds,
                },
                updatedAt: input.now,
              },
          false,
        );
      }
      if (deliveryRun !== undefined) {
        // The terminal-run listener reserves successor wakes; keep racing siblings pending to avoid competing deliveries.
        return skipCompletionDelivery({
          ...input.updatedTask,
          completionDelivery: { state: "pending" as const, observedByRunId: null },
        });
      }
      return claimed({ ...cohort!, delivery: { ...delivery, taskIds } }, undefined, true);
    }

    const generation = cohort?.nextGeneration ?? 1;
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

  /** Marks a wake the provider received delivered and reserves the next one for pending siblings. */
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
    const parentRun = projection.runs.find((run) => run.id === ownership?.parentRunId);
    const cohort = parentRun?.delegatedCompletion;
    const delivery = cohort?.delivery;
    if (
      parentRun === undefined ||
      cohort?.disposition !== "open" ||
      delivery == null ||
      delivery.messageId !== input.messageId ||
      delivery.generation !== ownership?.generation
    )
      return undefined;
    const threadId = projection.thread.id;
    const parentIsLive = hasLiveRun({ runs: [parentRun] });
    const pendingTaskIds =
      projection.thread.archivedAt === null && projection.thread.deletedAt === null
        ? projection.subagents
            .filter(
              (task) =>
                belongsToCompletionCohort(task, parentRun.id) &&
                task.completionDelivery?.state === "pending" &&
                isTerminalDelegatedTaskStatus(task.status) &&
                (!parentIsLive || task.completionWake === "always"),
            )
            .map((task) => task.id)
        : [];
    const nextDelivery =
      pendingTaskIds.length === 0
        ? null
        : {
            generation: cohort.nextGeneration,
            messageId: yield* allocateDeliveryMessage(idAllocator, projectionStore, threadId),
            taskIds: pendingTaskIds,
          };
    const emitEvent = emitCommandEvent(idAllocator, input.events, input.command);
    const acceptedIds = new Set(delivery.taskIds);
    const pendingIds = new Set(pendingTaskIds);
    for (const task of projection.subagents) {
      const state = pendingIds.has(task.id)
        ? "claimed"
        : acceptedIds.has(task.id) && task.completionDelivery?.state === "claimed"
          ? "delivered"
          : undefined;
      if (state === undefined) continue;
      yield* emitEvent(
        subagentUpdatedEvent(threadId, task, now, {
          ...task,
          completionDelivery: { state, observedByRunId: null },
          updatedAt: now,
        }),
      );
    }
    yield* emitEvent({
      type: "run.updated",
      threadId,
      runId: parentRun.id,
      providerInstanceId: parentRun.providerInstanceId,
      occurredAt: now,
      payload: {
        ...parentRun,
        delegatedCompletion: {
          ...cohort,
          nextGeneration: cohort.nextGeneration + (nextDelivery === null ? 0 : 1),
          delivery: nextDelivery,
        },
      },
    });
    return parentRun.id;
  });

  const dispatchDelegatedTaskCompletionDeliveryResolution = Effect.fn(
    "Orchestrator.dispatchDelegatedTaskCompletionDeliveryResolution",
  )(function* (
    command: Extract<
      OrchestrationV2Command,
      {
        readonly type:
          | "delegated_task.completion-delivery.acknowledge"
          | "delegated_task.completion-delivery.dispose";
      }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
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
        (parentRun !== undefined && isLiveRun(parentRun))
      )
        return;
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
      if (plan.task.completionDelivery?.state === "pending") return;
      yield* emitEvent(subagentUpdatedEvent(command.parentThreadId, task, now, plan.task));
      yield* Effect.forEach(
        delegatedCompletionPlanEvents(
          command.parentThreadId,
          plan,
          projection.thread.providerInstanceId,
          now,
        ),
        emitEvent,
        { discard: true },
      );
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
      return;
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
    if (parentRun === undefined || delivery == null || !delivery.taskIds.includes(task.id)) return;

    const { messages } = yield* loadCommandProjection(projectionStore, command, ["messages"], {
      messageRoles: ["user"],
      messageIds: [delivery.messageId],
    });
    const deliveryMessage = messages.find((candidate) => candidate.id === delivery.messageId);
    const { runs } = yield* loadCommandProjection(projectionStore, command, ["runs"], {
      runIds: deliveryMessage?.runId == null ? [] : [deliveryMessage.runId],
    });
    const remainingTaskIds = delivery.taskIds.filter((taskId) => taskId !== task.id);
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
    if (remainingTaskIds.length === 0) {
      const filter = { nodeIds: deliveryRun.rootNodeId === null ? [] : [deliveryRun.rootNodeId] };
      // Attempts have no id filter; a wake that never started has no attempt to cancel.
      const cancelProjection =
        deliveryRun.activeAttemptId === null
          ? {
              attempts: [],
              ...(yield* loadCommandProjection(projectionStore, command, ["nodes"], filter)),
            }
          : yield* loadCommandProjection(projectionStore, command, ["nodes", "attempts"], filter);
      yield* emitQueuedRunCancellation({
        command,
        events,
        projection: cancelProjection,
        run: deliveryRun,
        now,
      });
    } else if (deliveryMessage !== undefined) {
      const { subagents: remainingTasks } = yield* loadCommandProjection(
        projectionStore,
        command,
        ["subagents"],
        { subagentIds: remainingTaskIds },
      );
      yield* emitEvent({
        type: "message.updated",
        threadId: command.parentThreadId,
        runId: deliveryRun.id,
        ...(deliveryRun.rootNodeId === null ? {} : { nodeId: deliveryRun.rootNodeId }),
        providerInstanceId: deliveryRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...deliveryMessage,
          text: delegatedCompletionWakeDetail(remainingTaskIds, remainingTasks),
          delegatedCompletion: {
            parentRunId: parentRun.id,
            generation: delivery.generation,
            taskIds: remainingTaskIds,
          },
          updatedAt: now,
        },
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
    // An interrupted or cancelled wake disposes only the results it carried. The cohort stays
    // open, and its delivery stays the wake's, so the wake's terminal reserves any sibling's result.
    readonly interruptedWakeTaskIds?: ReadonlyArray<OrchestrationV2Subagent["id"]>;
  }) {
    const parentRun = input.projection.runs.find((candidate) => candidate.id === input.parentRunId);
    if (parentRun === undefined) return;
    const cohort = parentRun.delegatedCompletion;
    const tasks = input.projection.subagents.filter((task) =>
      belongsToCompletionCohort(task, input.parentRunId),
    );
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
      yield* emitEvent(
        subagentUpdatedEvent(parentRun.threadId, task, input.now, {
          ...task,
          completionDelivery: { state: "disposed", observedByRunId: null },
          updatedAt: input.now,
        }),
      );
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

  const finalizeDelegatedCompletionDelivery = Effect.fn(
    "Orchestrator.finalizeDelegatedCompletionDelivery",
  )(function* (threadId: ThreadId, runId: RunId) {
    // Ordinary turns do not own a delegated delivery. Read just their input
    // before loading the cohort state needed to settle an actual delivery.
    const message = yield* projectionStore.getRunMessage(threadId, runId);
    if (message?.delegatedCompletion === undefined) return;
    const projection = yield* projectionStore.getThreadRecords(
      threadId,
      ["runs", "messages", "subagents"],
      {
        runIds: [runId, message.delegatedCompletion.parentRunId],
        messageIds: [message.id],
        subagentRunIds: [message.delegatedCompletion.parentRunId],
      },
    );
    const deliveryRun = projection.runs.find((candidate) => candidate.id === runId);
    const deliveryMessage =
      deliveryRun === undefined
        ? undefined
        : projection.messages.find((candidate) => candidate.id === deliveryRun.userMessageId);
    const messageOwnership = deliveryMessage?.delegatedCompletion;
    if (deliveryRun === undefined || messageOwnership === undefined) return;
    const parentRun = projection.runs.find(
      (candidate) => candidate.id === messageOwnership.parentRunId,
    );
    const cohort = parentRun?.delegatedCompletion;
    const delivery = cohort?.delivery;
    if (
      parentRun === undefined ||
      cohort === undefined ||
      delivery == null ||
      delivery.messageId !== deliveryRun.userMessageId ||
      delivery.generation !== messageOwnership.generation
    )
      return;

    const now = yield* DateTime.now;
    const claimedNext =
      deliveryRun.status === "cancelled" ? ("pending" as const) : ("delivered" as const);
    const claimedUpdates = new Map(
      projection.subagents
        .filter(
          (task) =>
            belongsToCompletionCohort(task, parentRun.id) &&
            delivery.taskIds.includes(task.id) &&
            task.completionDelivery?.state === "claimed",
        )
        .map((task) => [task.id, { state: claimedNext, observedByRunId: null }] as const),
    );
    const pendingTaskIds = projection.subagents
      .filter(
        (task) =>
          belongsToCompletionCohort(task, parentRun.id) &&
          isTerminalDelegatedTaskStatus(task.status) &&
          (claimedUpdates.get(task.id)?.state ?? task.completionDelivery?.state) === "pending",
      )
      .map((task) => task.id);
    const nextDelivery =
      cohort.disposition === "open" &&
      projection.thread.archivedAt === null &&
      projection.thread.deletedAt === null &&
      pendingTaskIds.length > 0
        ? {
            generation: cohort.nextGeneration,
            messageId: yield* allocateDeliveryMessage(
              idAllocator,
              projectionStore,
              projection.thread.id,
            ),
            taskIds: pendingTaskIds,
          }
        : null;
    const pendingSet = new Set(pendingTaskIds);
    const taskEvents = projection.subagents.flatMap((task) => {
      const completionDelivery =
        nextDelivery !== null && pendingSet.has(task.id)
          ? ({ state: "claimed", observedByRunId: null } as const)
          : claimedUpdates.get(task.id);
      return completionDelivery === undefined
        ? []
        : [
            subagentUpdatedEvent(threadId, task, now, {
              ...task,
              completionDelivery,
              updatedAt: now,
            }),
          ];
    });
    yield* writeSystemEvents([
      ...taskEvents,
      cohortRunUpdatedEvent(threadId, parentRun, now, {
        ...parentRun,
        delegatedCompletion: {
          ...cohort,
          nextGeneration: cohort.nextGeneration + (nextDelivery === null ? 0 : 1),
          delivery: nextDelivery,
        },
      }),
    ]);
    if (nextDelivery !== null) {
      yield* offerDelegatedCompletionDelivery(threadId, parentRun.id);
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
