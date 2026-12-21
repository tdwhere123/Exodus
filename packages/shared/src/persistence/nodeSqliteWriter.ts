import * as NodeWorkerThreads from "node:worker_threads";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { identity } from "effect/Function";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Client from "effect/sql/SqlClient";
import type { Connection } from "effect/sql/SqlConnection";
import { SqlError } from "effect/sql/SqlError";
import {
  classifyError,
  hasLargeBinding,
  UnsupportedNodeSqliteOperationError,
  ReadOnly,
} from "./nodeSqliteConnection.ts";

// Inline worker source also runs in bundles and single-executable builds without module files.
const workerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const describe = (error) => ({
  message: String(error && error.message ? error.message : error),
  code: error && error.code,
  errcode: error && error.errcode,
  errstr: error && error.errstr,
});
let db;
try {
  const next = new DatabaseSync(workerData.filename, {
    readOnly: workerData.readOnly,
    allowExtension: workerData.allowExtension,
  });
  next.exec("PRAGMA busy_timeout = 5000;");
  // Reads the header, so a file that is not a database fails here rather than on first use.
  next.prepare("PRAGMA journal_mode").get();
  db = next;
  parentPort.postMessage({ type: "ready" });
} catch (error) {
  parentPort.postMessage({ type: "unavailable", ...describe(error) });
}
const statements = new Map();
const prepare = (sql, cached) => {
  if (!cached) return db.prepare(sql);
  let statement = statements.get(sql);
  if (statement === undefined) {
    statement = db.prepare(sql);
    if (statements.size >= workerData.prepareCacheSize) statements.delete(statements.keys().next().value);
  } else {
    statements.delete(sql);
  }
  statements.set(sql, statement);
  return statement;
};
parentPort.on("message", (request) => {
  if (request.type === "close") {
    // Closing lets SQLite checkpoint and remove the WAL, which terminating would skip.
    try {
      if (db !== undefined) db.close();
    } catch {}
    parentPort.close();
    return;
  }
  const { id, sql, params, cached, values, raw, safeIntegers, received, savepoints } = request;
  let operation = "open";
  let iterator;
  try {
    if (db === undefined) throw new Error("database connection is unavailable");
    operation = "execute";
    for (const savepoint of savepoints) db.exec(savepoint);
    operation = "prepare";
    const statement = prepare(sql, cached);
    operation = "execute";
    statement.setReadBigInts(safeIntegers);
    if (statement.columns().length > 0) {
      statement.setReturnArrays(values);
      let rows = [];
      let bytes = 0;
      let pendingBatch = false;
      iterator = statement.iterate(...params);
      for (const row of iterator) {
        let rowBytes = 0;
        for (const key in row) {
          const value = row[key];
          rowBytes += typeof value === "string" ? value.length * 2
            : ArrayBuffer.isView(value) ? value.byteLength : 8;
        }
        if (rows.length > 0 && (rows.length >= 16384 || bytes + rowBytes > 8 * 1024 * 1024)) {
          // Build the next batch during receipt, but allow only one unacknowledged message.
          if (pendingBatch) Atomics.wait(received, 0, 0);
          Atomics.store(received, 0, 0);
          parentPort.postMessage({ id, rows, more: true });
          rows = [];
          bytes = 0;
          pendingBatch = true;
        }
        rows.push(row);
        bytes += rowBytes;
      }
      if (pendingBatch) Atomics.wait(received, 0, 0);
      parentPort.postMessage({ id, rows });
    } else {
      // A discarded result is read as BigInt: see the same line in the in-process client.
      if (!raw) statement.setReadBigInts(true);
      const result = statement.run(...params);
      parentPort.postMessage({ id, rows: raw ? result : [] });
    }
  } catch (error) {
    // A step that throws leaves its statement active; an active write blocks every later COMMIT.
    try {
      iterator?.return();
    } catch {}
    // A failed iterator can report its previous SQLite error when the statement is reused.
    statements.delete(sql);
    parentPort.postMessage({ id, error: { operation, ...describe(error) } });
  }
});
`;

interface WorkerRequest {
  readonly sql: string;
  readonly params: ReadonlyArray<unknown>;
  readonly cached: boolean;
  readonly values: boolean;
  readonly raw: boolean;
}

interface WorkerFailure {
  readonly message: string;
  readonly code?: unknown;
  readonly errcode?: unknown;
  readonly errstr?: unknown;
}

type WorkerStartup =
  | { readonly type: "ready" }
  | ({ readonly type: "unavailable" } & WorkerFailure);

type WorkerReply =
  | { readonly id: number; readonly rows: ReadonlyArray<any>; readonly more?: boolean }
  | {
      readonly id: number;
      readonly error: WorkerFailure & { readonly operation: "open" | "prepare" | "execute" };
    };

const workerFailureMessages = {
  open: "Failed to open database",
  prepare: "Failed to prepare statement",
  execute: "Failed to execute statement",
} as const;

const failed = (cause: unknown, message: string, operation: string) =>
  new SqlError({ reason: classifyError(cause, message, operation) });

const failedWith = (
  { message, code, errcode, errstr }: WorkerFailure,
  operation: keyof typeof workerFailureMessages,
) =>
  failed(
    Object.assign(new Error(message), { code, errcode, errstr }),
    workerFailureMessages[operation],
    operation,
  );

const label = "Database writer";
type WriterOptions = { readonly filename: string; readonly readOnly: boolean };
interface PendingRequest {
  readonly endsTransaction: boolean;
  readonly received: Int32Array;
  readonly rows: Array<unknown>;
  readonly resume: (reply: WorkerReply) => void;
}

function startWriter(
  options: WriterOptions,
  onStop: (worker: NodeWorkerThreads.Worker, message: string) => void,
) {
  const { readOnly } = options;
  let nextRequestId = 0;
  // Materialize nested savepoints with the next statement; empty jobs need no worker round trip.
  const pendingSavepoints: string[] = [];
  const worker = new NodeWorkerThreads.Worker(workerSource, {
    eval: true,
    workerData: {
      filename: options.filename,
      readOnly,
      allowExtension: false,
      prepareCacheSize: 200,
    },
  });
  let announce: (startup: WorkerStartup) => void = () => {};
  const started = new Promise<WorkerStartup>((resolve) => {
    announce = resolve;
  });
  let stoppedMessage: string | undefined;
  const pending = new Map<number, PendingRequest>();
  const stop = (message: string) => {
    stoppedMessage = message;
    onStop(worker, message);
    announce({ type: "unavailable", message });
    for (const [id, request] of pending) {
      request.resume(
        request.endsTransaction
          ? { id, rows: [] }
          : { id, error: { operation: "execute", message } },
      );
    }
    pending.clear();
  };
  worker.on("message", (reply: WorkerReply | WorkerStartup) => {
    if ("type" in reply) {
      announce(reply);
      if (pending.size === 0) worker.unref();
      return;
    }
    const request = pending.get(reply.id);
    if (request === undefined) return;
    if ("rows" in reply && reply.more) {
      for (const row of reply.rows) request.rows.push(row);
      Atomics.store(request.received, 0, 1);
      Atomics.notify(request.received, 0);
      return;
    }
    pending.delete(reply.id);
    if (pending.size === 0) worker.unref();
    if ("rows" in reply && request.rows.length > 0) {
      for (const row of reply.rows) request.rows.push(row);
      request.resume({ id: reply.id, rows: request.rows });
    } else {
      request.resume(reply);
    }
  });
  worker.on("error", (cause) => stop(`${label} failed: ${cause.message}`));
  worker.on("exit", (code) => stop(`${label} exited with code ${code}`));

  const request = (input: WorkerRequest) =>
    Effect.withFiber<ReadonlyArray<any>, SqlError>((fiber) => {
      // A COMMIT that never reached a writer must fail; only its ROLLBACK is moot.
      const endsTransaction = readOnly
        ? /^\s*ROLLBACK\b|^\s*COMMIT\b/i.test(input.sql)
        : /^\s*ROLLBACK\b/i.test(input.sql);
      if (stoppedMessage !== undefined) {
        return endsTransaction
          ? Effect.succeed([])
          : Effect.fail(failedWith({ message: stoppedMessage }, "execute"));
      }
      const safeIntegers = Boolean(Context.get(fiber.context, Client.SafeIntegers));
      const reply = Effect.callback<ReadonlyArray<any>, SqlError>((resume) => {
        const id = nextRequestId++;
        const received = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
        pending.set(id, {
          endsTransaction,
          received,
          rows: [],
          resume: (reply) =>
            resume(
              "rows" in reply
                ? Effect.succeed(reply.rows)
                : Effect.fail(failedWith(reply.error, reply.error.operation)),
            ),
        });
        if (pending.size === 1) worker.ref();
        const cached = input.cached && !hasLargeBinding(input.params);
        const message = {
          id,
          safeIntegers,
          ...input,
          cached,
          received,
          savepoints: [...pendingSavepoints],
        };
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
        worker.postMessage(message);
        // An unsent savepoint must stay queued, or its rollback would target an older sibling's.
        pendingSavepoints.length = 0;
      });
      // A posted write runs to the end, as it did on the event loop; the caller and its lock
      // must not move on while the worker is still applying it.
      return Effect.uninterruptible(reply);
    });

  return {
    worker,
    started,
    connection: makeWorkerConnection(readOnly, pendingSavepoints, request),
  };
}

function makeWorkerConnection(
  readOnly: boolean,
  pendingSavepoints: string[],
  request: (input: WorkerRequest) => Effect.Effect<ReadonlyArray<any>, SqlError>,
) {
  return identity<Connection>({
    execute(sql, params, rowTransform) {
      const effect = request({ sql, params, cached: true, values: false, raw: false });
      return rowTransform ? Effect.map(effect, rowTransform) : effect;
    },
    executeRaw(sql, params) {
      return request({ sql, params, cached: true, values: false, raw: true });
    },
    executeValues(sql, params) {
      return request({ sql, params, cached: true, values: true, raw: false });
    },
    executeValuesUnprepared(sql, params) {
      return request({ sql, params: params ?? [], cached: false, values: true, raw: false });
    },
    executeUnprepared(sql, params, rowTransform) {
      const statement = readOnly && /^\s*BEGIN\b/i.test(sql) ? "BEGIN" : sql;
      const effect = Effect.suspend(() => {
        if (!readOnly && /^SAVEPOINT effect_sql_\d+$/.test(statement)) {
          pendingSavepoints.push(statement);
          return Effect.succeed([]);
        }
        const rollback = /^ROLLBACK TO SAVEPOINT (effect_sql_\d+)$/.exec(statement);
        if (rollback !== null) {
          const pending = pendingSavepoints.lastIndexOf(`SAVEPOINT ${rollback[1]}`);
          if (pending !== -1) {
            pendingSavepoints.splice(pending);
            return Effect.succeed([]);
          }
        }
        if (statement === "COMMIT" || statement === "ROLLBACK") pendingSavepoints.length = 0;
        return request({
          sql: statement,
          params: params ?? [],
          cached: false,
          values: false,
          raw: false,
        });
      });
      return rowTransform ? Effect.map(effect, rowTransform) : effect;
    },
    executeStream(_sql, _params) {
      return Stream.die(new UnsupportedNodeSqliteOperationError());
    },
  });
}

// Lifetime is owned by the database layer, without a separate writer span.
export const makeWriterWorkerConnection = Effect.fnUntraced(function* (options: WriterOptions) {
  let current: ReturnType<typeof startWriter> | undefined;
  // A replacement writer would lose the pragmas callers set on it, such as foreign_keys.
  let writerStopped: string | undefined;
  const start = () => {
    current = startWriter(options, (worker, message) => {
      writerStopped = message;
      if (current?.worker === worker) current = undefined;
    });
    return current;
  };
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      const open = current;
      if (open === undefined) return;
      await new Promise<void>((resolve) => {
        open.worker.once("exit", () => resolve());
        open.worker.ref();
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
        open.worker.postMessage({ type: "close" });
      });
      await open.worker.terminate();
    }),
  );

  const retire = (worker: NodeWorkerThreads.Worker) => {
    if (current?.worker === worker) current = undefined;
    void worker.terminate();
  };

  return Effect.suspend((): Effect.Effect<Connection, SqlError> => {
    if (current === undefined && writerStopped !== undefined) {
      return Effect.fail(failedWith({ message: writerStopped }, "execute"));
    }
    let entry: NonNullable<typeof current>;
    try {
      entry = current ?? start();
    } catch (cause) {
      return Effect.fail(failed(cause, workerFailureMessages.open, "open"));
    }
    const started = Effect.promise(() => entry.started);
    return Effect.flatMap(
      Effect.withFiber((fiber) => {
        const restore = Context.get(fiber.context, ReadOnly) ?? identity;
        return restore(Effect.asSome(started));
      }),
      (startup): Effect.Effect<Connection, SqlError> => {
        const outcome = Option.getOrUndefined(startup);
        if (outcome?.type === "ready") {
          return current === entry
            ? Effect.succeed(entry.connection)
            : Effect.fail(failedWith({ message: `${label} stopped while starting` }, "open"));
        }
        retire(entry.worker);
        return Effect.fail(failedWith(outcome ?? { message: `${label} failed` }, "open"));
      },
    );
  });
});
