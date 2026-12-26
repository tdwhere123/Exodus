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
import WorkLocationPolicy from "./WorkLocationPolicy.ts";
import RetireProviderTitleEffects from "./RetireProviderTitleEffects.ts";
import ProjectAccessRequestDirectory from "./ProjectAccessRequestDirectory.ts";
import NativeThreadWorkspace from "./NativeThreadWorkspace.ts";
import RoomSnapshotIndexes from "./RoomSnapshotIndexes.ts";
import UsageLedgerJournal from "./UsageLedgerJournal.ts";
import RoomAttachmentSources from "./RoomAttachmentSources.ts";
import RoomInvitations from "./RoomInvitations.ts";
import WorkbenchTrash from "./WorkbenchTrash.ts";
import RoomRecordOnly from "./RoomRecordOnly.ts";

export const migrationManifest = [...releaseMigrationManifest];
export const migrationHistoryConflicts = releaseHistoryConflicts;
export const BUILD_MIGRATION_HEAD = migrationManifest.at(-1)![0];
const loader = Migrator.fromRecord({
  [releaseMigrationManifest[0].join("_")]: ExodusV010,
  [releaseMigrationManifest[1].join("_")]: WorkLocationPolicy,
  [releaseMigrationManifest[2].join("_")]: RetireProviderTitleEffects,
  [releaseMigrationManifest[3].join("_")]: ProjectAccessRequestDirectory,
  [releaseMigrationManifest[4].join("_")]: NativeThreadWorkspace,
  [releaseMigrationManifest[5].join("_")]: RoomSnapshotIndexes,
  [releaseMigrationManifest[6].join("_")]: UsageLedgerJournal,
  [releaseMigrationManifest[7].join("_")]: RoomAttachmentSources,
  [releaseMigrationManifest[8].join("_")]: RoomInvitations,
  [releaseMigrationManifest[9].join("_")]: WorkbenchTrash,
  [releaseMigrationManifest[10].join("_")]: RoomRecordOnly,
});
const migrate = Migrator.make({});

const needsInitializationUpTo = Effect.fn("needsInitializationUpTo")(function* (target: number) {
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
      return migrationManifest.slice(recorded.length).some(([id]) => id <= target);
    }
  }
  return yield* new Migrator.MigrationError({
    kind: "BadState",
    message: differentProfileMessage,
  });
});

export const runMigrations = Effect.fn("runMigrations")(function* (
  options: {
    readonly toMigrationInclusive?: number | undefined;
    readonly personaSeedStateDir?: string | undefined;
  } = {},
) {
  const target = options.toMigrationInclusive ?? BUILD_MIGRATION_HEAD;
  if (target < 1 || !(yield* needsInitializationUpTo(target))) return [];
  const sql = yield* SqlClient.SqlClient;
  yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  // Wrap Effect's creation of the migration ledger too: no empty ledger survives a failed baseline.
  const result = yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql.unsafe(`PRAGMA application_id = ${RELEASE_APPLICATION_ID}`);
      const result = yield* migrate({
        loader: Effect.map(loader, (entries) => entries.filter(([id]) => id <= target)),
      });
      const broken = yield* sql`PRAGMA foreign_key_check`;
      if (broken.length)
        return yield* new Migrator.MigrationError({
          kind: "BadState",
          message: "Foreign key check failed while migrating the release database.",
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
  hasPendingMigrations: needsInitializationUpTo(BUILD_MIGRATION_HEAD),
  runMigrations,
};
registerDefaultSqliteMigrator(sqliteMigrator);
export const layerSqliteMigrator = Layer.succeed(SqliteMigrator, sqliteMigrator);
