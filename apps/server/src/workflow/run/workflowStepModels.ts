// Historical model attribution comes from the step's recorded Run, not its
// thread's current selection or the responsible Bot's mutable preferences.
import type { WorkflowStep } from "@exodus/contracts/workflow";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { StepRow } from "./workflowStoreQueries.ts";

function nonBlank(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

/** One statement keeps step receipts and their model evidence on the same read snapshot. */
export const readWorkflowStepsWithModels = Effect.fn("WorkflowStore.stepsWithModels")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
) {
  const rows = yield* sql<
    StepRow & {
      readonly matched_run_id: unknown;
      readonly instance: unknown;
      readonly selected: unknown;
      readonly executed: unknown;
    }
  >`
      SELECT step.name, step.kind, step.status, step.attempts, step.detail,
             step.thread_id, step.environment_id, step.formal_remote_attempt_id, step.result_json, step.said,
             step.started_at, step.ended_at,
             run.run_id AS matched_run_id,
             COALESCE(json_extract(run.payload_json, '$.modelSelection.instanceId'),
                      json_extract(run.payload_json, '$.modelSelection.provider')) AS instance,
             json_extract(run.payload_json, '$.modelSelection.model') AS selected,
             (
               SELECT json_extract(turn.payload_json, '$.model')
               FROM exodus_run_attempts attempt
               JOIN exodus_runtime_turns turn ON turn.run_attempt_id = attempt.attempt_id
                 AND turn.thread_id = run.thread_id
                 AND turn.provider_thread_id = attempt.provider_thread_id
               WHERE attempt.attempt_id = json_extract(run.payload_json, '$.activeAttemptId')
                 AND attempt.run_id = run.run_id AND attempt.thread_id = run.thread_id
               ORDER BY turn.ordinal DESC, turn.rowid DESC LIMIT 1
             ) AS executed
      FROM workflow_steps step
      -- A formal Worker's receipt may arrive before its Run is attached. Its
      -- unique child thread, original work item and frozen admission identify it
      -- without following the item's current (potentially retried) attempt.
      LEFT JOIN exodus_work_attempts worker ON step.kind = 'agent'
        AND step.environment_id IS NULL AND step.turn_id = ''
        AND worker.child_thread_id = step.thread_id
        AND (worker.target_environment_id IS NULL OR worker.target_environment_id = 'local')
      LEFT JOIN exodus_work_items item ON item.work_item_id = worker.work_item_id
        AND item.origin_initiator_kind = 'workflow_step'
        AND item.workflow_run_id = step.run_id AND item.workflow_step_name = step.name
      LEFT JOIN exodus_execution_snapshots snapshot ON item.work_item_id IS NOT NULL
        AND snapshot.snapshot_id = worker.execution_snapshot_id
        AND snapshot.thread_id = worker.child_thread_id
        AND snapshot.binding_id = worker.binding_id
        AND (worker.run_id IS NULL OR worker.run_id = snapshot.run_id)
      LEFT JOIN exodus_runs run ON step.kind = 'agent' AND step.environment_id IS NULL
        AND run.thread_id = step.thread_id
        AND run.run_id = CASE WHEN step.turn_id = '' THEN snapshot.run_id ELSE step.turn_id END
        AND json_extract(run.payload_json, '$.startedAt') IS NOT NULL
        -- stepStarted leaves the preceding receipt in place until new admission.
        -- A retry with ambiguous/equal timestamps cannot establish a fresh receipt.
        AND (run.requested_at > step.started_at OR
          (step.attempts = 1 AND run.requested_at = step.started_at))
      WHERE step.run_id = ${runId}
      ORDER BY step.started_at, step.rowid
    `;
  return rows.map(({ matched_run_id, instance, selected, executed, ...step }): StepRow => {
    if (!nonBlank(matched_run_id) || !nonBlank(instance) || !nonBlank(selected)) return step;
    const modelEvidence: NonNullable<WorkflowStep["modelEvidence"]> = {
      providerInstanceId: instance,
      model: selected,
      runId: matched_run_id,
      ...(nonBlank(executed) ? { executedModel: executed } : {}),
    };
    return { ...step, modelEvidence };
  });
}, Effect.orDie);
