#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { profileDatabaseIncompatibility } from "../src/platform/sqlite/releaseDatabaseFormat.ts";
import * as HostProcess from "@exodus/shared/HostProcess";
import {
  RELEASE_HOME_NAME,
  canonicalStatePath,
  isPathWithin,
  protectedStateRoots,
} from "@exodus/shared/devHome";
import { fromJsonStringPretty } from "@exodus/shared/schemaJson";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { Argument, Command, Flag } from "effect/cli";

import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";

export const SqliteStateOperation = Schema.Literals(["query", "exec"]);
export type SqliteStateOperation = typeof SqliteStateOperation.Type;

export class SqliteStateMultipleSqlSourcesError extends Schema.TaggedError<SqliteStateMultipleSqlSourcesError>()(
  "SqliteStateMultipleSqlSourcesError",
  {},
) {
  override get message(): string {
    return "Provide only one of --sql or --file.";
  }
}

export class SqliteStateMissingSqlSourceError extends Schema.TaggedError<SqliteStateMissingSqlSourceError>()(
  "SqliteStateMissingSqlSourceError",
  {},
) {
  override get message(): string {
    return "Provide one of --sql or --file.";
  }
}

export class SqliteStateEmptySqlError extends Schema.TaggedError<SqliteStateEmptySqlError>()(
  "SqliteStateEmptySqlError",
  {},
) {
  override get message(): string {
    return "SQL input is empty.";
  }
}

export class SqliteStateDatabaseMissingError extends Schema.TaggedError<SqliteStateDatabaseMissingError>()(
  "SqliteStateDatabaseMissingError",
  {
    databasePath: Schema.String,
  },
) {
  override get message(): string {
    return `Database does not exist at '${this.databasePath}'. Start Exodus once to run migrations.`;
  }
}

class SqliteStateUpstreamHomeError extends Schema.TaggedError<SqliteStateUpstreamHomeError>()(
  "SqliteStateUpstreamHomeError",
  {},
) {
  override get message(): string {
    return "Refusing to access protected host state (~/.t3, ~/.pi, ~/.codex, or ~/.claude). Use an Exodus --base-dir.";
  }
}

export class SqliteStateSharedHomeMutationError extends Schema.TaggedError<SqliteStateSharedHomeMutationError>()(
  "SqliteStateSharedHomeMutationError",
  {},
) {
  override get message(): string {
    return "Refusing to mutate shared Exodus state. Use an isolated --base-dir.";
  }
}

export class SqliteStateSqlFileError extends Schema.TaggedError<SqliteStateSqlFileError>()(
  "SqliteStateSqlFileError",
  {
    filePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to read SQL from '${this.filePath}'.`;
  }
}

export class SqliteStateDatabaseError extends Schema.TaggedError<SqliteStateDatabaseError>()(
  "SqliteStateDatabaseError",
  {
    operation: SqliteStateOperation,
    databasePath: Schema.String,
    formatReason: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return (
      this.formatReason ?? `Failed to ${this.operation} SQLite database at '${this.databasePath}'.`
    );
  }
}

const SqliteStateValue = Schema.Union([
  Schema.Null,
  Schema.String,
  Schema.Number,
  Schema.Array(Schema.Number),
]);
const SqliteStateRow = Schema.Record(Schema.String, SqliteStateValue);
const SqliteStateQueryResult = Schema.Struct({
  operation: Schema.Literal("query"),
  database: Schema.String,
  rows: Schema.Array(SqliteStateRow),
});
const SqliteStateExecResult = Schema.Struct({
  operation: Schema.Literal("exec"),
  database: Schema.String,
  backup: Schema.String,
});
const SqliteStateResult = Schema.Union([SqliteStateQueryResult, SqliteStateExecResult]);
const encodeSqliteStateResult = Schema.encodeEffect(fromJsonStringPretty(SqliteStateResult));

export type SqliteStateResult = typeof SqliteStateResult.Type;

type RawSqliteValue = null | string | number | bigint | Uint8Array;
type RawSqliteRow = Readonly<Record<string, RawSqliteValue>>;

export interface RunSqliteStateInput {
  readonly operation: SqliteStateOperation;
  readonly baseDir: string;
  readonly sql?: string | undefined;
  readonly file?: string | undefined;
}

export interface RunSqliteStateOptions {
  readonly sharedHome?: string | undefined;
}

const resolveSqliteStateDatabase = Effect.fn("resolveSqliteStateDatabase")(function* (
  input: RunSqliteStateInput,
  options: RunSqliteStateOptions,
) {
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const baseDir = path.resolve(input.baseDir);
  const stateDir = path.join(baseDir, "userdata");
  const databasePath = path.join(stateDir, "statev2.sqlite");
  const foreignHomes = protectedStateRoots(path, home);
  const exodusHome = path.resolve(home, RELEASE_HOME_NAME);
  const sharedHomes =
    input.operation === "exec"
      ? [
          ...new Set([
            path.resolve(home, ".exodus"),
            exodusHome,
            path.resolve(options.sharedHome ?? exodusHome),
          ]),
        ]
      : [];
  const targets = [
    baseDir,
    stateDir,
    databasePath,
    ...["-wal", "-shm", "-journal"].map((suffix) => databasePath + suffix),
  ];

  const check = Effect.fn("resolveSqliteStateDatabase.checkProtectedHomes")(function* (
    candidates: ReadonlyArray<string>,
    upstreamHomes: ReadonlyArray<string>,
    liveHomes: ReadonlyArray<string>,
  ) {
    if (
      candidates.some((target) => upstreamHomes.some((root) => isPathWithin(path, root, target)))
    ) {
      return yield* new SqliteStateUpstreamHomeError();
    }
    if (candidates.some((target) => liveHomes.some((root) => isPathWithin(path, root, target)))) {
      return yield* new SqliteStateSharedHomeMutationError();
    }
  });
  yield* check(targets, foreignHomes, sharedHomes);
  const canonicalForeign = yield* Effect.forEach(foreignHomes, canonicalStatePath);
  const canonicalShared = yield* Effect.forEach(sharedHomes, canonicalStatePath);
  const canonicalTargets = yield* Effect.forEach(targets, canonicalStatePath);
  yield* check(
    canonicalTargets,
    [...foreignHomes, ...canonicalForeign],
    [...sharedHomes, ...canonicalShared],
  );
  return databasePath;
});

const resolveSqlSource = Effect.fn("resolveSqliteStateSqlSource")(function* (
  sql: string | undefined,
  file: string | undefined,
) {
  if (sql !== undefined && file !== undefined) {
    return yield* new SqliteStateMultipleSqlSourcesError();
  }
  if (sql === undefined && file === undefined) {
    return yield* new SqliteStateMissingSqlSourceError();
  }

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let source: string;
  if (sql !== undefined) {
    source = sql;
  } else {
    const filePath = path.resolve(file as string);
    source = yield* fs
      .readFileString(filePath)
      .pipe(Effect.mapError((cause) => new SqliteStateSqlFileError({ filePath, cause })));
  }

  const trimmed = source.trim();
  if (trimmed.length === 0) {
    return yield* new SqliteStateEmptySqlError();
  }
  return trimmed;
});

function normalizeSqliteValue(value: RawSqliteValue): typeof SqliteStateValue.Type {
  if (typeof value === "bigint") {
    const numericValue = Number(value);
    return Number.isSafeInteger(numericValue) ? numericValue : value.toString();
  }
  if (value instanceof Uint8Array) {
    return Array.from(value);
  }
  return value;
}

function normalizeSqliteRow(row: RawSqliteRow): typeof SqliteStateRow.Type {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, normalizeSqliteValue(value)]),
  );
}

export const runSqliteState = Effect.fn("runSqliteState")(function* (
  input: RunSqliteStateInput,
  options: RunSqliteStateOptions = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const databasePath = yield* resolveSqliteStateDatabase(input, options);
  const source = yield* resolveSqlSource(input.sql, input.file);

  if (!(yield* fs.exists(databasePath))) {
    return yield* new SqliteStateDatabaseMissingError({ databasePath });
  }
  const reason = profileDatabaseIncompatibility(databasePath, true);
  if (reason)
    return yield* new SqliteStateDatabaseError({
      databasePath,
      operation: input.operation,
      formatReason: reason,
      cause: new Error(reason),
    });
  const program = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe("PRAGMA busy_timeout = 5000").unprepared;
    // This connection can checkpoint statev2.sqlite, so it needs Sqlite.ts's F_FULLFSYNC barrier.
    yield* sql.unsafe("PRAGMA checkpoint_fullfsync = ON").unprepared;

    if (input.operation === "query") {
      const rows = yield* sql.unsafe<RawSqliteRow>(source).unprepared.pipe(
        Effect.provideService(SqlClient.SafeIntegers, true),
        Effect.map((rows) => rows.map(normalizeSqliteRow)),
      );
      return {
        operation: "query",
        database: databasePath,
        rows,
      } as const;
    }

    const timestamp = DateTime.formatIso(yield* DateTime.now).replaceAll(":", "-");
    const backupPath = `${databasePath}.backup-${timestamp}`;
    yield* sql`VACUUM INTO ${backupPath}`;
    yield* fs.chmod(backupPath, 0o600);
    yield* sql.withTransaction(sql.unsafe(source).unprepared);

    return {
      operation: "exec",
      database: databasePath,
      backup: backupPath,
    } as const;
  });

  return yield* program.pipe(
    Effect.provide(
      NodeSqliteClient.layer({
        filename: databasePath,
        readonly: input.operation === "query",
      }),
    ),
    Effect.mapError(
      (cause) =>
        new SqliteStateDatabaseError({
          operation: input.operation,
          databasePath,
          cause,
        }),
    ),
  );
});

const t3SqliteStateCommand = Command.make(
  "exodus-sqlite-state",
  {
    operation: Argument.Literals("operation", SqliteStateOperation.literals).pipe(
      Argument.withDescription("Run a read-only query or a backed-up fixture mutation."),
    ),
    baseDir: Flag.String("base-dir").pipe(
      Flag.withDescription("Explicit T3 base directory containing userdata/statev2.sqlite."),
    ),
    sql: Flag.String("sql").pipe(
      Flag.optional,
      Flag.withDescription("SQL source supplied directly on the command line."),
    ),
    file: Flag.String("file").pipe(
      Flag.optional,
      Flag.withDescription("Path to a SQL source file."),
    ),
  },
  ({ operation, baseDir, sql, file }) =>
    runSqliteState({
      operation,
      baseDir,
      sql: Option.getOrUndefined(sql),
      file: Option.getOrUndefined(file),
    }).pipe(Effect.flatMap(encodeSqliteStateResult), Effect.flatMap(Console.log)),
).pipe(
  Command.withDescription(
    "Inspect or seed an isolated T3 SQLite database with automatic backups for writes.",
  ),
);

if (import.meta.main) {
  Command.run(t3SqliteStateCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
