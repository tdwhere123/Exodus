import type { WorkAttemptId, WorkItemId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { ObservationExecutionDueHint } from "../../platform/clock/SchedulerDueHints.ts";

// A foreground writer names the exact attempt in its mutation transaction.
// Only startup repair inspects terminal attempts outside that mutation.
export const recordTerminalOriginObligationsInTx = Effect.fn("WorkOriginObligation.recordTerminal")(
  function* (scope: { readonly attemptId: WorkAttemptId } | "repair-on-startup", at?: string) {
    const sql = yield* SqlClient.SqlClient;
    const owedAt = at ?? DateTime.formatIso(yield* DateTime.now);
    // A confirmed local delegation uses the parent's completion cohort. A rejected
    // dispatch without a Run still needs the separate origin notice.
    const nativeCompletion = sql`(
      attempt.launch_mode = 'parent_run_delegation' AND attempt.target_environment_id = 'local'
      AND attempt.completion_wake = 'origin' AND attempt.parent_run_id IS NOT NULL
      AND attempt.delegated_task_id IS NOT NULL AND attempt.run_id IS NOT NULL
      AND attempt.execution_snapshot_id IS NOT NULL
    )`;
    if (scope === "repair-on-startup") {
      // Retire duplicate obligations from earlier runs without fabricating a read receipt.
      yield* sql`
        DELETE FROM exodus_work_origin_confirmations
        WHERE kind = 'confirmed' AND EXISTS (
          SELECT 1 FROM exodus_work_attempts attempt
          WHERE attempt.attempt_id = exodus_work_origin_confirmations.attempt_id
            AND attempt.phase = 'result_committed' AND ${nativeCompletion}
        )
      `;
    }
    yield* sql`
    INSERT INTO exodus_work_origin_confirmations (attempt_id, kind, owed_at)
    SELECT attempt.attempt_id, 'confirmed', ${owedAt}
    FROM exodus_work_attempts attempt
    JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
      AND work.current_attempt_id = attempt.attempt_id
    WHERE attempt.phase = 'result_committed'
      ${scope === "repair-on-startup" ? sql`` : sql`AND attempt.attempt_id = ${scope.attemptId}`}
      AND NOT ${nativeCompletion}
      AND attempt.terminal_outcome IN ('failed', 'cancelled', 'interrupted')
      AND work.origin_initiator_kind = 'bot'
      AND attempt.completion_wake IS NOT 'never'
      AND (
        work.status = 'cancelled'
        OR (work.status = 'waiting' AND work.waiting_reason IN ('failed', 'unknown_outcome'))
      )
      AND NOT EXISTS (
        SELECT 1 FROM exodus_work_origin_notice_receipts receipt
        WHERE receipt.attempt_id = attempt.attempt_id
      )
    ON CONFLICT (attempt_id) DO NOTHING
  `;
  },
);

// Only actual terminal automation work with no unsettled current attempt
// can release its occupied delivery slot. This same hook serves local and
// remote settlements and does not revive a cancelled/unknown Attempt.
export const wakeSettledObservationWorkInTx = Effect.fn(
  "ExodusWorkStore.wakeSettledObservationWork",
)(function* (workItemId: WorkItemId) {
  const hint = yield* ObservationExecutionDueHint;
  if (hint === undefined) return;
  const sql = yield* SqlClient.SqlClient;
  const [settled] = yield* sql`
      SELECT 1 FROM exodus_work_items work
      WHERE work.work_item_id = ${workItemId} AND work.origin_delivery_id IS NOT NULL
        AND work.status NOT IN ('open', 'running', 'waiting')
        AND NOT EXISTS (SELECT 1 FROM exodus_work_attempts attempt
          WHERE attempt.attempt_id = work.current_attempt_id
            AND (attempt.phase <> 'result_committed' OR attempt.terminal_outcome = 'unknown'))
    `;
  if (settled !== undefined) yield* sql.afterCommit(hint.invalidate);
});
