import * as NodeSqlite from "node:sqlite";
import * as NodeUtil from "node:util";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { identity } from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Client from "effect/sql/SqlClient";
import type { Connection } from "effect/sql/SqlConnection";
import { SqlError, classifySqliteError } from "effect/sql/SqlError";

// SqlClient masks transaction acquisition, so readOnly carries the caller's interruption policy.
export const ReadOnly = Context.Reference<typeof Effect.interruptible | undefined>(
  "@exodus/shared/nodeSqliteClient/ReadOnly",
  { defaultValue: () => undefined },
);

export class UnsupportedNodeSqliteOperationError extends Schema.TaggedError<UnsupportedNodeSqliteOperationError>()(
  "UnsupportedNodeSqliteOperationError",
  {},
) {
  override get message(): string {
    return "Node SQLite does not support executeStream.";
  }
}

export const classifyError = (cause: unknown, message: string, operation: string) => {
  if (
    Predicate.hasProperty(cause, "errcode") &&
    typeof cause.errcode === "number" &&
    !Predicate.hasProperty(cause, "errno")
  ) {
    Object.assign(cause, { errno: cause.errcode });
  }
  return classifySqliteError(cause, { message, operation });
};

// SQLite retains text/blob bindings until rebind or finalization; node:sqlite cannot clear them.
const LARGE_BINDING_SIZE = 64 * 1024;

const isBlob = (value: unknown): value is ArrayBufferView | ArrayBufferLike =>
  ArrayBuffer.isView(value) || NodeUtil.types.isAnyArrayBuffer(value);

const bindingSize = (value: unknown): number => {
  if (typeof value === "string") {
    return value.length;
  }
  return isBlob(value) ? value.byteLength : 0;
};

export const hasLargeBinding = (params: ReadonlyArray<unknown>): boolean => {
  try {
    let size = 0;
    for (const param of params) {
      if (
        (typeof param === "object" || typeof param === "function") &&
        param !== null &&
        !isBlob(param)
      ) {
        // Named parameters may be callable objects; read data properties only to avoid invoking getters twice.
        for (const property of Object.values(Object.getOwnPropertyDescriptors(param))) {
          if (!property.enumerable) continue;
          if (!("value" in property)) return true;
          size += bindingSize(property.value);
        }
      } else {
        size += bindingSize(param);
      }
    }
    return size > LARGE_BINDING_SIZE;
  } catch {
    return true;
  }
};

// Separate read-only connections refuse a database outside WAL mode; retrying cannot change that.
export const NOT_WAL = "ERR_SQLITE_NOT_WAL";

interface ConnectionConfig {
  readonly readOnly: boolean;
  readonly requireWal: boolean;
}

// Connection setup runs inside the database layer or a reader pool acquisition.
const openDatabase = Effect.fnUntraced(function* (filename: string, config: ConnectionConfig) {
  const scope = yield* Effect.scope;
  const db = yield* Effect.try({
    try: () => {
      // A read-only open cannot be undone by SQL, unlike PRAGMA query_only.
      const next = new NodeSqlite.DatabaseSync(filename, {
        readOnly: config.readOnly,
        allowExtension: false,
      });
      try {
        if (config.requireWal) {
          next.exec("PRAGMA busy_timeout = 5000;");
          // Reads the header and checks WAL; without WAL a reader's shared lock blocks commits.
          const row = next.prepare("PRAGMA journal_mode").get() as
            | { journal_mode?: unknown }
            | undefined;
          const mode = String(row?.journal_mode ?? "").toLowerCase();
          if (mode !== "wal") {
            throw Object.assign(new Error(`database uses journal_mode ${mode}, not wal`), {
              code: NOT_WAL,
            });
          }
        }
        return next;
      } catch (cause) {
        try {
          next.close();
        } catch {}
        throw cause;
      }
    },
    catch: (cause) =>
      new SqlError({
        reason: classifyError(cause, "Failed to open database", "open"),
      }),
  });
  yield* Scope.addFinalizer(
    scope,
    Effect.try({
      try: () => db.close(),
      catch: (cause) =>
        new SqlError({
          reason: classifyError(cause, "Failed to close database", "close"),
        }),
    }).pipe(Effect.orDie),
  );
  return db;
});

function makeStatementRunner() {
  const statementReaderCache = new WeakMap<NodeSqlite.StatementSync, boolean>();
  const hasRows = (statement: NodeSqlite.StatementSync): boolean => {
    const cached = statementReaderCache.get(statement);
    if (cached !== undefined) {
      return cached;
    }
    const value = statement.columns().length > 0;
    statementReaderCache.set(statement, value);
    return value;
  };

  const runStatement = (
    statement: NodeSqlite.StatementSync,
    params: ReadonlyArray<unknown>,
    mode: "rows" | "raw" | "values" = "rows",
  ) =>
    Effect.withFiber<ReadonlyArray<any>, SqlError>((fiber) => {
      let arrays = false;
      let result: Exit.Exit<ReadonlyArray<unknown>, SqlError>;
      try {
        statement.setReadBigInts(Boolean(Context.get(fiber.context, Client.SafeIntegers)));
        if (hasRows(statement)) {
          arrays = mode === "values";
          if (arrays) statement.setReturnArrays(true);
          result = Exit.succeed(statement.all(...(params as any)));
        } else {
          // `run` reports the connection's last insert rowid even for BEGIN. One above 2^53
          // throws on conversion after the statement already took effect, so a discarded
          // result is read as BigInt.
          if (mode !== "raw") statement.setReadBigInts(true);
          const value = statement.run(...(params as any));
          result = Exit.succeed(mode === "raw" ? (value as unknown as ReadonlyArray<unknown>) : []);
        }
      } catch (cause) {
        result = Exit.fail(
          new SqlError({
            reason: classifyError(cause, "Failed to execute statement", "execute"),
          }),
        );
      }
      if (arrays) {
        try {
          statement.setReturnArrays(false);
        } catch (cause) {
          return Exit.die(
            new SqlError({
              reason: classifyError(
                cause,
                "Failed to reset statement result mode",
                "resetResultMode",
              ),
            }),
          );
        }
      }
      return result;
    });
  return runStatement;
}

// The owning layer or pool traces acquisition.
export const makeInProcessConnection = Effect.fnUntraced(function* (
  filename: string,
  config: ConnectionConfig,
) {
  const db = yield* openDatabase(filename, config);
  const runStatement = makeStatementRunner();
  const prepare = (sql: string) =>
    Effect.try({
      try: () => db.prepare(sql),
      catch: (cause) =>
        new SqlError({
          reason: classifyError(cause, "Failed to prepare statement", "prepare"),
        }),
    });

  const prepareCache = yield* Cache.makeWith(prepare, {
    capacity: 200,
    // A transient prepare failure must not outlive the lock or missing schema.
    timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(10) : Duration.zero),
  });

  const statementFor = (sql: string, params: ReadonlyArray<unknown>) =>
    hasLargeBinding(params) ? prepare(sql) : Cache.get(prepareCache, sql);

  const run = (sql: string, params: ReadonlyArray<unknown>, raw = false) =>
    Effect.flatMap(statementFor(sql, params), (statement) =>
      runStatement(statement, params, raw ? "raw" : "rows"),
    );
  const runValues = (sql: string, params: ReadonlyArray<unknown>) =>
    Effect.flatMap(statementFor(sql, params), (statement) =>
      runStatement(statement, params, "values"),
    );

  return identity<Connection>({
    execute(sql, params, rowTransform) {
      return rowTransform ? Effect.map(run(sql, params), rowTransform) : run(sql, params);
    },
    executeRaw(sql, params) {
      return run(sql, params, true);
    },
    executeValues(sql, params) {
      return runValues(sql, params);
    },
    executeValuesUnprepared(sql, params) {
      return Effect.flatMap(prepare(sql), (statement) =>
        runStatement(statement, params ?? [], "values"),
      );
    },
    executeUnprepared(sql, params, rowTransform) {
      // Read snapshots need deferred BEGIN; readonly connections reject IMMEDIATE and EXCLUSIVE.
      const statementSql = config.readOnly && /^\s*BEGIN\b/i.test(sql) ? "BEGIN" : sql;
      const effect = prepare(statementSql).pipe(
        Effect.flatMap((statement) => runStatement(statement, params ?? [])),
      );
      return rowTransform ? Effect.map(effect, rowTransform) : effect;
    },
    executeStream(_sql, _params) {
      return Stream.die(new UnsupportedNodeSqliteOperationError());
    },
  });
});
