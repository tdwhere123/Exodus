import type {
  EnvironmentId as EnvironmentIdType,
} from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

export type QueryAnswerHandler<Input, A> = (
  target: { readonly environmentId: EnvironmentIdType; readonly input: Input },
  value: A,
  registry: AtomRegistry.AtomRegistry,
) => Effect.Effect<void>;

export type SettledAsyncResult<A, E> = AsyncResult.Success<A, E> | AsyncResult.Failure<A, E>;

export type AtomCommandResult<A, E> = SettledAsyncResult<A, E>;

export type AtomCommandSuccess<R> = R extends AtomCommandResult<infer A, infer _E> ? A : never;

export type AtomCommandFailure<R> = R extends AtomCommandResult<infer _A, infer E> ? E : never;

export interface AtomCommandOptions {
  readonly label?: string;
  readonly reportFailure?: boolean;
  readonly reportDefect?: boolean;
  /** Aborting interrupts the run. */
  readonly signal?: AbortSignal | undefined;
}

export interface AtomCommandReporter {
  readonly warn: (message: string, cause: Cause.Cause<unknown>) => void;
  readonly error: (message: string, cause: Cause.Cause<unknown>) => void;
}

export interface AtomCommand<W, A, E> {
  readonly label: string;
  /**
   * Runs on the calling fiber, so interrupting the caller stops the command. Code outside
   * Effect starts it with `runAtomCommand`.
   */
  readonly run: (registry: AtomRegistry.AtomRegistry, input: W) => Effect.Effect<A, E>;
}

export type AtomCommandConcurrency<W> =
  | { readonly mode: "parallel" }
  | {
      readonly mode: "serial" | "singleFlight" | "latest";
      readonly key: (input: W) => string;
    };

/** One run that several callers wait on. It is interrupted once the last of them stops waiting. */
interface SharedRun {
  readonly result: Deferred.Deferred<unknown, unknown>;
  waiters: number;
  fiber: Fiber.Fiber<unknown, unknown> | undefined;
}

interface AtomCommandLatestLane {
  pending: (SharedRun & { start: Effect.Effect<void> }) | undefined;
}

interface AtomCommandSchedulerState {
  readonly serial: Map<string, { readonly semaphore: Semaphore.Semaphore; users: number }>;
  readonly singleFlight: Map<string, SharedRun>;
  readonly latest: Map<string, AtomCommandLatestLane>;
}

export interface AtomCommandScheduler {
  readonly schedule: <W, A, E, R>(
    registry: AtomRegistry.AtomRegistry,
    concurrency: AtomCommandConcurrency<W>,
    input: W,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
}

const startSharedRun = <A, E>(run: SharedRun, effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.interruptible,
    Effect.onExit((exit) => Deferred.done(run.result, exit)),
    Effect.ignoreCause,
    Effect.forkDetach({ startImmediately: true }),
    Effect.map((fiber) => {
      run.fiber = fiber;
    }),
  );

const awaitSharedRun = <A, E>(
  run: SharedRun,
  restore: <X, XE, XR>(effect: Effect.Effect<X, XE, XR>) => Effect.Effect<X, XE, XR>,
  abandon: Effect.Effect<void>,
): Effect.Effect<A, E> => {
  run.waiters++;
  return restore(Deferred.await(run.result as Deferred.Deferred<A, E>)).pipe(
    Effect.onInterrupt(() => (--run.waiters === 0 ? abandon : Effect.void)),
  );
};

const interruptSharedRun = (run: SharedRun) =>
  run.fiber === undefined ? Effect.void : Fiber.interrupt(run.fiber);

export function createAtomCommandScheduler(): AtomCommandScheduler {
  const registryStates = new WeakMap<AtomRegistry.AtomRegistry, AtomCommandSchedulerState>();
  const stateFor = (registry: AtomRegistry.AtomRegistry) => {
    let state = registryStates.get(registry);
    if (state === undefined) {
      state = { serial: new Map(), singleFlight: new Map(), latest: new Map() };
      registryStates.set(registry, state);
    }
    return state;
  };

  const serial = <A, E, R>(
    lanes: AtomCommandSchedulerState["serial"],
    key: string,
    effect: Effect.Effect<A, E, R>,
  ) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const lane = lanes.get(key) ?? { semaphore: Semaphore.makeUnsafe(1), users: 0 };
        lanes.set(key, lane);
        lane.users++;
        return lane;
      }),
      (lane) => lane.semaphore.withPermit(effect),
      (lane) =>
        Effect.sync(() => {
          if (--lane.users === 0) lanes.delete(key);
        }),
    );

  const singleFlight = <A, E, R>(
    flights: AtomCommandSchedulerState["singleFlight"],
    key: string,
    effect: Effect.Effect<A, E, R>,
  ) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        let flight = flights.get(key);
        if (flight === undefined) {
          const started: SharedRun = {
            result: Deferred.makeUnsafe(),
            waiters: 0,
            fiber: undefined,
          };
          flight = started;
          flights.set(key, started);
          const context = yield* Effect.context<R>();
          yield* startSharedRun(
            started,
            effect.pipe(
              Effect.provide(context),
              Effect.ensuring(
                Effect.sync(() => {
                  if (flights.get(key) === started) flights.delete(key);
                }),
              ),
            ),
          );
        }
        const joined = flight;
        return yield* awaitSharedRun<A, E>(
          joined,
          restore,
          Effect.suspend(() => {
            // Left the map first, so a caller arriving during the interrupt starts a fresh run.
            if (flights.get(key) === joined) flights.delete(key);
            return interruptSharedRun(joined);
          }),
        );
      }),
    );

  const latest = <A, E, R>(
    lanes: AtomCommandSchedulerState["latest"],
    key: string,
    effect: Effect.Effect<A, E, R>,
  ) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const context = yield* Effect.context<R>();
        const existing = lanes.get(key);
        const lane = existing ?? { pending: undefined };
        lanes.set(key, lane);
        // Callers that queue behind a run share the next one, which runs the newest of them.
        const batch = lane.pending ?? {
          result: Deferred.makeUnsafe(),
          waiters: 0,
          fiber: undefined,
          start: Effect.void,
        };
        batch.start = startSharedRun(batch, Effect.provide(effect, context));
        lane.pending = batch;

        if (existing === undefined) {
          const drain: Effect.Effect<void> = Effect.suspend(() => {
            const next = lane.pending;
            if (next === undefined) {
              lanes.delete(key);
              return Effect.void;
            }
            lane.pending = undefined;
            return next.start.pipe(
              Effect.andThen(Deferred.await(next.result)),
              Effect.exit,
              Effect.andThen(drain),
            );
          });
          yield* drain.pipe(Effect.forkDetach({ startImmediately: true }));
        }
        return yield* awaitSharedRun<A, E>(
          batch,
          restore,
          Effect.suspend(() => {
            if (lane.pending === batch) lane.pending = undefined;
            return interruptSharedRun(batch);
          }),
        );
      }),
    );

  return {
    schedule: (registry, concurrency, input, effect) =>
      concurrency.mode === "parallel"
        ? effect
        : Effect.suspend(() => {
            const key = concurrency.key(input);
            const state = stateFor(registry);
            switch (concurrency.mode) {
              case "serial":
                return serial(state.serial, key, effect);
              case "singleFlight":
                return singleFlight(state.singleFlight, key, effect);
              case "latest":
                return latest(state.latest, key, effect);
            }
          }),
  };
}

const settleAtEdge = <A, E>(
  effect: Effect.Effect<A, E>,
  options: AtomCommandOptions,
  reporter: AtomCommandReporter,
): Promise<AtomCommandResult<A, E>> =>
  Effect.runPromiseExit(effect, { signal: options.signal }).then((exit) => {
    const result = AsyncResult.fromExit(exit);
    reportAtomCommandResult(result, options, reporter);
    return result;
  });

/** Starts a command from outside Effect. Effect callers yield `command.run` instead. */
export function runAtomCommand<W, A, E>(
  registry: AtomRegistry.AtomRegistry,
  command: AtomCommand<W, A, E>,
  input: W,
  options: AtomCommandOptions = {},
  reporter: AtomCommandReporter = console,
): Promise<AtomCommandResult<A, E>> {
  return settleAtEdge(
    Effect.suspend(() => command.run(registry, input)),
    { ...options, label: options.label ?? command.label },
    reporter,
  );
}

export function mapAtomCommandResult<A, E, B>(
  result: AtomCommandResult<A, E>,
  map: (value: A) => B,
): AtomCommandResult<B, E> {
  return result._tag === "Success"
    ? AsyncResult.success(map(result.value))
    : AsyncResult.failure(result.cause);
}

export function isAtomCommandInterrupted(result: AtomCommandResult<unknown, unknown>): boolean {
  return result._tag === "Failure" && Cause.hasInterruptsOnly(result.cause);
}

export function squashAtomCommandFailure(result: {
  readonly cause: Cause.Cause<unknown>;
}): unknown {
  return Cause.squash(result.cause);
}

export async function settleAsyncResult<A, E>(
  execute: () => Promise<Exit.Exit<A, E>>,
): Promise<SettledAsyncResult<A, E>> {
  try {
    return AsyncResult.fromExit(await execute());
  } catch (defect) {
    return AsyncResult.failure(Cause.die(defect));
  }
}

export interface AtomQueryOptions extends AtomCommandOptions {
  /**
   * Force a fresh execution instead of accepting a value the atom already
   * holds (e.g. an SWR-cached result within its stale window). Used by
   * verification flows where a cached failure must not satisfy a retry.
   */
  readonly refresh?: boolean;
}

/**
 * A query atom's settled value. The atom stays mounted while the caller waits, and
 * interrupting the caller releases it.
 */
export const awaitAtomResult = <A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
  options: Pick<AtomQueryOptions, "refresh"> = {},
): Effect.Effect<A, E> =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* AtomRegistry.mount(registry, atom);
      if (options.refresh) {
        yield* Effect.sync(() => {
          const current = registry.get(atom);
          if (current._tag !== "Initial" && !current.waiting) {
            registry.refresh(atom);
          }
        });
      }
      return yield* AtomRegistry.getResult(registry, atom, {
        suspendOnWaiting: true,
      });
    }),
  );

/** Reads a query atom from outside Effect. Effect callers yield `awaitAtomResult` instead. */
export function executeAtomQuery<A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
  options: AtomQueryOptions = {},
  reporter: AtomCommandReporter = console,
): Promise<AtomCommandResult<A, E>> {
  return settleAtEdge(awaitAtomResult(registry, atom, options), options, reporter);
}

/** Runs an effect on the calling fiber with the services of an atom runtime. */
export const provideAtomRuntime =
  <R, ER>(registry: AtomRegistry.AtomRegistry, runtime: Atom.AtomRuntime<R, ER>) =>
  <A, E>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | ER> =>
    Effect.scoped(
      AtomRegistry.mount(registry, runtime).pipe(
        Effect.andThen(AtomRegistry.getResult(registry, runtime)),
        Effect.flatMap((context) => Effect.provide(effect, context)),
      ),
    );

export function createRuntimeCommand<R, ER, W, A, E>(
  runtime: Atom.AtomRuntime<R, ER>,
  options: {
    readonly label: string;
    readonly execute: (input: W, registry: AtomRegistry.AtomRegistry) => Effect.Effect<A, E, R>;
    readonly scheduler?: AtomCommandScheduler;
    readonly concurrency?: AtomCommandConcurrency<W>;
  },
): AtomCommand<W, A, E | ER> {
  const scheduler = options.scheduler ?? createAtomCommandScheduler();
  const concurrency = options.concurrency ?? { mode: "parallel" as const };
  return {
    label: options.label,
    run: (registry, input) =>
      scheduler.schedule(
        registry,
        concurrency,
        input,
        Effect.suspend(() => options.execute(input, registry)).pipe(
          provideAtomRuntime(registry, runtime),
        ),
      ),
  };
}

export function reportAtomCommandResult(
  result: AtomCommandResult<unknown, unknown>,
  options: AtomCommandOptions = {},
  reporter: AtomCommandReporter = console,
): void {
  if (AsyncResult.isSuccess(result) || Cause.hasInterruptsOnly(result.cause)) {
    return;
  }

  const label = options.label ?? "atom command";
  if (Cause.hasDies(result.cause)) {
    if (options.reportDefect ?? true) {
      reporter.error(`[atom-command] ${label} defected`, result.cause);
    }
  } else if (options.reportFailure ?? true) {
    reporter.warn(`[atom-command] ${label} failed`, result.cause);
  }
}

export async function settlePromise<A>(
  execute: () => Promise<A>,
): Promise<AtomCommandResult<A, never>> {
  try {
    return AsyncResult.success(await execute());
  } catch (defect) {
    return AsyncResult.failure(Cause.die(defect));
  }
}
