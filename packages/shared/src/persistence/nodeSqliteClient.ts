import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Pool from "effect/Pool";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as References from "effect/References";
import * as Result from "effect/Result";
import * as Scheduler from "effect/Scheduler";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Tracer from "effect/Tracer";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Client from "effect/sql/SqlClient";
import type { Borrower, Connection } from "effect/sql/SqlConnection";
import { SqlError } from "effect/sql/SqlError";
import * as Statement from "effect/sql/Statement";
import { ReadOnly, NOT_WAL, makeInProcessConnection } from "./nodeSqliteConnection.ts";
import { makeWriterWorkerConnection } from "./nodeSqliteWriter.ts";
export { UnsupportedNodeSqliteOperationError } from "./nodeSqliteConnection.ts";

const ATTR_DB_SYSTEM_NAME = "db.system.name";

export interface SqliteClientConfig {
  readonly filename: string;
  readonly readonly?: boolean | undefined;
  readonly spanAttributes?: Record<string, unknown> | undefined;
  /** Uses an elastic in-process read-only connection pool for WAL `readOnly` queries. Ignored for in-memory or readonly clients. */
  readonly readOnlyPool?: boolean | undefined;
  /** Runs the writer off the event loop in a single worker thread. Ignored for in-memory databases. */
  readonly writerWorker?: boolean | undefined;
}

/** Wrap the whole transaction; existing write transactions retain the writer, and writes on the reader fail as readonly. */
export const readOnly = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.uninterruptibleMask((restore) =>
    restore(Effect.provideService(effect, ReadOnly, restore)),
  );

interface Acquired {
  readonly connection: "writer" | "reader";
  readonly lockWaitMs: number;
}

interface ConnectionOwner {
  readonly fiberId: number;
  readonly name: string;
  readonly traceId?: string;
  readonly spanId?: string;
}

const connectionOwner = (fiber: Fiber.Fiber<unknown, unknown>): ConnectionOwner => {
  const current = Context.getOrUndefined(fiber.context, Tracer.ParentSpan);
  if (current?._tag !== "Span") return { fiberId: fiber.id, name: "untraced" };
  let span: Tracer.Span = current;
  while (span.name === "sqlite" || span.name === "sql.transaction") {
    const parent: Tracer.AnySpan | undefined = Option.getOrUndefined(span.parent);
    if (parent?._tag !== "Span") break;
    span = parent;
  }
  return { fiberId: fiber.id, name: span.name, traceId: span.traceId, spanId: span.spanId };
};

const annotateAcquired = (
  fiber: Fiber.Fiber<unknown, unknown>,
  acquired: Acquired | undefined,
  ownerAtWaitStart?: ConnectionOwner,
) => {
  const span = Context.getOrUndefined(fiber.context, Tracer.ParentSpan);
  if (span?._tag !== "Span" || acquired === undefined) return;
  span.attribute("db.connection", acquired.connection);
  span.attribute("db.lock_wait_ms", acquired.lockWaitMs);
  if (ownerAtWaitStart !== undefined) {
    span.attribute("db.lock_owner_at_start.fiber_id", ownerAtWaitStart.fiberId);
    span.attribute("db.lock_owner_at_start.name", ownerAtWaitStart.name);
    if (ownerAtWaitStart.traceId !== undefined) {
      span.attribute("db.lock_owner_at_start.trace_id", ownerAtWaitStart.traceId);
    }
    if (ownerAtWaitStart.spanId !== undefined) {
      span.attribute("db.lock_owner_at_start.span_id", ownerAtWaitStart.spanId);
    }
  }
};

const TransactionAcquire = Context.Reference<
  | {
      acquired?: Acquired;
      ownerAtWaitStart: ConnectionOwner | undefined;
      restore: typeof Effect.interruptible | undefined;
    }
  | undefined
>("@exodus/shared/nodeSqliteClient/TransactionAcquire", { defaultValue: () => undefined });

export class UnsupportedNodeSqliteVersionError extends Schema.TaggedError<UnsupportedNodeSqliteVersionError>()(
  "UnsupportedNodeSqliteVersionError",
  {
    nodeVersion: Schema.String,
    requirement: Schema.String,
  },
) {
  override get message(): string {
    return `Node.js ${this.nodeVersion} is missing required node:sqlite APIs. Upgrade to ${this.requirement}.`;
  }
}

const checkNodeSqliteCompat = Effect.fn("checkNodeSqliteCompat")(function () {
  const parts = process.versions.node.split(".").map(Number);
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  const supported = (major === 22 && minor >= 16) || (major === 23 && minor >= 11) || major >= 24;

  if (!supported) {
    return Effect.die(
      new UnsupportedNodeSqliteVersionError({
        nodeVersion: process.versions.node,
        requirement: "Node.js >=22.16, >=23.11, or >=24",
      }),
    );
  }
  return Effect.void;
});

// node:sqlite supplies errcode; classifySqliteError expects errno.
const startFailure = (error: SqlError) => {
  const cause = error.reason.cause;
  return {
    reason: cause instanceof Error ? cause.message : error.message,
    permanent: Predicate.hasProperty(cause, "code") && cause.code === NOT_WAL,
  };
};

const READER_POOL_MAX = 4;
const READER_POOL_IDLE_TTL = Duration.seconds(60);
const READER_RETRY_DELAY = Duration.seconds(1);
const READER_RETRY_MAX_DELAY = Duration.minutes(1);

type ReaderPoolHealth =
  | { readonly status: "ready" }
  | {
      readonly status: "cooldown";
      readonly retryAtMs: number;
      readonly delay: Duration.Duration;
      readonly probing: boolean;
    }
  | { readonly status: "disabled" };

/**
 * Reclaims idle excess entries after `ttl`, without sleeping on the Clock when the pool is empty
 * so TestClock jumps do not iterate idle timers.
 */
const makeIdleTtlStrategy = (ttl: Duration.Input, wakeup: Queue.Queue<void>) => {
  const ttlMillis = Duration.toMillis(Duration.fromInputUnsafe(ttl));
  const nudge = Queue.offer(wakeup, undefined).pipe(Effect.asVoid);
  const strategy: Pool.Strategy<Connection, SqlError> = {
    // Long-lived background pool reaper uses Effect.forever; untraced avoids pinning an unclosed span.
    run: Effect.fnUntraced(function* (pool) {
      const clock = yield* Clock.Clock;
      return yield* Effect.forever(
        Effect.gen(function* () {
          const now = clock.currentTimeMillisUnsafe();
          let wakeAt = Number.POSITIVE_INFINITY;
          let oldest: Pool.PoolItem<Connection, SqlError> | undefined;
          for (const item of pool.state.items) {
            if (
              item.exit._tag !== "Success" ||
              item.refCount > 0 ||
              pool.state.invalidated.has(item)
            ) {
              continue;
            }
            const deadline = item.idleSince + ttlMillis;
            if (deadline <= now) {
              if (oldest === undefined || item.idleSince < oldest.idleSince) {
                oldest = item;
              }
            } else {
              wakeAt = Math.min(wakeAt, deadline);
            }
          }
          if (oldest !== undefined && oldest.exit._tag === "Success") {
            yield* Pool.invalidate(pool, oldest.exit.value);
            return;
          }
          if (Number.isFinite(wakeAt)) {
            yield* Queue.take(wakeup).pipe(
              Effect.timeoutOption(Duration.millis(Math.max(1, wakeAt - now))),
            );
          } else {
            yield* Queue.take(wakeup);
          }
        }),
        { disableYield: true },
      );
    }),
    onAcquire: () => nudge,
    reclaim: () => Effect.undefined,
  };
  return { strategy, nudge };
};

interface Target {
  readonly name: Acquired["connection"];
  readonly lock: Semaphore.Semaphore | undefined;
  readonly connection: Connection;
}

const makeTargets = Effect.fn("NodeSqlite.makeTargets")(function* (options: SqliteClientConfig) {
  const isFileDatabase = options.filename !== ":memory:" && options.filename !== "";

  const writerSemaphore = yield* Semaphore.make(1);
  const writerWorker = options.writerWorker === true && isFileDatabase;
  const writerConnection: Effect.Effect<Connection, SqlError> = writerWorker
    ? yield* makeWriterWorkerConnection({
        filename: options.filename,
        readOnly: options.readonly ?? false,
      })
    : Effect.succeed(
        yield* makeInProcessConnection(options.filename, {
          readOnly: options.readonly ?? false,
          requireWal: false,
        }),
      );
  // Opening now fails the layer for a file that is not a database, not its first query.
  yield* writerConnection;

  const readerHealth = yield* Ref.make<ReaderPoolHealth>({ status: "ready" });
  const readerPoolSetup =
    options.readOnlyPool === true && isFileDatabase && options.readonly !== true
      ? makeIdleTtlStrategy(READER_POOL_IDLE_TTL, yield* Queue.sliding<void>(1))
      : undefined;
  const readerPool =
    readerPoolSetup === undefined
      ? undefined
      : yield* Pool.makeWithStrategy({
          acquire: makeInProcessConnection(options.filename, { readOnly: true, requireWal: true }),
          min: 0,
          max: READER_POOL_MAX,
          concurrency: 1,
          strategy: readerPoolSetup.strategy,
        });

  const writer = Effect.map(writerConnection, (connection): Target => ({
    name: "writer",
    lock: writerSemaphore,
    connection,
  }));

  return { writer, readerHealth, readerPool, readerPoolSetup };
});

type Targets = Effect.Success<ReturnType<typeof makeTargets>>;
// Run under the caller’s transaction or statement span.
const acquireTarget = Effect.fnUntraced(function* (
  { writer, readerHealth, readerPool, readerPoolSetup }: Targets,
  scope: Scope.Scope,
  restore: typeof Effect.interruptible,
  readOnlyRequested: boolean,
): Effect.fn.Return<Target, SqlError> {
  if (!readOnlyRequested || readerPool === undefined || readerPoolSetup === undefined) {
    return yield* writer;
  }
  const now = yield* Clock.currentTimeMillis;
  const mode = yield* Ref.modify(readerHealth, (current) => {
    if (current.status === "disabled") {
      return ["writer", current] as const;
    }
    if (current.status === "cooldown") {
      if (current.probing || now < current.retryAtMs) {
        return ["writer", current] as const;
      }
      return ["probe", { ...current, probing: true }] as const;
    }
    return ["pool", current] as const;
  });
  if (mode === "writer") {
    return yield* writer;
  }
  // Register before Pool.get so LIFO closes Pool's lease first, then nudges the idle TTL strategy.
  yield* Scope.addFinalizer(scope, readerPoolSetup.nudge);
  const slot = yield* restore(Pool.get(readerPool).pipe(Scope.provide(scope), Effect.result)).pipe(
    Effect.onInterrupt(() =>
      mode === "probe"
        ? Ref.update(readerHealth, (current) =>
            current.status === "cooldown" && current.probing
              ? { ...current, probing: false }
              : current,
          )
        : Effect.void,
    ),
  );
  if (Result.isSuccess(slot)) {
    const recovered = yield* Ref.modify(readerHealth, (current) =>
      current.status === "cooldown"
        ? ([true, { status: "ready" }] as const)
        : ([false, current] as const),
    );
    if (recovered) {
      yield* Effect.logInfo("SQLite reader pool available again; reads use the reader pool");
    }
    return {
      name: "reader",
      lock: undefined,
      connection: slot.success,
    };
  }
  const { reason, permanent } = startFailure(slot.failure);
  if (permanent) {
    const changed = yield* Ref.modify(readerHealth, (current) =>
      current.status !== "disabled"
        ? ([true, { status: "disabled" }] as const)
        : ([false, current] as const),
    );
    if (changed) {
      yield* Effect.logWarning("SQLite reader pool disabled; reads use the writer", { reason });
    }
    return yield* writer;
  }
  const transition = yield* Ref.modify(readerHealth, (current) => {
    if (current.status === "disabled") {
      return ["none", current] as const;
    }
    if (current.status === "cooldown" && !current.probing) {
      return ["none", current] as const;
    }
    const nextDelay =
      current.status === "cooldown"
        ? Duration.min(Duration.times(current.delay, 2), READER_RETRY_MAX_DELAY)
        : READER_RETRY_DELAY;
    return [
      current.status === "ready" ? "warn" : "quiet",
      {
        status: "cooldown",
        retryAtMs: now + Duration.toMillis(nextDelay),
        delay: nextDelay,
        probing: false,
      },
    ] as const;
  });
  if (transition === "warn") {
    yield* Effect.logWarning("SQLite reader pool unavailable; reads use the writer", { reason });
  }
  return yield* writer;
});

function makeBorrowers(targets: Targets) {
  const { writer, readerPool } = targets;
  let activeWriter: ConnectionOwner | undefined;

  const acquired = (
    target: { readonly name: Acquired["connection"] },
    clock: Clock.Clock,
    start: bigint,
  ): Acquired => ({
    connection: target.name,
    lockWaitMs: Number((clock.monotonicTimeNanosUnsafe() - start) / 1000n) / 1000,
  });

  const borrowTarget = <A, E, R>(
    target: Target,
    use: (connection: Connection) => Effect.Effect<A, E, R>,
    start: bigint,
  ): Effect.Effect<A, E, R> =>
    Effect.withFiber((fiber) => {
      const clock = fiber.getRef(Clock.Clock);
      const ownerAtWaitStart = target.name === "writer" ? activeWriter : undefined;
      const owner = target.name === "writer" ? connectionOwner(fiber) : undefined;
      const useConnection = Effect.suspend(() => {
        if (target.name === "writer") activeWriter = owner;
        if (
          fiber.getRef(References.TracerEnabled) &&
          fiber.getRef(Statement.SpanPropagationEnabled)
        ) {
          annotateAcquired(fiber, acquired(target, clock, start), ownerAtWaitStart);
        }
        return use(target.connection);
      });
      const useOwnedConnection =
        target.name === "writer"
          ? Effect.onExit(useConnection, () =>
              Effect.sync(() => {
                if (activeWriter === owner) activeWriter = undefined;
              }),
            )
          : useConnection;
      return target.lock === undefined
        ? useOwnedConnection
        : target.lock.withPermits(1)(useOwnedConnection);
    });

  const borrower: Borrower = (use) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.withFiber((fiber) => {
        const start = fiber.getRef(Clock.Clock).monotonicTimeNanosUnsafe();
        const readOnlyRequested = Boolean(Context.get(fiber.context, ReadOnly));
        if (!readOnlyRequested || readerPool === undefined) {
          return Effect.flatMap(writer, (target) => restore(borrowTarget(target, use, start)));
        }
        return Effect.scoped(
          Effect.gen(function* () {
            const scope = yield* Effect.scope;
            const target = yield* acquireTarget(targets, scope, restore, true);
            return yield* restore(borrowTarget(target, use, start));
          }),
        );
      }),
    );

  // Started before routing, so lock wait includes waiting for reader pool admission.
  const transactionAcquirer = Effect.uninterruptibleMask((maskRestore) =>
    Effect.withFiber((fiber) => {
      const start = fiber.getRef(Clock.Clock).monotonicTimeNanosUnsafe();
      const pending = fiber.getRef(TransactionAcquire);
      const restore = pending?.restore ?? maskRestore;
      const scope = Context.getUnsafe(fiber.context, Scope.Scope);
      const readOnlyRequested = Boolean(Context.get(fiber.context, ReadOnly));
      return Effect.flatMap(acquireTarget(targets, scope, restore, readOnlyRequested), (target) => {
        const clock = fiber.getRef(Clock.Clock);
        const ownerAtWaitStart = target.name === "writer" ? activeWriter : undefined;
        const owner = target.name === "writer" ? connectionOwner(fiber) : undefined;
        const lock = target.lock;
        const recordAcquired = Effect.sync(() => {
          if (target.name === "writer") activeWriter = owner;
          if (pending !== undefined) {
            pending.acquired = acquired(target, clock, start);
            pending.ownerAtWaitStart = ownerAtWaitStart;
          }
        });
        if (lock === undefined) {
          return Effect.as(recordAcquired, target.connection);
        }
        const acquire = Effect.tap(restore(lock.take(1)), () =>
          Effect.andThen(
            recordAcquired,
            Scope.addFinalizer(
              scope,
              Effect.sync(() => {
                if (target.name === "writer" && activeWriter === owner) activeWriter = undefined;
              }).pipe(Effect.andThen(lock.release(1))),
            ),
          ),
        );
        return Effect.as(
          // A scheduler yield after taking the permit must not precede its release finalizer.
          Effect.provideService(acquire, Scheduler.PreventSchedulerYield, true),
          target.connection,
        );
      });
    }),
  );

  return { borrower, transactionAcquirer };
}

const make = Effect.fn("makeWithDatabase")(function* (
  options: SqliteClientConfig,
): Effect.fn.Return<Client.SqlClient, SqlError, Scope.Scope | Reactivity.Reactivity> {
  yield* checkNodeSqliteCompat();

  const compiler = Statement.makeCompilerSqlite();
  const { borrower, transactionAcquirer } = makeBorrowers(yield* makeTargets(options));
  const client = yield* Client.make({
    driver: "node:sqlite",
    acquirer: transactionAcquirer,
    borrower,
    compiler,
    transactionAcquirer,
    // BEGIN IMMEDIATE avoids read-then-write SQLITE_BUSY_SNAPSHOT, which busy_timeout cannot resolve.
    beginTransaction: options.readonly === true ? "BEGIN" : "BEGIN IMMEDIATE",
    spanAttributes: [
      ...(options.spanAttributes ? Object.entries(options.spanAttributes) : []),
      [ATTR_DB_SYSTEM_NAME, "sqlite"],
    ],
  });
  const withTransaction = client.withTransaction;
  return Object.assign(client, {
    withTransaction: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.uninterruptibleMask((restore) => {
        // SqlClient masks setup; acquisition must preserve the caller's interruptibility.
        const pending: {
          acquired?: Acquired;
          ownerAtWaitStart: ConnectionOwner | undefined;
          restore: typeof Effect.interruptible | undefined;
        } = {
          ownerAtWaitStart: undefined,
          restore,
        };
        const body = Effect.withFiber<A, E, R>((fiber) => {
          annotateAcquired(fiber, pending.acquired, pending.ownerAtWaitStart);
          pending.restore = undefined;
          return effect;
        });
        return restore(
          withTransaction(body).pipe(Effect.provideService(TransactionAcquire, pending)),
        );
      }),
  });
});

export const layer = (config: SqliteClientConfig): Layer.Layer<Client.SqlClient, SqlError> =>
  Layer.effect(Client.SqlClient, make(config)).pipe(Layer.provide(Reactivity.layer));
