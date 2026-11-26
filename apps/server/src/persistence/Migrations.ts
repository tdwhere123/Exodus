import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import * as Statement from "effect/sql/Statement";
import {
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
} from "@exodus/shared/databaseMigrationLog";

import EngineBaseline from "./Migrations/001_EngineBaseline.ts";
import WorkflowsBaseline from "./Migrations/002_WorkflowsBaseline.ts";
import ExodusBaseline from "./Migrations/003_ExodusBaseline.ts";
import BotSkillsConfig from "./Migrations/004_BotSkillsConfig.ts";
import ExodusWorkItems from "./Migrations/005_ExodusWorkItems.ts";
import ExodusChaptersAndCompaction from "./Migrations/006_ExodusChaptersAndCompaction.ts";
import ExodusRooms from "./Migrations/007_ExodusRooms.ts";
import ExodusForks from "./Migrations/008_ExodusForks.ts";
import ExodusSourceExtensions from "./Migrations/009_ExodusSourceExtensions.ts";
import ExodusObservation from "./Migrations/010_ExodusObservation.ts";
import ExodusRichContent from "./Migrations/011_ExodusRichContent.ts";
import ExodusLifecycleAndCleanup from "./Migrations/012_ExodusLifecycleAndCleanup.ts";
import ExodusAutomationGrantsAndDisclosure from "./Migrations/013_ExodusAutomationGrantsAndDisclosure.ts";
import EngineReceiptProofAndOutboxOutcome from "./Migrations/014_EngineReceiptProofAndOutboxOutcome.ts";

const migrationEntries = [
  [1, "EngineBaseline", EngineBaseline],
  [2, "WorkflowsBaseline", WorkflowsBaseline],
  [3, "ExodusBaseline", ExodusBaseline],
  [4, "BotSkillsConfig", BotSkillsConfig],
  [5, "ExodusWorkItems", ExodusWorkItems],
  [6, "ExodusChaptersAndCompaction", ExodusChaptersAndCompaction],
  [7, "ExodusRooms", ExodusRooms],
  [8, "ExodusForks", ExodusForks],
  [9, "ExodusSourceExtensions", ExodusSourceExtensions],
  [10, "ExodusObservation", ExodusObservation],
  [11, "ExodusRichContent", ExodusRichContent],
  [12, "ExodusLifecycleAndCleanup", ExodusLifecycleAndCleanup],
  [13, "ExodusAutomationGrantsAndDisclosure", ExodusAutomationGrantsAndDisclosure],
  [14, "EngineReceiptProofAndOutboxOutcome", EngineReceiptProofAndOutboxOutcome],
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

export function migrationHistoryConflicts(
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
): string[] {
  const latest = Math.max(0, ...recorded.map(({ id }) => id));
  const names = new Map(recorded.map(({ id, name }) => [id, name]));
  // Effect's migrator resumes from the highest id, so a missing or renamed entry would be skipped.
  return migrationManifest.flatMap(([id, name]) => {
    const actual = names.get(id);
    return id <= latest && actual !== name
      ? [`${id}_${name} (recorded: ${actual ?? "nothing"})`]
      : [];
  });
}

const readMigrationHistory = Effect.fn("readMigrationHistory")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return [];
  return yield* sql<{ readonly id: number; readonly name: string }>`
    SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
});

export const hasPendingMigrations = readMigrationHistory().pipe(
  Effect.map((recorded) => (recorded.at(-1)?.id ?? 0) < migrationEntries.at(-1)![0]),
);

const migrate = Migrator.make({});

const migrateWithSourceTableRebuild = Effect.fn("migrateWithSourceTableRebuild")(function* (
  migration: Effect.Effect<
    ReadonlyArray<readonly [number, string]>,
    Migrator.MigrationError | SqlError,
    SqlClient.SqlClient
  >,
) {
  const client = yield* SqlClient.SqlClient;
  if (Option.isSome(yield* Effect.serviceOption(client.transactionService))) {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: "Source table migration requires a connection outside any transaction",
    });
  }
  // Keep the writer exclusively reserved while connection-local pragmas differ from startup defaults.
  const writer = yield* client.reserve;
  const sql = yield* SqlClient.make({
    driver: client.driver,
    acquirer: Effect.succeed(writer),
    compiler: Statement.makeCompilerSqlite(),
    beginTransaction: "BEGIN IMMEDIATE",
    spanAttributes: [],
  }).pipe(Effect.provide(Reactivity.layer));
  const [foreignKeys] = yield* sql<{ readonly foreign_keys: number }>`PRAGMA foreign_keys`;
  const [legacyAlter] = yield* sql<{
    readonly legacy_alter_table: number;
  }>`PRAGMA legacy_alter_table`;
  return yield* Effect.gen(function* () {
    yield* sql`PRAGMA foreign_keys = OFF`;
    // The Room source trigger still names the original table during the drop/rename.
    yield* sql`PRAGMA legacy_alter_table = ON`;
    return yield* migration.pipe(Effect.provideService(SqlClient.SqlClient, sql));
  }).pipe(
    Effect.ensuring(
      Effect.andThen(
        foreignKeys?.foreign_keys === 1
          ? sql`PRAGMA foreign_keys = ON`
          : sql`PRAGMA foreign_keys = OFF`,
        legacyAlter?.legacy_alter_table === 1
          ? sql`PRAGMA legacy_alter_table = ON`
          : sql`PRAGMA legacy_alter_table = OFF`,
      ).pipe(Effect.orDie),
    ),
  );
}, Effect.scoped);

export const runMigrations = Effect.fn("runMigrations")(function* ({
  toMigrationInclusive,
}: { readonly toMigrationInclusive?: number | undefined } = {}) {
  const recorded = yield* readMigrationHistory();
  const conflicts = migrationHistoryConflicts(recorded);
  if (conflicts.length > 0) {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: `This database has incompatible migration history: ${conflicts.join(", ")}. Open a database created by this release or use a fresh data directory.`,
    });
  }

  const latest = recorded.at(-1)?.id ?? 0;
  const pending = migrationEntries.filter(
    ([id]) => id > latest && (toMigrationInclusive === undefined || id <= toMigrationInclusive),
  );
  if (pending.length === 0) {
    yield* Effect.logDebug("Database schema is current");
    const newer = recorded.filter(({ id }) => id > migrationEntries.at(-1)![0]);
    if (newer.length > 0) {
      yield* Effect.logWarning("Database was migrated by a newer build.").pipe(
        Effect.annotateLogs({ migrations: newer.map(({ id, name }) => `${id}_${name}`) }),
      );
    }
    return [];
  }

  yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  // A separate transaction per migration lets startup resume at the last committed step.
  const executed: Array<readonly [id: number, name: string]> = [];
  for (const [index, [id, name, migration]] of pending.entries()) {
    if (latest > 0) {
      yield* Effect.log(DATABASE_MIGRATION_PROGRESS_MESSAGE).pipe(
        Effect.annotateLogs({
          migration: `${id}_${name}`,
          progress: `${index + 1} of ${pending.length}`,
        }),
      );
    }
    const apply = migrate({ loader: Migrator.fromRecord({ [`${id}_${name}`]: migration }) });
    const step =
      migration === ExodusSourceExtensions ||
      migration === ExodusAutomationGrantsAndDisclosure ||
      migration === EngineReceiptProofAndOutboxOutcome
        ? migrateWithSourceTableRebuild(apply)
        : apply;
    executed.push(...(yield* step));
  }
  yield* Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(
    Effect.annotateLogs({ migrations: executed.map(([id, name]) => `${id}_${name}`) }),
  );
  return executed;
});
