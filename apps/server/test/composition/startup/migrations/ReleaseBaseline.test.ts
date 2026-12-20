// @effect-diagnostics nodeBuiltinImport:off - test reads raw DB/sidecar bytes independently of the production SQLite layer.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Sql from "effect/sql/SqlClient";
import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import {
  migrationManifest,
  runMigrations,
} from "../../../../src/composition/startup/migrations/Migrations.ts";
import { makeShellRowQueries } from "../../../../src/execution/engine/projection/shell/shellRowQueries.ts";
import {
  profileDatabaseIncompatibility,
  inspectDatabaseFormat,
  RELEASE_APPLICATION_ID,
  SUPERSEDED_RELEASE_APPLICATION_ID,
} from "../../../../src/platform/sqlite/releaseDatabaseFormat.ts";

const hash = (value: string | Buffer) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");
const expectedCatalog = JSON.parse(
  NodeFS.readFileSync(NodePath.join(import.meta.dirname, "releaseBaselineSchema.json"), "utf8"),
) as ReadonlyArray<{
  readonly type: string;
  readonly name: string;
  readonly tbl_name: string;
  readonly sql: string | null;
}>;
it.layer(Sqlite.layerMemory)("release schema", (it) => {
  it.effect("installs the folded baseline catalog, seeds, and EX02 format header", () =>
    Effect.gen(function* () {
      const sql = yield* Sql.SqlClient;
      expect(
        yield* sql`SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name`,
      ).toEqual(expectedCatalog);
      expect(
        (yield* sql<{ application_id: number }>`PRAGMA application_id`)[0]?.application_id,
      ).toBe(RELEASE_APPLICATION_ID);
      expect(
        (yield* sql<{ id: number; name: string }>`
          SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id
        `).map(({ id, name }) => [id, name]),
      ).toEqual(migrationManifest);
      expect(yield* sql`SELECT * FROM exodus_source_change_counter`).toEqual([
        { id: 1, next_seq: 0 },
      ]);
      expect(yield* sql`SELECT * FROM sqlite_sequence`).toEqual([
        { name: "exodus_observation_changes", seq: 0 },
      ]);
      const [meta] = yield* sql`SELECT * FROM exodus_event_progress`;
      expect(meta).toMatchObject({
        singleton: 1,
        schema_version: 1,
        projected_through: 0,
        prune_mark: null,
        marked_at: null,
        pruned_through: null,
      });
      expect(yield* sql`SELECT owner, length(subject_id) AS n FROM exodus_local_subject`).toEqual([
        { owner: "user", n: 32 },
      ]);
      expect(yield* sql`PRAGMA foreign_key_list(exodus_external_collection_health)`).toEqual([
        expect.objectContaining({
          table: "exodus_observation_subscriptions",
          from: "subscription_id",
          to: "subscription_id",
          on_delete: "CASCADE",
        }),
      ]);
      expect(yield* sql`PRAGMA foreign_key_check`).toEqual([]);
      expect(yield* runMigrations()).toEqual([]);
    }),
  );

  it.effect("indexes checkpoint state from the record and rejects mismatched identities", () =>
    Effect.gen(function* () {
      const sql = yield* Sql.SqlClient;
      const payload = JSON.stringify({
        id: "snapshot",
        scopeId: "repo",
        threadId: "thread",
        nodeId: "root",
        runId: null,
        ordinalWithinScope: 0,
        appRunOrdinal: null,
        status: "ready",
      });
      const insert = (id: string) => sql`
        INSERT INTO exodus_checkpoints (checkpoint_id, payload_json) VALUES (${id}, ${payload})
      `;
      yield* insert("snapshot");
      yield* sql`UPDATE exodus_checkpoints SET payload_json = json_set(payload_json, '$.status', 'stale') WHERE checkpoint_id = 'snapshot'`;
      expect(
        yield* sql`SELECT status, run_id FROM exodus_checkpoints WHERE thread_id = 'thread' AND scope_id = 'repo' AND ordinal_within_scope = 0`,
      ).toEqual([{ status: "stale", run_id: null }]);
      yield* sql`DELETE FROM exodus_checkpoints WHERE checkpoint_id = 'snapshot'`;
      expect((yield* Effect.exit(insert("other")))._tag).toBe("Failure");
    }),
  );

  it.effect(
    "indexes message text without parsing JSON or cascading writes on turn item batches",
    () =>
      Effect.gen(function* () {
        const sql = yield* Sql.SqlClient;
        const triggers = yield* sql<{ sql: string }>`
          SELECT sql FROM sqlite_schema WHERE type = 'trigger'
            AND tbl_name = 'exodus_messages' AND name GLOB 'exodus_message_search_*'
        `;
        expect(triggers).toHaveLength(3);
        for (const { sql: ddl } of triggers) {
          expect(ddl.toLowerCase()).not.toContain("json_extract");
        }
        const droppedTables = yield* sql<{ readonly name: string }>`
          SELECT name
          FROM sqlite_schema
          WHERE type = 'table'
            AND name IN (
              'orchestration_v2_projection_metadata',
              'orchestration_v2_projection_plans',
              'orchestration_v2_projection_checkpoint_scopes',
              'orchestration_v2_projection_checkpoints',
              'projection_projects',
              'orchestration_v2_turn_item_positions',
              'orchestration_v2_projection_context_handoffs',
              'orchestration_v2_projection_context_transfers',
              'orchestration_v2_projection_turn_item_counts',
              'orchestration_v2_projection_thread_item_counts'
            )
        `;
        expect(droppedTables).toEqual([]);

        const threadId = ThreadId.make("thread:batch-counts");
        const now = "2026-09-01T00:00:00.000Z";
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, payload_json
          ) VALUES (
            ${threadId}, 'project:1', 'Batch Counts', 'pi', 'full-access', 'default',
            ${now}, ${now}, '{}'
          )
        `;
        yield* sql`
          INSERT INTO exodus_runs (
            run_id, thread_id, ordinal, provider, status, requested_at, payload_json
          ) VALUES
            ('run-completed', ${threadId}, 1, 'pi', 'completed', ${now}, '{}'),
            ('run-queued', ${threadId}, 2, 'pi', 'queued', ${now}, '{}')
        `;

        const [beforeRow] = yield* sql<{ readonly n: number }>`SELECT total_changes() AS n`;
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json
          ) VALUES
            ('item-1', ${threadId}, 'run-completed', 1, 'user_message', 'completed', ${now}, '{"inputIntent":"prompt"}'),
            ('item-2', ${threadId}, 'run-completed', 2, 'assistant_message', 'completed', ${now}, '{}'),
            ('item-3', ${threadId}, 'run-queued', 3, 'user_message', 'pending', ${now}, '{"inputIntent":"prompt"}'),
            ('item-4', ${threadId}, 'run-queued', 4, 'user_message', 'pending', ${now}, '{"inputIntent":"queued_turn"}'),
            ('item-5', ${threadId}, NULL, 5, 'user_message', 'completed', ${now}, '{}')
        `;
        const [afterRow] = yield* sql<{ readonly n: number }>`SELECT total_changes() AS n`;
        // Five inserted turn items must perform zero cascading trigger writes.
        expect((afterRow?.n ?? 0) - (beforeRow?.n ?? 0)).toBe(5);

        const queries = makeShellRowQueries(sql);
        const runCounts = yield* queries.selectShellRunItemCounts([threadId]);
        expect(
          runCounts
            .map((row) => ({ runId: row.run_id, itemCount: row.item_count }))
            .toSorted((a, b) => a.runId.localeCompare(b.runId)),
        ).toEqual([
          { runId: "run-completed", itemCount: 2 },
          { runId: "run-queued", itemCount: 1 },
        ]);
        const shellCounts = yield* queries.selectShellItemCounts([threadId]);
        expect(shellCounts).toEqual([
          {
            thread_id: threadId,
            item_count: 4,
            runless_item_count: 1,
          },
        ]);
      }),
  );
});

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
          "EX01",
          "ExodusV010",
          "ExodusV010DomainEvents",
          "ExodusV010CommandReceipts",
          "ExodusV010EffectOutbox",
          "ExodusV010HandoffEvidence",
          "ExodusV010EventProgress",
          "ExodusV010ExecutionRecords",
          "ExodusV010WorkspaceCheckpoints",
          "ExodusV010RuntimeSessions",
          "closed EX02 unknown #",
        ]) {
          const p = NodePath.join(dir, name + ".sqlite");
          let open: NodeSqlite.DatabaseSync | undefined;
          try {
            if (name === "empty-with-sidecar") {
              NodeFS.writeFileSync(p, "");
              NodeFS.writeFileSync(p + "-wal", "ordinary fixture");
            } else {
              open = new NodeSqlite.DatabaseSync(p);
              if (name === "wal" || name === "closed EX02 unknown #")
                open.exec("PRAGMA journal_mode=WAL;");
              if (name === "EX01")
                open.exec(`PRAGMA application_id=${SUPERSEDED_RELEASE_APPLICATION_ID}`);
              if (name === "closed EX02 unknown #" || name.startsWith("ExodusV010"))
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
          const superseded = NodePath.join(dir, "ex01-archive.sqlite");
          db.prepare("VACUUM INTO ?").run(superseded);
          {
            using old = new NodeSqlite.DatabaseSync(superseded);
            old.exec(`PRAGMA application_id=${SUPERSEDED_RELEASE_APPLICATION_ID}`);
          }
          expect(profileDatabaseIncompatibility(superseded, true)).toMatch(/new Exodus profile/);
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
