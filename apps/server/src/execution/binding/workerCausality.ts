import { projectGrantExists } from "../../access/project-grants/ProjectGrants.ts";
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

type WorkerCausalRoot = { readonly rootId: string; readonly depth: number };

export const readParentWorkerCausality = Effect.fn("WorkerCausality.readParent")(function* (
  parentRunId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const frozenRoots = yield* sql<WorkerCausalRoot>`
    SELECT json_extract(root.value, '$.rootId') AS rootId,
      MAX(json_extract(root.value, '$.depth')) AS depth
    FROM exodus_execution_snapshots snapshot, json_each(COALESCE(
      json_extract(snapshot.snapshot_json, '$.workerWakeRoots'),
      json_extract(snapshot.snapshot_json, '$.workerCausality.roots')
    )) root
    WHERE snapshot.run_id = ${parentRunId}
    GROUP BY rootId ORDER BY depth DESC, rootId
  `;
  if (frozenRoots.length > 0) return frozenRoots;
  const inherited = yield* sql<WorkerCausalRoot>`
    SELECT COALESCE(json_extract(causal.value, '$.rootId'), work.causal_root_id) AS rootId,
      MAX(COALESCE(json_extract(causal.value, '$.depth'),
        json_extract(frozen.snapshot_json, '$.workerCausality.depth'), work.causal_depth)) AS depth
    FROM exodus_execution_snapshots snapshot
    JOIN exodus_runs run ON run.run_id = snapshot.run_id
    LEFT JOIN exodus_messages message
      ON message.message_id = json_extract(run.payload_json, '$.userMessageId')
      AND message.thread_id = run.thread_id
    JOIN exodus_work_attempts attempt ON attempt.binding_id = snapshot.binding_id OR EXISTS (
      SELECT 1 FROM exodus_execution_bindings origin
      JOIN exodus_work_items owner ON owner.origin_binding_id = origin.binding_id
      WHERE owner.work_item_id = attempt.work_item_id AND origin.thread_id = run.thread_id
        AND attempt.launch_mode = 'parent_run_delegation' AND attempt.target_environment_id = 'local'
        AND attempt.delegated_task_id IN (
          SELECT value FROM json_each(message.payload_json, '$.delegatedCompletion.taskIds')
          UNION ALL
          SELECT value FROM json_each(message.payload_json, '$.notification.source.taskIds')
          WHERE json_extract(message.payload_json, '$.notification.source.kind') = 'delegated_task'
        )
      )
    JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
    LEFT JOIN exodus_execution_snapshots frozen ON frozen.snapshot_id = attempt.execution_snapshot_id
    LEFT JOIN json_each(frozen.snapshot_json, '$.workerCausality.roots') causal
    WHERE snapshot.run_id = ${parentRunId} AND work.causal_root_id IS NOT NULL
    GROUP BY rootId ORDER BY depth DESC, rootId
  `;
  return inherited.length === 0 ? [{ rootId: parentRunId, depth: 0 }] : inherited;
});

export const readReservedWorkerCausality = Effect.fn("WorkerCausality.readReserved")(function* (
  workItemId: WorkItemId,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<WorkerCausalRoot>`
    SELECT COALESCE(json_extract(root.value, '$.rootId'),
      json_extract(snapshot.snapshot_json, '$.workerCausality.rootId')) AS rootId,
      MAX(COALESCE(json_extract(root.value, '$.depth'),
        json_extract(snapshot.snapshot_json, '$.workerCausality.depth'))) AS depth
    FROM exodus_work_attempts attempt
    JOIN exodus_execution_snapshots snapshot ON snapshot.snapshot_id = attempt.execution_snapshot_id
    LEFT JOIN json_each(snapshot.snapshot_json, '$.workerCausality.roots') root
    WHERE attempt.work_item_id = ${workItemId}
      AND json_extract(snapshot.snapshot_json, '$.workerCausality.rootId') IS NOT NULL
    GROUP BY rootId
  `;
});

// Same-thread workflow turns reserve a snapshot but do not create another WorkItem.
export const readContinuationFanOut = Effect.fn("WorkerCausality.readContinuationFanOut")(
  function* (rootId: string, dispatchSnapshotId?: ExecutionSnapshotId) {
    const sql = yield* SqlClient.SqlClient;
    const [count] = yield* sql<{ total: number }>`
    SELECT count(*) AS total FROM exodus_execution_snapshots s
    WHERE s.snapshot_id IS NOT ${dispatchSnapshotId ?? null}
      AND json_type(s.snapshot_json, '$.workflowContinuation') = 'object'
      AND EXISTS (
        SELECT 1 FROM json_each(s.snapshot_json, '$.workerCausality.roots') root
        WHERE json_extract(root.value, '$.rootId') = ${rootId}
      )
  `;
    return count?.total ?? 0;
  },
);

export const readWorkerFanOut = Effect.fn("WorkerCausality.readFanOut")(function* (
  rootId: string,
  excludeWorkItemId?: WorkItemId,
  dispatchSnapshotId?: ExecutionSnapshotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [count] = yield* sql<{ total: number }>`
    SELECT count(*) AS total FROM exodus_work_items work
    WHERE ${excludeWorkItemId === undefined ? sql`1 = 1` : sql`work.work_item_id <> ${excludeWorkItemId}`}
      AND (work.causal_root_id = ${rootId} OR EXISTS (
      SELECT 1 FROM exodus_work_attempts attempt
      JOIN exodus_execution_snapshots snapshot ON snapshot.snapshot_id = attempt.execution_snapshot_id
      JOIN json_each(snapshot.snapshot_json, '$.workerCausality.roots') root
      WHERE attempt.work_item_id = work.work_item_id AND json_extract(root.value, '$.rootId') = ${rootId}
    ))
  `;
  return (count?.total ?? 0) + (yield* readContinuationFanOut(rootId, dispatchSnapshotId));
});

const readWorkerWakeCount = Effect.fn("WorkerCausality.readWakeCount")(function* (
  rootId: string,
  excludingMessageId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [count] = yield* sql<{ total: number }>`
    SELECT count(DISTINCT message.message_id) AS total
    FROM exodus_work_items work
    JOIN exodus_work_attempts attempt ON attempt.work_item_id = work.work_item_id
    JOIN exodus_execution_bindings binding ON binding.binding_id = work.origin_binding_id
    JOIN exodus_messages message ON message.thread_id = binding.thread_id
    LEFT JOIN exodus_execution_snapshots frozen ON frozen.snapshot_id = attempt.execution_snapshot_id
    WHERE message.message_id <> ${excludingMessageId}
      AND (work.causal_root_id = ${rootId} OR EXISTS (
        SELECT 1 FROM json_each(frozen.snapshot_json, '$.workerCausality.roots') root
        WHERE json_extract(root.value, '$.rootId') = ${rootId}
      ))
      AND attempt.delegated_task_id IN (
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
  wakeKind: "completion" | "question",
) {
  const sql = yield* SqlClient.SqlClient;
  // A cancellation notice alone cannot prove that the child has stopped.
  const workers = yield* sql<{
    taskId: string;
    rootId: string | null;
    depth: number;
    hasTargetAccess: 0 | 1;
  }>`
    SELECT attempt.delegated_task_id AS taskId,
      CASE WHEN work.causal_root_id IS NOT NULL
        THEN COALESCE(json_extract(root.value, '$.rootId'), work.causal_root_id) END AS rootId,
      COALESCE(json_extract(root.value, '$.depth'),
        json_extract(frozen.snapshot_json, '$.workerCausality.depth'), work.causal_depth) AS depth,
      ((worker.status = 'valid' OR (
        ${wakeKind} = 'completion'
        AND worker.status = 'invalidated' AND worker.invalidation_reason = 'cancelled'
        AND work.status = 'cancelled'
        AND attempt.run_id = frozen.run_id AND attempt.phase = 'result_committed'
        AND attempt.terminal_outcome IN ('cancelled', 'interrupted')
        AND EXISTS (
          SELECT 1 FROM exodus_work_deliveries notice
          WHERE notice.work_item_id = work.work_item_id AND notice.attempt_id = attempt.attempt_id
            AND notice.target_binding_id = origin.binding_id
            AND notice.target_conversation_id = origin.conversation_id
            AND notice.kind = 'cancelled_notice' AND notice.result_source_id IS NULL
            AND notice.observed_by_run_id IS NULL
        )
      )) AND (work.project_id IS NULL OR ${projectGrantExists(sql, sql`work.responsible_bot_id`, sql`work.project_id`, "active")})) AS hasTargetAccess
    FROM exodus_work_attempts attempt
    JOIN exodus_work_items work ON work.current_attempt_id = attempt.attempt_id AND work.work_item_id = attempt.work_item_id
    JOIN exodus_execution_bindings worker ON worker.binding_id = attempt.binding_id
    JOIN exodus_execution_snapshots frozen ON frozen.snapshot_id = attempt.execution_snapshot_id
    JOIN exodus_runs child ON child.run_id = frozen.run_id AND child.thread_id = attempt.child_thread_id
      AND (attempt.run_id IS NULL OR child.run_id = attempt.run_id)
    LEFT JOIN json_each(frozen.snapshot_json, '$.workerCausality.roots') root
    JOIN exodus_execution_bindings origin ON origin.binding_id = work.origin_binding_id
    WHERE origin.thread_id = ${threadId} AND work.origin_initiator_kind = 'bot'
      AND origin.status = 'valid' AND origin.bot_id = work.origin_initiator_bot_id
      AND origin.conversation_id = work.origin_conversation_id
      AND worker.kind = 'ephemeral_worker' AND worker.thread_id = attempt.child_thread_id
      AND worker.bot_id = work.responsible_bot_id AND worker.project_id IS work.project_id
      AND frozen.binding_id = worker.binding_id AND frozen.thread_id = attempt.child_thread_id
      AND frozen.binding_generation = worker.generation
      AND attempt.launch_mode = 'parent_run_delegation' AND attempt.target_environment_id = 'local'
      AND attempt.completion_wake = 'origin' AND attempt.delegated_task_id IN ${sql.in(taskIds)}
  `;
  if (new Set(workers.map((worker) => worker.taskId)).size !== taskIds.length) {
    return { allowed: false, reason: "Worker wake no longer has an admitted attempt." } as const;
  }
  const roots = new Map<string, number>();
  for (const worker of workers) {
    if (worker.hasTargetAccess !== 1)
      return { allowed: false, reason: "Worker target project access was revoked." } as const;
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
  return {
    allowed: true,
    roots: [...roots].map(([rootId, depth]) => ({ rootId, depth })),
  } as const;
});
