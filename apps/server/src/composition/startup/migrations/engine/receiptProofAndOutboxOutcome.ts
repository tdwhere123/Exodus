import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Fold retired 14 into recorded EngineBaseline DBs without re-running 001. */
export const ensureReceiptProofAndOutboxOutcome = Effect.fn("ensureReceiptProofAndOutboxOutcome")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const receipts = yield* sql<{ name: string }>`PRAGMA table_info(orchestration_command_receipts)`;
    if (!receipts.some(({ name }) => name === "result_proof_json")) {
      yield* sql`
        ALTER TABLE orchestration_command_receipts ADD COLUMN result_proof_json TEXT CHECK (
          result_proof_json IS NULL OR (
            json_valid(result_proof_json)
            AND json_type(result_proof_json) = 'object'
            AND json_type(result_proof_json, '$.schemaVersion') = 'integer'
            AND result_proof_json ->> '$.schemaVersion' = 1
            AND json_type(result_proof_json, '$.commandType') = 'text'
            AND json_type(result_proof_json, '$.target') = 'object'
            AND json_type(result_proof_json, '$.outcome') = 'object'
            AND json_type(result_proof_json, '$.affectedRunIds') = 'array'
          ) IS TRUE
        )
      `;
    }

    const outbox = yield* sql<{ name: string }>`PRAGMA table_info(orchestration_v2_effect_outbox)`;
    if (outbox.some(({ name }) => name === "outcome_code")) return;

    yield* sql`
      ALTER TABLE orchestration_v2_effect_outbox ADD COLUMN outcome_code TEXT CHECK (
        outcome_code IS NULL OR outcome_code IN (
          'succeeded', 'denied', 'failed', 'cancelled', 'unreadable', 'unknown_native_effect'
        )
      )
    `;
    yield* sql`
      UPDATE orchestration_v2_effect_outbox SET outcome_code = 'succeeded'
      WHERE status = 'succeeded' AND outcome_code IS NULL
    `;
    yield* sql`
      UPDATE orchestration_v2_effect_outbox SET outcome_code = 'failed'
      WHERE status = 'failed' AND outcome_code IS NULL
    `;
    yield* sql`
      UPDATE orchestration_v2_effect_outbox SET outcome_code = 'cancelled'
      WHERE status = 'cancelled' AND outcome_code IS NULL
    `;
  },
);
