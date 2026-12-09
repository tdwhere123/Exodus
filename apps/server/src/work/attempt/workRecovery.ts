import { EventId, type RunId, type WorkAttemptId } from "@exodus/contracts/protocol/identity";
import type { EffectOutboxOutcomeCode } from "@exodus/contracts/execution";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { workerDelegationCommandId } from "../../execution/binding/DispatchEffect.ts";
import { workerContinuationSnapshotPrefix } from "../../execution/binding/executionDispatch.ts";
import { settleWorkerResultInTx } from "../result/workResultPublication.ts";
import {
  attachAttemptRunIdInTx,
  markAttemptDispatchUnknownInTx,
  readWorkAttemptInTx,
  recordAttemptTerminalInTx,
  settleUnstartedCancellationInTx,
  workAttemptChange,
} from "../item/workStore.ts";
import { recordTerminalOriginObligationsInTx } from "../item/workTerminalOriginObligation.ts";
import { blockedEffectReason } from "../../execution/recovery/startupBarriers.ts";
import {
  recordConfirmedOriginObligationInTx,
  recordUnconfirmedOriginObligationInTx,
} from "./originConfirmation.ts";

const reconcileAttempt = Effect.fn("WorkStartupRecovery.reconcileAttempt")(function* (
  attemptId: WorkAttemptId,
  now: string,
  workCancelled: boolean,
  effectStatus: string | null,
  effectOutcomeCode: EffectOutboxOutcomeCode | null,
  effectError: string | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const attempt = yield* readWorkAttemptInTx(attemptId);
  if (attempt === undefined || attempt.phase === "result_committed") return [];
  const definitivelyFailed =
    (effectStatus === "failed" &&
      (effectOutcomeCode === "failed" ||
        effectOutcomeCode === "denied" ||
        effectOutcomeCode === "unreadable")) ||
    (effectStatus === "cancelled" &&
      (effectOutcomeCode === "cancelled" || effectOutcomeCode === "denied"));
  const dispatchUnknown =
    effectStatus === "running" ||
    (effectStatus === "cancelled" && effectOutcomeCode === "unknown_native_effect");
  if (
    workCancelled &&
    !dispatchUnknown &&
    effectStatus !== "succeeded" &&
    (attempt.phase !== "dispatch_unknown" || definitivelyFailed)
  ) {
    const cancelled = yield* settleUnstartedCancellationInTx(attemptId, now);
    if (cancelled !== null) return [workAttemptChange(cancelled)];
  }

  const snapshotId = attempt.executionSnapshotId;
  if (snapshotId === null) return [];
  const [admission] = yield* sql<{ runId: RunId | null }>`
    SELECT run_id AS runId FROM exodus_execution_snapshots
    WHERE snapshot_id = ${snapshotId} AND binding_id = ${attempt.bindingId}
      AND thread_id = ${attempt.childThreadId}
  `;
  if (admission?.runId == null) {
    if (definitivelyFailed) {
      if (attempt.phase === "dispatch_unknown") {
        yield* recordConfirmedOriginObligationInTx(attemptId);
      }
      return (yield* recordAttemptTerminalInTx({
        attemptId,
        outcome: "failed",
        result: null,
        now,
        failureReason: effectError ?? blockedEffectReason,
      })).changes;
    }
    if (dispatchUnknown && attempt.phase !== "result_pending") {
      const marked = yield* markAttemptDispatchUnknownInTx({ attemptId, now, wait: true });
      yield* recordUnconfirmedOriginObligationInTx(attemptId);
      return marked.changes;
    }
    return [];
  }

  const delegatedTaskId =
    attempt.parentRunId === null
      ? undefined
      : derive.delegatedTaskNode({ commandId: workerDelegationCommandId(snapshotId) });
  if (delegatedTaskId !== undefined) {
    const [task] = yield* sql`
      SELECT 1 FROM orchestration_v2_projection_subagents
      WHERE subagent_id = ${delegatedTaskId} AND run_id = ${attempt.parentRunId}
        AND child_thread_id = ${attempt.childThreadId} AND origin = 'app_owned'
        AND json_extract(payload_json, '$.completionWake') IN ('always', 'never')
    `;
    if (task === undefined) return [];
  }
  const attached = yield* attachAttemptRunIdInTx({
    attemptId,
    runId: admission.runId,
    now,
    ...(delegatedTaskId === undefined ? {} : { delegatedTaskId }),
  });
  const [run] = yield* sql<{ id: RunId; status: string; pendingQuestion: 0 | 1 }>`
    SELECT run.run_id AS id, run.status, EXISTS (
      SELECT 1 FROM orchestration_v2_projection_runtime_requests request
      JOIN orchestration_v2_projection_nodes node ON node.node_id = request.node_id
      WHERE request.thread_id = run.thread_id AND node.run_id = run.run_id
        AND request.status = 'pending' AND request.kind = 'user_input'
        AND json_extract(request.payload_json, '$.responseCapability.type') = 'message'
    ) AS pendingQuestion
    FROM orchestration_v2_projection_runs run
    JOIN exodus_execution_snapshots snapshot ON snapshot.run_id = run.run_id
    WHERE run.thread_id = ${attempt.childThreadId}
      AND snapshot.binding_id = ${attempt.bindingId}
      AND (snapshot.snapshot_id = ${snapshotId} OR instr(snapshot.snapshot_id, ${workerContinuationSnapshotPrefix(snapshotId)}) = 1)
    ORDER BY run.ordinal DESC LIMIT 1
  `;
  if (run === undefined) return attached.changes;
  const { status } = run;
  if (
    run.pendingQuestion === 1 ||
    (status !== "failed" &&
      status !== "cancelled" &&
      status !== "interrupted" &&
      status !== "completed")
  )
    return attached.changes;
  const result =
    status === "completed"
      ? yield* settleWorkerResultInTx(attempt.childThreadId, attached.workItem, run.id, now)
      : { outcome: status as "failed" | "cancelled" | "interrupted", result: null };
  const terminal = yield* recordAttemptTerminalInTx({
    attemptId,
    ...result,
    now,
  });
  return [...attached.changes, ...terminal.changes];
});

export const reconcileWorkOnStartup = Effect.fn("WorkStartupRecovery.reconcile")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const rows = yield* sql<{
    attemptId: WorkAttemptId;
    workStatus: string;
    effectStatus: string | null;
    effectOutcomeCode: EffectOutboxOutcomeCode | null;
    effectError: string | null;
  }>`
    SELECT attempt.attempt_id AS attemptId, work.status AS workStatus,
      effect.status AS effectStatus, effect.outcome_code AS effectOutcomeCode,
      effect.last_error AS effectError
    FROM exodus_work_attempts attempt
    JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
    LEFT JOIN orchestration_v2_effect_outbox effect ON effect.effect_id = (
      SELECT candidate.effect_id FROM orchestration_v2_effect_outbox candidate
      WHERE candidate.thread_id = attempt.child_thread_id AND candidate.effect_type = 'exodus.native.dispatch'
        AND json_valid(candidate.payload_json) = 1
        AND json_extract(candidate.payload_json, '$.message.worker.attemptId') = attempt.attempt_id
      ORDER BY candidate.rowid DESC LIMIT 1
    )
    WHERE attempt.phase <> 'result_committed'
    ORDER BY attempt.work_item_id, attempt.attempt_ordinal
  `;
  let attemptsChanged = 0;
  for (const row of rows) {
    const changed = yield* sql.withTransaction(
      Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now);
        const changes: ReadonlyArray<DomainProjectionChange> = yield* reconcileAttempt(
          row.attemptId,
          now,
          row.workStatus === "cancelled",
          row.effectStatus,
          row.effectOutcomeCode,
          row.effectError,
        );
        if (changes.length === 0) return false;
        yield* events.appendExodusEvents(
          changes.map((change) => ({
            eventId: EventId.make(uuidV4Unsafe()),
            requestId: null,
            occurredAt: now,
            change,
          })),
        );
        return true;
      }),
    );
    if (changed) {
      attemptsChanged++;
      yield* events.notifyExodusCommitted;
    }
  }
  yield* recordTerminalOriginObligationsInTx("repair-on-startup");
  return { attemptsExamined: rows.length, attemptsChanged };
});
