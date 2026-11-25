import type { OrchestrationV2Run, OrchestrationV2ThreadProjection } from "@exodus/contracts";

export function queuedRunsInDeliveryOrder(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): ReadonlyArray<OrchestrationV2Run> {
  return projection.runs
    .filter((run) => run.status === "queued")
    .toSorted((left, right) => left.ordinal - right.ordinal);
}
