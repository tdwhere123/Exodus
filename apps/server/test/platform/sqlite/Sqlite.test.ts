// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import type * as NodeWorkerThreads from "node:worker_threads";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as ProcessRunner from "../../../src/platform/process/processRunner.ts";
import * as ServerOwnership from "../../../src/host/connection/service/serverOwnership.ts";
import {
  layerSqliteMigrator,
  migrationManifest,
  runMigrations,
} from "../../../src/composition/startup/migrations/Migrations.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import { createInstallJournalRoot } from "../../../src/platform/sqlite/backup/restoreInstall.ts";

const workerData = vi.hoisted((): Array<unknown> => []);

vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeWorkerThreads>();
  class RecordedWorker extends actual.Worker {
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super(...args);
      workerData.push(args[1]?.workerData);
    }
  }
  return { ...actual, Worker: RecordedWorker };
});

// Linux names an open, already-deleted file "<path> (deleted)" in /proc/self/fd.
// SQLite names its temp files "etilqs_*" and, without TMPDIR, puts them in
// /var/tmp while os.tmpdir() is /tmp, so match the name, not the directory.
const openDeletedTempFiles = () =>
  NodeFS.readdirSync("/proc/self/fd").flatMap((fd) => {
    try {
      const target = NodeFS.readlinkSync(`/proc/self/fd/${fd}`);
      return target.includes("/etilqs_") && target.endsWith(" (deleted)") ? [target] : [];
    } catch {
      return [];
    }
  });

it.effect.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "keeps a write transaction's statement journal off the temp directory",
  () => {
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sqlite-temp-"));
    const persistence = SqlitePersistence.layerFromPath(
      NodePath.join(tempDir, "state.sqlite"),
    ).pipe(Layer.provide(NodeServices.layer));

    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE journal_probe(id INTEGER PRIMARY KEY, payload TEXT NOT NULL)`;
      for (let id = 0; id < 64; id++) {
        yield* sql`INSERT INTO journal_probe VALUES (${id}, ${"x".repeat(4096)})`;
      }
      const before = new Set(openDeletedTempFiles());
      const opened = yield* sql.withTransaction(
        Effect.gen(function* () {
          // A multi-row update can fail halfway, so SQLite journals every page
          // it changes, here well past the 64 KiB it holds in memory by default.
          yield* sql`UPDATE journal_probe SET payload = payload || 'y'`;
          return openDeletedTempFiles().filter((target) => !before.has(target));
        }),
      );
      assert.deepEqual(opened, []);
    }).pipe(
      Effect.provide(persistence),
      Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
    );
  },
);

it.effect("drops planner statistics a database already has", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sqlite-stats-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");
  const persistence = () =>
    SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer));

  return Effect.gen(function* () {
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE walk_probe(node_id TEXT PRIMARY KEY, parent_node_id TEXT)`;
      yield* sql`INSERT INTO walk_probe VALUES ('node-1', NULL), ('node-2', 'node-1')`;
      yield* sql`ANALYZE walk_probe`;
    }).pipe(Effect.provide(persistence()));

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const stats = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM sqlite_stat1
      `;
      assert.equal(stats[0]?.count, 0);
      // A connection still using the old stats scans the table at each step.
      const plan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        WITH RECURSIVE retained(node_id) AS (
          SELECT 'node-2'
          UNION
          SELECT parent.parent_node_id FROM walk_probe AS parent
          INNER JOIN retained ON parent.node_id = retained.node_id
        )
        SELECT node_id FROM retained
      `;
      assert.include(
        plan.map((row) => row.detail),
        "SEARCH parent USING INDEX sqlite_autoindex_walk_probe_1 (node_id=?)",
      );
    }).pipe(Effect.provide(persistence()));
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

it.effect("reopens the release database on a read-write worker connection", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sqlite-upgrade-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");

  return Effect.gen(function* () {
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA journal_mode = WAL;`;
      yield* runMigrations({ toMigrationInclusive: 1 });
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
    const startedBefore = workerData.length;

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        rows.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
    }).pipe(
      Effect.provide(
        SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
      ),
    );
    assert.deepEqual(workerData.slice(startedBefore), [
      {
        filename: dbPath,
        readOnly: false,
        allowExtension: false,
        prepareCacheSize: 200,
      },
    ]);
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

it.effect("configures wal_autocheckpoint and preserves external read snapshot consistency", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sqlite-wal-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");
  const persistence = SqlitePersistence.layerFromPath(dbPath).pipe(
    Layer.provide(layerSqliteMigrator),
    Layer.provide(NodeServices.layer),
  );

  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [autocheckpoint] = yield* sql<{ readonly wal_autocheckpoint: number }>`
      PRAGMA wal_autocheckpoint
    `;
    assert.equal(autocheckpoint?.wal_autocheckpoint, 1000);

    yield* sql`CREATE TABLE wal_probe (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)`;
    yield* sql`INSERT INTO wal_probe VALUES (1, 'committed')`;

    const outside = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    try {
      outside.exec("BEGIN");
      assert.equal(
        (outside.prepare("SELECT COUNT(*) AS count FROM wal_probe").get() as { count: number })
          .count,
        1,
      );

      yield* sql.unsafe("PRAGMA wal_autocheckpoint = 8");
      const chunk = "x".repeat(4096);
      for (let id = 2; id <= 30; id++) {
        yield* sql`INSERT INTO wal_probe VALUES (${id}, ${chunk})`;
      }
      // Snapshot isolation hides post-BEGIN commits from the external reader while writes proceed.
      assert.equal(
        (outside.prepare("SELECT COUNT(*) AS count FROM wal_probe").get() as { count: number })
          .count,
        1,
      );
      outside.exec("COMMIT");

      const checkpointed = yield* sql<{
        readonly busy: number;
        readonly log: number;
        readonly checkpointed: number;
      }>`
        PRAGMA wal_checkpoint(PASSIVE)
      `;
      assert.equal(checkpointed[0]?.busy, 0);
      assert.equal(
        (outside.prepare("SELECT COUNT(*) AS count FROM wal_probe").get() as { count: number })
          .count,
        30,
      );
    } finally {
      outside.close();
    }
  }).pipe(
    Effect.provide(persistence),
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

it.effect("recovers committed rows and receipts after abrupt SIGKILL of the writer process", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sqlite-crash-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");
  const persistence = () =>
    SqlitePersistence.layerFromPath(dbPath).pipe(
      Layer.provide(layerSqliteMigrator),
      Layer.provide(NodeServices.layer),
    );

  return Effect.gen(function* () {
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE crash_items (id TEXT PRIMARY KEY, value TEXT NOT NULL)`;
      yield* sql`CREATE TABLE crash_receipts (command_id TEXT PRIMARY KEY, status TEXT NOT NULL)`;
    }).pipe(Effect.provide(persistence()));

    const ready = yield* Deferred.make<void>();
    const exited = yield* Deferred.make<void>();
    const workerScript = `
      const { DatabaseSync } = require("node:sqlite");
      const { workerData, parentPort } = require("node:worker_threads");
      const db = new DatabaseSync(workerData.dbPath);
      db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA wal_autocheckpoint = 1000;");
      db.exec("BEGIN IMMEDIATE; INSERT INTO crash_items VALUES ('k1', 'committed'); INSERT INTO crash_receipts VALUES ('cmd-1', 'accepted'); COMMIT;");
      db.exec("BEGIN IMMEDIATE; INSERT INTO crash_items VALUES ('k2', 'uncommitted'); INSERT INTO crash_receipts VALUES ('cmd-2', 'pending');");
      parentPort.postMessage("ready");
    `;
    const childScript = `
      const { Worker } = require("node:worker_threads");
      const w = new Worker(${JSON.stringify(workerScript)}, { eval: true, workerData: { dbPath: process.argv[1] } });
      w.on("message", (m) => { if (m === "ready") process.stdout.write("ready\\n"); });
      w.on("error", (err) => { process.stderr.write(String(err) + "\\n"); process.exit(1); });
      setInterval(() => {}, 1 << 30);
    `;
    const child = NodeChildProcess.spawn(process.execPath, ["-e", childScript, dbPath], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => {
      if (String(chunk).includes("ready")) Deferred.doneUnsafe(ready, Effect.void);
    });
    child.once("exit", (code) => {
      if (code !== null && code !== 0) {
        Deferred.doneUnsafe(ready, Effect.die(new Error(`crash fixture exited early: ${code}`)));
      }
      Deferred.doneUnsafe(exited, Effect.void);
    });
    yield* Effect.ensuring(
      Effect.gen(function* () {
        yield* Deferred.await(ready);
        child.kill("SIGKILL");
        yield* Deferred.await(exited);
      }),
      Effect.sync(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }),
    );

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const [integrity] = yield* sql<{ readonly integrity_check: string }>`
        PRAGMA integrity_check
      `;
      assert.equal(integrity?.integrity_check, "ok");
      const items = yield* sql<{ readonly id: string; readonly value: string }>`
        SELECT id, value FROM crash_items ORDER BY id
      `.pipe(NodeSqliteClient.readOnly);
      const receipts = yield* sql<{ readonly command_id: string; readonly status: string }>`
        SELECT command_id, status FROM crash_receipts ORDER BY command_id
      `.pipe(NodeSqliteClient.readOnly);
      assert.deepStrictEqual(items, [{ id: "k1", value: "committed" }]);
      assert.deepStrictEqual(receipts, [{ command_id: "cmd-1", status: "accepted" }]);
    }).pipe(Effect.provide(persistence()));
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

it.effect("names a database file that is not SQLite", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sqlite-notadb-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");
  NodeFS.writeFileSync(dbPath, "not a db\n");

  return Effect.gen(function* () {
    const opened = yield* Effect.void.pipe(
      Effect.provide(
        SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
      ),
      Effect.result,
    );

    assert.equal(opened._tag, "Failure");
    if (opened._tag === "Failure") {
      assert.isTrue(SqlError.isSqlError(opened.failure));
      assert.include(opened.failure.message, dbPath);
    }
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

const ownT3Home = Effect.fn(function* () {
  const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
  // An empty home, so no boot service installed on this machine is read.
  const home = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  yield* ServerOwnership.acquireServerOwnership(serverRuntimeStatePath).pipe(
    Effect.provide(ProcessRunner.layer),
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(HostProcess.Environment, {}),
  );
});

const migrateTo = (toMigrationInclusive?: number) =>
  Effect.gen(function* () {
    const { dbPath } = yield* ServerConfig.ServerConfig;
    yield* runMigrations({ toMigrationInclusive }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
    );
  });

const latestRecordedMigrationId = Effect.gen(function* () {
  const { dbPath } = yield* ServerConfig.ServerConfig;
  const rows = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{ readonly id: number }>`
      SELECT MAX(migration_id) AS id FROM effect_sql_migrations
    `;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
  return rows[0]?.id;
});

const layerT3Home = ServerConfig.layerTest(process.cwd(), { prefix: "t3-sqlite-cli-" });

it.effect("opens a fresh baseline beside a pre-release legacy database", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { dbPath } = yield* ServerConfig.ServerConfig;
    const oldDatabase = path.join(path.dirname(dbPath), "state.sqlite");
    yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });
    yield* fs.writeFileString(oldDatabase, "legacy test data");

    yield* Effect.void.pipe(Effect.provide(SqlitePersistence.layerConfig));

    assert.equal(yield* latestRecordedMigrationId, migrationManifest.at(-1)?.[0]);
    assert.equal(yield* fs.readFileString(oldDatabase), "legacy test data");
  }).pipe(Effect.provide(Layer.provideMerge(layerT3Home, NodeServices.layer))),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("layerCliConfig", (it) => {
  const layerCliConfigProvided = SqlitePersistence.layerCliConfig.pipe(
    Layer.provide(Layer.merge(layerSqliteMigrator, ServerOwnership.layerDatabaseOwnershipLock)),
  );

  it.effect("refuses an interrupted install before opening or creating the database", () =>
    Effect.gen(function* () {
      const { baseDir, dbPath } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const platform = yield* HostProcess.Platform;
      const pending = yield* Effect.promise(() => createInstallJournalRoot(baseDir, platform));
      const opened = yield* Effect.void.pipe(Effect.provide(layerCliConfigProvided), Effect.result);
      assert.equal(opened._tag, "Failure");
      if (opened._tag === "Failure") assert.instanceOf(opened.failure, SqlError.SqlError);
      assert.isFalse(yield* fs.exists(dbPath));
      assert.isTrue(yield* fs.exists(pending));
    }).pipe(Effect.scoped, Effect.provide(layerT3Home)),
  );

  it.effect("does not migrate a T3 home a running server owns", () =>
    Effect.gen(function* () {
      const recorded = 0;
      yield* migrateTo(recorded);
      yield* ownT3Home();

      const opened = yield* Effect.void.pipe(Effect.provide(layerCliConfigProvided), Effect.result);

      const config = yield* ServerConfig.ServerConfig;
      const ledger = yield* SqlClient.SqlClient.use(
        (sql) => sql`SELECT 1 FROM sqlite_schema WHERE name='effect_sql_migrations'`,
      ).pipe(Effect.provide(NodeSqliteClient.layer({ filename: config.dbPath })));
      assert.deepStrictEqual(ledger, []);
      assert.equal(opened._tag, "Failure");
      if (opened._tag === "Failure") {
        assert.instanceOf(opened.failure, SqlitePersistence.ServerOwnsDatabaseError);
      }
    }).pipe(Effect.scoped, Effect.provide(layerT3Home)),
  );

  it.effect("opens a current T3 home while a running server owns it", () =>
    Effect.gen(function* () {
      yield* migrateTo();
      yield* ownT3Home();

      yield* Effect.void.pipe(Effect.provide(layerCliConfigProvided));
    }).pipe(Effect.scoped, Effect.provide(layerT3Home)),
  );
});
