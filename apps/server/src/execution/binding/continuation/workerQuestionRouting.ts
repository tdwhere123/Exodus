import {
  OrchestrationV2RuntimeRequestJson,
  type ExecutionSnapshotId,
} from "@exodus/contracts/execution";
import type { NodeId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { workerRunLineage } from "./workerRunLineage.ts";

const decodeQuestion = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2RuntimeRequestJson),
);

export interface WorkerQuestionTarget {
  readonly id: NodeId;
  readonly threadId: ThreadId;
  readonly childThreadId: ThreadId;
  readonly runId: RunId;
  readonly snapshotId: ExecutionSnapshotId;
  readonly title: string | null;
  readonly prompt: string;
  readonly active: number;
  readonly parentStatus: string;
}

// Attempt and frozen Run identities remain available after the legacy task projection is gone.
export const readWorkerQuestionTargets = Effect.fn("WorkerQuestions.readTargets")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  parentRunId?: RunId,
) {
  return yield* sql<WorkerQuestionTarget>`
    SELECT attempt.delegated_task_id AS id, origin.thread_id AS threadId,
      attempt.child_thread_id AS childThreadId, attempt.parent_run_id AS runId,
      attempt.execution_snapshot_id AS snapshotId, work.title, work.goal AS prompt,
      parent.status AS parentStatus,
      (work.current_attempt_id = attempt.attempt_id AND work.status IN ('open','running','waiting')
        AND attempt.phase <> 'result_committed' AND worker.status = 'valid'
        AND origin.status = 'valid' AND attempt.completion_wake = 'origin') AS active
    FROM exodus_work_attempts attempt
    JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
    JOIN exodus_execution_bindings origin ON origin.binding_id = work.origin_binding_id
      AND origin.conversation_id = work.origin_conversation_id
      AND origin.bot_id = work.origin_initiator_bot_id
    JOIN exodus_execution_bindings worker ON worker.binding_id = attempt.binding_id
      AND worker.kind = 'ephemeral_worker' AND worker.thread_id = attempt.child_thread_id
      AND worker.bot_id = work.responsible_bot_id AND worker.project_id IS work.project_id
    JOIN exodus_execution_snapshots frozen ON frozen.snapshot_id = attempt.execution_snapshot_id
      AND frozen.binding_id = worker.binding_id AND frozen.thread_id = worker.thread_id
      AND frozen.binding_generation = worker.generation
    JOIN exodus_runs initial ON initial.run_id = frozen.run_id AND initial.thread_id = worker.thread_id
      AND (attempt.run_id IS NULL OR attempt.run_id = initial.run_id)
    JOIN exodus_runs parent ON parent.run_id = attempt.parent_run_id AND parent.thread_id = origin.thread_id
    WHERE work.origin_initiator_kind = 'bot' AND attempt.launch_mode = 'parent_run_delegation'
      AND attempt.target_environment_id = 'local' AND attempt.delegated_task_id IS NOT NULL
      AND (attempt.child_thread_id = ${threadId}
        OR (origin.thread_id = ${threadId} AND parent.run_id = ${parentRunId ?? null}))
  `;
});

export const isProductWorkerThread = Effect.fn("WorkerQuestions.isProductThread")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const [attempt] = yield* sql`
    SELECT 1 FROM exodus_work_attempts WHERE child_thread_id = ${threadId} LIMIT 1
  `;
  return attempt !== undefined;
});

export const readWorkerQuestions = Effect.fn("WorkerQuestions.readQuestions")(function* (
  sql: SqlClient.SqlClient,
  target: WorkerQuestionTarget,
) {
  const rows = yield* sql<{ payload: string; runId: RunId; runStatus: string }>`
    ${workerRunLineage(sql, target.childThreadId)}
    SELECT request.payload_json AS payload, request.run_id AS runId, run.status AS runStatus
    FROM exodus_runtime_interactions request
    JOIN owned ON owned.run_id = request.run_id AND owned.initial_id = ${target.snapshotId}
    JOIN exodus_runs run ON run.run_id = request.run_id AND run.thread_id = request.thread_id
    WHERE request.thread_id = ${target.childThreadId} AND request.kind = 'user_input'
  `;
  return yield* Effect.forEach(rows, (row) =>
    decodeQuestion(row.payload).pipe(
      Effect.map((request) => ({ request, runId: row.runId, runStatus: row.runStatus })),
    ),
  );
});
