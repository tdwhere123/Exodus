import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { detachStackFrame } from "../../git/worktrees/detachStackFrame.ts";
import type { PullRequestSharedReadKey } from "./pullRequestSyncKey.ts";

const DEFAULT_SHARED_READ_CACHE_CAPACITY = 512;
const DEFAULT_SHARED_READ_TTL_MS = 30_000;

export function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, capacity: number): void {
  if (capacity <= 0) return;
  map.delete(key);
  while (map.size >= capacity) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  map.set(key, value);
}

export function addBoundedSet<T>(set: Set<T>, value: T, capacity: number): void {
  if (capacity <= 0) return;
  set.delete(value);
  while (set.size >= capacity) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
  set.add(value);
}

export function pruneMapByAge<K, V>(
  map: Map<K, V>,
  timestampOf: (value: V) => number,
  maxAgeMs: number,
  nowMs: number,
): number {
  let removed = 0;
  for (const [key, value] of map) {
    if (nowMs - timestampOf(value) >= maxAgeMs) {
      map.delete(key);
      removed += 1;
    }
  }
  return removed;
}

export interface StaleSnapshot<A> {
  readonly at: number;
  readonly value: A;
}

export interface StaleWhileRevalidateOptions<A, E> {
  readonly capacity: number;
  readonly staleWindowMs: number;
  readonly enforceStaleWindowOnServe?: boolean;
  readonly runFork: (effect: Effect.Effect<void>) => unknown;
  readonly canCache?: (value: A) => boolean;
  readonly onAfterRecord?: (held: Map<string, StaleSnapshot<A>>) => void;
  readonly onRecoverFailure?: (
    snapshot: StaleSnapshot<A> | undefined,
    error: E,
    nowMs: number,
  ) => Effect.Effect<A, E>;
}

/** Unified Stale-While-Revalidate cache replacing separate lastGoodRead / staleDiff implementations. */
export function createStaleWhileRevalidateCache<A, E>(options: StaleWhileRevalidateOptions<A, E>) {
  const held = new Map<string, StaleSnapshot<A>>();

  const record = (key: string, value: A) =>
    Effect.map(Clock.currentTimeMillis, (at) => {
      held.delete(key);
      if (options.canCache && !options.canCache(value)) return;
      pruneMapByAge(held, (entry) => entry.at, options.staleWindowMs + 1, at);
      setBoundedMap(held, key, { at, value }, options.capacity);
      options.onAfterRecord?.(held);
    });

  const revalidate = <Out, Err>(effect: Effect.Effect<Out, Err>) =>
    Effect.context<never>().pipe(
      Effect.flatMap((caller) =>
        Effect.sync(() =>
          options.runFork(Effect.ignore(effect).pipe(Effect.provideContext(caller))),
        ),
      ),
    );

  const read = (key: string, effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.tap((value) => record(key, value)),
      Effect.catch((error) =>
        options.onRecoverFailure
          ? Effect.flatMap(Clock.currentTimeMillis, (now) =>
              options.onRecoverFailure!(held.get(key), error, now),
            )
          : Effect.fail(error),
      ),
    );

  const serveHeld = (key: string, effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => {
      const snapshot = held.get(key);
      if (
        snapshot === undefined ||
        (options.enforceStaleWindowOnServe && now - snapshot.at > options.staleWindowMs)
      ) {
        return read(key, effect);
      }
      return revalidate(read(key, effect)).pipe(Effect.as(snapshot.value));
    });

  return {
    peek: (key: string) => held.get(key)?.value,
    record,
    read,
    serveHeld,
    size: () => held.size,
  };
}

export interface ForgeMemoryCacheOptions {
  readonly capacity?: number | undefined;
  readonly ttlMs?: number | undefined;
}

export interface ForgeMemoryCacheStats {
  readonly size: number;
  readonly inFlightCount: number;
  readonly hits: number;
  readonly misses: number;
  readonly coalesced: number;
  readonly evictions: number;
  readonly expirations: number;
}

export interface ForgeMemoryCache {
  readonly getOrFetch: <A, E>(
    key: PullRequestSharedReadKey,
    lookup: Effect.Effect<A, E>,
    options?: {
      readonly bypassCache?: boolean | undefined;
      readonly ttlMs?: number | undefined;
      readonly staleBeforeMs?: number | undefined;
    },
  ) => Effect.Effect<A, E>;
  readonly peek: <A>(key: PullRequestSharedReadKey) => Effect.Effect<A | undefined>;
  readonly invalidateKey: (key: string) => Effect.Effect<void>;
  readonly invalidateTarget: (targetKey: string) => Effect.Effect<void>;
  readonly invalidateScope: (scopeKey: string) => Effect.Effect<void>;
  readonly invalidateAll: () => Effect.Effect<void>;
  readonly pruneExpired: () => Effect.Effect<number>;
  readonly stats: () => Effect.Effect<ForgeMemoryCacheStats>;
}

interface MemoryEntry {
  readonly value: unknown;
  readonly storedAtMs: number;
  readonly expiresAtMs: number;
  readonly targetKey: string;
  readonly scopeKey: string;
}

interface InFlightRead {
  readonly done: Deferred.Deferred<void>;
  readonly startedAtMs: number;
  readonly targetKey: string;
  readonly scopeKey: string;
  exit: Exit.Exit<unknown, unknown> | undefined;
  stale: boolean;
}

interface MemoryCacheState {
  readonly capacity: number;
  readonly defaultTtlMs: number;
  readonly entries: Map<string, MemoryEntry>;
  readonly inFlight: Map<string, InFlightRead>;
  hits: number;
  misses: number;
  coalesced: number;
  evictions: number;
  expirations: number;
}

function pruneMemoryEntriesAt(state: MemoryCacheState, nowMs: number): number {
  let removed = 0;
  for (const [key, entry] of state.entries) {
    if (nowMs >= entry.expiresAtMs) {
      state.entries.delete(key);
      state.expirations += 1;
      removed += 1;
    }
  }
  return removed;
}

function storeMemoryEntry(
  state: MemoryCacheState,
  key: PullRequestSharedReadKey,
  value: unknown,
  storedAtMs: number,
  expiresAtMs: number,
  nowMs: number,
): void {
  if (state.capacity <= 0) return;
  state.entries.delete(key.key);
  if (state.entries.size >= state.capacity) pruneMemoryEntriesAt(state, nowMs);
  while (state.entries.size >= state.capacity) {
    const oldest = state.entries.keys().next().value;
    if (oldest === undefined) break;
    state.entries.delete(oldest);
    state.evictions += 1;
  }
  state.entries.set(key.key, {
    value,
    storedAtMs,
    expiresAtMs,
    targetKey: key.targetKey,
    scopeKey: key.scopeKey,
  });
}

function resolveCompletedFlight<A, E>(flight: InFlightRead): Effect.Effect<A, E> {
  const exit = flight.exit;
  if (exit === undefined) return Effect.interrupt;
  return Exit.isSuccess(exit)
    ? Effect.succeed(exit.value as A)
    : Effect.failCause(exit.cause as Cause.Cause<E>);
}

const fetchFromMemoryCache = Effect.fn("ForgeReadCache.fetchMemory")(function* <A, E>(
  state: MemoryCacheState,
  key: PullRequestSharedReadKey,
  lookup: Effect.Effect<A, E>,
  readOptions?: {
    readonly bypassCache?: boolean | undefined;
    readonly ttlMs?: number | undefined;
    readonly staleBeforeMs?: number | undefined;
  },
): Effect.fn.Return<A, E> {
  const bypass = readOptions?.bypassCache === true;
  const ttlMs = readOptions?.ttlMs ?? state.defaultTtlMs;
  const staleBeforeMs = readOptions?.staleBeforeMs;
  const nowMs = yield* Clock.currentTimeMillis;

  if (!bypass) {
    const cached = state.entries.get(key.key);
    if (cached !== undefined) {
      const fresh =
        nowMs < cached.expiresAtMs &&
        (staleBeforeMs === undefined || cached.storedAtMs > staleBeforeMs);
      if (fresh) {
        state.entries.delete(key.key);
        state.entries.set(key.key, cached);
        state.hits += 1;
        return cached.value as A;
      }
      state.entries.delete(key.key);
      if (nowMs >= cached.expiresAtMs) state.expirations += 1;
    }
    const active = state.inFlight.get(key.key);
    if (
      active !== undefined &&
      !active.stale &&
      (staleBeforeMs === undefined || active.startedAtMs > staleBeforeMs)
    ) {
      state.coalesced += 1;
      yield* Deferred.await(active.done);
      if (
        active.exit !== undefined &&
        Exit.isFailure(active.exit) &&
        Cause.hasInterruptsOnly(active.exit.cause)
      ) {
        return yield* fetchFromMemoryCache<A, E>(state, key, lookup, readOptions);
      }
      return yield* resolveCompletedFlight<A, E>(active);
    }
  } else {
    state.entries.delete(key.key);
    const existing = state.inFlight.get(key.key);
    if (existing !== undefined) existing.stale = true;
  }

  state.misses += 1;
  const done = yield* Deferred.make<void>();
  const flight: InFlightRead = {
    done,
    startedAtMs: nowMs,
    targetKey: key.targetKey,
    scopeKey: key.scopeKey,
    exit: undefined,
    stale: false,
  };
  state.inFlight.set(key.key, flight);

  const exit = yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const result = yield* Effect.exit(restore(detachStackFrame(lookup)));
      if (state.inFlight.get(key.key)?.done === done) state.inFlight.delete(key.key);
      if (Exit.isSuccess(result) && !flight.stale && ttlMs > 0 && state.capacity > 0) {
        const completedAtMs = yield* Clock.currentTimeMillis;
        storeMemoryEntry(
          state,
          key,
          result.value,
          completedAtMs,
          completedAtMs + ttlMs,
          completedAtMs,
        );
      }
      flight.exit = result;
      yield* Deferred.succeed(done, undefined);
      return result;
    }),
  );
  return yield* Exit.isSuccess(exit) ? Effect.succeed(exit.value) : Effect.failCause(exit.cause);
});

/** Bounded LRU + TTL + single-flight memory cache for shared pull-request observations. */
export function createScopedMemoryCache(options: ForgeMemoryCacheOptions = {}): ForgeMemoryCache {
  const state: MemoryCacheState = {
    capacity: options.capacity ?? DEFAULT_SHARED_READ_CACHE_CAPACITY,
    defaultTtlMs: options.ttlMs ?? DEFAULT_SHARED_READ_TTL_MS,
    entries: new Map(),
    inFlight: new Map(),
    hits: 0,
    misses: 0,
    coalesced: 0,
    evictions: 0,
    expirations: 0,
  };
  const markStale = (predicate: (flight: InFlightRead) => boolean) => {
    for (const flight of state.inFlight.values()) {
      if (predicate(flight)) flight.stale = true;
    }
  };
  return {
    getOrFetch: (key, lookup, readOptions) => fetchFromMemoryCache(state, key, lookup, readOptions),
    peek: (key) =>
      Effect.map(Clock.currentTimeMillis, (nowMs) => {
        const entry = state.entries.get(key.key);
        if (entry === undefined) return undefined;
        if (nowMs >= entry.expiresAtMs) {
          state.entries.delete(key.key);
          state.expirations += 1;
          return undefined;
        }
        return entry.value as never;
      }),
    invalidateKey: (key) =>
      Effect.sync(() => {
        state.entries.delete(key);
        const active = state.inFlight.get(key);
        if (active !== undefined) active.stale = true;
      }),
    invalidateTarget: (targetKey) =>
      Effect.sync(() => {
        for (const [key, entry] of state.entries) {
          if (entry.targetKey === targetKey) state.entries.delete(key);
        }
        markStale((flight) => flight.targetKey === targetKey);
      }),
    invalidateScope: (scopeKey) =>
      Effect.sync(() => {
        for (const [key, entry] of state.entries) {
          if (entry.scopeKey === scopeKey) state.entries.delete(key);
        }
        markStale((flight) => flight.scopeKey === scopeKey);
      }),
    invalidateAll: () =>
      Effect.sync(() => {
        state.entries.clear();
        markStale(() => true);
      }),
    pruneExpired: () =>
      Effect.map(Clock.currentTimeMillis, (nowMs) => pruneMemoryEntriesAt(state, nowMs)),
    stats: () =>
      Effect.sync(() => ({
        size: state.entries.size,
        inFlightCount: state.inFlight.size,
        hits: state.hits,
        misses: state.misses,
        coalesced: state.coalesced,
        evictions: state.evictions,
        expirations: state.expirations,
      })),
  };
}
