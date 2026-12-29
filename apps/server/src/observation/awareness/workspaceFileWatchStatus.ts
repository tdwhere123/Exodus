import type {
  WorkspaceFileWatchStatusRequest,
  WorkspaceFileWatchStatusResponse,
} from "@exodus/contracts/observation";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { workspaceFileSourceDefinition } from "../../workspace/files/observation/workspaceFileSource.ts";
import type { WorkspaceFileWatchReadout } from "../../workspace/files/observation/workspaceFileWatch.ts";
import { readObservationLedgerCursor } from "../feed/ObservationFeedLive.ts";
import { hasActiveSubscriptionOwnerInTx, readSubscriptionInTx } from "../truth/observationStore.ts";

const unavailable = {
  subscriptionVersion: null,
  state: "unavailable",
  mount: null,
  failure: null,
  coverage: null,
} as const satisfies WorkspaceFileWatchStatusResponse;

export const readWorkspaceFileWatchStatus = Effect.fn("ObservationQuery.workspaceFileWatchStatus")(
  function* (
    { subscriptionId }: WorkspaceFileWatchStatusRequest,
    watch: WorkspaceFileWatchReadout["Service"] | undefined,
  ) {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql
      .withTransaction(
        Effect.gen(function* (): Effect.fn.Return<
          WorkspaceFileWatchStatusResponse,
          | Effect.Error<ReturnType<typeof readSubscriptionInTx>>
          | Effect.Error<ReturnType<typeof readObservationLedgerCursor>>,
          SqlClient.SqlClient
        > {
          const sub = yield* readSubscriptionInTx(subscriptionId);
          if (
            !sub ||
            sub.sourceKind !== workspaceFileSourceDefinition.kind ||
            (sub.status !== "active" && sub.status !== "paused") ||
            !(yield* hasActiveSubscriptionOwnerInTx(sub))
          ) {
            return unavailable;
          }
          if (watch === undefined) return { ...unavailable, subscriptionVersion: sub.version };

          // A cursor is evidence of past coverage, never of an installed native listener.
          const receipt = watch.readReceipt(subscriptionId, sub.version);
          const state = sub.status === "paused" ? "paused" : (receipt?.state ?? "waiting");
          const cursor =
            state === "waiting" ? null : yield* readObservationLedgerCursor(subscriptionId);
          return {
            subscriptionVersion: sub.version,
            state,
            mount: state === "watching" && receipt?.state === "watching" ? receipt.mount : null,
            failure: state === "failed" && receipt?.state === "failed" ? receipt.failure : null,
            coverage: cursor && {
              coverageMode: cursor.coverageMode,
              coveredFromAt: cursor.coveredFromAt,
              coveredThroughAt: cursor.coveredThroughAt,
              syncedAt: cursor.syncedAt,
              historyGap: cursor.historyGap,
            },
          };
        }),
      )
      .pipe(NodeSqliteClient.readOnly);
  },
);
