import type { RunId, ThreadId, WorkItemId } from "@exodus/contracts/protocol/identity";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { workerDelegationCommandId } from "../../protocol/command/DispatchEffect.ts";

export const MAX_WORKER_CAUSAL_DEPTH = 4;
export const MAX_WORKER_CAUSAL_FAN_OUT = 16;
export const MAX_COMPLETION_WAKES_PER_CAUSAL_ROOT = 12;

const workerDelegationPrefix = derive.delegatedTaskNode({
  commandId: workerDelegationCommandId(ExecutionSnapshotId.make("worker:")),
});
export const isWorkerDelegationId = (taskId: string): boolean =>
  taskId.startsWith(workerDelegationPrefix);

export const readParentWorkerCausality = Effect.fn("WorkerCausality.readParent")(function* (
  parentRunId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [parent] = yield* sql<{ rootId: string; depth: number }>`
    SELECT work.causal_root_id AS rootId,
      COALESCE(json_extract(frozen.snapshot_json, '$.workerCausality.depth'), work.causal_depth) AS depth
    FROM exodus_execution_snapshots snapshot
    JOIN orchestration_v2_projection_runs run ON run.run_id = snapshot.run_id
    LEFT JOIN orchestration_v2_projection_messages message
      ON message.message_id = json_extract(run.payload_json, '$.userMessageId')
      AND message.thread_id = run.thread_id
    JOIN exodus_work_attempts attempt ON attempt.binding_id = snapshot.binding_id OR EXISTS (
      SELECT 1 FROM orchestration_v2_projection_subagents task
      WHERE task.child_thread_id = attempt.child_thread_id AND task.run_id = attempt.parent_run_id
        AND task.thread_id = run.thread_id AND task.origin = 'app_owned'
        AND task.subagent_id IN (
          SELECT value FROM json_each(message.payload_json, '$.delegatedCompletion.taskIds')
          UNION ALL
          SELECT value FROM json_each(message.payload_json, '$.notification.source.taskIds')
          WHERE json_extract(message.payload_json, '$.notification.source.kind') = 'delegated_task'
        )
      )
    JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
    LEFT JOIN exodus_execution_snapshots frozen ON frozen.snapshot_id = attempt.execution_snapshot_id
    WHERE snapshot.run_id = ${parentRunId} AND work.causal_root_id IS NOT NULL
    ORDER BY depth DESC, work.causal_root_id
    LIMIT 1
  `;
  return parent ?? { rootId: parentRunId, depth: 0 };
});

export const readWorkerFanOut = Effect.fn("WorkerCausality.readFanOut")(function* (rootId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [count] = yield* sql<{ total: number }>`
    SELECT count(*) AS total FROM exodus_work_items WHERE causal_root_id = ${rootId}
  `;
  return count?.total ?? 0;
});

export const readWorkerWakeCount = Effect.fn("WorkerCausality.readWakeCount")(function* (
  rootId: string,
  excludingMessageId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [count] = yield* sql<{ total: number }>`
    SELECT count(DISTINCT message.message_id) AS total
    FROM exodus_work_items work
    JOIN exodus_work_attempts attempt ON attempt.work_item_id = work.work_item_id
    JOIN orchestration_v2_projection_subagents task ON task.child_thread_id = attempt.child_thread_id
      AND task.run_id = attempt.parent_run_id AND task.origin = 'app_owned'
    JOIN exodus_execution_bindings binding ON binding.binding_id = work.origin_binding_id
    JOIN orchestration_v2_projection_messages message ON message.thread_id = binding.thread_id
    WHERE work.causal_root_id = ${rootId} AND message.message_id <> ${excludingMessageId}
      AND task.subagent_id IN (
        SELECT value FROM json_each(message.payload_json, '$.delegatedCompletion.taskIds')
        UNION ALL
        SELECT value FROM json_each(message.payload_json, '$.notification.source.taskIds')
        WHERE json_extract(message.payload_json, '$.notification.source.kind') = 'delegated_task'
      )
  `;
  return count?.total ?? 0;
});

export const checkWorkerWakeBudget = Effect.fn("WorkerCausality.checkWakeBudget")(function* (
  threadId: ThreadId,
  messageId: string,
  taskIds: ReadonlyArray<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  const workers = yield* sql<{ taskId: string; rootId: string | null; depth: number }>`
    SELECT task.subagent_id AS taskId, work.causal_root_id AS rootId,
      COALESCE(json_extract(frozen.snapshot_json, '$.workerCausality.depth'), work.causal_depth) AS depth
    FROM orchestration_v2_projection_subagents task
    JOIN exodus_work_attempts attempt ON attempt.child_thread_id = task.child_thread_id
      AND attempt.parent_run_id = task.run_id
    JOIN exodus_work_items work ON work.current_attempt_id = attempt.attempt_id
    JOIN exodus_execution_snapshots frozen ON frozen.snapshot_id = attempt.execution_snapshot_id
    JOIN exodus_execution_bindings origin ON origin.binding_id = work.origin_binding_id
    WHERE origin.thread_id = ${threadId} AND work.origin_initiator_kind = 'bot'
      AND task.origin = 'app_owned'
      AND json_extract(task.payload_json, '$.completionWake') = 'always'
      AND task.subagent_id IN ${sql.in(taskIds)}
  `;
  if (workers.length !== taskIds.length) {
    return { allowed: false, reason: "Worker wake no longer has an admitted attempt." } as const;
  }
  const roots = new Map<string, number>();
  for (const worker of workers) {
    if (worker.rootId === null || worker.depth > MAX_WORKER_CAUSAL_DEPTH)
      return { allowed: false, reason: "Worker wake exceeded its causal depth." } as const;
    roots.set(worker.rootId, Math.max(worker.depth, roots.get(worker.rootId) ?? 0));
  }
  for (const rootId of roots.keys()) {
    if ((yield* readWorkerFanOut(rootId)) > MAX_WORKER_CAUSAL_FAN_OUT)
      return { allowed: false, reason: "Worker wake exceeded its causal fan-out." } as const;
    if ((yield* readWorkerWakeCount(rootId, messageId)) >= MAX_COMPLETION_WAKES_PER_CAUSAL_ROOT)
      return { allowed: false, reason: "Worker wake exceeded its causal budget." } as const;
  }
  return { allowed: true, roots: [...roots].map(([rootId, depth]) => ({ rootId, depth })) } as const;
});
