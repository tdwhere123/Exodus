import type { ExecutionSnapshotId } from "@exodus/contracts/execution";
import type { NodeId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { workerRunLineage } from "../../../binding/continuation/workerRunLineage.ts";
import { mapDelegatedCompletionError } from "../../../kernel/commandErrors.ts";

export const localWorkerResultPending = Effect.fn("Execution.localWorkerResultPending")(function* (
  sql: SqlClient.SqlClient | undefined,
  childThreadId: ThreadId,
  taskId?: NodeId,
) {
  if (sql === undefined) return undefined;
  const [attempt] = yield* mapDelegatedCompletionError(sql<{
    taskId: NodeId | null;
    phase: string;
    snapshotId: ExecutionSnapshotId | null;
    runId: RunId | null;
  }>`
      SELECT attempt.delegated_task_id AS taskId, attempt.phase,
        attempt.execution_snapshot_id AS snapshotId, attempt.run_id AS runId
      FROM exodus_work_attempts attempt
      JOIN exodus_work_items work ON work.current_attempt_id = attempt.attempt_id
        AND work.work_item_id = attempt.work_item_id
      WHERE attempt.child_thread_id = ${childThreadId} AND attempt.target_environment_id = 'local'
    `);
  if (attempt === undefined) return undefined;
  if (attempt.phase !== "result_committed" || (taskId !== undefined && taskId !== attempt.taskId))
    return true;
  // Rejected dispatch and confirmed unstarted cancellation commit without admitting a Run.
  if (attempt.runId === null) return false;
  // A message question on an owned continuation fences an already committed result too.
  const [latest] = yield* mapDelegatedCompletionError(sql<{ status: string; pending: number }>`
      ${workerRunLineage(sql, childThreadId)}
      SELECT run.status, EXISTS (
        SELECT 1 FROM owned pending
        JOIN exodus_runtime_interactions question ON question.run_id = pending.run_id
          AND question.thread_id = ${childThreadId}
        WHERE pending.initial_id = ${attempt.snapshotId} AND question.kind = 'user_input'
          AND question.status = 'pending'
          AND json_extract(question.payload_json, '$.responseCapability.type') = 'message'
      ) AS pending
      FROM owned JOIN exodus_runs run ON run.run_id = owned.run_id AND run.thread_id = ${childThreadId}
      WHERE owned.initial_id = ${attempt.snapshotId}
      ORDER BY run.ordinal DESC LIMIT 1
    `);
  return (
    latest === undefined ||
    latest.pending !== 0 ||
    !["completed", "failed", "cancelled", "interrupted"].includes(latest.status)
  );
});

// Reservation and acknowledgement must agree on which receipt proves observation.
const observedDelivery = (sql: SqlClient.SqlClient) => sql`EXISTS (
        SELECT 1 FROM exodus_work_deliveries delivery
        WHERE delivery.attempt_id = attempt.attempt_id AND delivery.target_binding_id = origin.binding_id
          AND delivery.observed_by_run_id IS NOT NULL
          AND (delivery.kind IN ('result_published', 'cancelled_notice') OR (
            delivery.kind = 'waiting_notice' AND attempt.terminal_outcome <> 'completed'
          ))
      )`;

/** A committed Attempt proves completion; its frozen Run proves which execution ended.
 * The existing Run cohort owns reservation and the durable wake message owns consumption.
 * Neither state is reconstructed from a subagent projection.
 */
export const readWorkerCompletions = Effect.fn("Execution.readWorkerCompletions")(function* (
  sql: SqlClient.SqlClient | undefined,
  scope: { readonly childThreadId?: ThreadId; readonly parentThreadId?: ThreadId } = {},
) {
  if (sql === undefined) return [];
  const candidates = yield* mapDelegatedCompletionError(sql<{
    taskId: NodeId;
    parentRunId: RunId;
    parentThreadId: ThreadId;
    childThreadId: ThreadId;
    snapshotId: ExecutionSnapshotId;
    outcome: string;
  }>`
    SELECT attempt.delegated_task_id AS taskId, attempt.parent_run_id AS parentRunId,
      origin.thread_id AS parentThreadId, attempt.child_thread_id AS childThreadId,
      frozen.snapshot_id AS snapshotId, attempt.terminal_outcome AS outcome
    FROM exodus_work_attempts attempt
    JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
      AND work.current_attempt_id = attempt.attempt_id
    JOIN exodus_execution_bindings origin ON origin.binding_id = work.origin_binding_id
    JOIN exodus_execution_snapshots frozen ON frozen.snapshot_id = attempt.execution_snapshot_id
      AND frozen.binding_id = attempt.binding_id AND frozen.thread_id = attempt.child_thread_id
    JOIN exodus_runs initial ON initial.run_id = frozen.run_id AND initial.thread_id = frozen.thread_id
      AND initial.run_id = attempt.run_id
    JOIN exodus_runs parent ON parent.run_id = attempt.parent_run_id AND parent.thread_id = origin.thread_id
    WHERE attempt.launch_mode = 'parent_run_delegation' AND attempt.target_environment_id = 'local'
      AND attempt.completion_wake = 'origin' AND work.origin_initiator_kind = 'bot'
      AND attempt.phase = 'result_committed'
      AND (attempt.is_archived_late_result = 0 OR (
        work.status = 'cancelled' AND attempt.terminal_outcome IN ('cancelled', 'interrupted')
        AND EXISTS (
          SELECT 1 FROM exodus_work_deliveries notice WHERE notice.attempt_id = attempt.attempt_id
            AND notice.target_binding_id = origin.binding_id AND notice.kind = 'cancelled_notice'
        )
      ))
      AND attempt.terminal_outcome IN ('completed', 'failed', 'interrupted', 'cancelled')
      AND (attempt.terminal_outcome <> 'completed' OR attempt.result_source_id IS NOT NULL)
      AND attempt.delegated_task_id IS NOT NULL
      ${scope.childThreadId === undefined ? sql`` : sql`AND attempt.child_thread_id = ${scope.childThreadId}`}
      ${scope.parentThreadId === undefined ? sql`` : sql`AND origin.thread_id = ${scope.parentThreadId}`}
      AND COALESCE(json_extract(parent.payload_json, '$.delegatedCompletion.disposition'), 'open') = 'open'
      AND NOT EXISTS (
        SELECT 1 FROM json_each(parent.payload_json, '$.delegatedCompletion.dismissedTaskIds') dismissed
        WHERE dismissed.value = attempt.delegated_task_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM exodus_runs owner, json_each(owner.payload_json, '$.delegatedCompletion.delivery.taskIds') task
        WHERE owner.thread_id = origin.thread_id AND task.value = attempt.delegated_task_id
      )
      AND NOT ${observedDelivery(sql)}
    ORDER BY attempt.created_at, attempt.attempt_id
  `);
  const completions: Array<(typeof candidates)[number]> = [];
  for (const candidate of candidates) {
    const [latest] = yield* mapDelegatedCompletionError(sql<{ status: string; pending: number }>`
      ${workerRunLineage(sql, candidate.childThreadId)}
      SELECT run.status, EXISTS (
        SELECT 1 FROM owned pending
        JOIN exodus_runtime_interactions question ON question.run_id = pending.run_id
          AND question.thread_id = ${candidate.childThreadId}
        WHERE pending.initial_id = ${candidate.snapshotId} AND question.kind = 'user_input'
          AND question.status = 'pending'
          AND json_extract(question.payload_json, '$.responseCapability.type') = 'message'
      ) AS pending
      FROM owned JOIN exodus_runs run ON run.run_id = owned.run_id AND run.thread_id = ${candidate.childThreadId}
      WHERE owned.initial_id = ${candidate.snapshotId}
        AND NOT EXISTS (
          SELECT 1 FROM exodus_messages message, json_each(message.payload_json, '$.delegatedCompletion.taskIds') task
          WHERE message.thread_id = ${candidate.parentThreadId} AND task.value = ${candidate.taskId}
        )
      ORDER BY run.ordinal DESC LIMIT 1
    `);
    // A completed model turn can fail at publication, including a revoked grant.
    if (
      latest?.pending === 0 &&
      (latest.status === candidate.outcome ||
        (latest.status === "completed" && candidate.outcome === "failed"))
    )
      completions.push(candidate);
  }
  return completions;
});

export const hasWorkerCompletionOwner = Effect.fn("Execution.hasWorkerCompletionOwner")(function* (
  sql: SqlClient.SqlClient | undefined,
  parentThreadId: ThreadId,
  parentRunId: RunId,
) {
  if (sql === undefined) return false;
  const rows = yield* mapDelegatedCompletionError(sql`
    SELECT 1 FROM exodus_work_attempts attempt
    JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
    JOIN exodus_execution_bindings origin ON origin.binding_id = work.origin_binding_id
    WHERE origin.thread_id = ${parentThreadId} AND attempt.parent_run_id = ${parentRunId}
      AND attempt.launch_mode = 'parent_run_delegation' AND attempt.target_environment_id = 'local'
      AND attempt.completion_wake = 'origin' LIMIT 1
  `);
  return rows.length > 0;
});

export const workerCompletionParents = Effect.fn("Execution.workerCompletionParents")(function* (
  sql: SqlClient.SqlClient | undefined,
  threadId: ThreadId | undefined,
) {
  if (sql === undefined || threadId === undefined) return [];
  return yield* mapDelegatedCompletionError(sql<{ parentRunId: RunId }>`
    SELECT DISTINCT attempt.parent_run_id AS parentRunId FROM exodus_work_attempts attempt
    JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
    JOIN exodus_execution_bindings origin ON origin.binding_id = work.origin_binding_id
    WHERE origin.thread_id = ${threadId} AND attempt.launch_mode = 'parent_run_delegation'
      AND attempt.target_environment_id = 'local' AND attempt.completion_wake = 'origin'
  `);
});

export const readWorkerCompletionParent = Effect.fn("Execution.readWorkerCompletionParent")(
  function* (sql: SqlClient.SqlClient | undefined, threadId: ThreadId, taskId: NodeId) {
    if (sql === undefined) return undefined;
    const [row] = yield* mapDelegatedCompletionError(sql<{ parentRunId: RunId; observed: number }>`
    SELECT attempt.parent_run_id AS parentRunId, ${observedDelivery(sql)} AS observed FROM exodus_work_attempts attempt
    JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
    JOIN exodus_execution_bindings origin ON origin.binding_id = work.origin_binding_id
    WHERE origin.thread_id = ${threadId} AND attempt.delegated_task_id = ${taskId}
      AND attempt.launch_mode = 'parent_run_delegation' AND attempt.target_environment_id = 'local'
  `);
    return row;
  },
);
