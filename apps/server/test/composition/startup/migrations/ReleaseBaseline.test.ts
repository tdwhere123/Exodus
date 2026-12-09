// @effect-diagnostics nodeBuiltinImport:off - test reads raw DB/sidecar bytes independently of the production SQLite layer.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Sql from "effect/sql/SqlClient";
import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import {
  migrationManifest,
  runMigrations,
} from "../../../../src/composition/startup/migrations/Migrations.ts";
import {
  profileDatabaseIncompatibility,
  inspectDatabaseFormat,
  RELEASE_APPLICATION_ID,
} from "../../../../src/platform/sqlite/releaseDatabaseFormat.ts";

const hash = (value: string | Buffer) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");
// Independent oracle: all DDL (including implicit indexes and FTS shadows) from a clean DB
// initialized by the final preview, not generated from the new baseline's own definitions.
const oldDdlHash = {
  table: "c3bcb26bf70cc50a671cb76928a6a3023ca07f3e13901437f9ebceb0fe853be4",
  index: "1570a9050a09b63992a9f5438946a0c4a11a665a6c8a9ed432fd8c1aa3197758",
  trigger: "f8c6e7b110a3886f7764d414945fc4970439d3c4411303af44fc78306e2f14f9",
} as const;
it.layer(Sqlite.layerMemory)("release schema", (it) =>
  it.effect("matches the complete final fresh catalog and application seeds", () =>
    Effect.gen(function* () {
      const sql = yield* Sql.SqlClient;
      for (const kind of ["table", "index", "trigger"] as const) {
        const rows = yield* sql<{
          name: string;
          tbl_name: string;
          sql: string | null;
        }>`SELECT name,tbl_name,sql FROM sqlite_schema WHERE type=${kind} ORDER BY name`;
        expect(hash(JSON.stringify(rows.map((r) => [r.name, r.tbl_name, r.sql])))).toBe(
          oldDdlHash[kind],
        );
      }
      expect(yield* sql`PRAGMA foreign_key_check`).toEqual([]);
      expect(yield* sql`SELECT * FROM exodus_source_change_counter`).toEqual([
        { id: 1, next_seq: 0 },
      ]);
      expect(yield* sql`SELECT * FROM sqlite_sequence`).toEqual([
        { name: "exodus_observation_changes", seq: 0 },
      ]);
      const [meta] = yield* sql`SELECT * FROM orchestration_v2_projection_metadata`;
      expect(meta).toMatchObject({
        projection_name: "thread-projections",
        schema_version: 1,
        last_sequence: 0,
        updated_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      });
      expect(yield* runMigrations()).toEqual([]);
    }),
  ),
);

const dirSnapshot = (dir: string) =>
  Object.fromEntries(
    NodeFS.readdirSync(dir)
      .sort()
      .map((n) => [n, hash(NodeFS.readFileSync(NodePath.join(dir, n)))]),
  );
it.effect(
  "rejects old, foreign, and orphaned state before opening a writer or touching sidecars",
  () =>
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-format-"));
      try {
        for (const name of [
          "EngineBaseline",
          "EngineBaselineV2",
          "none",
          "foreign",
          "wal",
          "empty-with-sidecar",
          "closed EX01 unknown #",
        ]) {
          const p = NodePath.join(dir, name + ".sqlite");
          let open: NodeSqlite.DatabaseSync | undefined;
          try {
            if (name === "empty-with-sidecar") {
              NodeFS.writeFileSync(p, "");
              NodeFS.writeFileSync(p + "-wal", "ordinary fixture");
            } else {
              open = new NodeSqlite.DatabaseSync(p);
              if (name === "wal" || name === "closed EX01 unknown #")
                open.exec("PRAGMA journal_mode=WAL;");
              if (name === "closed EX01 unknown #")
                open.exec(`PRAGMA application_id=${RELEASE_APPLICATION_ID}`);
              open.exec(
                "CREATE TABLE ordinary_note(body TEXT); INSERT INTO ordinary_note VALUES('ordinary fixture');",
              );
              if (name !== "none" && name !== "foreign") {
                open.exec(
                  "CREATE TABLE effect_sql_migrations (migration_id INTEGER PRIMARY KEY,name TEXT);",
                );
                open.prepare("INSERT INTO effect_sql_migrations VALUES(1, ?)").run(name);
              }
              if (name !== "wal") {
                open.close();
                open = undefined;
              }
            }
            const before = dirSnapshot(dir);
            const refused = yield* Effect.void.pipe(
              Effect.provide(Sqlite.layerFromPath(p)),
              Effect.result,
            );
            expect(refused._tag).toBe("Failure");
            expect(profileDatabaseIncompatibility(p)).toMatch(/new Exodus profile/);
            expect(dirSnapshot(dir)).toEqual(before);
          } finally {
            open?.close();
          }
        }
      } finally {
        NodeFS.rmSync(dir, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "reopens the canonical profile, retains a real database write and accepts a valid snapshot",
  () =>
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-release-"));
      const p = NodePath.join(dir, "state.sqlite");
      try {
        const testDb = () => Sqlite.layerFromPath(p);
        yield* Sql.SqlClient.use(
          (sql) => sql`UPDATE exodus_source_change_counter SET next_seq=23 WHERE id=1`,
        ).pipe(Effect.provide(testDb()));
        expect(inspectDatabaseFormat(p)).toBe("release");
        expect(profileDatabaseIncompatibility(p, true)).toBeUndefined();
        const result = yield* Sql.SqlClient.use(
          (sql) => sql`SELECT next_seq FROM exodus_source_change_counter WHERE id=1`,
        ).pipe(Effect.provide(testDb()));
        expect(result).toEqual([{ next_seq: 23 }]);
        const db = new NodeSqlite.DatabaseSync(p);
        try {
          expect(Number(db.prepare("PRAGMA application_id").get()?.application_id)).toBe(
            RELEASE_APPLICATION_ID,
          );
          const ledger = db
            .prepare("SELECT migration_id,name FROM effect_sql_migrations ORDER BY migration_id")
            .all();
          expect(ledger.map((r) => [r.migration_id, r.name])).toEqual(migrationManifest);
          const snapshot = NodePath.join(dir, "archive.sqlite");
          db.prepare("VACUUM INTO ?").run(snapshot);
          expect(profileDatabaseIncompatibility(snapshot, true)).toBeUndefined();
          db.exec(
            "PRAGMA journal_mode=WAL; INSERT INTO effect_sql_migrations(migration_id,name) VALUES (99,'FutureRelease');",
          );
          expect(profileDatabaseIncompatibility(p, true)).toContain("99_FutureRelease");
        } finally {
          db.close();
        }
      } finally {
        NodeFS.rmSync(dir, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(NodeServices.layer)),
);
