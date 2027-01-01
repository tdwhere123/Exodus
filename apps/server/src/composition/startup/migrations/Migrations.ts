import {
  botAppearanceKey,
  formatBotLook,
  normalizeBotLook,
  parseBotLook,
} from "@exodus/contracts/bot";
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
import ObservationClaimClock from "./delivery/ObservationClaimClock.ts";
import FormalDeliveryText from "./delivery/FormalDeliveryText.ts";
import PairingCredentialDigest from "./session/PairingCredentialDigest.ts";
import PersonalReadFolders from "./session/PersonalReadFolders.ts";
import ReviewedWorkflowRemoteScope from "./delivery/ReviewedWorkflowRemoteScope.ts";
import FileTaskReviews from "./workspace/FileTaskReviews.ts";

export const createWorkflowStartReceipts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE workflow_start_receipts (
    workflow TEXT NOT NULL,
    request_key TEXT NOT NULL,
    action_digest TEXT NOT NULL,
    run_id TEXT NOT NULL REFERENCES workflow_runs(run_id) ON DELETE CASCADE,
    PRIMARY KEY (workflow, request_key)
  ) STRICT, WITHOUT ROWID`;
  yield* sql`CREATE INDEX workflow_start_action ON workflow_start_receipts(workflow, action_digest)`;
});

// Retire the pre-release reserve portraits once. Never rewrite custom image URLs,
// other characters, Bot identity, conversations, or receipts.
function replacementId(avatar: string) {
  const token = avatar.trim().toLowerCase();
  const id =
    /^(lan|hugo)$/.exec(token)?.[1] ??
    /^look1:(lan|hugo):[0-9a-z]{7}$/.exec(token)?.[1] ??
    /^look[23]:(lan|hugo):[0-9a-z]{11}$/.exec(token)?.[1];
  return id === "lan" ? "nila" : id === "hugo" ? "ellis" : null;
}

const retireReservePortraits = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ bot_id: string; avatar: string; lifecycle: string }>`
    SELECT bot_id, avatar, lifecycle FROM exodus_bots WHERE avatar IS NOT NULL
    ORDER BY created_at, bot_id`;
  const occupied = new Set(
    rows
      .filter((row) => row.lifecycle === "active" && !replacementId(row.avatar))
      .map((row) => botAppearanceKey(row.avatar))
      .filter((key) => key !== null),
  );
  for (const row of rows) {
    const id = replacementId(row.avatar);
    if (!id) continue;
    const base = normalizeBotLook(parseBotLook(id)!);
    const outfits = [
      base.outfit,
      ...[19, 20, 21, 22, 23].filter((outfit) => outfit !== base.outfit),
    ];
    const candidates = [0, 1, 2].flatMap((skin) =>
      [0, 5, 7, 8, 11, 12].flatMap((color) =>
        outfits.map((outfit) => formatBotLook({ ...base, outfit, skin, color })),
      ),
    );
    // If every replacement is occupied, clear only the optional portrait. The
    // Bot remains usable and the normal name-initial avatar offers a fallback.
    const avatar =
      candidates.find((candidate) => row.lifecycle !== "active" || !occupied.has(candidate)) ??
      null;
    if (row.lifecycle === "active" && avatar) occupied.add(avatar);
    yield* sql`UPDATE exodus_bots SET avatar = ${avatar} WHERE bot_id = ${row.bot_id}`;
  }
});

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
  [releaseMigrationManifest[11].join("_")]: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // An existing retry deadline proves neither the attempt time nor a successful sync.
    yield* sql`ALTER TABLE exodus_observation_collector_backoff ADD COLUMN last_attempt_at TEXT`;
    yield* sql`ALTER TABLE exodus_observation_collector_backoff ADD COLUMN last_success_at TEXT`;
    yield* sql`ALTER TABLE exodus_observation_collector_backoff ADD COLUMN failure TEXT
      CHECK (failure IN ('auth_failed', 'rate_limited', 'invalid_config', 'unavailable', 'layout_changed'))`;
  }),
  [releaseMigrationManifest[12].join("_")]: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE exodus_bot_public_feed_grants (
      bot_id TEXT PRIMARY KEY REFERENCES exodus_bots(bot_id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      revision INTEGER NOT NULL CHECK (revision > 0),
      updated_at TEXT NOT NULL
    ) STRICT, WITHOUT ROWID`;
  }),
  [releaseMigrationManifest[13].join("_")]: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Accepted work outlives the Bot's execution snapshots.
    yield* sql`CREATE TABLE exodus_matter_work_requests (
      snapshot_id TEXT PRIMARY KEY,
      matter_id TEXT NOT NULL REFERENCES exodus_matters(matter_id) ON DELETE CASCADE,
      matter_version INTEGER NOT NULL CHECK (matter_version > 0),
      invalidated INTEGER NOT NULL DEFAULT 0 CHECK (invalidated IN (0, 1)),
      basis_json TEXT NOT NULL CHECK (json_valid(basis_json)),
      work_item_id TEXT UNIQUE REFERENCES exodus_work_items(work_item_id)
    ) STRICT, WITHOUT ROWID`;
    yield* sql`CREATE INDEX exodus_matter_work_by_matter ON exodus_matter_work_requests(matter_id)`;
    yield* sql`CREATE INDEX exodus_matter_result_reviews ON exodus_command_receipts(json_extract(outcome_json,'$.value.reviewedAttemptId'))
      WHERE command='matter.acknowledgeResult' AND json_extract(outcome_json,'$.kind')='success'`;
  }),
  [releaseMigrationManifest[14].join("_")]: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE exodus_matter_collaborations (
    collaboration_id TEXT NOT NULL UNIQUE,
    matter_id TEXT NOT NULL REFERENCES exodus_matters(matter_id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id) ON DELETE CASCADE,
    read_fields_json TEXT NOT NULL CHECK (json_valid(read_fields_json)),
    append_progress INTEGER NOT NULL CHECK (append_progress IN (0,1)),
    replace_next INTEGER NOT NULL CHECK (replace_next IN (0,1)),
    PRIMARY KEY(matter_id,bot_id)
  ) STRICT, WITHOUT ROWID`;
    yield* sql`CREATE TABLE exodus_matter_collaboration_changes (
    change_id TEXT PRIMARY KEY,
    matter_id TEXT NOT NULL REFERENCES exodus_matters(matter_id) ON DELETE CASCADE,
    collaboration_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    based_on_version INTEGER NOT NULL CHECK (based_on_version > 0),
    version INTEGER NOT NULL CHECK (version = based_on_version + 1),
    progress TEXT,
    next TEXT,
    before_progress TEXT NOT NULL,
    before_next TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    UNIQUE(collaboration_id,based_on_version)
  ) STRICT, WITHOUT ROWID`;
    yield* sql`CREATE INDEX exodus_matter_collaboration_history
    ON exodus_matter_collaboration_changes(matter_id,version DESC)`;
    // Suspension and deletion barriers terminate the grant, including its retry key.
    // Returning to active state cannot recreate an authorization issued in the past.
    yield* sql`CREATE TRIGGER suspend_matter_collaborations AFTER UPDATE OF status ON exodus_matters
    WHEN NEW.status IN ('paused','completed') BEGIN
      DELETE FROM exodus_matter_collaborations WHERE matter_id=NEW.matter_id;
    END`;
    yield* sql`CREATE TRIGGER terminate_bot_matter_collaborations AFTER UPDATE OF lifecycle,deletion_barrier_at ON exodus_bots
    WHEN NEW.lifecycle<>'active' OR NEW.deletion_barrier_at IS NOT NULL BEGIN
      DELETE FROM exodus_matter_collaborations WHERE bot_id=NEW.bot_id;
    END`;
  }),
  [releaseMigrationManifest[15].join("_")]: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Keep historical segments in daily chat. A work request never selects a Main segment.
    yield* sql`ALTER TABLE exodus_execution_bindings ADD COLUMN matter_id TEXT
      REFERENCES exodus_matters(matter_id) CHECK (matter_id IS NULL OR kind = 'bot_main')`;
    yield* sql`CREATE INDEX exodus_main_segment_by_matter
      ON exodus_execution_bindings(matter_id, conversation_id, project_id, environment_id, generation DESC)
      WHERE kind = 'bot_main'`;
  }),
  [releaseMigrationManifest[16].join("_")]: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE exodus_observation_event_reads (
      attempt_id TEXT NOT NULL REFERENCES exodus_work_attempts(attempt_id) ON DELETE CASCADE,
      event_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      next_cursor TEXT,
      PRIMARY KEY(attempt_id, event_id)
    ) STRICT, WITHOUT ROWID`;
  }),
  [releaseMigrationManifest[17].join("_")]: createWorkflowStartReceipts,
  [releaseMigrationManifest[18].join("_")]: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Main commits its binding before CommandAdmission freezes the snapshot in the same transaction.
    yield* sql`ALTER TABLE exodus_handoff_evidence ADD COLUMN target_snapshot_id TEXT
      REFERENCES exodus_execution_snapshots(snapshot_id) DEFERRABLE INITIALLY DEFERRED`;
    yield* sql`ALTER TABLE exodus_handoff_evidence ADD COLUMN plan_json TEXT
      CHECK (plan_json IS NULL OR (json_valid(plan_json) AND json_type(plan_json) = 'object'))`;
    yield* sql`
      UPDATE exodus_handoff_evidence SET
        plan_json = COALESCE(json_extract(included_sources_json, '$[0].plan'),
                             json_extract(excluded_sources_json, '$[0].plan')),
        included_sources_json = json_remove(included_sources_json, '$[0].plan'),
        excluded_sources_json = json_remove(excluded_sources_json, '$[0].plan')
      WHERE json_type(included_sources_json, '$[0].plan') = 'object'
         OR json_type(excluded_sources_json, '$[0].plan') = 'object'
    `;
  }),
  [releaseMigrationManifest[19].join("_")]: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE exodus_main_context_transfers (
      run_id TEXT PRIMARY KEY,
      tool_call_id TEXT NOT NULL,
      source_binding_id TEXT NOT NULL,
      pointer_version INTEGER NOT NULL,
      target_binding_id TEXT NOT NULL,
      target_version INTEGER NOT NULL,
      request_id TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL CHECK(status IN ('pending','admitted','stopped')),
      target_snapshot_id TEXT UNIQUE REFERENCES exodus_execution_snapshots(snapshot_id)
        DEFERRABLE INITIALLY DEFERRED,
      CHECK ((status = 'admitted') = (target_snapshot_id IS NOT NULL))
    ) STRICT`;
    yield* sql`CREATE INDEX pending_main_context_transfers ON exodus_main_context_transfers(run_id)
      WHERE status = 'pending'`;
  }),
  [releaseMigrationManifest[20].join("_")]: retireReservePortraits,
  [releaseMigrationManifest[21].join("_")]: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // A human-created matter stays human-managed. Never infer authority from its history.
    yield* sql`ALTER TABLE exodus_matters ADD COLUMN manager_bot_id TEXT
      REFERENCES exodus_bots(bot_id) ON DELETE SET NULL`;
    yield* sql`CREATE INDEX exodus_matters_manager ON exodus_matters(manager_bot_id,status,updated_at)`;
  }),
  [releaseMigrationManifest[22].join("_")]: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Pending focus is not the current pointer or an execution authorization.
    yield* sql`ALTER TABLE exodus_current_bindings ADD COLUMN next_matter_focus_json TEXT
      CHECK (next_matter_focus_json IS NULL OR
        (binding_kind='bot_main' AND json_valid(next_matter_focus_json)
          AND json_type(next_matter_focus_json)='object'))`;
  }),
  [releaseMigrationManifest[23].join("_")]: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE exodus_user_profile (
      owner TEXT PRIMARY KEY CHECK (owner = 'user'),
      display_name TEXT NOT NULL DEFAULT '',
      handle TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      avatar TEXT NOT NULL DEFAULT 'preset:marble-1',
      preferred_language TEXT NOT NULL DEFAULT '',
      reply_style TEXT NOT NULL DEFAULT 'balanced' CHECK (reply_style IN ('concise', 'balanced', 'detailed')),
      working_hours TEXT NOT NULL DEFAULT '',
      updated_at TEXT
    ) STRICT, WITHOUT ROWID`;
  }),
  [releaseMigrationManifest[24].join("_")]: ObservationClaimClock,
  [releaseMigrationManifest[25].join("_")]: FormalDeliveryText,
  [releaseMigrationManifest[26].join("_")]: PairingCredentialDigest,
  [releaseMigrationManifest[27].join("_")]: PersonalReadFolders,
  [releaseMigrationManifest[28].join("_")]: ReviewedWorkflowRemoteScope,
  [releaseMigrationManifest[29].join("_")]: FileTaskReviews,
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
