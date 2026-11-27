import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { detachStackFrame } from "../../git/worktrees/detachStackFrame.ts";
import type { PullRequestSharedReadKey } from "../core/pullRequestSyncKey.ts";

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
): void {
  for (const [key, value] of map) {
    if (nowMs - timestampOf(value) >= maxAgeMs) map.delete(key);
  }
}

export interface PullRequestSharedReadCacheOptions {
  readonly capacity?: number | undefined;
  readonly ttlMs?: number | undefined;
}

export interface PullRequestSharedReadStats {
  readonly size: number;
  readonly inFlightCount: number;
  readonly hits: number;
  readonly misses: number;
  readonly coalesced: number;
  readonly evictions: number;
  readonly expirations: number;
}

export interface PullRequestSharedReadCache {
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
  readonly stats: () => Effect.Effect<PullRequestSharedReadStats>;
}

interface SharedCacheEntry {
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

interface SharedCacheState {
  readonly capacity: number;
  readonly defaultTtlMs: number;
  readonly entries: Map<string, SharedCacheEntry>;
  readonly inFlight: Map<string, InFlightRead>;
  hits: number;
  misses: number;
  coalesced: number;
  evictions: number;
  expirations: number;
}

function pruneSharedCacheAt(state: SharedCacheState, nowMs: number): number {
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

function storeSharedCacheEntry(
  state: SharedCacheState,
  key: PullRequestSharedReadKey,
  value: unknown,
  storedAtMs: number,
  expiresAtMs: number,
  nowMs: number,
): void {
  if (state.capacity <= 0) return;
  state.entries.delete(key.key);
  if (state.entries.size >= state.capacity) pruneSharedCacheAt(state, nowMs);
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

const fetchWithCache = Effect.fn("PullRequestSharedReadCache.fetch")(function* <A, E>(
  state: SharedCacheState,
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
        return yield* fetchWithCache<A, E>(state, key, lookup, readOptions);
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
      if (state.inFlight.get(key.key)?.done === done) {
        state.inFlight.delete(key.key);
      }
      if (Exit.isSuccess(result) && !flight.stale && ttlMs > 0 && state.capacity > 0) {
        const completedAtMs = yield* Clock.currentTimeMillis;
        storeSharedCacheEntry(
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

/**
 * Bounded LRU + TTL + single-flight cache keyed by canonical
 * `(target, credentialOrProjectScope, filter)` so matching consumers share
 * host reads while separate credentials and filters stay strictly isolated.
 */
export function makePullRequestSharedReadCache(
  options: PullRequestSharedReadCacheOptions = {},
): PullRequestSharedReadCache {
  const state: SharedCacheState = {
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
    getOrFetch: (key, lookup, readOptions) => fetchWithCache(state, key, lookup, readOptions),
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
      Effect.map(Clock.currentTimeMillis, (nowMs) => pruneSharedCacheAt(state, nowMs)),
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
