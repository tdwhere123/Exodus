import { CommandId } from "@exodus/contracts/protocol/identity";
import type { BindingExecution } from "../../execution/kernel/BindingExecution.ts";
import type { WorkAttempt } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  nativeDispatchCommandId,
  workerDelegationCommandId,
} from "../../protocol/command/DispatchEffect.ts";

export const readAttemptDispatchInTx = Effect.fn("WorkAttempt.readDispatch")(function* (
  attempt: WorkAttempt,
) {
  const sql = yield* SqlClient.SqlClient;
  if (attempt.executionSnapshotId === null) return undefined;
  const [effect] = yield* sql<{
    id: string;
    status: string;
    outcome: string | null;
    error: string | null;
    count: number;
  }>`
    SELECT effect_id AS id, status, outcome_code AS outcome, last_error AS error, attempt_count AS count FROM exodus_effect_outbox
    WHERE thread_id = ${attempt.childThreadId} AND effect_type = 'exodus.native.dispatch'
      AND json_valid(payload_json) = 1
      AND json_extract(payload_json, '$.snapshotId') = ${attempt.executionSnapshotId}
      AND json_extract(payload_json, '$.message.worker.attemptId') = ${attempt.attemptId}
    ORDER BY rowid DESC LIMIT 1
  `;
  const commandId =
    attempt.parentRunId !== null
      ? workerDelegationCommandId(attempt.executionSnapshotId)
      : effect === undefined
        ? null
        : nativeDispatchCommandId(effect.id);
  const [receipt] = yield* sql<{ status: "accepted" | "rejected" }>`
    SELECT status FROM exodus_command_receipts
    WHERE command_id = ${commandId} AND aggregate_kind = 'thread'
      AND command_type = ${attempt.parentRunId === null ? "message.dispatch" : "delegated_task.request"}
      AND aggregate_id = CASE WHEN ${attempt.parentRunId} IS NULL THEN ${attempt.childThreadId}
        ELSE (SELECT thread_id FROM exodus_runs WHERE run_id = ${attempt.parentRunId}) END
  `;
  const rejected =
    receipt?.status === "rejected" ||
    (receipt === undefined &&
      (effect?.status === "failed" ||
        (effect?.status === "cancelled" && effect.outcome !== "unknown_native_effect")));
  return {
    receipt: receipt?.status,
    rejected,
    error: effect?.error,
    uncertain:
      !rejected && (effect?.status === "running" || effect?.outcome === "unknown_native_effect"),
    mayHaveStarted:
      !rejected &&
      (receipt?.status === "accepted" ||
        effect?.status === "running" ||
        effect?.status === "succeeded" ||
        effect?.outcome === "unknown_native_effect" ||
        (effect?.count ?? 0) > 0),
  };
});

// Cancellation has already committed. The cancelled-attempt sweep retries a
// failed local stop until a terminal Run is visible, even if no more events arrive.
export const stopCancelledWorker = Effect.fn("Worker.stopCancelled")(function* (
  execution: BindingExecution["Service"],
  attempt: WorkAttempt,
) {
  yield* execution
    .stopExecution({
      type: "thread.stop",
      commandId: CommandId.make(`server:exodus:worker-stop:${attempt.attemptId}`),
      threadId: attempt.childThreadId,
      reason: "Worker cancelled by user.",
    })
    .pipe(
      Effect.catch((cause) => Effect.logWarning("Cancelled worker stop remains pending", cause)),
    );
});
