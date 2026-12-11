import {
  addBoundedSet,
  createScopedMemoryCache,
  pruneMapByAge,
  setBoundedMap,
  type ForgeMemoryCache,
  type ForgeMemoryCacheOptions,
  type ForgeMemoryCacheStats,
} from "../core/ForgeMemoryCache.ts";

export { addBoundedSet, pruneMapByAge, setBoundedMap };

export type PullRequestSharedReadCacheOptions = ForgeMemoryCacheOptions;
export type PullRequestSharedReadStats = ForgeMemoryCacheStats;
export type PullRequestSharedReadCache = ForgeMemoryCache;

/** Compatibility wrapper backed by the shared ForgeReadCache memory engine. */
export const makePullRequestSharedReadCache = (
  options: PullRequestSharedReadCacheOptions = {},
): PullRequestSharedReadCache => createScopedMemoryCache(options);
