import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import {
  DispatchExecutionSnapshot,
  readExecutionSnapshot,
} from "../../../binding/executionSnapshots.ts";
import { applyToProjection } from "../../projection/ProjectionStore.ts";
import { isolatedWorkerWorkspaceCwd } from "../../projects/RuntimePolicy.ts";
import { emitCommandEvent } from "../router/context.ts";

type EmitDispatchEvent = ReturnType<typeof emitCommandEvent>;

/** A worker thread created without a worktree still runs in the cwd its snapshot admitted. */
export const admitMissingWorkerWorktree = Effect.fn("admitMissingWorkerWorktree")(function* (
  projection: OrchestrationV2ThreadProjection,
  threadId: OrchestrationV2ThreadProjection["thread"]["id"],
  emitEvent: EmitDispatchEvent,
) {
  if (projection.thread.worktreePath !== null) return projection;
  const snapshotId = yield* DispatchExecutionSnapshot;
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const snapshot =
    snapshotId === undefined || Option.isNone(sql)
      ? undefined
      : yield* readExecutionSnapshot({ snapshotId }).pipe(
          Effect.provideService(SqlClient.SqlClient, sql.value),
          Effect.orElseSucceed(() => undefined),
        );
  const admittedCwd = isolatedWorkerWorkspaceCwd({
    projectId: projection.thread.projectId,
    threadWorktreePath: null,
    admittedCwd: snapshot?.workspaceIdentity.cwd ?? null,
  });
  if (admittedCwd === null) return projection;
  const now = yield* DateTime.now;
  const event = yield* emitEvent({
    type: "thread.metadata-updated",
    threadId,
    providerInstanceId: projection.thread.providerInstanceId,
    occurredAt: now,
    payload: { ...projection.thread, worktreePath: admittedCwd, updatedAt: now },
  });
  return applyToProjection(projection, event);
});
