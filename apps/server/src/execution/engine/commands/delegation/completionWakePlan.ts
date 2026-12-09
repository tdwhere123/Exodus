import type { MessageId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2DelegatedCompletionCohort,
  OrchestrationV2DelegatedCompletionDelivery,
  OrchestrationV2Run,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { checkWorkerWakeBudget, isWorkerDelegationId } from "../../../binding/workerCausality.ts";
import { isActiveRun } from "../../policy/CommandPolicy.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { mapDelegatedCompletionError, type OrchestratorDispatchError } from "../router/errors.ts";
import { completionCohortsForMessage } from "./delegatedWakeOwnership.ts";

const DELEGATED_RESULT_INLINE_BYTES = 16_000;

export const runHasLiveTurn = (run: OrchestrationV2Run): boolean =>
  run.status !== "waiting" && isActiveRun(run);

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

export function isSettledCompletionDelivery(task: OrchestrationV2Subagent): boolean {
  const state = task.completionDelivery?.state;
  return state === "acknowledged" || state === "delivered" || state === "disposed";
}

function skipCompletionDelivery(task: OrchestrationV2Subagent) {
  return { task, parentRun: undefined, message: undefined, offer: false };
}

export function withCompletionState(
  task: OrchestrationV2Subagent,
  state: "pending" | "claimed" | "delivered" | "disposed",
  updatedAt = task.updatedAt,
): OrchestrationV2Subagent {
  return { ...task, completionDelivery: { state, observedByRunId: null }, updatedAt };
}

function discardCompletion(task: OrchestrationV2Subagent) {
  return skipCompletionDelivery(withCompletionState(task, "disposed"));
}

export function deliveryTargets(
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

export function updatedWakeMessage(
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

function shareableWorkerDelivery(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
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

function contributingTaskIds(
  runs: ReadonlyArray<OrchestrationV2Run>,
  messageId: MessageId,
  taskIds: OrchestrationV2DelegatedCompletionDelivery["taskIds"],
): OrchestrationV2DelegatedCompletionDelivery["taskIds"] {
  return [
    ...new Set([
      ...completionCohortsForMessage(runs, messageId).flatMap((owner) => owner.delivery.taskIds),
      ...taskIds,
    ]),
  ];
}

function selectCompletionDelivery(
  cohort: OrchestrationV2DelegatedCompletionCohort | undefined,
  task: OrchestrationV2Subagent,
  parentProjection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
) {
  const owned = cohort?.delivery ?? null;
  const shared =
    owned === null && isWorkerDelegationId(task.id)
      ? shareableWorkerDelivery(parentProjection)
      : undefined;
  const generation = owned?.generation ?? cohort?.nextGeneration ?? 1;
  const delivery =
    owned ?? (shared == null ? null : { generation, messageId: shared.messageId, taskIds: [] });
  return { owned, generation, delivery };
}

export const makeCompletionWakePlan = (
  idAllocator: IdAllocatorV2["Service"],
  projectionStore: ProjectionStoreV2["Service"],
) =>
  Effect.fn("orchestrationV2.planDelegatedCompletionDelivery")(function* (input: {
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
    )
      return discardCompletion(input.updatedTask);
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

    const { owned, generation, delivery } = selectCompletionDelivery(
      cohort,
      input.task,
      input.parentProjection,
    );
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
        const allTaskIds = contributingTaskIds(
          input.parentProjection.runs,
          delivery.messageId,
          taskIds,
        );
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
