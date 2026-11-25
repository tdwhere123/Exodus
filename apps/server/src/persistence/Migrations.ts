import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";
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

const migrationEntries = [
  [1, "EngineBaseline", EngineBaseline],
  [2, "WorkflowsBaseline", WorkflowsBaseline],
  [3, "ExodusBaseline", ExodusBaseline],
  [4, "BotSkillsConfig", BotSkillsConfig],
  [5, "ExodusWorkItems", ExodusWorkItems],
  [6, "ExodusChaptersAndCompaction", ExodusChaptersAndCompaction],
  [7, "ExodusRooms", ExodusRooms],
  [8, "ExodusForks", ExodusForks],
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
    executed.push(
      ...(yield* migrate({ loader: Migrator.fromRecord({ [`${id}_${name}`]: migration }) })),
    );
  }
  yield* Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(
    Effect.annotateLogs({ migrations: executed.map(([id, name]) => `${id}_${name}`) }),
  );
  return executed;
});
