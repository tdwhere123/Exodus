import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";
import {
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
} from "@exodus/shared/databaseMigrationLog";
import {
  differentProfileMessage,
  releaseMigrationManifest,
  releaseHistoryConflicts,
  RELEASE_APPLICATION_ID,
} from "../../../platform/sqlite/releaseDatabaseFormat.ts";
import {
  registerDefaultSqliteMigrator,
  SqliteMigrator,
  type SqliteMigratorContract,
} from "../../../platform/sqlite/SqliteMigrationSupport.ts";
import ExodusV010 from "./ExodusV010.ts";

export const migrationManifest = [...releaseMigrationManifest];
export const migrationHistoryConflicts = releaseHistoryConflicts;
export const BUILD_MIGRATION_HEAD = migrationManifest.at(-1)![0];
const initialize = Migrator.make({})({
  loader: Migrator.fromRecord({ "1_ExodusV010": ExodusV010 }),
});

const needsInitialization = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const objects = yield* sql<{
    name: string;
  }>`SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'`;
  if (objects.length === 0) return true;
  if (objects.some(({ name }) => name === "effect_sql_migrations")) {
    const recorded = yield* sql<{
      id: number;
      name: string;
    }>`SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id`;
    const [header] = yield* sql<{ application_id: number }>`PRAGMA application_id`;
    if (
      header?.application_id === RELEASE_APPLICATION_ID &&
      recorded.length > 0 &&
      migrationHistoryConflicts(recorded).length === 0
    ) {
      return recorded.length < migrationManifest.length;
    }
  }
  return yield* new Migrator.MigrationError({ kind: "BadState", message: differentProfileMessage });
});

export const hasPendingMigrations = needsInitialization;
export const runMigrations = Effect.fn("runMigrations")(function* (
  options: {
    readonly toMigrationInclusive?: number | undefined;
    readonly personaSeedStateDir?: string | undefined;
  } = {},
) {
  if (!(yield* needsInitialization) || (options.toMigrationInclusive ?? Infinity) < 1) return [];
  const sql = yield* SqlClient.SqlClient;
  yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  // Wrap Effect's creation of the migration ledger too: no empty ledger survives a failed baseline.
  const result = yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql.unsafe(`PRAGMA application_id = ${RELEASE_APPLICATION_ID}`);
      const result = yield* initialize;
      const broken = yield* sql`PRAGMA foreign_key_check`;
      if (broken.length)
        return yield* new Migrator.MigrationError({
          kind: "BadState",
          message: "Foreign key check failed in release baseline.",
        });
      return result;
    }),
  );
  yield* Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE);
  return result;
});
const sqliteMigrator: SqliteMigratorContract = {
  buildMigrationHead: BUILD_MIGRATION_HEAD,
  migrationHistoryConflicts,
  hasPendingMigrations,
  runMigrations,
};
registerDefaultSqliteMigrator(sqliteMigrator);
export const layerSqliteMigrator = Layer.succeed(SqliteMigrator, sqliteMigrator);
