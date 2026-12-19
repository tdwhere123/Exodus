import type { OrchestrationV2Run } from "@exodus/contracts/execution";
import type { RunId } from "@exodus/contracts/protocol/identity";
import type { WorkAttempt } from "@exodus/contracts/work";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { workerDelegationCommandId } from "../../protocol/command/DispatchEffect.ts";
import { readAttemptDispatchInTx } from "../item/attemptDispatch.ts";
import { workerRunLineage } from "../../execution/binding/continuation/workerRunLineage.ts";
import { workerPromptMessageId } from "../result/workCompletion.ts";
import { settleWorkerResultInTx } from "../result/workResultPublication.ts";
import {
  attachAttemptRunIdInTx,
  markWorkItemWaitingUserDecisionInTx,
  recordAttemptTerminalInTx,
} from "../item/workStore.ts";

/** Receipt acceptance stops replay even before its Run is visible. A frozen Run must
 * also name the original prompt; an arbitrary Run on the child thread proves nothing. */
export const readAttemptAdmissionInTx = Effect.fn("WorkAttempt.readAdmission")(function* (
  attempt: WorkAttempt,
) {
  const sql = yield* SqlClient.SqlClient;
  if (attempt.executionSnapshotId === null) return { confirmed: false, runId: null };
  const dispatch = yield* readAttemptDispatchInTx(attempt);
  if (dispatch?.receipt === "rejected") return { confirmed: false, runId: null };
  const promptId = workerPromptMessageId(
    attempt.attemptId,
    attempt.launchMode,
    attempt.executionSnapshotId,
  );
  const [admission] = yield* sql<{ runId: RunId }>`
    SELECT run.run_id AS runId
    FROM exodus_execution_snapshots frozen
    JOIN exodus_runs run ON run.thread_id = frozen.thread_id
      AND (run.run_id = frozen.run_id OR (frozen.run_id IS NULL AND ${dispatch?.receipt === "accepted" ? 1 : 0} = 1))
    WHERE frozen.snapshot_id = ${attempt.executionSnapshotId}
      AND frozen.binding_id = ${attempt.bindingId} AND frozen.thread_id = ${attempt.childThreadId}
      AND json_extract(run.payload_json, '$.userMessageId') = ${promptId}
      AND (${attempt.runId} IS NULL OR run.run_id = ${attempt.runId})
    ORDER BY run.ordinal LIMIT 1
  `;
  return {
    confirmed: dispatch?.receipt === "accepted" || admission !== undefined,
    runId: admission?.runId ?? null,
  };
});

/** Online events and process-loss recovery use this same transaction-owned transition. */
export const settleAttemptInTx = Effect.fn("WorkAttempt.settle")(function* (
  attempt: WorkAttempt,
  now: string,
) {
  const admission = yield* readAttemptAdmissionInTx(attempt);
  if (
    attempt.phase === "result_committed" ||
    attempt.executionSnapshotId === null ||
    admission.runId === null
  ) {
    return { confirmed: admission.confirmed, stop: undefined, changes: [] };
  }
  const sql = yield* SqlClient.SqlClient;
  const delegatedTaskId =
    attempt.parentRunId === null
      ? undefined
      : derive.delegatedTaskNode({
          commandId: workerDelegationCommandId(attempt.executionSnapshotId),
        });
  const attached = yield* attachAttemptRunIdInTx({
    attemptId: attempt.attemptId,
    runId: admission.runId,
    now,
    ...(delegatedTaskId === undefined ? {} : { delegatedTaskId }),
  });
  const [run] = yield* sql<{
    id: RunId;
    status: OrchestrationV2Run["status"];
    pendingQuestion: 0 | 1;
  }>`
    ${workerRunLineage(sql, attempt.childThreadId, { snapshotId: attempt.executionSnapshotId, runId: admission.runId })}
    SELECT run.run_id AS id, run.status, EXISTS (
      SELECT 1 FROM owned pending
      JOIN exodus_runtime_interactions question ON question.run_id = pending.run_id AND question.thread_id = ${attempt.childThreadId}
      WHERE pending.initial_id = owned.initial_id AND question.kind = 'user_input' AND question.status = 'pending'
        AND json_extract(question.payload_json, '$.responseCapability.type') = 'message'
    ) AS pendingQuestion FROM owned
    JOIN exodus_runs run ON run.run_id = owned.run_id AND run.thread_id = ${attempt.childThreadId}
    WHERE owned.initial_id = ${attempt.executionSnapshotId}
    ORDER BY run.ordinal DESC LIMIT 1
  `;
  if (run === undefined) return { confirmed: true, stop: undefined, changes: attached.changes };
  const { status } = run;
  const terminal =
    status === "completed" ||
    status === "failed" ||
    status === "interrupted" ||
    status === "cancelled";
  const active =
    attached.workItem.currentAttemptId === attempt.attemptId &&
    (attached.workItem.status === "running" || attached.workItem.status === "waiting");
  const [pending] = yield* sql<{ hasAnyPendingRequest: number; needsHumanDecision: 0 | 1 }>`
    SELECT count(*) AS hasAnyPendingRequest, COALESCE(MAX(
      request.kind <> 'user_input' OR ${attached.workItem.origin.initiator.kind} <> 'bot'
      OR json_extract(request.payload_json, '$.escalatedToUserAt') IS NOT NULL
    ), 0) AS needsHumanDecision
    FROM exodus_runtime_interactions request
    WHERE request.thread_id = ${attempt.childThreadId} AND request.run_id = ${run.id} AND request.status = 'pending'
      AND request.kind NOT IN ('dynamic_tool_call', 'auth_refresh')
      AND (${terminal ? 1 : 0} = 0 OR (request.kind = 'user_input'
        AND json_extract(request.payload_json, '$.responseCapability.type') = 'message'))
  `;
  if (!terminal || run.pendingQuestion === 1 || (pending?.hasAnyPendingRequest ?? 0) > 0) {
    const waiting = active
      ? (yield* markWorkItemWaitingUserDecisionInTx({
          workItemId: attempt.workItemId,
          pending: pending?.needsHumanDecision === 1,
        })).changes
      : [];
    return {
      confirmed: true,
      stop: attached.workItem.status === "cancelled" ? attached.attempt : undefined,
      changes: [...attached.changes, ...waiting],
    };
  }
  const result =
    status === "completed"
      ? yield* settleWorkerResultInTx(attempt.childThreadId, attached.workItem, run.id, now)
      : { outcome: status, result: null };
  const settled = yield* recordAttemptTerminalInTx({
    attemptId: attempt.attemptId,
    ...result,
    now,
  });
  return { confirmed: true, stop: undefined, changes: [...attached.changes, ...settled.changes] };
});
