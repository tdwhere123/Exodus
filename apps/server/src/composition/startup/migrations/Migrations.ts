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
import ExtensionCatalog from "./ExtensionCatalog.ts";
import ExternalMcpDelegation from "./ExternalMcpDelegation.ts";
import ManagedSkillFiles from "./ManagedSkillFiles.ts";
import NativeIntegrations from "./settings/NativeIntegrations.ts";
import LocalSubject from "./settings/LocalSubject.ts";
import ProjectGrantAccess from "./workbench/ProjectGrantAccess.ts";
import DocumentOrganization from "./workbench/DocumentOrganization.ts";
import MatterReceipts from "./workbench/MatterReceipts.ts";
import MatterSuggestions from "./workbench/MatterSuggestions.ts";
import ExtensionRequests from "./ExtensionRequests.ts";
import Matters from "./Matters.ts";
import WorkbenchDocuments from "./WorkbenchDocuments.ts";
import WorkbenchHistory from "./workbench/WorkbenchHistory.ts";
import WorkbenchRevisionIntents from "./workbench/WorkbenchRevisionIntents.ts";
import DocumentReplyEdits from "./workbench/DocumentReplyEdits.ts";
import ExodusV010 from "./ExodusV010.ts";
import GmailExternalAccountIdentity from "./GmailExternalAccountIdentity.ts";
import InboxNotificationArchive from "./InboxNotificationArchive.ts";
import DocumentExtensions from "./DocumentExtensions.ts";
import ManagedSkillPackages from "./ManagedSkillPackages.ts";
import { collectionHealthDdl } from "./settings/collectionHealth.ts";
import { externalMcpDdl } from "./settings/externalMcp.ts";

export const migrationManifest = [...releaseMigrationManifest];
export const migrationHistoryConflicts = releaseHistoryConflicts;
export const BUILD_MIGRATION_HEAD = migrationManifest.at(-1)![0];
const loader = Migrator.fromRecord({
  "10_WorkbenchDocuments": WorkbenchDocuments,
  "11_Matters": Matters,
  "12_ExtensionRequests": ExtensionRequests,
  "13_ExtensionCatalog": ExtensionCatalog,
  "14_ExternalMcpDelegation": ExternalMcpDelegation,
  "15_ManagedSkillFiles": ManagedSkillFiles,
  "16_NativeIntegrations": NativeIntegrations,
  "17_WorkbenchHistory": WorkbenchHistory,
  "18_DocumentReplyEdits": DocumentReplyEdits,
  "19_LocalSubject": LocalSubject,
  "20_ProjectGrantAccess": ProjectGrantAccess,
  "21_DocumentOrganization": DocumentOrganization,
  "22_MatterReceipts": MatterReceipts,
  "23_MatterSuggestions": MatterSuggestions,
  "24_WorkbenchRevisionIntents": WorkbenchRevisionIntents,
  "25_ObservationCollectorBackoff": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE exodus_observation_collector_backoff (
      subscription_id TEXT PRIMARY KEY REFERENCES exodus_observation_subscriptions(subscription_id) ON DELETE CASCADE,
      subscription_version INTEGER NOT NULL,
      account_generation INTEGER,
      not_before_ms INTEGER NOT NULL
    ) STRICT`;
  }),
  "26_CalendarEntityOrder": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Repair stale current rows from still-live calendar facts, without replaying notifications.
    yield* sql`
      WITH ordered AS (
        SELECT e.subscription_id,
          json_extract(e.fact_details_json, '$.entityKey') AS entity_key,
          json_extract(e.fact_details_json, '$.stateSnapshot') AS state_json,
          e.source_id, e.source_revision, e.received_at, e.created_at, c.sequence,
          ROW_NUMBER() OVER (
            PARTITION BY e.subscription_id, json_extract(e.fact_details_json, '$.entityKey')
            ORDER BY c.sequence DESC
          ) AS newest
        FROM exodus_observation_events e
        JOIN exodus_observation_subscriptions s USING (subscription_id, collection_generation)
        JOIN exodus_observation_changes c ON c.event_id = e.event_id
        JOIN exodus_source_refs r ON r.source_id = e.source_id
        WHERE s.source_kind = 'external.calendar' AND r.deleted_at IS NULL
          AND json_type(e.fact_details_json, '$.entityKey') = 'text'
          AND json_type(e.fact_details_json, '$.stateSnapshot') = 'object'
          AND json_extract(e.fact_details_json, '$.stateSnapshot.factKind') <> 'upcoming_reminder'
      )
      UPDATE exodus_observation_entities AS entity
      SET state_json = ordered.state_json, source_id = ordered.source_id,
          source_revision = ordered.source_revision, observed_at = ordered.received_at,
          updated_at = ordered.created_at
      FROM ordered
      WHERE ordered.newest = 1 AND entity.subscription_id = ordered.subscription_id
        AND entity.entity_key = ordered.entity_key AND ordered.sequence > (
          SELECT MAX(c.sequence) FROM exodus_observation_events old
          JOIN exodus_observation_changes c ON c.event_id = old.event_id
          WHERE old.source_id = entity.source_id
        )
    `;
  }),
  "27_ExternalCollectionCoverage": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE exodus_external_collection_health ADD COLUMN last_complete_at TEXT`;
  }),
  "1_ExodusV010": ExodusV010,
  "2_ExternalCollectionHealth": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const ddl of collectionHealthDdl) yield* sql.unsafe(ddl);
  }),
  "3_ExternalMcpRegistry": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const ddl of externalMcpDdl) yield* sql.unsafe(ddl);
  }),
  "4_ManagedSkillPackages": ManagedSkillPackages,
  "5_GmailExternalAccountIdentity": GmailExternalAccountIdentity,
  "6_InboxNotificationArchive": InboxNotificationArchive,
  "7_DocumentExtensions": DocumentExtensions,
  "8_DocumentGrantScope": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE exodus_document_grants ADD COLUMN valid_from INTEGER NOT NULL DEFAULT 1 CHECK(valid_from > 0)`;
    // Only the latest catalog revision could authorize a call before this migration.
    yield* sql`UPDATE exodus_document_grants AS g SET valid_from =
      (SELECT revision FROM exodus_document_extensions e WHERE e.extension_id = g.extension_id)`;
  }),
  "9_ExtensionOrigin": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE exodus_document_extensions ADD COLUMN origin TEXT`;
  }),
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
