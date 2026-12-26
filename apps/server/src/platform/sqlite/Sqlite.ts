import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";

import { hasPendingRestore } from "./backup/restoreInstall.ts";
import {
  differentProfileMessage,
  profileDatabaseIncompatibility,
  RELEASE_APPLICATION_ID,
} from "./releaseDatabaseFormat.ts";
import * as ServerConfig from "../config/ServerConfig.ts";
import {
  DatabaseOwnershipLock,
  DatabaseOwnershipLockError,
  ServerOwnsDatabaseError,
  SqliteMigrator,
} from "./SqliteMigrationSupport.ts";

export {
  DatabaseOwnershipLockError,
  ServerOwnsDatabaseError,
  SqliteMigrator,
  DatabaseOwnershipLock,
};

const WAL_SIZE_LIMIT_BYTES = 128 * 1024 * 1024;
const WAL_AUTOCHECKPOINT_FRAMES = 1000;

// SQLITE_CORRUPT and SQLITE_NOTADB; node:sqlite reports extended codes whose low byte is the primary code.
const DAMAGED_SQLITE_CODES = new Set([11, 26]);

const isDamagedDatabase = (error: SqlError.SqlError): boolean => {
  const seen = new Set<unknown>();
  let cause: unknown = error.cause;
  while (Predicate.isObject(cause) && !seen.has(cause)) {
    seen.add(cause);
    if (typeof cause.errcode === "number" && DAMAGED_SQLITE_CODES.has(cause.errcode & 0xff)) {
      return true;
    }
    cause = cause.cause;
  }
  return false;
};

// Keeps the SqlError type so callers' error channels do not change; the original stays as the cause.
const damagedDatabaseError = (dbPath: string, cause: SqlError.SqlError) =>
  new SqlError.SqlError({
    reason: new SqlError.UnknownError({
      cause,
      operation: "open",
      message: `The Exodus database at ${dbPath} is damaged or is not a SQLite database, so Exodus cannot start. To recover, quit Exodus, then move that file and any -wal and -shm files next to it out of the folder, or replace them with a backup. Exodus creates a new database on the next start.`,
    }),
  });

const runMigrationsFromContext = Effect.fn("SqlitePersistence.runMigrations")(function* () {
  const migrator = yield* SqliteMigrator;
  if (migrator === undefined) {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: "SqliteMigrator is not provided or registered.",
    });
  }
  return yield* migrator.runMigrations();
});

// CLI commands open the server's database from another process; migrating behind its owner changes the schema it runs on.
const runMigrationsAsOwner = Effect.fn("SqlitePersistence.runMigrationsAsOwner")(function* () {
  const migrator = yield* SqliteMigrator;
  if (migrator === undefined) {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: "SqliteMigrator is not provided or registered.",
    });
  }
  // With nothing pending, runMigrations only validates the recorded history and writes nothing.
  if (!(yield* migrator.hasPendingMigrations)) return yield* migrator.runMigrations();
  const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
  const acquireOwnershipLock = yield* DatabaseOwnershipLock;
  if (acquireOwnershipLock !== undefined) {
    yield* acquireOwnershipLock(serverRuntimeStatePath);
  }
  yield* migrator.runMigrations();
}, Effect.scoped);

const makeLayerSetup = <E, R>(migrate: Effect.Effect<unknown, E, R>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // CLI and server write from separate processes; wait rather than fail with SQLITE_BUSY.
      yield* sql`PRAGMA busy_timeout = 5000;`;
      yield* sql`PRAGMA foreign_keys = ON;`;
      // Existing databases need doctor's offline VACUUM to add pointer maps for this mode.
      const tables = yield* sql<{
        readonly count: number;
      }>`SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'table'`;
      if (tables[0]?.count === 0) {
        yield* sql`PRAGMA auto_vacuum = INCREMENTAL;`;
        // Commit the identity to the main header BEFORE enabling WAL, so crash recovery can
        // recognize this release even when the ledger is still only in the write-ahead log.
        yield* sql.unsafe(`PRAGMA application_id = ${RELEASE_APPLICATION_ID}`);
      } else {
        const [row] = yield* sql<{ application_id: number }>`PRAGMA application_id`;
        if (row?.application_id !== RELEASE_APPLICATION_ID)
          return yield* new Migrator.MigrationError({
            kind: "BadState",
            message: differentProfileMessage,
          });
      }
      yield* sql`PRAGMA journal_mode = WAL;`;
      yield* sql.unsafe(`PRAGMA wal_autocheckpoint = ${WAL_AUTOCHECKPOINT_FRAMES};`);
      // FULL fsyncs every event commit; NORMAL syncs only at WAL checkpoints.
      // App crashes lose nothing; OS crashes or power loss can roll back post-checkpoint commits without corruption.
      yield* sql`PRAGMA synchronous = NORMAL;`;
      // macOS fsync misses drive caches; F_FULLFSYNC flushes them at checkpoints and is ignored elsewhere.
      yield* sql`PRAGMA checkpoint_fullfsync = ON;`;
      // Keep statement journals and sort spills off the disk.
      // Large statements and open savepoints can increase peak memory use.
      yield* sql`PRAGMA temp_store = MEMORY;`;
      // PASSIVE checkpoints retain peak WAL size until the last connection closes.
      yield* sql.unsafe(`PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES};`);
      yield* migrate;
      // Collecting stats scans every page, and stale small-table stats cause scans after growth; use indexes by default.
      // Connections cache stats; reload after deleting them.
      const statTables = yield* sql`SELECT 1 FROM sqlite_schema WHERE name = 'sqlite_stat1'`;
      if (statTables.length > 0) {
        yield* sql`DELETE FROM sqlite_stat1;`;
        yield* sql`ANALYZE sqlite_schema;`;
      }
    }).pipe(Effect.withSpan("Sqlite.setup")),
  );

const layerSetup = makeLayerSetup(runMigrationsFromContext());

const makeLayerFromPath = <E, R>(makeSetup: (dbPath: string) => Layer.Layer<never, E, R>) =>
  Effect.fn("makeSqlitePersistenceLive")(function* (dbPath: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const incompatibility = profileDatabaseIncompatibility(dbPath);
    if (incompatibility !== undefined)
      return yield* new SqlError.SqlError({
        reason: new SqlError.UnknownError({
          cause: incompatibility,
          operation: "open",
          message: dbPath + ": " + incompatibility,
        }),
      });
    yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });

    return Layer.provideMerge(
      makeSetup(dbPath),
      NodeSqliteClient.layer({
        filename: dbPath,
        readOnlyPool: true,
        // A slow disk then delays writes instead of freezing every client.
        writerWorker: true,
        spanAttributes: {
          "db.name": path.basename(dbPath),
          "service.name": "t3code-server",
        },
      }),
    ).pipe(
      Layer.catchTag("SqlError", (error) =>
        Layer.effect(
          SqlClient.SqlClient,
          Effect.fail(
            SqlError.isSqlError(error) && isDamagedDatabase(error)
              ? damagedDatabaseError(dbPath, error)
              : error,
          ),
        ),
      ),
    );
  }, Layer.unwrap);

export const layerFromPath = makeLayerFromPath(() => layerSetup);

export const layerMemory = Layer.provideMerge(
  layerSetup,
  NodeSqliteClient.layer({ filename: ":memory:" }),
);

const makeLayerConfig = <E, R>(
  fromPath: (dbPath: string) => Layer.Layer<SqlClient.SqlClient, E, R>,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { baseDir, dbPath } = yield* ServerConfig.ServerConfig;
      // A CLI reader may not own this home. Only server startup or offline restore can replay the journal.
      yield* Effect.tryPromise({
        try: async () => {
          if (await hasPendingRestore(baseDir)) {
            throw new Error("An Exodus restore is unfinished.");
          }
        },
        catch: (cause) =>
          new SqlError.SqlError({
            reason: new SqlError.UnknownError({
              cause,
              operation: "open",
              message:
                "Cannot verify restore completion. Start the Exodus server to recover before opening the database.",
            }),
          }),
      });
      return fromPath(dbPath);
    }),
  );

export const layerConfig = makeLayerConfig(layerFromPath);

/** For CLI commands: pending migrations run only while no server owns the data directory. */
export const layerCliConfig = makeLayerConfig(
  makeLayerFromPath(() => makeLayerSetup(runMigrationsAsOwner())),
);
