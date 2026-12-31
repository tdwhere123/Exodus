import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The delivery itself is the reservation. Its cost cannot be estimated from a
// request count. A terminal Run transfers the decision to its synced ledger row.
export const hasRoomReservationInTx = Effect.fn("UsageBudget.hasRoomReservation")(
  function* (input: {
    readonly botId: string;
    readonly global: boolean;
    readonly reconciledRetry: string | undefined;
    readonly deliveryId?: string;
    readonly runId?: string;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const [pending] = yield* sql`
    SELECT 1
    FROM exodus_recipient_deliveries AS delivery
    JOIN exodus_execution_bindings AS binding ON binding.binding_id = delivery.binding_id
    -- Removal can cancel a delivery after native acceptance but before the observer
    -- records its Run. Resolve that handoff by the attempt's immutable message id.
    LEFT JOIN exodus_runs AS run ON run.run_id = COALESCE(
      delivery.native_run_id, CASE WHEN delivery.status IN ('cancelled', 'rejected') THEN (
        SELECT r.run_id FROM exodus_runs AS r
        WHERE r.thread_id = binding.thread_id AND json_extract(r.payload_json, '$.userMessageId') = delivery.command_id
      ) END
    )
    LEFT JOIN exodus_usage_cost_ledger AS ledger ON ledger.run_id = COALESCE(delivery.native_run_id, run.run_id)
      WHERE (${input.global ? 1 : 0} = 1 OR delivery.recipient_bot_id = ${input.botId})
      AND delivery.delivery_id IS NOT ${input.reconciledRetry ?? null}
      ${input.deliveryId === undefined ? sql`` : sql`AND delivery.delivery_id = ${input.deliveryId}`}
      ${input.runId === undefined ? sql`` : sql`AND COALESCE(delivery.native_run_id, run.run_id) = ${input.runId}`}
      AND (
        delivery.status IN ('accepted', 'dispatching', 'unknown')
        OR (delivery.status = 'native_accepted' AND delivery.native_run_id IS NULL)
        OR (COALESCE(delivery.native_run_id, run.run_id) IS NOT NULL AND (
          ledger.run_id IS NULL OR run.status NOT IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
        ))
        OR (delivery.status = 'cancelled' AND delivery.native_run_id IS NULL AND run.run_id IS NULL AND EXISTS (
          SELECT 1 FROM exodus_effect_outbox AS effect
          WHERE effect.thread_id = binding.thread_id AND effect.effect_type = 'exodus.native.dispatch'
            AND (effect.status = 'running' OR effect.outcome_code = 'unknown_native_effect')
            AND json_extract(effect.payload_json, '$.message.messageId') = delivery.command_id
        ))
      )
    LIMIT 1
  `;
    return pending !== undefined;
  },
);
