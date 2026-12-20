import type {
  ExecutionProjectedTurnItem,
  ExecutionThreadProjection,
} from "@exodus/contracts/execution";

import { restoreSnapshotBodies } from "./executionDedupedBodies.ts";

function isLocalTimelineRow(
  projection: Pick<ExecutionThreadProjection, "thread">,
  row: ExecutionProjectedTurnItem,
): boolean {
  return row.visibility === "local" || row.sourceThreadId === projection.thread.id;
}

export function omitLocalVisibleTurnItems(
  projection: ExecutionThreadProjection,
): ExecutionThreadProjection | null {
  let omitted = 0;
  for (const row of projection.visibleTurnItems) {
    if (!isLocalTimelineRow(projection, row)) continue;
    // Require object identity so row restoration reproduces the exact entry.
    if (projection.turnItems[omitted] !== row.item) return null;
    omitted += 1;
  }
  if (omitted === 0) return null;
  return { ...projection, turnItems: projection.turnItems.slice(omitted) };
}

/** Restore marked snapshots before reducers or caches see them. */
export function restoreLocalVisibleTurnItems(
  projection: ExecutionThreadProjection,
): ExecutionThreadProjection {
  const local = projection.visibleTurnItems
    .filter((row) => isLocalTimelineRow(projection, row))
    .map((row) => row.item);
  if (local.length === 0) return projection;
  return { ...projection, turnItems: [...local, ...projection.turnItems] };
}

/** Undoes both opt-in compactions; bodies carry their own markers, so they need no flag. */
export function boundedSnapshotProjection(snapshot: {
  readonly projection: ExecutionThreadProjection;
  readonly turnItemsOmitLocalVisible?: true | undefined;
}): ExecutionThreadProjection {
  return restoreSnapshotBodies(
    snapshot.turnItemsOmitLocalVisible === true
      ? restoreLocalVisibleTurnItems(snapshot.projection)
      : snapshot.projection,
  );
}
