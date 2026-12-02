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

it.effect("replaces a same-named weak WorkItem trigger after 019 is recorded", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations();
    yield* sql`UPDATE effect_sql_migrations SET name = 'EngineBaseline' WHERE migration_id = 1`;
    yield* sql`DROP TRIGGER exodus_work_items_preserve_invariants`;
    yield* sql`
      CREATE TRIGGER exodus_work_items_preserve_invariants
      BEFORE UPDATE ON exodus_work_items
      WHEN NEW.work_item_id <> OLD.work_item_id
        OR NEW.origin_conversation_id IS NOT OLD.origin_conversation_id
        OR NEW.origin_binding_id IS NOT OLD.origin_binding_id
        OR NEW.origin_message_id IS NOT OLD.origin_message_id
        OR NEW.origin_initiator_kind <> OLD.origin_initiator_kind
        OR NEW.origin_initiator_bot_id IS NOT OLD.origin_initiator_bot_id
        OR NEW.origin_delivery_id IS NOT OLD.origin_delivery_id
        OR NEW.workflow_run_id IS NOT OLD.workflow_run_id
        OR NEW.workflow_step_name IS NOT OLD.workflow_step_name
        OR NEW.origin_audience_json <> OLD.origin_audience_json
        OR NEW.created_at <> OLD.created_at
        OR NEW.version < OLD.version
        OR (OLD.status = 'cancelled' AND NEW.status <> 'cancelled')
      BEGIN
        SELECT RAISE(ABORT, 'WorkItem origin and cancelled terminal state are immutable');
      END
    `;

    const [weak] = yield* sql<{ sql: string }>`
      SELECT sql FROM sqlite_master WHERE name = 'exodus_work_items_preserve_invariants'
    `;
    assert.notInclude(weak?.sql ?? "", "causal_depth");
    assert.isTrue(yield* hasPendingMigrations);
    assert.deepStrictEqual(yield* runMigrations(), []);
    assert.isFalse(yield* hasPendingMigrations);
    const [guard] = yield* sql<{ sql: string }>`
      SELECT sql FROM sqlite_master WHERE name = 'exodus_work_items_preserve_invariants'
    `;
    assert.include(guard?.sql ?? "", "NEW.causal_depth <> OLD.causal_depth");
    assert.include(guard?.sql ?? "", "OLD.status IN ('cancelled', 'rejected')");
    assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("rebuilds a missing work_items table with 019 causal DDL after 019 is recorded", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations();
    yield* sql`UPDATE effect_sql_migrations SET name = 'EngineBaseline' WHERE migration_id = 1`;
    yield* sql`PRAGMA foreign_keys = OFF`;
    yield* sql`DROP TABLE exodus_work_items`;
    yield* sql`PRAGMA foreign_keys = ON`;

    assert.isTrue(yield* hasPendingMigrations);
    assert.deepStrictEqual(yield* runMigrations(), []);
    assert.isFalse(yield* hasPendingMigrations);
    const columns = yield* sql<{ name: string }>`PRAGMA table_info('exodus_work_items')`;
    assert.isTrue(columns.some(({ name }) => name === "causal_depth"));
    assert.isTrue(columns.some(({ name }) => name === "rejection_reason"));
    const [table] = yield* sql<{ sql: string }>`
      SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'exodus_work_items'
    `;
    assert.include(table?.sql ?? "", "origin_initiator_kind IN ('bot', 'automation', 'workflow_step')");
    assert.include(table?.sql ?? "", "'rejected'");
    const [guard] = yield* sql<{ sql: string }>`
      SELECT sql FROM sqlite_master WHERE name = 'exodus_work_items_preserve_invariants'
    `;
    assert.include(guard?.sql ?? "", "NEW.causal_depth <> OLD.causal_depth");
    assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("restores 001 and 002 unique indexes on a recorded EngineBaseline database", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations();
    yield* sql`UPDATE effect_sql_migrations SET name = 'EngineBaseline' WHERE migration_id = 1`;
    yield* sql`DROP INDEX idx_orch_events_stream_version`;
    yield* sql`DROP INDEX workflow_runs_key`;

    assert.isTrue(yield* hasPendingMigrations);
    assert.deepStrictEqual(yield* runMigrations(), []);
    assert.isFalse(yield* hasPendingMigrations);
    assert.deepStrictEqual(
      yield* sql<{ name: string }>`
        SELECT name FROM sqlite_master
        WHERE name IN ('idx_orch_events_stream_version', 'workflow_runs_key')
        ORDER BY name
      `,
      [{ name: "idx_orch_events_stream_version" }, { name: "workflow_runs_key" }],
    );
    assert.deepStrictEqual(yield* runMigrations(), []);
    assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
