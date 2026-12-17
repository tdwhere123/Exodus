// @effect-diagnostics nodeBuiltinImport:off - test reads raw DB/sidecar bytes independently of the production SQLite layer.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Sql from "effect/sql/SqlClient";
import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import {
  migrationManifest,
  runMigrations,
} from "../../../../src/composition/startup/migrations/Migrations.ts";
import { engineTrigger1Ddl } from "../../../../src/composition/startup/migrations/v010/engine/engineTrigger1.ts";
import { makeShellRowQueries } from "../../../../src/execution/engine/projection/shell/shellRowQueries.ts";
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
  table: "254acf5959f683aff238971da31616383caead85f1a982a9d032f72d059a84a3",
  index: "030cf48e8a0e0b68e4d031aa8f1ef89a5999bb8d0f42c5084fd100bc53a5c638",
  trigger: "2d2d9db068b768abd3ddecf52ad9de45790bf938b852a30e028535fe91a14c17",
} as const;
it.layer(Sqlite.layerMemory)("release schema", (it) => {
  it.effect(
    "preserves the preview catalog and upgrades it to the same schema as a fresh installation",
    () =>
      Effect.gen(function* () {
        const sql = yield* Sql.SqlClient;
        const upgraded = yield* Effect.gen(function* () {
          const db = yield* Sql.SqlClient;
          yield* db`PRAGMA foreign_keys = ON`;
          // The reference catalog includes the five additive tables through InboxNotificationArchive.
          expect(yield* runMigrations({ toMigrationInclusive: 6 })).toEqual(
            migrationManifest.slice(0, 6),
          );
          const addedTables = new Set([
            "exodus_external_collection_health",
            "exodus_external_mcp_grants",
            "exodus_external_mcp_servers",
            "exodus_inbox_notification_archive",
            "exodus_managed_skills",
          ]);
          for (const kind of ["table", "index", "trigger"] as const) {
            const rows = yield* db<{
              name: string;
              tbl_name: string;
              sql: string | null;
            }>`SELECT name,tbl_name,sql FROM sqlite_schema WHERE type=${kind} ORDER BY name`;
            const added = rows.filter(({ tbl_name }) => addedTables.has(tbl_name));
            expect(added.map(({ name }) => name)).toEqual(
              kind === "table"
                ? [...addedTables]
                : kind === "index"
                  ? [
                      "idx_exodus_inbox_notification_archived",
                      ...[...addedTables].map((table) => `sqlite_autoindex_${table}_1`),
                      "sqlite_autoindex_exodus_managed_skills_2",
                    ]
                  : [],
            );
            const baseline = rows.filter(({ tbl_name }) => !addedTables.has(tbl_name));
            const legacyRows = baseline.map((row) => {
              if (kind === "table" && row.name === "auth_sessions") {
                const desktopOwnerColumn = `, desktop_bootstrap_attested INTEGER NOT NULL DEFAULT 0
    CHECK (
      desktop_bootstrap_attested IN (0, 1)
      AND (
        desktop_bootstrap_attested = 0
        OR (subject = 'desktop-bootstrap' AND method = 'bearer-access-token' AND proof_key_thumbprint IS NULL)
      )
    )`;
                expect(row.sql).toContain(desktopOwnerColumn);
                return [row.name, row.tbl_name, row.sql?.replace(desktopOwnerColumn, "")];
              }
              if (kind !== "table" || row.name !== "exodus_external_accounts") {
                return [row.name, row.tbl_name, row.sql];
              }
              // SQLite inserts the additive column before the table's existing CHECKs.
              const identityColumn = ` gmail_identity_hash TEXT
    CHECK (gmail_identity_hash IS NULL OR
      (connector_kind = 'google-gmail' AND length(gmail_identity_hash) = 96
        AND gmail_identity_hash NOT GLOB '*[^a-f0-9]*')),`;
              expect(row.sql).toContain(identityColumn);
              return [row.name, row.tbl_name, row.sql?.replace(identityColumn, "")];
            });
            expect(hash(JSON.stringify(legacyRows))).toBe(oldDdlHash[kind]);
          }
          expect(yield* runMigrations()).toEqual(migrationManifest.slice(6));
          return yield* db`SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name`;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })));
        expect(
          yield* sql`SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name`,
        ).toEqual(upgraded);
        expect(yield* sql`PRAGMA foreign_key_list(exodus_external_collection_health)`).toEqual([
          expect.objectContaining({
            table: "exodus_observation_subscriptions",
            from: "subscription_id",
            to: "subscription_id",
            on_delete: "CASCADE",
          }),
        ]);
        expect(yield* sql`SELECT * FROM exodus_external_collection_health`).toEqual([]);
        expect(yield* sql`SELECT * FROM exodus_external_mcp_servers`).toEqual([]);
        expect(yield* sql`SELECT * FROM exodus_external_mcp_grants`).toEqual([]);
        expect(yield* sql`SELECT * FROM exodus_managed_skills`).toEqual([]);
        expect(yield* sql`SELECT * FROM exodus_inbox_notification_archive`).toEqual([]);
        const archiveForeignKeys = yield* sql<{ table: string; from: string; on_delete: string }>`
        PRAGMA foreign_key_list(exodus_inbox_notification_archive)
      `;
        expect(
          archiveForeignKeys.map(({ table, from, on_delete }) => [table, from, on_delete]).sort(),
        ).toEqual([
          ["exodus_observation_deliveries", "delivery_id", "CASCADE"],
          ["exodus_observation_events", "event_id", "CASCADE"],
          ["exodus_source_refs", "source_id", "CASCADE"],
        ]);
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
  );

  it.effect(
    "keeps engine triggers free of json_extract and avoids cascading writes on turn item batches",
    () =>
      Effect.gen(function* () {
        const sql = yield* Sql.SqlClient;
        expect(engineTrigger1Ddl.length).toBeLessThanOrEqual(3);
        for (const ddl of engineTrigger1Ddl) {
          expect(ddl.toLowerCase()).not.toContain("json_extract");
        }
        const droppedTables = yield* sql<{ readonly name: string }>`
          SELECT name
          FROM sqlite_schema
          WHERE type = 'table'
            AND name IN (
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
          INSERT INTO orchestration_v2_projection_runs (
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
