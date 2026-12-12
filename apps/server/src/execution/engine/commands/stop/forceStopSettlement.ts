import {
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import { CommandId, type ThreadId } from "@exodus/contracts/protocol/identity";
import { pendingBackgroundTurnItems } from "@exodus/shared/orchestrationV2PendingBackgroundWork";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { isActiveRun } from "../../policy/CommandPolicy.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { ForceStopSettlement, loadCommandProjection } from "../router/context.ts";

export const FORCE_STOP_REASON = "Force stopped by user";

export const terminalRunStatus = (status: string): boolean =>
  status === "completed" ||
  status === "interrupted" ||
  status === "failed" ||
  status === "cancelled" ||
  status === "rolled_back";

// Provider completion can land after the force-stop preflight. Never turn that outcome
// into a user-stop queue hold, even if a successor has already started on the same thread.
export const alreadySettledForceStop = Effect.fnUntraced(function* (
  projectionStore: ProjectionStoreV2["Service"],
  command: Extract<OrchestrationV2Command, { readonly type: "run.interrupt" }>,
) {
  const target = yield* ForceStopSettlement;
  if (target?.threadId !== command.threadId || target.runId !== command.runId) return false;
  const projection = yield* loadCommandProjection(
    projectionStore,
    command,
    ["runs", "providerTurns", "turnItems"],
    {
      turnItemRunIds: [command.runId],
      turnItemTypes: ["command_execution", "dynamic_tool", "subagent"],
      turnItemStatuses: ["pending", "running", "waiting"],
    },
  );
  const run = projection.runs.find((candidate) => candidate.id === command.runId);
  return (
    run !== undefined &&
    terminalRunStatus(run.status) &&
    !projection.providerTurns.some(
      (turn) =>
        turn.runAttemptId === run.activeAttemptId &&
        turn.providerThreadId === run.providerThreadId &&
        turn.status === "running",
    ) &&
    pendingBackgroundTurnItems({ runs: [run], turnItems: projection.turnItems }).length === 0
  );
});

/** Settles only the run selected before killing the thread scope, never a queued successor. */
export const settleForceStoppedRun = Effect.fnUntraced(function* <E>(
  dispatch: (
    command: Extract<
      OrchestrationV2ServerCommand,
      { type: "thread.background-work.settle" | "run.interrupt" }
    >,
  ) => Effect.Effect<unknown, E>,
  threadId: ThreadId,
  run: OrchestrationV2Run | undefined,
  providerTurns: OrchestrationV2ThreadProjection["providerTurns"],
) {
  if (run === undefined) return;
  const active = isActiveRun(run);
  const providerTurn = providerTurns.findLast(
    (turn) => turn.runAttemptId === run.activeAttemptId && (!active || turn.status === "running"),
  );
  // A completed run still has background work to settle if it has a provider turn.
  if (providerTurn === undefined && !active) return;
  const commandId = CommandId.make(`server:force-stop:${run.id}:${yield* Clock.currentTimeMillis}`);
  if (providerTurn !== undefined) {
    yield* dispatch({
      type: "thread.background-work.settle",
      commandId,
      threadId,
      providerThreadId: providerTurn.providerThreadId,
      providerTurnId: providerTurn.id,
      reason: FORCE_STOP_REASON,
    });
    return;
  }
  yield* dispatch({
    type: "run.interrupt",
    commandId,
    threadId,
    runId: run.id,
    reason: FORCE_STOP_REASON,
  }).pipe(Effect.provideService(ForceStopSettlement, { threadId, runId: run.id }));
});
