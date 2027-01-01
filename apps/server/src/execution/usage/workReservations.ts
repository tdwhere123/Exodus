import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { WorkAttemptId } from "@exodus/contracts/protocol/identity";
import { ObservationExecutionDueHint } from "../../platform/clock/SchedulerDueHints.ts";

// An admitted remote Attempt is the reservation; a current-period ledger
// alone cannot establish its cost. Older attempts also occupy the budget.
export const hasRemoteWorkReservationInTx = Effect.fn("UsageBudget.hasRemoteWorkReservation")(
  function* (input: {
    readonly botId: string;
    readonly global: boolean;
    readonly excludeAttemptId?: WorkAttemptId | undefined;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const [pending] = yield* sql`
      SELECT 1
      FROM exodus_work_attempts AS attempt
      JOIN exodus_work_items AS work ON work.work_item_id = attempt.work_item_id
      LEFT JOIN exodus_usage_cost_ledger AS ledger
        ON ledger.run_id = 'remote:' || COALESCE(attempt.dispatch_receipt_key, attempt.attempt_id)
        AND ledger.attempt_id = attempt.attempt_id AND ledger.bot_id = work.responsible_bot_id
        AND ledger.provider_instance_id = 'remote:' || attempt.target_environment_id
      WHERE attempt.target_environment_id <> 'local'
        ${input.global ? sql`` : sql`AND work.responsible_bot_id = ${input.botId}`}
        ${input.excludeAttemptId === undefined ? sql`` : sql`AND attempt.attempt_id <> ${input.excludeAttemptId}`}
        AND (
          attempt.phase <> 'result_committed'
          OR (
            (attempt.run_id IS NOT NULL OR attempt.remote_run_json IS NOT NULL
              OR attempt.terminal_outcome = 'unknown')
            AND ledger.run_id IS NULL
          )
        )
      LIMIT 1
    `;
    return pending !== undefined;
  },
);

export const wakeRemoteReservationSettlementInTx = Effect.fn(
  "UsageBudget.wakeRemoteReservationSettlement",
)(function* (environmentId: string | undefined) {
  if (environmentId === undefined || environmentId === "local") return;
  const hint = yield* ObservationExecutionDueHint;
  if (hint !== undefined) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.afterCommit(hint.invalidate);
  }
});
