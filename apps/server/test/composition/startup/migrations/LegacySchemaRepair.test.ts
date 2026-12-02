import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";

import {
  hasPendingMigrations,
  runMigrations,
} from "../../../../src/composition/startup/migrations/Migrations.ts";

it.effect("reports repairs as pending on a legacy database at the current migration ID", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations();
    assert.isFalse(yield* hasPendingMigrations);

    yield* sql`UPDATE effect_sql_migrations SET name = 'EngineBaseline' WHERE migration_id = 1`;
    yield* sql`ALTER TABLE orchestration_command_receipts DROP COLUMN result_proof_json`;
    assert.isTrue(yield* hasPendingMigrations);
    assert.deepStrictEqual(yield* runMigrations(), []);
    yield* sql`SELECT result_proof_json FROM orchestration_command_receipts`;
    assert.isFalse(yield* hasPendingMigrations);

    yield* sql`DROP INDEX exodus_compaction_records_binding_entry_idx`;
    yield* sql`DROP TRIGGER exodus_compaction_records_immutable`;
    assert.isTrue(yield* hasPendingMigrations);
    assert.deepStrictEqual(yield* runMigrations(), []);
    assert.isFalse(yield* hasPendingMigrations);
    assert.deepStrictEqual(
      yield* sql<{ name: string; type: string }>`
        SELECT name, type FROM sqlite_master
        WHERE name IN (
          'exodus_compaction_records_binding_entry_idx',
          'exodus_compaction_records_immutable'
        )
        ORDER BY type
      `,
      [
        { name: "exodus_compaction_records_binding_entry_idx", type: "index" },
        { name: "exodus_compaction_records_immutable", type: "trigger" },
      ],
    );

    yield* sql`DROP INDEX exodus_work_items_workflow_step_idx`;
    assert.isTrue(yield* hasPendingMigrations);
    assert.deepStrictEqual(yield* runMigrations(), []);
    assert.isFalse(yield* hasPendingMigrations);
    assert.deepStrictEqual(
      yield* sql<{ name: string }>`
        SELECT name FROM sqlite_master WHERE name = 'exodus_work_items_workflow_step_idx'
      `,
      [{ name: "exodus_work_items_workflow_step_idx" }],
    );
    assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("restores missing Work guards at the current migration ID", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations();
    yield* sql`UPDATE effect_sql_migrations SET name = 'EngineBaseline' WHERE migration_id = 1`;
    yield* sql`DROP INDEX exodus_work_attempts_run_idx`;
    yield* sql`DROP TRIGGER exodus_work_items_preserve_invariants`;

    assert.isTrue(yield* hasPendingMigrations);
    assert.deepStrictEqual(yield* runMigrations(), []);
    assert.isFalse(yield* hasPendingMigrations);
    const [runIndex] = yield* sql<{ sql: string }>`
      SELECT sql FROM sqlite_master WHERE name = 'exodus_work_attempts_run_idx'
    `;
    const [guard] = yield* sql<{ sql: string }>`
      SELECT sql FROM sqlite_master WHERE name = 'exodus_work_items_preserve_invariants'
    `;
    assert.include(runIndex?.sql ?? "", "CREATE UNIQUE INDEX");
    assert.include(guard?.sql ?? "", "NEW.causal_depth <> OLD.causal_depth");
    assert.include(guard?.sql ?? "", "OLD.status IN ('cancelled', 'rejected')");
    assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
