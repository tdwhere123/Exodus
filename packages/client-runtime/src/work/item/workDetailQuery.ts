import type { WorkItemId } from "@exodus/contracts/protocol/identity";
import type { WorkDetailResponse } from "@exodus/contracts/work";
import { EXODUS_WS_METHODS } from "@exodus/contracts/protocol/rpc";
import type { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { createEnvironmentRpcCommand } from "../../transport/rpc/runtime.ts";

/** One selected Work ID on the current verified Host; no global detail cache. */
export function createWorkDetailQuery<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return createEnvironmentRpcCommand(runtime, {
    label: "environment-data:exodus:work-detail",
    tag: EXODUS_WS_METHODS.readWorkDetail,
  });
}

export function matchingWorkDetail(
  workItemId: WorkItemId | null,
  detail: WorkDetailResponse | null,
) {
  if (!workItemId || detail?.kind !== "found" || detail.workItem.workItemId !== workItemId)
    return null;
  const { workItem, currentAttempt, latestDelivery, workerBinding } = detail;
  if (
    (currentAttempt?.attemptId ?? null) !== workItem.currentAttemptId ||
    (currentAttempt && currentAttempt.workItemId !== workItemId) ||
    (latestDelivery && latestDelivery.workItemId !== workItemId) ||
    (workerBinding &&
      (!currentAttempt ||
        workerBinding.kind !== "ephemeral_worker" ||
        workerBinding.bindingId !== currentAttempt.bindingId ||
        workerBinding.threadId !== currentAttempt.childThreadId ||
        workerBinding.botId !== workItem.responsibleBotId))
  )
    return null;
  return detail;
}
