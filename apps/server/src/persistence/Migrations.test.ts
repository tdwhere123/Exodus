import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { hasPendingMigrations, migrationManifest, runMigrations } from "./Migrations.ts";
import preSquashSchema from "./testkit/pre-squash-sqlite-schema.json" with { type: "json" };

const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });

const retiredTables = [
  "agent_feedback",
  "mcp_app_model_context",
  "orchestration_v2_legacy_imports",
  "projection_thread_messages",
  "projection_turns",
  "projection_thread_pull_requests",
  "projection_thread_sessions",
  "projection_threads",
  "provider_session_runtime",
];

interface SchemaEntry {
  readonly type: string;
  readonly name: string;
  readonly tbl_name: string;
  readonly sql: string | null;
}

// Tokenize DDL so reflow does not obscure changes to SQL expressions or quoted strings.
const normalizeSchema = (rows: ReadonlyArray<SchemaEntry>) =>
  rows.map((entry) => ({
    ...entry,
    sql:
      entry.sql
        ?.match(
          /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\w+|->>|->|<>|!=|==|>=|<=|\|\||[^\s]/g,
        )
        ?.join(" ") ?? null,
  }));

const readHistory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map(({ migration_id, name }) => [migration_id, name] as const);
});

describe("runMigrations", () => {
  it.effect(
    "detects the observation, rich content, and lifecycle migrations on a source-extensions database",
    () =>
      Effect.gen(function* () {
        yield* runMigrations({ toMigrationInclusive: 9 });
        assert.isTrue(yield* hasPendingMigrations);
        assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 10 }), [
          [10, "ExodusObservation"],
        ]);
        assert.isTrue(yield* hasPendingMigrations);
        assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 11 }), [
          [11, "ExodusRichContent"],
        ]);
        assert.isTrue(yield* hasPendingMigrations);
        assert.deepStrictEqual(yield* runMigrations(), [[12, "ExodusLifecycleAndCleanup"]]);
        assert.isFalse(yield* hasPendingMigrations);
      }).pipe(Effect.provide(sqlite)),
  );

  it.effect("recreates the surviving schema from the full historical migration chain", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      assert.deepStrictEqual(
        yield* runMigrations({ toMigrationInclusive: 3 }),
        migrationManifest.slice(0, 3),
      );
      const schema = yield* sql<SchemaEntry>`
        SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name
      `;

      // Captured on fresh in-memory SQLite after running migrations 1–113 at d29f3db97.
      // The catalog includes automatic indexes, FTS shadow tables and the migration ledger.
      const expected = preSquashSchema.filter(({ tbl_name }) => !retiredTables.includes(tbl_name));
      assert.deepStrictEqual(normalizeSchema(schema), normalizeSchema(expected));
      const tables = schema.filter(({ type }) => type === "table").map(({ name }) => name);
      for (const name of retiredTables) assert.notInclude(tables, name);
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
      assert.deepStrictEqual(
        yield* sql`
          SELECT projection_name, schema_version, last_sequence
          FROM orchestration_v2_projection_metadata
        `,
        [{ projection_name: "thread-projections", schema_version: 1, last_sequence: 0 }],
      );

      // query_only rejects write transactions, including an unnecessary BEGIN IMMEDIATE.
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 3 }), []);
      assert.deepStrictEqual(yield* readHistory, migrationManifest.slice(0, 3));
      assert.deepStrictEqual(
        yield* sql<SchemaEntry>`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`,
        schema,
      );
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("applies migration 4 cleanly, enforces constraints, and stays idempotent", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      assert.deepStrictEqual(yield* runMigrations(), migrationManifest);
      assert.deepStrictEqual(yield* readHistory, migrationManifest);
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_keys`, [{ foreign_keys: 1 }]);

      const now = "2026-11-25T00:00:00.000Z";
      yield* sql`
        INSERT INTO exodus_bots (
          bot_id, name, identity_color, lifecycle, version, created_at, updated_at
        ) VALUES ('bot:m4', 'Orchid', 'green', 'active', 1, ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
        VALUES ('bot:m4', 'pi_global:/skills/review/SKILL.md', 0, 1, ${now})
      `;
      const badSkillFk = yield* Effect.flip(sql`
        INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
        VALUES ('bot:missing', 'skill-1', 1, 1, ${now})
      `);
      assert.isDefined(badSkillFk);
      const badSkillBlank = yield* Effect.flip(sql`
        INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
        VALUES ('bot:m4', '   ', 1, 1, ${now})
      `);
      assert.isDefined(badSkillBlank);
      const badSkillEnabled = yield* Effect.flip(sql`
        INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
        VALUES ('bot:m4', 'skill-2', 2, 1, ${now})
      `);
      assert.isDefined(badSkillEnabled);

      yield* sql`
        INSERT INTO exodus_bot_batches (
          batch_request_id, initiator_kind, initiator_bot_id, initiator_binding_id, source_ref,
          created_at, updated_at
        ) VALUES ('batch-1', 'user', NULL, NULL, NULL, ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO exodus_bot_batch_items (
          batch_request_id, item_key, item_index, item_digest, item_payload_json,
          status, bot_id, error_code, error_message, created_at, updated_at
        ) VALUES (
          'batch-1', 'item-1', 0, 'digest-1', '{}',
          'succeeded', 'bot:m4', NULL, NULL, ${now}, ${now}
        )
      `;
      const revertSucceeded = yield* Effect.flip(sql`
        UPDATE exodus_bot_batch_items
        SET status = 'failed', bot_id = NULL, error_code = 'internal_error', error_message = 'err'
        WHERE batch_request_id = 'batch-1' AND item_key = 'item-1'
      `);
      assert.isDefined(revertSucceeded);

      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* readHistory, migrationManifest);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("rejects missing or conflicting baseline entries before writing", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 1 });
      yield* sql`UPDATE effect_sql_migrations SET name = 'OrchestrationEvents' WHERE migration_id = 1`;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (3, 'ExodusBaseline')`;
      const before = yield* readHistory;
      const error = yield* Effect.flip(runMigrations());
      assert.include(error.message, "1_EngineBaseline (recorded: OrchestrationEvents)");
      assert.include(error.message, "2_WorkflowsBaseline (recorded: nothing)");
      assert.deepStrictEqual(yield* readHistory, before);
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'workflow_runs'`,
        [],
      );
    }).pipe(Effect.provide(sqlite)),
  );
});

// The npm launcher reads the highest migration id from these file names.
it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "Migrations");
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    assert.deepStrictEqual(
      files.toSorted(([a], [b]) => a - b),
      migrationManifest,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
