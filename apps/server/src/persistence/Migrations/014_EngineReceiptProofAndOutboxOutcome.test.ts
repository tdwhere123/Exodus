import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
const now = "2026-11-26T00:00:00.000Z";

const validResultProofJson = JSON.stringify({
  schemaVersion: 1,
  commandType: "queue.resume",
  target: { kind: "thread", threadId: "th-1" },
  outcome: { kind: "resumed", resumedRunIds: ["run-1"] },
  queueVersion: 2,
  pauseVersion: 3,
  affectedRunIds: ["run-1"],
});

it.effect("migrates command receipts and outbox outcome codes while preserving indexes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations({ toMigrationInclusive: 13 });

    yield* sql`
      INSERT INTO orchestration_command_receipts (
        command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence,
        status, error, command_type
      ) VALUES ('cmd-legacy', 'thread', 'th-1', ${now}, 1, 'accepted', NULL, 'queue.resume')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_effect_outbox (
        effect_id, command_id, thread_id, effect_type, payload_json, status,
        attempt_count, available_at, created_at, updated_at, completed_at, last_error
      ) VALUES
        ('eff-ok', 'cmd-legacy', 'th-1', 'provider-turn.start', '{}', 'succeeded', 1, ${now}, ${now}, ${now}, ${now}, NULL),
        ('eff-unread', 'cmd-legacy', 'th-1', 'provider-turn.start', '{}', 'failed', 1, ${now}, ${now}, ${now}, ${now}, 'This server build cannot decode the provider-turn.start effect.'),
        ('eff-fail', 'cmd-legacy', 'th-1', 'provider-turn.start', '{}', 'failed', 1, ${now}, ${now}, ${now}, ${now}, 'Provider returned 500'),
        ('eff-unknown', 'cmd-legacy', 'th-1', 'exodus.native.dispatch', '{}', 'cancelled', 1, ${now}, ${now}, ${now}, ${now}, 'Native effect outcome is unknown after process loss.'),
        ('eff-cancel', 'cmd-legacy', 'th-1', 'provider-turn.start', '{}', 'cancelled', 0, ${now}, ${now}, ${now}, ${now}, 'User cancelled'),
        ('eff-pending', 'cmd-legacy', 'th-1', 'provider-turn.start', '{}', 'pending', 0, ${now}, ${now}, ${now}, NULL, NULL)
    `;

    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 14 }), [
      [14, "EngineReceiptProofAndOutboxOutcome"],
    ]);

    const receipts = yield* sql<{ command_id: string; result_proof_json: string | null }>`
      SELECT command_id, result_proof_json FROM orchestration_command_receipts
    `;
    assert.deepEqual(receipts, [{ command_id: "cmd-legacy", result_proof_json: null }]);

    const migratedOutcomes = yield* sql<{ effect_id: string; outcome_code: string | null }>`
      SELECT effect_id, outcome_code
      FROM orchestration_v2_effect_outbox
      ORDER BY effect_id
    `;
    assert.deepEqual(migratedOutcomes, [
      { effect_id: "eff-cancel", outcome_code: "cancelled" },
      { effect_id: "eff-fail", outcome_code: "failed" },
      { effect_id: "eff-ok", outcome_code: "succeeded" },
      { effect_id: "eff-pending", outcome_code: null },
      { effect_id: "eff-unknown", outcome_code: "unknown_native_effect" },
      { effect_id: "eff-unread", outcome_code: "unreadable" },
    ]);

    yield* Effect.flip(sql`
      INSERT INTO orchestration_command_receipts (
        command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence,
        status, error, command_type, result_proof_json
      ) VALUES ('cmd-bad-proof', 'thread', 'th-1', ${now}, 2, 'accepted', NULL, 'queue.resume', '{}')
    `);
    yield* sql`
      INSERT INTO orchestration_command_receipts (
        command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence,
        status, error, command_type, result_proof_json
      ) VALUES ('cmd-good-proof', 'thread', 'th-1', ${now}, 3, 'accepted', NULL, 'queue.resume', ${validResultProofJson})
    `;

    for (const [status, outcomeCode] of [
      ["pending", "failed"],
      ["running", "succeeded"],
      ["succeeded", null],
      ["succeeded", "failed"],
      ["failed", null],
      ["failed", "unknown_native_effect"],
      ["cancelled", null],
      ["cancelled", "unreadable"],
    ] as const) {
      yield* Effect.flip(sql`
        INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status, outcome_code,
          attempt_count, available_at, created_at, updated_at
        ) VALUES (
          'eff-invalid', 'cmd-legacy', 'th-1', 'provider-turn.start', '{}', ${status}, ${outcomeCode},
          0, ${now}, ${now}, ${now}
        )
      `);
    }

    const indexes = yield* sql<{ name: string }>`
      SELECT name FROM sqlite_master
      WHERE type = 'index'
        AND tbl_name IN ('orchestration_command_receipts', 'orchestration_v2_effect_outbox')
        AND name NOT LIKE 'sqlite_%'
      ORDER BY name
    `;
    assert.deepEqual(
      indexes.map((row) => row.name),
      [
        "idx_orch_command_receipts_aggregate",
        "idx_orch_command_receipts_sequence",
        "orchestration_v2_effect_outbox_claim_idx",
        "orchestration_v2_effect_outbox_command_idx",
        "orchestration_v2_effect_outbox_thread_status_idx",
      ],
    );
    assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(sqlite)),
);
