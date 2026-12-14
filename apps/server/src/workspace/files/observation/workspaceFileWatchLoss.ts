import type { ObservationSubscription } from "@exodus/contracts/observation";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import type { ObservationCursor, ObservationHistoryGap } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { buildWorkspaceFileBatch } from "./workspaceFileSource.ts";
import type { WorkspaceFileObservationReads } from "./workspaceFileWatchReads.ts";

export const NATIVE_WATCH_INTERRUPTED = "native watch interrupted";

export const openNativeWatchGap = (cursor: ObservationCursor | null) =>
  cursor?.historyGap?.reason === NATIVE_WATCH_INTERRUPTED && cursor.historyGap.gapThroughAt === null
    ? cursor.historyGap
    : null;

/** A stopped native handle is a gap, not a new snapshot or a batch of file changes. */
export const recordNativeWatchLoss = Effect.fn("WorkspaceFileWatch.recordNativeWatchLoss")(
  function* (
    reads: WorkspaceFileObservationReads,
    subscription: ObservationSubscription,
    gap: ObservationHistoryGap,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* ObservationFactSink;
    const { subscriptionId, version } = subscription;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const live = yield* reads.readSubscription(subscriptionId);
        if (live?.status !== "active" || live.version !== version) return false;
        const cursor = yield* reads.readCursor(subscriptionId);
        if (openNativeWatchGap(cursor) !== null) return true;
        // A flush already admitted before the loss may have finished committing
        // while this operation was queued. Never infer coverage after detection.
        const through = cursor?.coveredThroughAt ?? null;
        const durableGap =
          through !== null &&
          through <= gap.detectedAt &&
          (gap.gapFromAt === null || through > gap.gapFromAt)
            ? { ...gap, gapFromAt: through }
            : gap;
        const batch = buildWorkspaceFileBatch({
          subscriptionId,
          cursor,
          now: gap.detectedAt,
          facts: [],
          gap: durableGap,
        });
        const coverageMode = cursor?.coverageMode ?? "latest_snapshot";
        yield* sink.commit(
          {
            ...batch,
            nextCursor: {
              ...batch.nextCursor,
              coverageMode,
              coveredFromAt: cursor?.coveredFromAt ?? null,
              coveredThroughAt: cursor?.coveredThroughAt ?? null,
              syncedAt: cursor?.syncedAt ?? gap.detectedAt,
            },
            coverageInterval: {
              ...batch.coverageInterval,
              coverageMode,
              coveredFromAt: null,
              coveredThroughAt: null,
              historyGap: durableGap,
            },
          },
          cursor?.version ?? null,
        );
        return true;
      }),
    );
  },
);
