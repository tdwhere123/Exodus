import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";
import {
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
} from "@exodus/shared/databaseMigrationLog";
import {
  registerDefaultSqliteMigrator,
  SqliteMigrator,
  type SqliteMigratorContract,
} from "../../../platform/sqlite/SqliteMigrationSupport.ts";

import EngineBaselineV2 from "./001_EngineBaselineV2.ts";
import WorkflowsBaseline from "./002_WorkflowsBaseline.ts";
import ExodusBaseline, {
  ensureExpandedExodusBaselineSchema,
  hasMissingExpandedExodusBaselineSchema,
} from "./003_ExodusBaseline.ts";
import {
  ensureReceiptProofAndOutboxOutcome,
  readLegacyEngineSchemaRepair,
} from "./engine/receiptProofAndOutboxOutcome.ts";
import {
  ensureEngineUniqueIndexes,
  hasMissingEngineUniqueIndexes,
} from "./engine/uniqueIndexes.ts";
import ObservationTruthLedger from "./015_ObservationTruthLedger.ts";
import ObservationLedgerHardening from "./016_ObservationLedgerHardening.ts";
import ObservationLedgerGenerationRepair from "./domain/017_ObservationLedgerGenerationRepair.ts";
import ConversationReadCursors from "./018_ConversationReadCursors.ts";
import WorkerDispatchAndReports from "./019_WorkerDispatchAndReports.ts";
import PersonaSelfHabitsSeed, { PersonaSeedStateDirectory } from "./020_PersonaSelfHabitsSeed.ts";
import PersonaSelfHabitsBackfill from "./021_PersonaSelfHabitsBackfill.ts";
import PersonaSelfHabitsSeedBlobs from "./engine/022_PersonaSelfHabitsSeedBlobs.ts";
import AutomationResumeFactSequence from "./domain/023_AutomationResumeFactSequence.ts";
import SourceChangeSequence from "./domain/024_SourceChangeSequence.ts";
import SpaceLayoutAndDraftProposals from "./domain/025_SpaceLayoutAndDraftProposals.ts";
import DraftProposalApplyClaim from "./026_DraftProposalApplyClaim.ts";
import ExternalAccounts, {
  ensureExternalAccountProviderColumns,
} from "./028_ExternalAccounts.ts";

const migrationEntries = [
  [1, "EngineBaselineV2", EngineBaselineV2],
  [2, "WorkflowsBaseline", WorkflowsBaseline],
  [3, "ExodusBaseline", ExodusBaseline],
  [15, "ObservationTruthLedger", ObservationTruthLedger],
  [16, "ObservationLedgerHardening", ObservationLedgerHardening],
  [17, "ObservationLedgerGenerationRepair", ObservationLedgerGenerationRepair],
  [18, "ConversationReadCursors", ConversationReadCursors],
  [19, "WorkerDispatchAndReports", WorkerDispatchAndReports],
  [20, "PersonaSelfHabitsSeed", PersonaSelfHabitsSeed],
  [21, "PersonaSelfHabitsBackfill", PersonaSelfHabitsBackfill],
  [22, "PersonaSelfHabitsSeedBlobs", PersonaSelfHabitsSeedBlobs],
  [23, "AutomationResumeFactSequence", AutomationResumeFactSequence],
  [24, "SourceChangeSequence", SourceChangeSequence],
  [25, "SpaceLayoutAndDraftProposals", SpaceLayoutAndDraftProposals],
  [26, "DraftProposalApplyClaim", DraftProposalApplyClaim],
  [28, "ExternalAccounts", ExternalAccounts],
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

const migrationHead = migrationEntries.at(-1)![0];
const retiredMigrationIds = new Set([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
const retiredMigrationNames = new Set([
  "EngineBaseline",
  "BotSkillsConfig",
  "ExodusWorkItems",
  "ExodusChaptersAndCompaction",
  "ExodusRooms",
  "ExodusForks",
  "ExodusSourceExtensions",
  "ExodusObservation",
  "ExodusRichContent",
  "ExodusLifecycleAndCleanup",
  "ExodusAutomationGrantsAndDisclosure",
  "EngineReceiptProofAndOutboxOutcome",
]);

export function migrationHistoryConflicts(
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
): string[] {
  const latest = Math.max(0, ...recorded.map(({ id }) => id));
  const names = new Map(recorded.map(({ id, name }) => [id, name]));
  // Effect's migrator resumes from the highest id, so a missing or renamed entry would be skipped.
  const conflicts = migrationManifest.flatMap(([id, name]) => {
    const actual = names.get(id);
    return id <= latest && !recordedMigrationNameMatches(id, name, actual)
      ? [`${id}_${name} (recorded: ${actual ?? "nothing"})`]
      : [];
  });
  for (const { id, name } of recorded) {
    if (retiredMigrationIds.has(id) || (id > migrationHead && retiredMigrationNames.has(name))) {
      conflicts.push(`${id}_${name} (retired)`);
    }
  }
  return conflicts;
}

/** Id 1 was recorded as EngineBaseline before the source file was renamed to 001_EngineBaselineV2. */
function recordedMigrationNameMatches(
  id: number,
  expected: string,
  actual: string | undefined,
): boolean {
  if (actual === expected) return true;
  return id === 1 && expected === "EngineBaselineV2" && actual === "EngineBaseline";
}

const recordedEngineBaseline = (
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
): boolean => recorded.some(({ id, name }) => id === 1 && name === "EngineBaseline");

const readCompatibleMigrationHistory = Effect.fn("readCompatibleMigrationHistory")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return [];
  const recorded = yield* sql<{ readonly id: number; readonly name: string }>`
    SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  const conflicts = migrationHistoryConflicts(recorded);
  if (conflicts.length > 0) {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: `This database has incompatible migration history: ${conflicts.join(", ")}. Open a database created by this release or use a fresh data directory.`,
    });
  }
  return recorded;
});

export const hasPendingMigrations = readCompatibleMigrationHistory().pipe(
  Effect.flatMap(
    Effect.fnUntraced(function* (recorded) {
      if ((recorded.at(-1)?.id ?? 0) < migrationHead) return true;
      if (!recordedEngineBaseline(recorded)) return false;
      // The CLI must acquire ownership for repairs even after all numbered migrations ran.
      const { missingReceiptProof, rebuildOutbox } = yield* readLegacyEngineSchemaRepair();
      if (missingReceiptProof || rebuildOutbox) return true;
      if (yield* hasMissingEngineUniqueIndexes) return true;
      return yield* hasMissingExpandedExodusBaselineSchema;
    }),
  ),
);

const migrate = Migrator.make({});

const verifyForeignKeys = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const violations = yield* sql`PRAGMA foreign_key_check`;
  if (violations.length > 0) {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: `Database migration detected ${violations.length} foreign key violation(s).`,
    });
  }
});

export const runMigrations = Effect.fn("runMigrations")(function* ({
  toMigrationInclusive,
  personaSeedStateDir,
}: {
  readonly toMigrationInclusive?: number | undefined;
  readonly personaSeedStateDir?: string | undefined;
} = {}) {
  const recorded = yield* readCompatibleMigrationHistory();
  // 001 already ran on EngineBaseline DBs. Fill objects later folded into 001/003 without replaying them.
  // Sentinel reads, group DDL, and FK check share one transaction so a crash cannot keep a partial group.
  if (recordedEngineBaseline(recorded)) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* ensureReceiptProofAndOutboxOutcome();
        yield* ensureEngineUniqueIndexes();
        if (recorded.some(({ id }) => id === 3)) {
          yield* ensureExpandedExodusBaselineSchema();
        }
        yield* verifyForeignKeys;
      }),
    );
  }

  const latest = recorded.at(-1)?.id ?? 0;
  const pending = migrationEntries.filter(
    ([id]) => id > latest && (toMigrationInclusive === undefined || id <= toMigrationInclusive),
  );
  if (pending.length === 0) {
    yield* ensureExternalAccountProviderColumns;
    yield* Effect.logDebug("Database schema is current");
    const newer = recorded.filter(({ id }) => id > migrationHead);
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
    const apply = migrate({
      loader: Migrator.fromRecord({
        [`${id}_${name}`]: migration.pipe(Effect.andThen(verifyForeignKeys)),
      }),
    });
    executed.push(
      ...(yield* apply.pipe(Effect.provideService(PersonaSeedStateDirectory, personaSeedStateDir))),
    );
  }
  yield* ensureExternalAccountProviderColumns;
  yield* Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(
    Effect.annotateLogs({ migrations: executed.map(([id, name]) => `${id}_${name}`) }),
  );
  return executed;
});

export const BUILD_MIGRATION_HEAD = migrationHead;

const sqliteMigrator: SqliteMigratorContract = {
  buildMigrationHead: BUILD_MIGRATION_HEAD,
  migrationHistoryConflicts,
  hasPendingMigrations,
  runMigrations,
};

registerDefaultSqliteMigrator(sqliteMigrator);

export const layerSqliteMigrator = Layer.succeed(SqliteMigrator, sqliteMigrator);
