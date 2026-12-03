import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type {
  GitManagerServiceError,
  VcsStatusLocalResult,
  VcsStatusRemoteResult,
  VcsStatusResult,
} from "@exodus/contracts/workspace";
import { mergeGitStatusParts } from "@exodus/shared/git";

const STATUS_RESULT_CACHE_TTL = Duration.seconds(1);
const STATUS_RESULT_CACHE_CAPACITY = 2_048;

const VCS_STATUS_SNAPSHOT_CAPACITY = 256;

export interface CachedLocalStatus {
  readonly fingerprint: string;
  readonly value: VcsStatusLocalResult;
  readonly includesBranchChanges: boolean;
}

export interface CachedRemoteStatus {
  readonly fingerprint: string;
  readonly value: VcsStatusRemoteResult | null;
  readonly branch: string | null;
}

export interface CachedVcsStatus {
  readonly local: CachedLocalStatus | null;
  readonly remote: CachedRemoteStatus | null;
  readonly remotePublicationPending?: boolean;
  readonly localPublicationPending?: boolean;
}

export type SnapshotRetain = (cwd: string) => boolean;

export interface SnapshotRead {
  readonly snapshot: CachedVcsStatus | null;
  readonly dropped: ReadonlyArray<string>;
}

export interface RememberLocalResult {
  readonly localChanged: boolean;
  readonly remoteUpdate: { readonly value: VcsStatusRemoteResult | null } | null;
  readonly local: VcsStatusLocalResult;
  readonly dropped: ReadonlyArray<string>;
}

export interface RememberRemoteResult {
  readonly changed: boolean;
  readonly value: VcsStatusRemoteResult | null;
  readonly dropped: ReadonlyArray<string>;
}

export const fingerprintStatusPart = (status: unknown) => JSON.stringify(status);

type LocalStatusLookup = (
  cwd: string,
) => Effect.Effect<VcsStatusLocalResult, GitManagerServiceError>;
type RemoteStatusLookup = (
  cwd: string,
) => Effect.Effect<VcsStatusRemoteResult | null, GitManagerServiceError>;

const missingReader = (kind: string) =>
  Effect.die(`VcsStatusAuthority ${kind} reader is not registered`);

export class VcsStatusAuthority extends Context.Service<
  VcsStatusAuthority,
  {
    readonly merge: (
      local: VcsStatusLocalResult,
      remote: VcsStatusRemoteResult | null,
    ) => VcsStatusResult;
    readonly registerLocalReader: (
      includeBranchChanges: boolean,
      lookup: LocalStatusLookup,
    ) => Effect.Effect<void>;
    readonly registerRemoteReader: (lookup: RemoteStatusLookup) => Effect.Effect<void>;
    readonly getLocal: (
      cwd: string,
      includeBranchChanges: boolean,
    ) => Effect.Effect<VcsStatusLocalResult, GitManagerServiceError>;
    readonly getRemote: (
      cwd: string,
    ) => Effect.Effect<VcsStatusRemoteResult | null, GitManagerServiceError>;
    readonly invalidateLocalTtl: (cwd: string) => Effect.Effect<void>;
    readonly invalidateRemoteTtl: (cwd: string) => Effect.Effect<void>;
    readonly invalidateTtl: (cwd: string) => Effect.Effect<void>;
    readonly getSnapshot: (cwd: string, retain?: SnapshotRetain) => Effect.Effect<SnapshotRead>;
    readonly rememberLocal: (
      cwd: string,
      local: VcsStatusLocalResult,
      includesBranchChanges: boolean,
      retain?: SnapshotRetain,
      publish?: boolean,
    ) => Effect.Effect<RememberLocalResult>;
    readonly rememberRemote: (
      cwd: string,
      remote: CachedRemoteStatus | null,
      retain?: SnapshotRetain,
      publish?: boolean,
    ) => Effect.Effect<RememberRemoteResult>;
    readonly clearLocalSnapshot: (cwd: string) => Effect.Effect<void>;
    readonly invalidateLocal: (cwd: string) => Effect.Effect<void>;
    readonly invalidateRemote: (cwd: string) => Effect.Effect<void>;
    readonly invalidate: (cwd: string) => Effect.Effect<void>;
    readonly trim: (
      retain: SnapshotRetain,
      retainedCwd?: string,
    ) => Effect.Effect<ReadonlyArray<string>>;
  }
>()("@exodus/server/workspace/source-control/git/status/VcsStatusAuthority") {}

const neverRetain: SnapshotRetain = () => false;

const evictExcessStatuses = (
  cache: Map<string, CachedVcsStatus>,
  retain: SnapshotRetain,
  retainedCwd?: string,
) => {
  const dropped: Array<string> = [];
  for (const candidate of cache.keys()) {
    if (cache.size <= VCS_STATUS_SNAPSHOT_CAPACITY) break;
    if (candidate === retainedCwd || retain(candidate)) continue;
    cache.delete(candidate);
    dropped.push(candidate);
  }
  return dropped;
};

const retainCachedStatus = (
  cache: ReadonlyMap<string, CachedVcsStatus>,
  cwd: string,
  status: CachedVcsStatus,
  retain: SnapshotRetain,
) => {
  const next = new Map(cache);
  next.delete(cwd);
  next.set(cwd, status);
  const dropped = evictExcessStatuses(next, retain, cwd);
  return { next, dropped };
};

/** @public */
export const make = Effect.gen(function* () {
  const localWithChangesLookup = yield* Ref.make<LocalStatusLookup | null>(null);
  const localWithoutChangesLookup = yield* Ref.make<LocalStatusLookup | null>(null);
  const remoteLookup = yield* Ref.make<RemoteStatusLookup | null>(null);
  const readFrom =
    <A, E>(ref: Ref.Ref<((cwd: string) => Effect.Effect<A, E>) | null>, kind: string) =>
    (cwd: string) =>
      Ref.get(ref).pipe(
        Effect.flatMap((lookup) => (lookup === null ? missingReader(kind) : lookup(cwd))),
      );
  const localStatusResultCache = yield* Cache.makeWith(readFrom(localWithChangesLookup, "local"), {
    capacity: STATUS_RESULT_CACHE_CAPACITY,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? STATUS_RESULT_CACHE_TTL : Duration.zero),
  });
  const localStatusWithoutBranchChangesCache = yield* Cache.makeWith(
    readFrom(localWithoutChangesLookup, "localWithoutBranchChanges"),
    {
      capacity: STATUS_RESULT_CACHE_CAPACITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? STATUS_RESULT_CACHE_TTL : Duration.zero),
    },
  );
  const remoteStatusResultCache = yield* Cache.makeWith(readFrom(remoteLookup, "remote"), {
    capacity: STATUS_RESULT_CACHE_CAPACITY,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? STATUS_RESULT_CACHE_TTL : Duration.zero),
  });
  const registerLocalReader: VcsStatusAuthority["Service"]["registerLocalReader"] = (
    includeBranchChanges,
    lookup,
  ) => Ref.set(includeBranchChanges ? localWithChangesLookup : localWithoutChangesLookup, lookup);
  const registerRemoteReader: VcsStatusAuthority["Service"]["registerRemoteReader"] = (lookup) =>
    Ref.set(remoteLookup, lookup);
  const getLocal: VcsStatusAuthority["Service"]["getLocal"] = (cwd, includeBranchChanges) =>
    Cache.get(
      includeBranchChanges ? localStatusResultCache : localStatusWithoutBranchChangesCache,
      cwd,
    );
  const getRemote: VcsStatusAuthority["Service"]["getRemote"] = (cwd) =>
    Cache.get(remoteStatusResultCache, cwd);
  const invalidateLocalTtl: VcsStatusAuthority["Service"]["invalidateLocalTtl"] = (cwd) =>
    Effect.all([
      Cache.invalidate(localStatusResultCache, cwd),
      Cache.invalidate(localStatusWithoutBranchChangesCache, cwd),
    ]).pipe(Effect.asVoid);
  const invalidateRemoteTtl: VcsStatusAuthority["Service"]["invalidateRemoteTtl"] = (cwd) =>
    Cache.invalidate(remoteStatusResultCache, cwd);
  const invalidateTtl: VcsStatusAuthority["Service"]["invalidateTtl"] = (cwd) =>
    Effect.all([invalidateLocalTtl(cwd), invalidateRemoteTtl(cwd)]).pipe(Effect.asVoid);

  const cacheRef = yield* Ref.make(new Map<string, CachedVcsStatus>());

  const getSnapshot = (cwd: string, retain?: SnapshotRetain): Effect.Effect<SnapshotRead> =>
    Ref.modify(cacheRef, (cache): [SnapshotRead, Map<string, CachedVcsStatus>] => {
      const keep = retain ?? neverRetain;
      const cached = cache.get(cwd) ?? null;
      if (!cached) return [{ snapshot: null, dropped: [] }, cache];
      const { next, dropped } = retainCachedStatus(cache, cwd, cached, keep);
      return [{ snapshot: cached, dropped }, next];
    }).pipe(Effect.withSpan("VcsStatusAuthority.getSnapshot"));

  const rememberLocal: VcsStatusAuthority["Service"]["rememberLocal"] = Effect.fn(
    "VcsStatusAuthority.rememberLocal",
  )(function* (cwd, local, includesBranchChanges, retain = neverRetain, publish = false) {
    const nextLocal = {
      fingerprint: fingerprintStatusPart(local),
      value: local,
      includesBranchChanges,
    };
    return yield* Ref.modify(cacheRef, (cache) => {
      const previous = cache.get(cwd) ?? { local: null, remote: null };
      const remote = previous.remote?.branch === local.refName ? previous.remote : null;
      const localChanged =
        previous.localPublicationPending === true ||
        previous.local?.fingerprint !== nextLocal.fingerprint;
      const remoteChanged =
        previous.remotePublicationPending === true || previous.remote !== remote;
      const { next, dropped } = retainCachedStatus(
        cache,
        cwd,
        {
          local: nextLocal,
          remote,
          remotePublicationPending: !publish && remoteChanged,
          localPublicationPending: !publish && previous.localPublicationPending === true,
        },
        retain,
      );
      return [
        {
          localChanged,
          remoteUpdate: publish && remoteChanged ? { value: remote?.value ?? null } : null,
          local,
          dropped,
        },
        next,
      ] as const;
    });
  });

  const rememberRemote: VcsStatusAuthority["Service"]["rememberRemote"] = Effect.fn(
    "VcsStatusAuthority.rememberRemote",
  )(function* (cwd, remote, retain = neverRetain, publish = false) {
    return yield* Ref.modify(cacheRef, (cache) => {
      const previous = cache.get(cwd) ?? { local: null, remote: null };
      const nextRemote = remote?.branch === previous.local?.value.refName ? remote : null;
      const changed =
        previous.remotePublicationPending === true ||
        previous.remote?.fingerprint !== nextRemote?.fingerprint;
      const { next, dropped } = retainCachedStatus(
        cache,
        cwd,
        {
          ...previous,
          remote: nextRemote,
          remotePublicationPending:
            !publish &&
            (previous.remotePublicationPending === true || (previous.remote !== null && changed)),
        },
        retain,
      );
      return [
        {
          changed,
          value: nextRemote?.value ?? null,
          dropped,
        },
        next,
      ] as const;
    });
  });

  const clearLocalSnapshot: VcsStatusAuthority["Service"]["clearLocalSnapshot"] = Effect.fn(
    "VcsStatusAuthority.clearLocalSnapshot",
  )(function* (cwd) {
    yield* Ref.update(cacheRef, (cache) => {
      const previous = cache.get(cwd);
      return previous ? new Map(cache).set(cwd, { ...previous, local: null }) : cache;
    });
  });

  const dropCwd = (cwd: string, field: "local" | "remote" | "both") =>
    Ref.update(cacheRef, (cache) => {
      const previous = cache.get(cwd);
      if (!previous) return cache;
      const clearRemote = field !== "local";
      const remotePublicationPending =
        previous.remotePublicationPending === true || (clearRemote && previous.remote !== null);
      const next = new Map(cache);
      const localPublicationPending =
        previous.localPublicationPending === true ||
        (field !== "remote" && previous.local !== null);
      if (field === "both" && !remotePublicationPending && !localPublicationPending) {
        next.delete(cwd);
      } else {
        // Force fresh reads without losing the remote state already visible to subscribers.
        next.set(cwd, {
          local: field === "remote" ? previous.local : null,
          remote: clearRemote ? null : previous.remote,
          remotePublicationPending,
          localPublicationPending,
        });
      }
      return next;
    });

  const invalidateLocal: VcsStatusAuthority["Service"]["invalidateLocal"] = Effect.fn(
    "VcsStatusAuthority.invalidateLocal",
  )(function* (cwd) {
    yield* dropCwd(cwd, "local");
  });

  const invalidateRemote: VcsStatusAuthority["Service"]["invalidateRemote"] = Effect.fn(
    "VcsStatusAuthority.invalidateRemote",
  )(function* (cwd) {
    yield* dropCwd(cwd, "remote");
  });

  const invalidate: VcsStatusAuthority["Service"]["invalidate"] = Effect.fn(
    "VcsStatusAuthority.invalidate",
  )(function* (cwd) {
    yield* dropCwd(cwd, "both");
  });

  const trim: VcsStatusAuthority["Service"]["trim"] = Effect.fn("VcsStatusAuthority.trim")(
    function* (retain, retainedCwd) {
      return yield* Ref.modify(cacheRef, (cache) => {
        const next = new Map(cache);
        const dropped = evictExcessStatuses(next, retain, retainedCwd);
        return [dropped, next] as const;
      });
    },
  );

  return VcsStatusAuthority.of({
    merge: mergeGitStatusParts,
    registerLocalReader,
    registerRemoteReader,
    getLocal,
    getRemote,
    invalidateLocalTtl,
    invalidateRemoteTtl,
    invalidateTtl,
    getSnapshot,
    rememberLocal,
    rememberRemote,
    clearLocalSnapshot,
    invalidateLocal,
    invalidateRemote,
    invalidate,
    trim,
  });
});

export const layer = Layer.effect(VcsStatusAuthority, make);
export { STATUS_RESULT_CACHE_CAPACITY, VCS_STATUS_SNAPSHOT_CAPACITY };
