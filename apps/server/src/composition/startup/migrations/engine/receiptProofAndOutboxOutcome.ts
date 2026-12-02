import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const outboxTable = "orchestration_v2_effect_outbox";
const pairingCheckMarker = "status = 'succeeded' AND outcome_code = 'succeeded'";

/** Same table CHECK as a fresh 001 outbox: status and outcome_code must pair. */
export const createOrchestrationEffectOutboxTable = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // SQLite CHECK accepts NULL, so terminal status must make the compatibility predicate true.
  yield* sql`
    CREATE TABLE "orchestration_v2_effect_outbox" (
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
      CHECK ((
        (status IN ('pending', 'running') AND outcome_code IS NULL)
        OR (status = 'succeeded' AND outcome_code = 'succeeded')
        OR (status = 'failed' AND outcome_code IN ('failed', 'denied', 'unreadable'))
        OR (status = 'cancelled' AND outcome_code IN ('cancelled', 'denied', 'unknown_native_effect'))
      ) IS TRUE)
    )
  `;
});

export const readLegacyEngineSchemaRepair = Effect.fn("readLegacyEngineSchemaRepair")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const receipts = yield* sql<{ name: string }>`PRAGMA table_info(orchestration_command_receipts)`;
  const [outbox] = yield* sql<{ sql: string | null }>`
    SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ${outboxTable}
  `;
  return {
    missingReceiptProof: !receipts.some(({ name }) => name === "result_proof_json"),
    rebuildOutbox: outbox !== undefined && outbox.sql?.includes(pairingCheckMarker) !== true,
  };
});

/** Fold retired 14 into recorded EngineBaseline DBs without re-running 001. */
export const ensureReceiptProofAndOutboxOutcome = Effect.fn("ensureReceiptProofAndOutboxOutcome")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const { missingReceiptProof, rebuildOutbox } = yield* readLegacyEngineSchemaRepair();
    if (missingReceiptProof) {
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

    if (!rebuildOutbox) return;

    const columns = yield* sql<{ name: string }>`PRAGMA table_info(orchestration_v2_effect_outbox)`;
    const hasOutcome = columns.some(({ name }) => name === "outcome_code");
    const indexes = yield* sql<{ sql: string }>`
      SELECT sql FROM sqlite_master
      WHERE type = 'index' AND tbl_name = ${outboxTable} AND sql IS NOT NULL
    `;

    yield* sql`ALTER TABLE orchestration_v2_effect_outbox RENAME TO orchestration_v2_effect_outbox_legacy`;
    yield* createOrchestrationEffectOutboxTable;
    if (hasOutcome) {
      yield* sql`
        INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status, outcome_code,
          attempt_count, available_at, lease_owner, lease_expires_at, created_at, updated_at,
          completed_at, last_error
        )
        SELECT
          effect_id, command_id, thread_id, effect_type, payload_json, status,
          CASE
            WHEN status IN ('pending', 'running') THEN NULL
            WHEN status = 'succeeded' THEN 'succeeded'
            WHEN status = 'failed' AND outcome_code IN ('failed', 'denied', 'unreadable')
              THEN outcome_code
            WHEN status = 'failed' THEN 'failed'
            WHEN status = 'cancelled' AND outcome_code IN ('cancelled', 'denied', 'unknown_native_effect')
              THEN outcome_code
            WHEN status = 'cancelled' THEN 'cancelled'
            ELSE NULL
          END,
          attempt_count, available_at, lease_owner, lease_expires_at, created_at, updated_at,
          completed_at, last_error
        FROM orchestration_v2_effect_outbox_legacy
      `;
    } else {
      yield* sql`
        INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status, outcome_code,
          attempt_count, available_at, lease_owner, lease_expires_at, created_at, updated_at,
          completed_at, last_error
        )
        SELECT
          effect_id, command_id, thread_id, effect_type, payload_json, status,
          CASE
            WHEN status = 'succeeded' THEN 'succeeded'
            WHEN status = 'failed' THEN 'failed'
            WHEN status = 'cancelled' THEN 'cancelled'
            ELSE NULL
          END,
          attempt_count, available_at, lease_owner, lease_expires_at, created_at, updated_at,
          completed_at, last_error
        FROM orchestration_v2_effect_outbox_legacy
      `;
    }
    yield* sql`DROP TABLE orchestration_v2_effect_outbox_legacy`;
    for (const { sql: indexSql } of indexes) {
      yield* sql.unsafe(indexSql);
    }
  },
);
