import type { MessageId, RunId } from "@exodus/contracts/protocol/identity";
import type {
  ExecutionDelegatedCompletionDelivery,
  ExecutionRun,
  ExecutionSubagent,
} from "@exodus/contracts/execution";

export function completionCohortsForMessage(
  runs: ReadonlyArray<ExecutionRun>,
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
  runs: ReadonlyArray<ExecutionRun>,
  parentRunId: RunId,
  delivery: ExecutionDelegatedCompletionDelivery,
  removedTaskId: ExecutionSubagent["id"],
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
