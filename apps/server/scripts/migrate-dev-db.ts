#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeURL from "node:url";
import * as HostProcess from "@exodus/shared/HostProcess";
import {
  RELEASE_HOME_NAME,
  canonicalStatePath,
  isPathWithin,
  protectedStateRoots,
  resolveWorktreeT3Home,
} from "@exodus/shared/devHome";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { Command, Flag } from "effect/cli";

import * as ProjectionStore from "../src/execution/engine/projection/ProjectionStore.ts";
import {
  profileDatabaseIncompatibility,
  RELEASE_APPLICATION_ID,
} from "../src/platform/sqlite/releaseDatabaseFormat.ts";
import { rebuildMessageSearch } from "../src/execution/engine/history/messageSearchIndex.ts";
import {
  layerSqliteMigrator,
  migrationHistoryConflicts,
  runMigrations,
} from "../src/composition/startup/migrations/Migrations.ts";
import {
  holdServerOwnershipLock,
  layerDatabaseOwnershipLock,
  ownershipLockPath,
  ServerOwnershipError,
} from "../src/host/connection/service/serverOwnership.ts";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import {
  copySnapshotPersonaBlobs,
  preflightSnapshotPersonaBlobs,
} from "./migrate-dev-db-persona.ts";

export class MigrateDevDbNotInWorktreeError extends Schema.TaggedError<MigrateDevDbNotInWorktreeError>()(
  "MigrateDevDbNotInWorktreeError",
  {},
) {
  override get message(): string {
    return "Not inside a linked git worktree. Pass --base-dir to target an isolated .exodus directory.";
  }
}

export class MigrateDevDbSharedHomeError extends Schema.TaggedError<MigrateDevDbSharedHomeError>()(
  "MigrateDevDbSharedHomeError",
  {},
) {
  override get message(): string {
    return "Refusing to rebuild a database inside the shared ~/.exodus or a protected host directory (~/.t3, ~/.pi, ~/.codex, or ~/.claude). Use an isolated --base-dir.";
  }
}

export class MigrateDevDbSourceMissingError extends Schema.TaggedError<MigrateDevDbSourceMissingError>()(
  "MigrateDevDbSourceMissingError",
  {
    sourcePath: Schema.String,
  },
) {
  override get message(): string {
    return `Source database does not exist at '${this.sourcePath}'.`;
  }
}

class MigrateDevDbUpstreamSourceError extends Schema.TaggedError<MigrateDevDbUpstreamSourceError>()(
  "MigrateDevDbUpstreamSourceError",
  {},
) {
  override get message(): string {
    return "Refusing to read a migration source inside a protected host directory (~/.t3, ~/.pi, ~/.codex, or ~/.claude). Use an Exodus database.";
  }
}

export class MigrateDevDbSourceIsDestinationError extends Schema.TaggedError<MigrateDevDbSourceIsDestinationError>()(
  "MigrateDevDbSourceIsDestinationError",
  {
    sourcePath: Schema.String,
  },
) {
  override get message(): string {
    return `Source database '${this.sourcePath}' resolves to a path this command rewrites. Pick a different --source or --base-dir.`;
  }
}

class MigrateDevDbSourceSchemaError extends Schema.TaggedError<MigrateDevDbSourceSchemaError>()(
  "MigrateDevDbSourceSchemaError",
  {
    sourcePath: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Source database '${this.sourcePath}' has incompatible migration history: ${this.reason}. Use a source database from this checkout.`;
  }
}

export class MigrateDevDbServerRunningError extends Schema.TaggedError<MigrateDevDbServerRunningError>()(
  "MigrateDevDbServerRunningError",
  {
    databasePath: Schema.String,
    pid: Schema.Number,
  },
) {
  override get message(): string {
    return `Dev database at '${this.databasePath}' is open by a running server (pid ${this.pid} per server-runtime.json). Stop that server first; if that pid is not actually an Exodus server (stale descriptor, reused pid), delete the server-runtime.json next to the database and retry.`;
  }
}

export class MigrateDevDbDestinationBusyError extends Schema.TaggedError<MigrateDevDbDestinationBusyError>()(
  "MigrateDevDbDestinationBusyError",
  {
    databasePath: Schema.String,
    reason: Schema.Literals(["write-locked", "wal-held"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    const detail =
      this.reason === "write-locked"
        ? "the database is write-locked"
        : "another connection is holding its WAL";
    return `Dev database at '${this.databasePath}' looks in use (${detail}). Stop the dev server first; if none is running, delete the -wal/-shm files next to it.`;
  }
}

export class MigrateDevDbPhaseError extends Schema.TaggedError<MigrateDevDbPhaseError>()(
  "MigrateDevDbPhaseError",
  {
    phase: Schema.Literals(["snapshot", "prune", "compact", "migrate"]),
    formatReason: Schema.optional(Schema.String),
    databasePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return (
      this.formatReason ?? `migrate-dev-db failed during ${this.phase} on '${this.databasePath}'.`
    );
  }
}

const isMigrateDevDbPhaseError = Schema.is(MigrateDevDbPhaseError);

export interface RunMigrateDevDbInput {
  readonly baseDir?: string | undefined;
  readonly source?: string | undefined;
  readonly projects: number;
  readonly threadsPerProject: number;
}

export interface RunMigrateDevDbOptions {
  /** Override the default source home and also protect it from destination writes. */
  readonly sharedHome?: string | undefined;
}

interface KeptProject {
  readonly title: string;
  readonly threads: number;
}

const DATABASE_SIDECAR_SUFFIXES = ["-wal", "-shm"];
const DATABASE_FILE_SUFFIXES = ["", ...DATABASE_SIDECAR_SUFFIXES];

const ServerRuntimeState = Schema.fromJsonString(Schema.Struct({ pid: Schema.Number }));
const decodeServerRuntimeState = Schema.decodeEffect(ServerRuntimeState);

const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const ensureNoActiveRuntime = Effect.fn("ensureNoActiveDevRuntime")(function* (
  databasePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const runtimeStatePath = path.join(path.dirname(databasePath), "server-runtime.json");
  const runtimeState = yield* fs
    .readFileString(runtimeStatePath)
    .pipe(Effect.flatMap(decodeServerRuntimeState), Effect.option);
  if (Option.isSome(runtimeState) && isProcessAlive(runtimeState.value.pid)) {
    return yield* new MigrateDevDbServerRunningError({
      databasePath,
      pid: runtimeState.value.pid,
    });
  }
});

// Leftover -shm files can come from read-only connections.
const ensureNotInUse = Effect.fn("ensureDevDbNotInUse")(function* (databasePath: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* ensureNoActiveRuntime(databasePath);
  if (!(yield* fs.exists(databasePath))) {
    return;
  }
  const checkpoint = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe("PRAGMA busy_timeout = 0").unprepared;
    yield* sql.unsafe("BEGIN IMMEDIATE").unprepared;
    yield* sql.unsafe("ROLLBACK").unprepared;
    return yield* sql.unsafe<{ busy: number }>("PRAGMA wal_checkpoint(TRUNCATE)").unprepared;
  }).pipe(
    Effect.provide(NodeSqliteClient.layer({ filename: databasePath })),
    Effect.mapError(
      (cause) =>
        new MigrateDevDbDestinationBusyError({
          databasePath,
          reason: "write-locked",
          cause,
        }),
    ),
  );
  if (checkpoint[0] !== undefined && Number(checkpoint[0].busy) !== 0) {
    return yield* new MigrateDevDbDestinationBusyError({
      databasePath,
      reason: "wal-held",
    });
  }
});

const RECOVERY_KINDS: ReadonlyArray<ProjectionStore.ProjectionRecoveryKind> = [
  "queued-runs",
  "runtime",
  "subagent-results",
  "delegated-completions",
];

const CLEARED_TABLES: ReadonlyArray<string> = [
  "orchestration_v2_effect_outbox",
  "auth_sessions",
  "auth_pairing_links",
  "peer_environment_links",
];

const PROVIDER_SESSIONS_TABLE = "orchestration_v2_projection_provider_sessions";
const FTS5_SHADOW_SUFFIXES = ["_data", "_idx", "_content", "_docsize", "_config"];

const quoteSqliteIdent = (value: string) => `"${value.replaceAll('"', '""')}"`;

// Settled threads stay: they are most of real history, and the UI shows them.
const rootIsVisible = (sql: SqlClient.SqlClient) => sql`
  root.deleted_at IS NULL
  AND json_extract(root.payload_json, '$.deletedAt') IS NULL
  AND json_extract(root.payload_json, '$.archivedAt') IS NULL`;

// One read transaction keeps the source validation and copy consistent with concurrent writes.
const copySourceSlice = Effect.fn("copyDevDbSourceSlice")(function* (sourcePath: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ATTACH DATABASE ${`${NodeURL.pathToFileURL(sourcePath).href}?mode=ro`} AS src`;

  yield* sql.withTransaction(
    Effect.gen(function* () {
      const [id] = yield* sql<{ application_id: number }>`PRAGMA src.application_id`;
      if (id?.application_id !== RELEASE_APPLICATION_ID)
        return yield* new MigrateDevDbSourceSchemaError({
          sourcePath,
          reason: "source is not a release-format database",
        });
      // Recreated tables can be listed before the tables their rows reference.
      yield* sql`PRAGMA defer_foreign_keys = ON`;
      const schema = yield* sql<{ type: string; name: string; sql: string }>`
        SELECT type, name, sql FROM src.sqlite_master
        WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'`;
      if (!schema.some(({ name }) => name === "effect_sql_migrations")) {
        return yield* new MigrateDevDbSourceSchemaError({
          sourcePath,
          reason: "missing migration ledger",
        });
      }
      const history = yield* sql<{ id: number; name: string }>`
        SELECT migration_id AS id, name FROM src.effect_sql_migrations ORDER BY migration_id`;
      const conflicts = migrationHistoryConflicts(history);
      if (history.length === 0 || conflicts.length > 0) {
        return yield* new MigrateDevDbSourceSchemaError({
          sourcePath,
          reason: history.length === 0 ? "empty migration ledger" : conflicts.join(", "),
        });
      }
      const threadColumns = yield* sql<{ name: string; notnull: number }>`
        SELECT m.name, c."notnull" FROM src.sqlite_master m, pragma_table_info(m.name, 'src') c
        WHERE m.type = 'table' AND c.name = 'thread_id'`;
      const threadIdNullable = new Map(threadColumns.map((row) => [row.name, row.notnull === 0]));
      // Generated columns are in SELECT * but cannot be inserted, so copy only stored columns.
      const insertableColumns = yield* sql<{ table_name: string; column_name: string }>`
        SELECT m.name AS table_name, c.name AS column_name
        FROM src.sqlite_master m, pragma_table_info(m.name, 'src') c
        WHERE m.type = 'table'
        ORDER BY m.name, c.cid`;
      const columnsByTable = new Map<string, string[]>();
      for (const { table_name, column_name } of insertableColumns) {
        const columns = columnsByTable.get(table_name);
        if (columns) columns.push(column_name);
        else columnsByTable.set(table_name, [column_name]);
      }
      // FTS5 makes its own shadow tables and contentless rows cannot be copied:
      // create the virtual table, skip its shadow tables and rows, and rebuild the
      // index once the messages and triggers are in.
      const virtualTables = schema
        .filter((entry) => entry.type === "table" && /^CREATE VIRTUAL TABLE/i.test(entry.sql))
        .map((entry) => entry.name);
      const isShadowTable = (name: string) =>
        virtualTables.some((virtual) =>
          FTS5_SHADOW_SUFFIXES.some((suffix) => name === `${virtual}${suffix}`),
        );
      const tables = schema.filter((entry) => entry.type === "table" && !isShadowTable(entry.name));
      // A row that points into a cleared table cannot be copied, so whatever references one is
      // cleared with it, however far down the chain a newer migration added it.
      const references = yield* sql<{ name: string; parent: string }>`
        SELECT m.name, f."table" AS parent FROM src.sqlite_master m, pragma_foreign_key_list(m.name, 'src') f
        WHERE m.type = 'table'`;
      const cleared = new Set(CLEARED_TABLES);
      for (let grew = true; grew;) {
        grew = false;
        for (const { name, parent } of references) {
          if (cleared.has(parent) && !cleared.has(name)) {
            cleared.add(name);
            grew = true;
          }
        }
      }

      for (const table of tables) yield* sql.unsafe(table.sql).unprepared;
      yield* sql`CREATE TEMP TABLE copied_threads (thread_id TEXT PRIMARY KEY)`;
      yield* sql`INSERT OR IGNORE INTO copied_threads
        SELECT family.thread_id FROM src.orchestration_v2_projection_threads family
        JOIN src.orchestration_v2_projection_threads root ON root.thread_id =
          COALESCE(json_extract(family.payload_json, '$.lineage.rootThreadId'), family.thread_id)
        WHERE ${rootIsVisible(sql)}`;
      for (const { name } of tables) {
        if (cleared.has(name) || virtualTables.includes(name)) continue;
        const nullable = threadIdNullable.get(name);
        const filter =
          name === "exodus_domain_events"
            ? // Two ranges let SQLite seek the (aggregate_kind, stream_id) index instead of scanning.
              `WHERE (aggregate_kind = 'thread' AND stream_id IN (SELECT thread_id FROM copied_threads))
                OR aggregate_kind < 'thread' OR aggregate_kind > 'thread'`
            : nullable === undefined || name === PROVIDER_SESSIONS_TABLE
              ? ""
              : `WHERE thread_id IN (SELECT thread_id FROM copied_threads)${nullable ? " OR thread_id IS NULL" : ""}`;
        const columns = columnsByTable.get(name);
        if (columns === undefined || columns.length === 0) continue;
        const quoted = columns.map(quoteSqliteIdent).join(", ");
        yield* sql.unsafe(
          `INSERT INTO main.${quoteSqliteIdent(name)} (${quoted}) SELECT ${quoted} FROM src.${quoteSqliteIdent(name)} ${filter}`,
        ).unprepared;
      }
      yield* sql`DELETE FROM main.sqlite_sequence`;
      yield* sql`INSERT INTO main.sqlite_sequence SELECT name, seq FROM src.sqlite_sequence`;
      for (const entry of schema) {
        if (entry.type !== "table") yield* sql.unsafe(entry.sql).unprepared;
      }
      // The slice reconstructs rows/DDL; it must also carry the admitted release identity.
      yield* sql.unsafe(`PRAGMA main.application_id=${RELEASE_APPLICATION_ID}`);
      yield* rebuildMessageSearch(sql);
      const violations = yield* sql`PRAGMA main.foreign_key_check`;
      if (violations.length > 0) {
        return yield* new MigrateDevDbPhaseError({
          phase: "snapshot",
          databasePath: sourcePath,
          cause: new Error(`Snapshot has ${violations.length} foreign key violation(s).`),
        });
      }
    }),
  );
  yield* sql`DETACH DATABASE src`;
});

const pruneSnapshot = Effect.fn("pruneDevDbSnapshot")(function* (input: RunMigrateDevDbInput) {
  const sql = yield* SqlClient.SqlClient;

  // Usage-limit recovery also depends on settings; exclude latest-run failures and recovery choices.
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const recoveryThreadIds = yield* Effect.forEach(RECOVERY_KINDS, (kind) =>
    projections.getRecoveryThreadIds(kind),
  );
  yield* sql`CREATE TEMP TABLE live_threads (thread_id TEXT PRIMARY KEY)`;
  for (const threadId of new Set(recoveryThreadIds.flat())) {
    yield* sql`INSERT INTO live_threads (thread_id) VALUES (${threadId})`;
  }
  yield* sql`INSERT OR IGNORE INTO live_threads (thread_id)
    SELECT r.thread_id FROM orchestration_v2_projection_runs r
    WHERE r.status = 'failed' AND r.ordinal = (
      SELECT MAX(latest.ordinal) FROM orchestration_v2_projection_runs latest
      WHERE latest.thread_id = r.thread_id)
    UNION
    SELECT thread_id FROM orchestration_v2_projection_threads
    WHERE json_extract(payload_json, '$.limitRecovery') IS NOT NULL`;

  // Clone or drop whole thread families to preserve fork and subagent lineage reads.
  yield* sql`CREATE TEMP TABLE thread_families AS
    SELECT thread_id, updated_at,
      COALESCE(json_extract(payload_json, '$.lineage.rootThreadId'), thread_id) AS root_id
    FROM orchestration_v2_projection_threads`;

  yield* sql`CREATE TEMP TABLE stopped_families AS
    SELECT f.root_id, root.project_id, MAX(f.updated_at) AS updated_at, COUNT(*) AS size
    FROM thread_families f
    JOIN orchestration_v2_projection_threads root ON root.thread_id = f.root_id
    WHERE ${rootIsVisible(sql)}
    GROUP BY f.root_id, root.project_id
    HAVING SUM(f.thread_id IN (SELECT thread_id FROM live_threads)) = 0`;

  yield* sql`CREATE TEMP TABLE kept_projects AS
    SELECT p.project_id
    FROM projection_projects p
    LEFT JOIN (
      SELECT project_id, MAX(updated_at) AS last_stopped_at
      FROM stopped_families
      GROUP BY project_id
    ) q ON q.project_id = p.project_id
    WHERE p.deleted_at IS NULL
    ORDER BY (q.last_stopped_at IS NULL) ASC,
      COALESCE(q.last_stopped_at, p.updated_at) DESC
    LIMIT ${input.projects}`;

  yield* sql`CREATE TEMP TABLE kept_threads AS
    SELECT f.thread_id FROM thread_families f
    WHERE f.root_id IN (
      SELECT root_id FROM (
        SELECT
          sf.root_id,
          ROW_NUMBER() OVER (
            PARTITION BY sf.project_id
            ORDER BY sf.updated_at DESC
          ) AS recency_rank
        FROM stopped_families sf
        JOIN kept_projects kp ON kp.project_id = sf.project_id
        -- One orchestrator family can hold hundreds of subagents and most of
        -- the database, so a family larger than the limit is skipped.
        WHERE sf.size <= ${input.threadsPerProject}
      )
      WHERE recency_rank <= ${input.threadsPerProject}
    )`;

  const threadTables = yield* sql<{ name: string }>`
    SELECT m.name FROM sqlite_master m, pragma_table_info(m.name) c
    WHERE m.type = 'table' AND c.name = 'thread_id'
      AND m.name <> ${PROVIDER_SESSIONS_TABLE}`;

  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DELETE FROM projection_projects
        WHERE project_id NOT IN (SELECT project_id FROM kept_projects)`;
      yield* sql`DELETE FROM ${sql(PROVIDER_SESSIONS_TABLE)}
        WHERE COALESCE(thread_id, '') NOT IN (SELECT thread_id FROM kept_threads)
          AND provider_session_id NOT IN (
            SELECT provider_session_id FROM orchestration_v2_projection_provider_session_bindings
            WHERE thread_id IN (SELECT thread_id FROM kept_threads)
          )`;
      for (const { name } of threadTables) {
        yield* sql.unsafe(
          `DELETE FROM "${name}" WHERE thread_id NOT IN (SELECT thread_id FROM kept_threads)`,
        ).unprepared;
      }
      yield* sql`DELETE FROM orchestration_v2_projection_context_transfers
        WHERE source_thread_id NOT IN (SELECT thread_id FROM kept_threads)
           OR target_thread_id NOT IN (SELECT thread_id FROM kept_threads)`;
      yield* sql`DELETE FROM exodus_domain_events
        WHERE (aggregate_kind = 'thread'
            AND stream_id NOT IN (SELECT thread_id FROM kept_threads))
           OR (aggregate_kind = 'project'
            AND stream_id NOT IN (SELECT project_id FROM kept_projects))`;
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.pullRequests', json((
          SELECT json_group_array(json_remove(link.value, '$.watch') ORDER BY link.key)
          FROM json_each(payload_json, '$.pullRequests') AS link)))
        WHERE EXISTS (
          SELECT 1 FROM json_each(payload_json, '$.pullRequests') AS link
          WHERE json_extract(link.value, '$.watch') IS NOT NULL)`;
      // Copied threads keep their real worktree paths, where a settle script would run.
      yield* sql`UPDATE projection_projects
        SET scripts_json = (
          SELECT json_group_array(json_remove(script.value, '$.runOnSettle') ORDER BY script.key)
          FROM json_each(scripts_json) AS script)
        WHERE EXISTS (
          SELECT 1 FROM json_each(scripts_json) AS script
          WHERE json_extract(script.value, '$.runOnSettle') IS NOT NULL)`;
      for (const table of CLEARED_TABLES) {
        yield* sql`DELETE FROM ${sql(table)}`;
      }
      yield* sql`DELETE FROM exodus_command_receipts WHERE command_id IS NOT NULL`;
    }),
  );

  const keptProjects = yield* sql<{ title: string; threads: number }>`
    SELECT
      p.title,
      (SELECT COUNT(*) FROM orchestration_v2_projection_threads t
        WHERE t.project_id = p.project_id) AS threads
    FROM projection_projects p
    ORDER BY p.updated_at DESC`;
  const [events] = yield* sql<{ count: number }>`
    SELECT COUNT(*) AS count FROM exodus_domain_events`;

  return {
    projects: keptProjects as ReadonlyArray<KeptProject>,
    eventCount: events?.count ?? 0,
  };
});

const resolveMigrationDestination = Effect.fn("migrateDevDb.resolveMigrationDestination")(
  function* (baseDir: string, protectedHomes: ReadonlyArray<string>) {
    const path = yield* Path.Path;
    const insideAnyHome = (candidate: string, homes: ReadonlyArray<string>) =>
      homes.some((home) => isPathWithin(path, home, candidate));
    if (insideAnyHome(baseDir, protectedHomes)) {
      return yield* new MigrateDevDbSharedHomeError();
    }
    const canonicalHomes = yield* Effect.forEach(protectedHomes, canonicalStatePath);
    const allHomes = [...protectedHomes, ...canonicalHomes];
    const canonicalBaseDir = yield* canonicalStatePath(baseDir);
    if (insideAnyHome(canonicalBaseDir, allHomes)) {
      return yield* new MigrateDevDbSharedHomeError();
    }
    const stateDir = yield* canonicalStatePath(path.join(canonicalBaseDir, "userdata"));
    if (insideAnyHome(stateDir, allHomes)) {
      return yield* new MigrateDevDbSharedHomeError();
    }
    const databasePath = path.join(stateDir, "statev2.sqlite");
    const snapshotPath = `${databasePath}.migrate-dev-db-tmp`;
    const lockPath = ownershipLockPath(stateDir);
    if ((yield* canonicalStatePath(lockPath)) !== lockPath) {
      return yield* new ServerOwnershipError({
        stateDir,
        cause: new Error("The server ownership lock must not be redirected."),
      });
    }
    const rewrittenPaths = yield* Effect.forEach(
      [databasePath, snapshotPath].flatMap((file) =>
        DATABASE_FILE_SUFFIXES.map((suffix) => file + suffix),
      ),
      canonicalStatePath,
    );
    if (rewrittenPaths.some((file) => insideAnyHome(file, allHomes))) {
      return yield* new MigrateDevDbSharedHomeError();
    }
    return { stateDir, databasePath, rewrittenPaths: [...rewrittenPaths, lockPath] };
  },
);

const resolveMigrationSource = Effect.fn("migrateDevDb.resolveMigrationSource")(function* (
  sourcePath: string,
  foreignHomes: readonly string[],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (foreignHomes.some((root) => isPathWithin(path, root, sourcePath))) {
    return yield* new MigrateDevDbUpstreamSourceError();
  }
  const canonicalForeign = yield* Effect.forEach(foreignHomes, canonicalStatePath);
  const canonicalSource = yield* canonicalStatePath(sourcePath);
  const sourceFiles = yield* Effect.forEach(
    DATABASE_FILE_SUFFIXES.map((suffix) => canonicalSource + suffix),
    canonicalStatePath,
  );
  if (
    [...foreignHomes, ...canonicalForeign].some((root) =>
      sourceFiles.some((file) => isPathWithin(path, root, file)),
    )
  ) {
    return yield* new MigrateDevDbUpstreamSourceError();
  }
  if (!(yield* fs.exists(canonicalSource))) {
    return yield* new MigrateDevDbSourceMissingError({ sourcePath });
  }
  return canonicalSource;
});

export const runMigrateDevDb = Effect.fn("runMigrateDevDb")(function* (
  input: RunMigrateDevDbInput,
  options: RunMigrateDevDbOptions = {},
) {
  // Negative SQLite LIMITs mean unlimited; validate direct callers as well as CLI flags.
  if (input.projects < 1 || input.threadsPerProject < 0) {
    return yield* Effect.die("projects must be >= 1 and threadsPerProject >= 0");
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const home = yield* HostProcess.HomeDirectory;
  const exodusHome = path.resolve(home, RELEASE_HOME_NAME);
  const foreignHomes = protectedStateRoots(path, home);
  const sharedHome = path.resolve(options.sharedHome ?? exodusHome);
  const sourcePath = path.resolve(
    input.source ?? path.join(sharedHome, "userdata", "statev2.sqlite"),
  );

  const baseDir =
    input.baseDir !== undefined
      ? path.resolve(input.baseDir)
      : yield* resolveWorktreeT3Home(process.cwd());
  if (baseDir === undefined) {
    return yield* new MigrateDevDbNotInWorktreeError();
  }
  const { stateDir, databasePath, rewrittenPaths } = yield* resolveMigrationDestination(
    path.resolve(baseDir),
    [...new Set([path.resolve(home, ".exodus"), exodusHome, sharedHome, ...foreignHomes])],
  );

  const canonicalSourcePath = yield* resolveMigrationSource(sourcePath, foreignHomes);
  if (rewrittenPaths.includes(canonicalSourcePath)) {
    return yield* new MigrateDevDbSourceIsDestinationError({ sourcePath });
  }

  const sourceReason = profileDatabaseIncompatibility(canonicalSourcePath, true);
  if (sourceReason)
    return yield* new MigrateDevDbSourceSchemaError({ sourcePath, reason: sourceReason });
  const targetReason = profileDatabaseIncompatibility(databasePath);
  if (targetReason)
    return yield* new MigrateDevDbPhaseError({
      phase: "snapshot",
      databasePath,
      formatReason: targetReason,
      cause: new Error(targetReason),
    });
  yield* fs.makeDirectory(stateDir, { recursive: true });

  const wrapPhase =
    (phase: MigrateDevDbPhaseError["phase"], phaseDatabasePath: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isMigrateDevDbPhaseError(cause)
            ? cause
            : new MigrateDevDbPhaseError({ phase, databasePath: phaseDatabasePath, cause }),
        ),
      );

  const { executedMigrations, pruned } = yield* Effect.gen(function* () {
    const stagingDir = yield* fs.makeTempDirectoryScoped({
      directory: stateDir,
      prefix: ".migrate-dev-db-",
    });
    const snapshotPath = path.join(stagingDir, "snapshot.sqlite");
    const compactedPath = path.join(stagingDir, "statev2.sqlite");
    const snapshot = NodeSqliteClient.layer({ filename: snapshotPath });
    const compacted = NodeSqliteClient.layer({ filename: compactedPath });
    yield* Console.log(`Copying visible threads from ${sourcePath} (read-only)...`);
    yield* copySourceSlice(canonicalSourcePath).pipe(
      Effect.provide(snapshot),
      Effect.catchTags({
        SqlError: (cause) =>
          Effect.fail(
            new MigrateDevDbPhaseError({ phase: "snapshot", databasePath: sourcePath, cause }),
          ),
      }),
    );
    yield* ensureNoActiveRuntime(databasePath);
    yield* copySnapshotPersonaBlobs(path.dirname(canonicalSourcePath), stagingDir).pipe(
      Effect.provide(snapshot),
      wrapPhase("snapshot", sourcePath),
    );

    // Finish any supported release migrations on the private snapshot, never on the source.
    yield* Console.log("Running migrations on the snapshot...");
    const executed = yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.unsafe("PRAGMA foreign_keys = ON").unprepared;
      return yield* runMigrations();
    }).pipe(
      Effect.provide(Layer.merge(snapshot, layerSqliteMigrator)),
      wrapPhase("migrate", snapshotPath),
    );

    yield* Console.log(
      `Pruning to ${input.projects} projects, ${input.threadsPerProject} stopped threads each...`,
    );
    const result = yield* pruneSnapshot(input).pipe(
      Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(snapshot))),
      wrapPhase("prune", snapshotPath),
    );

    yield* Console.log(`Compacting into ${databasePath}...`);
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`VACUUM INTO ${compactedPath}`;
    }).pipe(Effect.provide(snapshot), wrapPhase("compact", databasePath));
    yield* fs.chmod(compactedPath, 0o600);
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // VACUUM INTO loses WAL mode; restore the server boot setting before publishing.
      yield* sql.unsafe("PRAGMA journal_mode = WAL").unprepared;
    }).pipe(Effect.provide(compacted), wrapPhase("compact", databasePath));

    const publishPersona = yield* preflightSnapshotPersonaBlobs(stagingDir, databasePath).pipe(
      Effect.provide(compacted),
      wrapPhase("snapshot", databasePath),
    );
    // Both server startup and another snapshot publisher must acquire this same lock.
    yield* holdServerOwnershipLock(path.join(stateDir, "server-runtime.json"));
    yield* ensureNotInUse(databasePath);
    yield* publishPersona(
      Effect.gen(function* () {
        yield* ensureNotInUse(databasePath);
        for (const suffix of DATABASE_SIDECAR_SUFFIXES) {
          yield* fs.remove(`${databasePath}${suffix}`, { force: true });
        }
        yield* fs.rename(compactedPath, databasePath);
      }).pipe(wrapPhase("compact", databasePath)),
    ).pipe(wrapPhase("snapshot", databasePath));
    return { executedMigrations: executed, pruned: result };
  }).pipe(Effect.scoped);

  const size = (yield* fs.stat(databasePath)).size;
  return {
    databasePath,
    sizeBytes: Number(size),
    projects: pruned.projects,
    eventCount: pruned.eventCount,
    executedMigrations: executedMigrations.map(([id, name]) => `${id}_${name}`),
  };
});

const formatSize = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${(bytes / 1024).toFixed(0)} KB`;

export const migrateDevDbCommand = Command.make(
  "migrate-dev-db",
  {
    projects: Flag.Int("projects").pipe(
      Flag.withDefault(5),
      Flag.withDescription("How many recently updated projects to keep."),
    ),
    threadsPerProject: Flag.Int("threads-per-project").pipe(
      Flag.withDefault(10),
      Flag.withDescription(
        "How many recent stopped threads, with their forks and subagents, to keep per project. A family with more threads than this is skipped.",
      ),
    ),
    baseDir: Flag.String("base-dir").pipe(
      Flag.optional,
      Flag.withDescription(
        "Isolated .exodus directory. Defaults to the current worktree's .exodus.",
      ),
    ),
    source: Flag.String("source").pipe(
      Flag.optional,
      Flag.withDescription("Source database. Defaults to ~/.exodus/userdata/statev2.sqlite."),
    ),
  },
  ({ projects, threadsPerProject, baseDir, source }) =>
    Effect.gen(function* () {
      const result = yield* runMigrateDevDb({
        projects,
        threadsPerProject,
        baseDir: Option.getOrUndefined(baseDir),
        source: Option.getOrUndefined(source),
      });
      yield* Console.log("");
      yield* Console.log(
        `Dev database ready: ${result.databasePath} (${formatSize(result.sizeBytes)})`,
      );
      for (const project of result.projects) {
        yield* Console.log(`  ${project.title}: ${project.threads} threads`);
      }
      yield* Console.log(`  ${result.eventCount} orchestration events kept`);
      yield* Console.log(
        result.executedMigrations.length === 0
          ? "  Migrations: already current (no new migrations in this checkout)"
          : `  Migrations applied: ${result.executedMigrations.join(", ")}`,
      );
    }),
).pipe(
  Command.withDescription(
    "Rebuild the worktree dev database from a pruned snapshot of the shared ~/.exodus data, then run migrations.",
  ),
);

if (import.meta.main) {
  Command.run(migrateDevDbCommand, { version: "0.0.0" }).pipe(
    Effect.provide(
      Layer.mergeAll(NodeServices.layer, layerSqliteMigrator, layerDatabaseOwnershipLock),
    ),
    NodeRuntime.runMain,
  );
}
