import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as Migrator from "effect/sql/Migrator";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

export class ServerOwnsDatabaseError extends Schema.TaggedError<ServerOwnsDatabaseError>()(
  "ServerOwnsDatabaseError",
  { stateDir: Schema.String },
) {
  override get message(): string {
    return `Another Exodus process, usually a running server, owns ${this.stateDir}, and this CLI would change its database schema. Use the \`exodus\` that matches the running server, or stop that server, then retry. The database was not changed.`;
  }
}

export class DatabaseOwnershipLockError extends Schema.TaggedError<DatabaseOwnershipLockError>()(
  "DatabaseOwnershipLockError",
  { stateDir: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not acquire server ownership of ${this.stateDir}.`;
  }
}

export interface SqliteMigratorContract {
  readonly buildMigrationHead: number;
  readonly migrationHistoryConflicts: (
    recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
  ) => Array<string>;
  readonly hasPendingMigrations: Effect.Effect<
    boolean,
    Migrator.MigrationError | SqlError.SqlError,
    SqlClient.SqlClient
  >;
  readonly runMigrations: (options?: {
    readonly toMigrationInclusive?: number | undefined;
  }) => Effect.Effect<
    ReadonlyArray<readonly [id: number, name: string]>,
    Migrator.MigrationError | SqlError.SqlError,
    SqlClient.SqlClient
  >;
}

export type DatabaseOwnershipLockFn = (
  serverRuntimeStatePath: string,
) => Effect.Effect<void, ServerOwnsDatabaseError | DatabaseOwnershipLockError, Scope.Scope>;

let defaultSqliteMigrator: SqliteMigratorContract | undefined;
let defaultDatabaseOwnershipLock: DatabaseOwnershipLockFn | undefined;

export function registerDefaultSqliteMigrator(migrator: SqliteMigratorContract): void {
  defaultSqliteMigrator = migrator;
}

export function getDefaultSqliteMigrator(): SqliteMigratorContract | undefined {
  return defaultSqliteMigrator;
}

export function requireDefaultSqliteMigrator(): SqliteMigratorContract {
  if (defaultSqliteMigrator === undefined) {
    throw new Error(
      "SqliteMigrator is not registered. Provide SqliteMigrator in context or initialize migrations first.",
    );
  }
  return defaultSqliteMigrator;
}

export function registerDefaultDatabaseOwnershipLock(lock: DatabaseOwnershipLockFn): void {
  defaultDatabaseOwnershipLock = lock;
}

export class SqliteMigrator extends Context.Reference<SqliteMigratorContract | undefined>(
  "@exodus/server/platform/sqlite/SqliteMigrationSupport/SqliteMigrator",
  { defaultValue: () => defaultSqliteMigrator },
) {}

export class DatabaseOwnershipLock extends Context.Reference<DatabaseOwnershipLockFn | undefined>(
  "@exodus/server/platform/sqlite/SqliteMigrationSupport/DatabaseOwnershipLock",
  { defaultValue: () => defaultDatabaseOwnershipLock },
) {}
