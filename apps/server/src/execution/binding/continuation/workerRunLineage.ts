import type { ExecutionSnapshotId } from "@exodus/contracts/execution";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type * as SqlClient from "effect/sql/SqlClient";

const continuationPrefix = "worker-response:";
export const workerContinuationSnapshotPrefix = (snapshotId: ExecutionSnapshotId) =>
  `${continuationPrefix}${snapshotId}:`;

// The admission Run stays immutable across answers. A response snapshot alone does
// not prove the origin of a question or that the response was accepted.
export function workerRunLineage(
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  admitted?: { snapshotId: ExecutionSnapshotId; runId: RunId },
) {
  return sql`WITH RECURSIVE owned(initial_id,run_id) AS (
    SELECT frozen.snapshot_id, initial.run_id
    FROM exodus_work_attempts attempt
    JOIN exodus_execution_snapshots frozen ON frozen.snapshot_id = attempt.execution_snapshot_id
      AND frozen.binding_id = attempt.binding_id AND frozen.thread_id = attempt.child_thread_id
    JOIN exodus_runs initial ON initial.thread_id = frozen.thread_id
      AND initial.run_id = COALESCE(frozen.run_id, CASE WHEN frozen.snapshot_id = ${admitted?.snapshotId ?? null}
        THEN ${admitted?.runId ?? null} END)
    WHERE attempt.child_thread_id = ${threadId} AND (attempt.run_id IS NULL OR attempt.run_id = initial.run_id)
    UNION
    SELECT owned.initial_id, next.run_id FROM owned
    JOIN exodus_runtime_interactions question ON question.run_id = owned.run_id
      AND question.thread_id = ${threadId} AND question.kind = 'user_input' AND question.status = 'resolved'
    JOIN exodus_execution_snapshots frozen ON frozen.snapshot_id = owned.initial_id
    JOIN exodus_command_receipts receipt ON receipt.aggregate_kind = 'thread' AND receipt.aggregate_id = ${threadId}
      AND receipt.command_type = 'runtime-request.respond' AND receipt.status = 'accepted'
    JOIN exodus_execution_snapshots snapshot ON snapshot.snapshot_id = ${continuationPrefix} || frozen.snapshot_id || ':' || receipt.command_id
      AND snapshot.binding_id = frozen.binding_id AND snapshot.thread_id = frozen.thread_id
      AND snapshot.binding_generation = frozen.binding_generation
    JOIN exodus_runs next ON next.run_id = snapshot.run_id AND next.thread_id = ${threadId}
      AND json_extract(next.payload_json, '$.userMessageId') IN (
        'async-answer:' || question.runtime_request_id, 'human-override:' || receipt.command_id
      )
  )`;
}
