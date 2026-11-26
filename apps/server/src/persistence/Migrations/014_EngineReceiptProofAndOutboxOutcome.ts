import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

const UNKNOWN_NATIVE_EFFECT_REASON = "Native effect outcome is unknown after process loss.";
const BLOCKED_UNKNOWN_EFFECT_REASON =
  "Startup barrier blocked dispatch. Previous execution outcome may be unknown.";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE orchestration_command_receipts_new (
      command_id TEXT PRIMARY KEY,
      aggregate_kind TEXT NOT NULL,
      aggregate_id TEXT NOT NULL,
      accepted_at TEXT NOT NULL,
      result_sequence INTEGER NOT NULL,
      status TEXT NOT NULL,
      error TEXT,
      command_type TEXT NOT NULL DEFAULT 'legacy',
      result_proof_json TEXT CHECK (
        result_proof_json IS NULL OR (
          json_valid(result_proof_json)
          AND json_type(result_proof_json) = 'object'
          AND json_type(result_proof_json, '$.schemaVersion') = 'integer'
          AND result_proof_json ->> '$.schemaVersion' = 1
          AND json_type(result_proof_json, '$.commandType') = 'text'
          AND json_type(result_proof_json, '$.target') = 'object'
          AND json_type(result_proof_json, '$.outcome') = 'object'
          AND json_type(result_proof_json, '$.affectedRunIds') = 'array'
        )
      )
    )
  `;
  yield* sql`
    INSERT INTO orchestration_command_receipts_new (
      command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence,
      status, error, command_type, result_proof_json
    )
    SELECT
      command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence,
      status, error, command_type, NULL
    FROM orchestration_command_receipts
  `;
  yield* sql`DROP TABLE orchestration_command_receipts`;
  yield* sql`ALTER TABLE orchestration_command_receipts_new RENAME TO orchestration_command_receipts`;
  yield* sql`
    CREATE INDEX idx_orch_command_receipts_aggregate
    ON orchestration_command_receipts(aggregate_kind, aggregate_id)
  `;
  yield* sql`
    CREATE INDEX idx_orch_command_receipts_sequence
    ON orchestration_command_receipts(result_sequence)
  `;

  yield* sql`
    CREATE TABLE "orchestration_v2_effect_outbox_new" (
      effect_id TEXT PRIMARY KEY,
      command_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      effect_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (
        status IN ('pending', 'running', 'succeeded', 'failed', 'cancelled')
      ),
      outcome_code TEXT CHECK (
        outcome_code IS NULL OR outcome_code IN (
          'succeeded', 'denied', 'failed', 'cancelled', 'unreadable', 'unknown_native_effect'
        )
      ),
      attempt_count INTEGER NOT NULL DEFAULT 0,
      available_at TEXT NOT NULL,
      lease_owner TEXT,
      lease_expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      last_error TEXT,
      CHECK (
        (status IN ('pending', 'running') AND outcome_code IS NULL)
        OR (status = 'succeeded' AND outcome_code = 'succeeded')
        OR (status = 'failed' AND outcome_code IN ('failed', 'denied', 'unreadable'))
        OR (status = 'cancelled' AND outcome_code IN ('cancelled', 'denied', 'unknown_native_effect'))
      )
    )
  `;
  yield* sql`
    INSERT INTO "orchestration_v2_effect_outbox_new" (
      effect_id, command_id, thread_id, effect_type, payload_json, status, outcome_code,
      attempt_count, available_at, lease_owner, lease_expires_at, created_at, updated_at,
      completed_at, last_error
    )
    SELECT
      effect_id,
      command_id,
      thread_id,
      effect_type,
      payload_json,
      status,
      CASE
        WHEN status IN ('pending', 'running') THEN NULL
        WHEN status = 'succeeded' THEN 'succeeded'
        WHEN status = 'failed' AND last_error LIKE 'This server build cannot decode the %' THEN 'unreadable'
        WHEN status = 'failed' THEN 'failed'
        WHEN status = 'cancelled' AND last_error IN (
          ${UNKNOWN_NATIVE_EFFECT_REASON}, ${BLOCKED_UNKNOWN_EFFECT_REASON}
        ) THEN 'unknown_native_effect'
        ELSE 'cancelled'
      END,
      attempt_count,
      available_at,
      lease_owner,
      lease_expires_at,
      created_at,
      updated_at,
      completed_at,
      last_error
    FROM orchestration_v2_effect_outbox
  `;
  yield* sql`DROP TABLE orchestration_v2_effect_outbox`;
  yield* sql`ALTER TABLE "orchestration_v2_effect_outbox_new" RENAME TO "orchestration_v2_effect_outbox"`;
  yield* sql`
    CREATE INDEX orchestration_v2_effect_outbox_claim_idx
    ON orchestration_v2_effect_outbox(status, available_at, lease_expires_at, created_at)
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_effect_outbox_command_idx
    ON orchestration_v2_effect_outbox(command_id, effect_id)
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_effect_outbox_thread_status_idx
    ON orchestration_v2_effect_outbox(thread_id, status, effect_type)
  `;

  const violations = yield* sql`PRAGMA foreign_key_check`;
  if (violations.length > 0) {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: `Engine receipt proof and outbox outcome migration detected ${violations.length} foreign key violation(s)`,
    });
  }
});
