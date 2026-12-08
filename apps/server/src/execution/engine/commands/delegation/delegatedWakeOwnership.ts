import type { MessageId, RunId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2DelegatedCompletionDelivery,
  OrchestrationV2Run,
  OrchestrationV2Subagent,
} from "@exodus/contracts/execution";

export function completionCohortsForMessage(
  runs: ReadonlyArray<OrchestrationV2Run>,
  messageId: MessageId,
) {
  return runs.flatMap((parentRun) => {
    const cohort = parentRun.delegatedCompletion;
    const delivery = cohort?.delivery;
    return cohort?.disposition === "open" && delivery?.messageId === messageId
      ? [{ parentRun, cohort, delivery }]
      : [];
  });
}

export function remainingWakeOwnership(
  runs: ReadonlyArray<OrchestrationV2Run>,
  parentRunId: RunId,
  delivery: OrchestrationV2DelegatedCompletionDelivery,
  removedTaskId: OrchestrationV2Subagent["id"],
  deliveryRunId: RunId | null | undefined,
) {
  const remainingTaskIds = delivery.taskIds.filter((taskId) => taskId !== removedTaskId);
  const otherOwners = completionCohortsForMessage(runs, delivery.messageId).filter(
    (owner) => owner.parentRun.id !== parentRunId && owner.delivery.taskIds.length > 0,
  );
  const remainingMessageTasks = [
    ...new Set([...otherOwners.flatMap((owner) => owner.delivery.taskIds), ...remainingTaskIds]),
  ];
  const deliveryRun = runs.find((candidate) => candidate.id === deliveryRunId);
  const clearDelivery =
    remainingTaskIds.length === 0 && (deliveryRun === undefined || deliveryRun.status === "queued");
  return { remainingTaskIds, otherOwners, remainingMessageTasks, deliveryRun, clearDelivery };
}
