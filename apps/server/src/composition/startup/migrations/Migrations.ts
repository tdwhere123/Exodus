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
