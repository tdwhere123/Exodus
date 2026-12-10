import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ForgeReadCache from "./ForgeReadCache.ts";

export type { ForgeReadError } from "./ForgeReadCache.ts";

/** Compatibility service alias delegating directly to the authoritative ForgeReadCache. */
export class PullRequestReadCache extends Context.Service<
  PullRequestReadCache,
  {
    readonly get: ForgeReadCache.ForgeReadCacheService["get"];
    readonly invalidate: ForgeReadCache.ForgeReadCacheService["invalidate"];
  }
>()("@exodus/server/workspace/source-control/pull-request/core/PullRequestReadCache") {}

export const makeForDirectory = Effect.fn("PullRequestReadCache.makeForDirectory")(function* (
  directory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(directory, { recursive: true });
  return yield* ForgeReadCache.makeForgeReadCache({
    dbPath: path.join(directory, "forge-read-cache.sqlite"),
  });
});

export const make = ForgeReadCache.makeForgeReadCache().pipe(
  Effect.map((cache) =>
    PullRequestReadCache.of({
      get: cache.get,
      invalidate: cache.invalidate,
    }),
  ),
);

export const layer = Layer.effect(
  PullRequestReadCache,
  Effect.map(ForgeReadCache.ForgeReadCache, (cache) =>
    PullRequestReadCache.of({
      get: cache.get,
      invalidate: cache.invalidate,
    }),
  ),
).pipe(Layer.provide(ForgeReadCache.layer));
