import * as NodeSqlite from "node:sqlite";

import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Hash from "effect/Hash";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import {
  PullRequestOperationError,
  PullRequestUnavailableError,
} from "@exodus/contracts/workspace";

import * as ServerConfig from "../../../../platform/config/ServerConfig.ts";
import { detachStackFrame } from "../../git/worktrees/detachStackFrame.ts";
import { setBoundedMap } from "./ForgeMemoryCache.ts";

const CONCURRENT_READS = 512;
const MAX_REVISION_SCOPES = 2_048;
const MAX_SQLITE_ENTRIES = 8_192;
const HOT_MEMORY_CAPACITY = 512;
const REVISION_TTL_MS = 60_000;
const SCOPE_STRIPES = 64;
const SQLITE_PRUNE_CADENCE = 64;

export type ForgeReadError = PullRequestOperationError | PullRequestUnavailableError;

export interface ForgeReadCacheService {
  readonly get: (
    key: string,
    lookup: Effect.Effect<string, ForgeReadError>,
    scopes?: ReadonlyArray<string>,
  ) => Effect.Effect<string, ForgeReadError>;
  readonly invalidate: (scope: string) => Effect.Effect<void>;
  readonly pruneExpired: () => Effect.Effect<number>;
}

/** Single authoritative SQLite-backed forge read cache + StaleWhileRevalidate engine. */
export class ForgeReadCache extends Context.Service<ForgeReadCache, ForgeReadCacheService>()(
  "@exodus/server/workspace/source-control/pull-request/core/ForgeReadCache",
) {}

interface PersistedEntryRow {
  readonly payload: string;
  readonly revision: string;
  readonly expires_at: number;
}

interface ScopeRevisionRow {
  readonly scope: string;
  readonly revision: string;
  readonly expires_at: number;
}

interface HotPersistedEntry {
  readonly payload: string;
  readonly revision: string;
  readonly expiresAt: number;
}

interface PersistedFlight {
  readonly done: Deferred.Deferred<void>;
  exit: Exit.Exit<string, ForgeReadError> | undefined;
}

interface ForgePersistedContext {
  readonly clock: Clock.Clock;
  readonly db: NodeSqlite.DatabaseSync;
  readonly hotEntries: Map<string, HotPersistedEntry>;
  readonly inFlight: Map<string, PersistedFlight>;
  isSqliteEnabled: () => boolean;
  disableSqlite: () => void;
  nextPruneTick: () => boolean;
}

function matchesRevision(expected: string, stored: string): boolean {
  const actual = stored.split(":");
  return expected.split(":").every((value, index) => value === "" || value === actual[index]);
}

function openForgeDatabase(dbPath: string): NodeSqlite.DatabaseSync {
  const db = new NodeSqlite.DatabaseSync(dbPath);
  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
  }
  const hasEntries =
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'forge_read_entries'")
      .get() !== undefined;
  const hasScopes =
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'forge_read_scopes'")
      .get() !== undefined;
  db.exec(`
    CREATE TABLE IF NOT EXISTS forge_read_entries (
      key_hash TEXT PRIMARY KEY,
      revision TEXT NOT NULL,
      payload TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS forge_read_scopes (
      scope TEXT PRIMARY KEY,
      revision TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_forge_read_entries_expires
      ON forge_read_entries (expires_at);
  `);
  // Without scope revisions, persisted entries cannot be trusted.
  if (hasEntries && !hasScopes) {
    db.exec("DELETE FROM forge_read_entries;");
  }
  return db;
}

function readScopeRevisionMap(
  db: NodeSqlite.DatabaseSync,
  now: number,
): Record<string, { readonly revision: string; readonly expiresAt: number }> {
  const rows = db
    .prepare("SELECT scope, revision, expires_at FROM forge_read_scopes WHERE expires_at > ?")
    .all(now) as unknown as ReadonlyArray<ScopeRevisionRow>;
  const map: Record<string, { readonly revision: string; readonly expiresAt: number }> = {};
  for (const row of rows) {
    if (
      typeof row.scope !== "string" ||
      typeof row.revision !== "string" ||
      row.revision.length === 0 ||
      typeof row.expires_at !== "number" ||
      !Number.isFinite(row.expires_at)
    ) {
      throw new Error("Malformed forge_read_scopes row");
    }
    map[row.scope] = { revision: row.revision, expiresAt: row.expires_at };
  }
  return map;
}

function pruneForgeDatabase(db: NodeSqlite.DatabaseSync, now: number): number {
  const deletedEntries = db
    .prepare("DELETE FROM forge_read_entries WHERE expires_at <= ?")
    .run(now);
  const deletedScopes = db.prepare("DELETE FROM forge_read_scopes WHERE expires_at <= ?").run(now);
  return Number(deletedEntries.changes ?? 0) + Number(deletedScopes.changes ?? 0);
}

function writeScopeRevision(
  db: NodeSqlite.DatabaseSync,
  scope: string,
  revision: string,
  now: number,
): void {
  db.prepare("DELETE FROM forge_read_scopes WHERE expires_at <= ?").run(now);
  db.prepare(
    `INSERT INTO forge_read_scopes (scope, revision, expires_at) VALUES (?, ?, ?)
     ON CONFLICT(scope) DO UPDATE SET revision = excluded.revision, expires_at = excluded.expires_at`,
  ).run(scope, revision, now + REVISION_TTL_MS);
  db.prepare(
    `DELETE FROM forge_read_scopes WHERE scope NOT IN (
       SELECT scope FROM forge_read_scopes ORDER BY expires_at DESC LIMIT ?
     )`,
  ).run(MAX_REVISION_SCOPES);
}

function writePersistedEntry(
  db: NodeSqlite.DatabaseSync,
  keyHash: string,
  revision: string,
  payload: string,
  now: number,
  shouldPrune: boolean,
): void {
  db.prepare(
    `INSERT INTO forge_read_entries (key_hash, revision, payload, expires_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(key_hash) DO UPDATE SET
       revision = excluded.revision,
       payload = excluded.payload,
       expires_at = excluded.expires_at,
       updated_at = excluded.updated_at`,
  ).run(keyHash, revision, payload, now + REVISION_TTL_MS, now);
  if (shouldPrune) {
    pruneForgeDatabase(db, now);
    db.prepare(
      `DELETE FROM forge_read_entries WHERE key_hash NOT IN (
         SELECT key_hash FROM forge_read_entries ORDER BY updated_at DESC LIMIT ?
       )`,
    ).run(MAX_SQLITE_ENTRIES);
  }
}

function readRevisionsSafely(db: NodeSqlite.DatabaseSync, now: number) {
  try {
    return readScopeRevisionMap(db, now);
  } catch {
    db.exec("DELETE FROM forge_read_scopes; DELETE FROM forge_read_entries;");
    return {};
  }
}

function persistSqliteEntrySafe(
  ctx: ForgePersistedContext,
  keyHash: string,
  revision: string,
  payload: string,
  completedAt: number,
): void {
  if (!ctx.isSqliteEnabled()) return;
  try {
    writePersistedEntry(ctx.db, keyHash, revision, payload, completedAt, ctx.nextPruneTick());
  } catch {
    ctx.disableSqlite();
  }
}

function tryWriteScopeRevisionSafe(
  db: NodeSqlite.DatabaseSync,
  scope: string,
  revision: string,
  now: number,
): boolean {
  try {
    writeScopeRevision(db, scope, revision, now);
    return true;
  } catch {
    return false;
  }
}

function readCachedPayload(
  ctx: ForgePersistedContext,
  keyHash: string,
  revision: string,
  now: number,
): string | undefined {
  const hot = ctx.hotEntries.get(keyHash);
  if (hot !== undefined && hot.expiresAt > now && matchesRevision(revision, hot.revision)) {
    setBoundedMap(ctx.hotEntries, keyHash, hot, HOT_MEMORY_CAPACITY);
    return hot.payload;
  }
  const row = ctx.db
    .prepare(
      "SELECT payload, revision, expires_at FROM forge_read_entries WHERE key_hash = ? AND expires_at > ?",
    )
    .get(keyHash, now) as PersistedEntryRow | undefined;
  if (row !== undefined && matchesRevision(revision, row.revision)) {
    setBoundedMap(
      ctx.hotEntries,
      keyHash,
      { payload: row.payload, revision: row.revision, expiresAt: row.expires_at },
      HOT_MEMORY_CAPACITY,
    );
    return row.payload;
  }
  return undefined;
}

function tryLookupCachedEntry(
  ctx: ForgePersistedContext,
  keyHash: string,
  scopes: ReadonlyArray<string>,
  now: number,
):
  | { readonly ok: true; readonly revision: string; readonly hit: string | undefined }
  | { readonly ok: false } {
  try {
    const revisions = readRevisionsSafely(ctx.db, now);
    const revision = scopes
      .map((scope) => {
        const entry = revisions[scope];
        return entry !== undefined && entry.expiresAt > now ? entry.revision : "";
      })
      .join(":");
    return { ok: true, revision, hit: readCachedPayload(ctx, keyHash, revision, now) };
  } catch {
    ctx.disableSqlite();
    return { ok: false };
  }
}

const runPersistedFlight = Effect.fn("ForgeReadCache.runPersistedFlight")(function* (
  ctx: ForgePersistedContext,
  flightKey: string,
  keyHash: string,
  revision: string,
  lookup: Effect.Effect<string, ForgeReadError>,
): Effect.fn.Return<string, ForgeReadError> {
  const existing = ctx.inFlight.get(flightKey);
  if (existing !== undefined) {
    yield* Deferred.await(existing.done);
    if (existing.exit === undefined) return yield* Effect.interrupt;
    if (Exit.isFailure(existing.exit) && Cause.hasInterruptsOnly(existing.exit.cause)) {
      return yield* runPersistedFlight(ctx, flightKey, keyHash, revision, lookup);
    }
    return yield* Exit.isSuccess(existing.exit)
      ? Effect.succeed(existing.exit.value)
      : Effect.failCause(existing.exit.cause);
  }

  const done = yield* Deferred.make<void>();
  const flight: PersistedFlight = { done, exit: undefined };
  ctx.inFlight.set(flightKey, flight);

  const exit = yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const result = yield* Effect.exit(restore(lookup));
      if (ctx.inFlight.get(flightKey)?.done === done) ctx.inFlight.delete(flightKey);
      if (Exit.isSuccess(result)) {
        const completedAt = ctx.clock.currentTimeMillisUnsafe();
        setBoundedMap(
          ctx.hotEntries,
          keyHash,
          { payload: result.value, revision, expiresAt: completedAt + REVISION_TTL_MS },
          HOT_MEMORY_CAPACITY,
        );
        persistSqliteEntrySafe(ctx, keyHash, revision, result.value, completedAt);
      }
      flight.exit = result;
      yield* Deferred.succeed(done, undefined);
      return result;
    }),
  );
  return yield* Exit.isSuccess(exit) ? Effect.succeed(exit.value) : Effect.failCause(exit.cause);
});

export interface ForgeReadCacheOptions {
  readonly dbPath?: string;
}

export const makeForgeReadCache = Effect.fn("ForgeReadCache.make")(function* (
  options?: ForgeReadCacheOptions,
) {
  const random = yield* SecureRandom.SecureRandom;
  const digester = yield* Digest.Digest;
  const clock = yield* Clock.Clock;
  let sqliteEnabled = true;
  const db = openForgeDatabase(options?.dbPath ?? ":memory:");
  let writeCount = 0;

  const lock = yield* Semaphore.make(CONCURRENT_READS);
  const revisionWrites = yield* Semaphore.make(1);
  const stripes = yield* Effect.forEach(Array.from({ length: SCOPE_STRIPES }), () =>
    Semaphore.make(CONCURRENT_READS),
  );
  const stripeOf = (scope: string) => (Hash.string(scope) >>> 0) % SCOPE_STRIPES;
  const digest = (key: string) =>
    digester.digest(Digest.sha256, new TextEncoder().encode(key)).pipe(Effect.map(Hex.encode));

  const persistedCtx: ForgePersistedContext = {
    clock,
    db,
    hotEntries: new Map<string, HotPersistedEntry>(),
    inFlight: new Map<string, PersistedFlight>(),
    isSqliteEnabled: () => sqliteEnabled,
    disableSqlite: () => {
      sqliteEnabled = false;
    },
    nextPruneTick: () => {
      writeCount += 1;
      return writeCount % SQLITE_PRUNE_CADENCE === 0;
    },
  };

  const withScopeStripes = <A, E, R>(
    scopes: ReadonlyArray<string>,
    effect: Effect.Effect<A, E, R>,
  ) =>
    lock.withPermits(1)(
      [...new Set(scopes.map(stripeOf))]
        .toSorted((left, right) => left - right)
        .reduceRight((inner, stripe) => stripes[stripe]!.withPermits(1)(inner), effect),
    );

  const get: ForgeReadCacheService["get"] = Effect.fn("ForgeReadCache.get")(function* (
    key,
    lookup,
    scopes = [],
  ) {
    if (!sqliteEnabled) return yield* lookup;
    const read = yield* Effect.cached(lookup);
    const keyHash = yield* digest(key);
    return yield* withScopeStripes(
      scopes,
      Effect.gen(function* () {
        const now = clock.currentTimeMillisUnsafe();
        const lookupResult = tryLookupCachedEntry(persistedCtx, keyHash, scopes, now);
        if (!lookupResult.ok) return yield* read;
        if (lookupResult.hit !== undefined) return lookupResult.hit;
        return yield* runPersistedFlight(
          persistedCtx,
          `${keyHash}:${lookupResult.revision}`,
          keyHash,
          lookupResult.revision,
          read,
        );
      }),
    );
  }, detachStackFrame);

  const invalidate: ForgeReadCacheService["invalidate"] = (scope) =>
    detachStackFrame(
      stripes[stripeOf(scope)]!.withPermits(CONCURRENT_READS)(
        revisionWrites.withPermits(1)(
          Effect.uninterruptible(
            Effect.gen(function* () {
              if (!sqliteEnabled) return;
              const now = clock.currentTimeMillisUnsafe();
              const revision = yield* random.uuidV4();
              if (!tryWriteScopeRevisionSafe(db, scope, revision, now)) {
                sqliteEnabled = false;
                yield* Effect.logWarning("Forge read cache disabled after invalidation failed");
                return;
              }
              persistedCtx.hotEntries.clear();
            }),
          ),
        ),
      ),
    );

  return {
    get,
    invalidate,
    pruneExpired: () =>
      Effect.sync(() =>
        sqliteEnabled ? pruneForgeDatabase(db, clock.currentTimeMillisUnsafe()) : 0,
      ),
    close: Effect.sync(() => {
      try {
        db.close();
      } catch {
        // Already closed.
      }
    }),
  };
});

export const layer = Layer.effect(
  ForgeReadCache,
  Effect.gen(function* () {
    const configOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    const pathOpt = yield* Effect.serviceOption(Path.Path);
    const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
    let dbPath = ":memory:";

    if (Option.isSome(configOpt) && Option.isSome(pathOpt) && Option.isSome(fsOpt)) {
      const directory = pathOpt.value.join(configOpt.value.providerStatusCacheDir, "pull-requests");
      const prepared = yield* fsOpt.value.makeDirectory(directory, { recursive: true }).pipe(
        Effect.as(pathOpt.value.join(directory, "forge-read-cache.sqlite")),
        Effect.catch(() =>
          Effect.logWarning("PR cache directory unavailable; using memory SQLite cache").pipe(
            Effect.as(":memory:"),
          ),
        ),
      );
      dbPath = prepared;
    }

    const cache = yield* Effect.acquireRelease(
      makeForgeReadCache({ dbPath }),
      (held) => held.close,
    );
    return ForgeReadCache.of({
      get: cache.get,
      invalidate: cache.invalidate,
      pruneExpired: cache.pruneExpired,
    });
  }),
);
