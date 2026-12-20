import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { readAdmittedIsolatedCwd } from "../../../binding/executionSnapshots.ts";
import { applyToProjection } from "../../projection/ProjectionStore.ts";
import { emitCommandEvent } from "../router/context.ts";

type EmitDispatchEvent = ReturnType<typeof emitCommandEvent>;

/** A worker thread created without a worktree still runs in the cwd its snapshot admitted. */
export const admitMissingWorkerWorktree = Effect.fn("admitMissingWorkerWorktree")(function* (
  projection: OrchestrationV2ThreadProjection,
  threadId: OrchestrationV2ThreadProjection["thread"]["id"],
  emitEvent: EmitDispatchEvent,
) {
  const admittedCwd = yield* readAdmittedIsolatedCwd(projection.thread).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  if (admittedCwd === undefined) return projection;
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
