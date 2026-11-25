import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationManifest, runMigrations } from "./Migrations.ts";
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
  it.effect("recreates the surviving schema from the full historical migration chain", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      assert.deepStrictEqual(yield* runMigrations(), migrationManifest);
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
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* readHistory, migrationManifest);
      assert.deepStrictEqual(
        yield* sql<SchemaEntry>`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`,
        schema,
      );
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
