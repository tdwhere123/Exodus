import type { ExecutionThreadProjection } from "@exodus/contracts/execution";

import { cancelledBeforeStart } from "./RestartBackgroundNote.ts";

/** Ordinal of the latest started fresh-context run. Runs before it never reach a provider again. */
export function contextBoundaryOrdinal(
  projection: Pick<ExecutionThreadProjection, "runs">,
): number {
  let boundary = 0;
  for (const run of projection.runs) {
    if (
      run.freshContext === true &&
      run.status !== "queued" &&
      !cancelledBeforeStart(run) &&
      run.ordinal > boundary
    ) {
      boundary = run.ordinal;
    }
  }
  return boundary;
}
