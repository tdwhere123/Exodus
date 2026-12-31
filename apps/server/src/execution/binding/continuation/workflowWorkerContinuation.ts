import type { ExecutionSnapshotId } from "@exodus/contracts/execution";
import type { BindingId, BotId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { hasActiveProjectGrantInTx } from "../../../access/project-grants/ProjectGrants.ts";
import { requireActiveBot } from "../../../protocol/command/CommandPreconditions.ts";
import { readExecutionSnapshot, type WorkerCausality } from "../executionSnapshots.ts";
import { authorizeWorkflowStepWorkerInTx } from "./workflowStepCausality.ts";

export const authorizeWorkflowWorkerContinuationInTx = Effect.fn(
  "WorkflowWorkerContinuation.authorize",
)(function* (input: {
  readonly runId: string;
  readonly stepName: string;
  readonly threadId: ThreadId;
  readonly botId: BotId;
  readonly ancestorBotIds: ReadonlyArray<BotId>;
  readonly dispatchSnapshotId?: ExecutionSnapshotId;
  readonly frozenRoots?: (typeof WorkerCausality.Type)["roots"];
}) {
  const sql = yield* SqlClient.SqlClient;
  const [target] = yield* sql<{
    readonly originalSnapshotId: ExecutionSnapshotId;
    readonly bindingId: BindingId;
    readonly projectId: ProjectId | null;
  }>`
    SELECT attempt.execution_snapshot_id AS originalSnapshotId,
           binding.binding_id AS bindingId, binding.project_id AS projectId
    FROM exodus_execution_bindings AS binding
    JOIN exodus_work_attempts AS attempt ON attempt.binding_id = binding.binding_id
      AND attempt.child_thread_id = binding.thread_id
    JOIN exodus_work_items AS work ON work.current_attempt_id = attempt.attempt_id
      AND work.responsible_bot_id = binding.bot_id AND work.project_id IS binding.project_id
    JOIN exodus_execution_snapshots AS original ON original.snapshot_id = attempt.execution_snapshot_id
      AND original.binding_id = binding.binding_id AND original.run_id IS NOT NULL
    JOIN workflow_runs AS run ON run.run_id = work.workflow_run_id
    JOIN workflow_steps AS step ON step.run_id = run.run_id
    JOIN exodus_threads AS thread ON thread.thread_id = binding.thread_id
    WHERE binding.thread_id = ${input.threadId} AND binding.bot_id = ${input.botId}
      AND binding.kind = 'ephemeral_worker' AND binding.status = 'valid'
      AND work.origin_initiator_kind = 'workflow_step'
      AND work.status = 'completed' AND attempt.phase = 'result_committed'
      AND attempt.terminal_outcome = 'completed' AND attempt.is_archived_late_result = 0
      AND run.run_id = ${input.runId} AND run.ended_at IS NULL
      AND step.name = ${input.stepName} AND step.kind = 'agent' AND step.status = 'running'
      AND thread.deleted_at IS NULL AND thread.archived_at IS NULL
      AND (
        binding.project_id IS NULL OR (
          thread.project_id = binding.project_id AND EXISTS (
            SELECT 1 FROM exodus_projects AS project
            WHERE project.project_id = binding.project_id
              AND project.deleted_at IS NULL AND project.archived_at IS NULL
          )
        )
      )
  `;
  if (target === undefined) return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  for (const botId of [input.botId, ...input.ancestorBotIds]) {
    yield* requireActiveBot(botId, null);
    if (target.projectId !== null && !(yield* hasActiveProjectGrantInTx(botId, target.projectId))) {
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    }
  }
  const frozen = yield* readExecutionSnapshot({ snapshotId: target.originalSnapshotId }).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail({ _tag: "internal_fault" } as const) }),
  );
  if (
    frozen === undefined ||
    frozen.bindingId !== target.bindingId ||
    frozen.t3ThreadId !== input.threadId ||
    frozen.projectId !== target.projectId
  ) {
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  }
  const authorized = yield* authorizeWorkflowStepWorkerInTx({
    runId: input.runId,
    stepName: input.stepName,
    responsibleBotId: input.botId,
    projectId: target.projectId,
    audience: { kind: "bot_private", botId: input.botId },
    explicitSources: frozen.explicitSources,
    dispatchSnapshotId: input.dispatchSnapshotId,
    frozenRoots: input.frozenRoots,
  });
  const grant = authorized.automation?.automationGrant;
  if (
    frozen.automationGrant?.grantId !== grant?.grantId ||
    frozen.automationGrant?.grantRevision !== grant?.grantRevision
  ) {
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  }
  return {
    ...target,
    snapshot: {
      ...frozen,
      ...(grant && { automationGrant: grant }),
      ...(authorized.automationToolIds === undefined
        ? {}
        : {
            allowedToolIds: frozen.allowedToolIds.filter((id) =>
              authorized.automationToolIds!.includes(id),
            ),
            allowedSkillIds: [],
          }),
      workerCausality: { ...authorized.primary, roots: authorized.roots },
    },
  };
});
