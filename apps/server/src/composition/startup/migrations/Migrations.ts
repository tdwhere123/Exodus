import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import { PersonaDocumentTooLargeError, PersonaIntegrityError } from "@exodus/contracts/bot";
import {
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
} from "@exodus/shared/databaseMigrationLog";
import { PersonaStorageError } from "../../../bot/persona/storage/PersonaFiles.ts";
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
import ObservationTruthLedger from "./observation/015_ObservationTruthLedger.ts";
import ObservationLedgerHardening from "./observation/016_ObservationLedgerHardening.ts";
import ObservationLedgerGenerationRepair from "./observation/017_ObservationLedgerGenerationRepair.ts";
import ConversationReadCursors from "./018_ConversationReadCursors.ts";
import WorkerDispatchAndReports from "./019_WorkerDispatchAndReports.ts";
import PersonaSelfHabitsSeed, { PersonaSeedStateDirectory } from "./020_PersonaSelfHabitsSeed.ts";
import PersonaSelfHabitsBackfill from "./engine/021_PersonaSelfHabitsBackfill.ts";
import PersonaSelfHabitsSeedBlobs from "./engine/022_PersonaSelfHabitsSeedBlobs.ts";
import AutomationResumeFactSequence from "./domain/023_AutomationResumeFactSequence.ts";
import SourceChangeSequence from "./domain/024_SourceChangeSequence.ts";
import SpaceLayoutAndDraftProposals from "./domain/025_SpaceLayoutAndDraftProposals.ts";
import DraftProposalApplyClaim from "./026_DraftProposalApplyClaim.ts";
import WorkOriginConfirmation from "./engine/027_WorkOriginConfirmation.ts";
import ExternalAccounts, {
  ensureExternalAccountProviderColumns,
  hasMissingExternalAccountProviderColumns,
} from "./access/028_ExternalAccounts.ts";
import HostGrantsAndBindingEnvironment from "./access/029_HostGrantsAndBindingEnvironment.ts";
import WorkOriginNoticeReceipts from "./030_WorkOriginNoticeReceipts.ts";
import VoiceProfileAndUsageLedger from "./031_VoiceProfileAndUsageLedger.ts";
import RemoteWorkerPlacement from "./032_RemoteWorkerPlacement.ts";
import CalendarCheckpoints from "./observation/033_CalendarCheckpoints.ts";
import ExternalAccountAuthModes from "./034_ExternalAccountAuthModes.ts";
import RemoteWorkerAcceptClaims from "./domain/035_RemoteWorkerAcceptClaims.ts";
import InboundPeerSessionAttestation from "./access/036_InboundPeerSessionAttestation.ts";
import InboundPeerWorkerGrants from "./access/037_InboundPeerWorkerGrants.ts";

export const migrationEntries = [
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
  [27, "WorkOriginConfirmation", WorkOriginConfirmation],
  [28, "ExternalAccounts", ExternalAccounts],
  [29, "HostGrantsAndBindingEnvironment", HostGrantsAndBindingEnvironment],
  [30, "WorkOriginNoticeReceipts", WorkOriginNoticeReceipts],
  [31, "VoiceProfileAndUsageLedger", VoiceProfileAndUsageLedger],
  [32, "RemoteWorkerPlacement", RemoteWorkerPlacement],
  [33, "CalendarCheckpoints", CalendarCheckpoints],
  [34, "ExternalAccountAuthModes", ExternalAccountAuthModes],
  [35, "RemoteWorkerAcceptClaims", RemoteWorkerAcceptClaims],
  [36, "InboundPeerSessionAttestation", InboundPeerSessionAttestation],
  [37, "InboundPeerWorkerGrants", InboundPeerWorkerGrants],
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

// Some older databases record #27 before #24–26. The migrator skips missing IDs
// below the recorded head, so apply these gaps explicitly. Apply a missing #27
// only if #28 is the original ExternalAccounts migration; a different name is a conflict.
const forwardGapMigrationIds = new Set([24, 25, 26]);

function recordedExternalAccounts(
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
): boolean {
  return recorded.some((row) => row.id === 28 && row.name === "ExternalAccounts");
}

function absentForwardMigration(
  id: number,
  actual: string | undefined,
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
): boolean {
  if (actual !== undefined) return false;
  if (forwardGapMigrationIds.has(id)) return true;
  return id === 27 && recordedExternalAccounts(recorded);
}

export function migrationHistoryConflicts(
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
  manifest: ReadonlyArray<readonly [number, string]> = migrationManifest,
): string[] {
  const latest = recorded.reduce((max, { id }) => Math.max(max, id), 0);
  const names = new Map(recorded.map(({ id, name }) => [id, name]));
  const conflicts = manifest.flatMap(([id, name]) => {
    const actual = names.get(id);
    if (id > latest) return [];
    // Absent on purpose: the row is applied forward, not treated as a divergent history.
    if (absentForwardMigration(id, actual, recorded)) return [];
    return recordedMigrationNameMatches(id, name, actual)
      ? []
      : [`${id}_${name} (recorded: ${actual ?? "nothing"})`];
  });
  for (const { id, name } of recorded) {
    if (retiredMigrationIds.has(id) || (id > migrationHead && retiredMigrationNames.has(name))) {
      conflicts.push(`${id}_${name} (retired)`);
    }
  }
  return conflicts;
}

/** Ids from `manifest` that this database still has to run, including a forward gap below the latest id. */
export function pendingMigrationIds(
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
  manifest: ReadonlyArray<readonly [number, string]> = migrationManifest,
): number[] {
  const latest = recorded.reduce((max, { id }) => Math.max(max, id), 0);
  const names = new Map(recorded.map(({ id, name }) => [id, name]));
  return manifest.flatMap(([id, name]) => {
    const actual = names.get(id);
    if (migrationIsApplied(id, name, actual)) return [];
    return id > latest || absentForwardMigration(id, actual, recorded) ? [id] : [];
  });
}

/** Id 1 was recorded as EngineBaseline before the source file was renamed to 001_EngineBaselineV2.
 * Preview builds recorded WorkOriginConfirmation at 24. Startup removes that row before
 * SourceChangeSequence can use the id. The preview name is not a divergent history. */
function recordedMigrationNameMatches(
  id: number,
  expected: string,
  actual: string | undefined,
): boolean {
  if (actual === expected) return true;
  if (id === 1 && expected === "EngineBaselineV2" && actual === "EngineBaseline") return true;
  return id === 24 && expected === "SourceChangeSequence" && actual === "WorkOriginConfirmation";
}

function migrationIsApplied(id: number, expected: string, actual: string | undefined): boolean {
  if (actual === undefined) return false;
  // The preview row occupies 24 until startup removes it. It is not SourceChangeSequence.
  if (id === 24 && expected === "SourceChangeSequence" && actual === "WorkOriginConfirmation") {
    return false;
  }
  return (
    actual === expected ||
    (id === 1 && expected === "EngineBaselineV2" && actual === "EngineBaseline")
  );
}

const recordedEngineBaseline = (
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
): boolean => recorded.some(({ id, name }) => id === 1 && name === "EngineBaseline");

const readMigrationLedger = Effect.fn("Migrations.readLedger")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return [];
  return yield* sql<{ readonly id: number; readonly name: string }>`
    SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
});

const readCompatibleMigrationHistory = Effect.fn("readCompatibleMigrationHistory")(function* (
  manifest: ReadonlyArray<readonly [number, string]>,
) {
  const recorded = yield* readMigrationLedger();
  const conflicts = migrationHistoryConflicts(recorded, manifest);
  if (conflicts.length > 0) {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: `This database has incompatible migration history: ${conflicts.join(", ")}. Open a database created by this release or use a fresh data directory.`,
    });
  }
  return recorded;
});

export const hasPendingMigrations = readCompatibleMigrationHistory(migrationManifest).pipe(
  Effect.flatMap(
    Effect.fnUntraced(function* (recorded) {
      if (pendingMigrationIds(recorded).length > 0) return true;
      // A current baseline is EngineBaselineV2. Provider URL columns are still repaired.
      if (yield* hasMissingExternalAccountProviderColumns) return true;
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

type MigrationStepFailure =
  | Migrator.MigrationError
  | SqlError.SqlError
  | PersonaStorageError
  | PersonaIntegrityError
  | PersonaDocumentTooLargeError;

type MigrationStep = readonly [
  id: number,
  name: string,
  migration: Effect.Effect<
    void,
    MigrationStepFailure,
    SqlClient.SqlClient | PersonaSeedStateDirectory
  >,
];

const releasePreviewOriginConfirmation = Effect.fn("Migrations.releasePreviewOriginConfirmation")(
  function* (manifest: ReadonlyArray<readonly [number, string]>) {
    const recorded = yield* readMigrationLedger();
    const preview = recorded.some((row) => row.id === 24 && row.name === "WorkOriginConfirmation");
    if (!preview) return;
    const withoutPreview = recorded.filter(
      (row) => !(row.id === 24 && row.name === "WorkOriginConfirmation"),
    );
    // A divergent history keeps the preview row so the refusal below does not edit it.
    if (migrationHistoryConflicts(withoutPreview, manifest).length > 0) return;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      DELETE FROM effect_sql_migrations
      WHERE migration_id = 24 AND name = 'WorkOriginConfirmation'
    `;
  },
);

const prepareMigrationStep = (
  migration: MigrationStep[2],
  id: number,
  name: string,
  personaSeedStateDir: string | undefined,
): Effect.Effect<void, Migrator.MigrationError, SqlClient.SqlClient> =>
  migration.pipe(
    Effect.provideService(PersonaSeedStateDirectory, personaSeedStateDir),
    Effect.mapError((cause): Migrator.MigrationError =>
      cause._tag === "MigrationError"
        ? cause
        : new Migrator.MigrationError({
            cause,
            kind: "Failed",
            message: `Migration "${id}_${name}" failed`,
          }),
    ),
  );

const executePendingMigration = Effect.fn("Migrations.executePending")(function* (input: {
  readonly id: number;
  readonly name: string;
  readonly migration: MigrationStep[2];
  readonly latest: number;
  readonly personaSeedStateDir: string | undefined;
}) {
  const step = prepareMigrationStep(
    input.migration,
    input.id,
    input.name,
    input.personaSeedStateDir,
  );
  // Effect skips an id at or below the highest recorded id. A forward gap has to commit itself.
  if (input.id <= input.latest) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
          INSERT INTO effect_sql_migrations (migration_id, name)
          VALUES (${input.id}, ${input.name})
        `;
        yield* step;
        yield* verifyForeignKeys;
      }),
    );
    return [[input.id, input.name] as const];
  }
  const apply = migrate({
    loader: Migrator.fromRecord({
      [`${input.id}_${input.name}`]: step.pipe(Effect.andThen(verifyForeignKeys)),
    }),
  });
  return yield* apply;
});

/** Applies `entries` in id order. `runMigrations` passes this build's list. A later combined
 * build passes that list with 24–26 included, including against a database that already has 27. */
export const runMigrationEntries = Effect.fn("runMigrationEntries")(function* (
  entries: ReadonlyArray<MigrationStep>,
  {
    toMigrationInclusive,
    personaSeedStateDir,
  }: {
    readonly toMigrationInclusive?: number | undefined;
    readonly personaSeedStateDir?: string | undefined;
  } = {},
) {
  const manifest = entries.map(([id, name]) => [id, name] as const);
  yield* releasePreviewOriginConfirmation(manifest);
  const recorded = yield* readCompatibleMigrationHistory(manifest);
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

  const latest = recorded.reduce((max, { id }) => Math.max(max, id), 0);
  const pendingIds = new Set(
    pendingMigrationIds(recorded, manifest).filter(
      (id) => toMigrationInclusive === undefined || id <= toMigrationInclusive,
    ),
  );
  const pending = entries.filter(([id]) => pendingIds.has(id));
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
    executed.push(
      ...(yield* executePendingMigration({
        id,
        name,
        migration,
        latest,
        personaSeedStateDir,
      })),
    );
  }
  yield* ensureExternalAccountProviderColumns;
  yield* Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(
    Effect.annotateLogs({ migrations: executed.map(([id, name]) => `${id}_${name}`) }),
  );
  return executed;
});

export const runMigrations = Effect.fn("runMigrations")(function* (
  options: {
    readonly toMigrationInclusive?: number | undefined;
    readonly personaSeedStateDir?: string | undefined;
  } = {},
) {
  return yield* runMigrationEntries(migrationEntries, options);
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
