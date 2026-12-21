import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as LayerMap from "effect/LayerMap";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type {
  ProjectEntry,
  ProjectEntryKind,
  ProjectListEntriesResult,
  ProjectSearchContentsInput,
  ProjectSearchContentsResult,
  ProjectSearchEntriesResult,
} from "@exodus/contracts/workspace";
import * as HostProcess from "@exodus/shared/HostProcess";

import * as RuntimePolicy from "../../project/store/WorkspaceRuntimePolicy.ts";
import * as VcsProcess from "../../source-control/git/driver/VcsProcess.ts";
import {
  loadWithGit,
  loadWithRipgrep,
  searchContentsWithGit,
  searchContentsWithPlainScan,
  searchContentsWithRipgrep,
} from "./search/searchContentEngines.ts";
import { runTiered, traverseDirectories, type IndexEnv } from "./search/searchDirectoryScan.ts";
import {
  WORKSPACE_INDEX_MAX_ENTRIES,
  filterAndRankEntries,
  finalizeEntries,
} from "./search/searchQueryMatching.ts";

export const WORKSPACE_INDEX_IDLE_TTL = "15 minutes";
const PATHS_CACHE_TTL_MS = 2_000;

export class WorkspaceSearchIndexCreateFailed extends Schema.TaggedError<WorkspaceSearchIndexCreateFailed>()(
  "WorkspaceSearchIndexCreateFailed",
  { cwd: Schema.String, reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Failed to create the workspace search index for '${this.cwd}'.`;
  }
}

export class WorkspaceSearchIndexScanTimedOut extends Schema.TaggedError<WorkspaceSearchIndexScanTimedOut>()(
  "WorkspaceSearchIndexScanTimedOut",
  { cwd: Schema.String, timeout: Schema.String },
) {
  override get message(): string {
    return `Workspace search index for '${this.cwd}' did not finish scanning within ${this.timeout}`;
  }
}

export class WorkspaceSearchIndexSearchFailed extends Schema.TaggedError<WorkspaceSearchIndexSearchFailed>()(
  "WorkspaceSearchIndexSearchFailed",
  {
    cwd: Schema.String,
    queryLength: Schema.Number,
    pageSize: Schema.Number,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Workspace search failed for '${this.cwd}'.`;
  }
}

export class WorkspaceSearchIndexRefreshFailed extends Schema.TaggedError<WorkspaceSearchIndexRefreshFailed>()(
  "WorkspaceSearchIndexRefreshFailed",
  { cwd: Schema.String, reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Failed to refresh the workspace search index for '${this.cwd}'.`;
  }
}

export class WorkspaceSearchIndex extends Context.Service<
  WorkspaceSearchIndex,
  {
    readonly list: () => Effect.Effect<ProjectListEntriesResult, WorkspaceSearchIndexSearchFailed>;
    readonly search: (
      query: string,
      limit: number,
      kind?: ProjectEntryKind,
      imageOnly?: boolean,
    ) => Effect.Effect<ProjectSearchEntriesResult, WorkspaceSearchIndexSearchFailed>;
    readonly searchContents: (
      input: Omit<ProjectSearchContentsInput, "cwd">,
    ) => Effect.Effect<
      ProjectSearchContentsResult,
      WorkspaceSearchIndexScanTimedOut | WorkspaceSearchIndexSearchFailed
    >;
    readonly refresh: () => Effect.Effect<void, WorkspaceSearchIndexRefreshFailed>;
  }
>()("@exodus/server/workspace/files/fs/WorkspaceSearchIndex") {}

type PathSnapshot = {
  readonly entries: ReadonlyArray<ProjectEntry>;
  readonly truncated: boolean;
  readonly loadedAtMs: number;
};

const createPathSnapshotLoader = (
  env: IndexEnv,
  indexScope: Parameters<typeof Effect.forkIn>[1],
) => {
  let cachedSnapshot: PathSnapshot | undefined;
  let pendingSnapshot: Deferred.Deferred<void, WorkspaceSearchIndexSearchFailed> | undefined;
  let snapshotEpoch = 0;

  const invalidate = Effect.sync(() => {
    snapshotEpoch += 1;
    cachedSnapshot = undefined;
  });

  const getPathSnapshot = function* (queryLength: number, pageSize: number) {
    while (true) {
      const now = yield* Clock.currentTimeMillis;
      if (cachedSnapshot !== undefined && now - cachedSnapshot.loadedAtMs < PATHS_CACHE_TTL_MS)
        return cachedSnapshot;
      // A refresh can invalidate a scan before or after any caller joins it.
      // Completion only wakes readers; only the current epoch populates the cache.
      if (pendingSnapshot !== undefined) {
        yield* Deferred.await(pendingSnapshot);
        continue;
      }
      const startEpoch = snapshotEpoch;
      const deferred = yield* Deferred.make<void, WorkspaceSearchIndexSearchFailed>();
      pendingSnapshot = deferred;
      yield* Effect.gen(function* () {
        const result = yield* runTiered(env, {
          onRg: (rgPath, gitTopLevel) => loadWithRipgrep(env, rgPath, gitTopLevel),
          onGit: () => loadWithGit(env),
          onPlain: () =>
            traverseDirectories(env, { collectFiles: true }).pipe(
              Effect.map((r) => finalizeEntries(r.entries, r.truncated)),
            ),
        });
        const loadedAtMs = yield* Clock.currentTimeMillis;
        if (snapshotEpoch === startEpoch) cachedSnapshot = { ...result, loadedAtMs };
      }).pipe(
        Effect.mapError(
          (cause) =>
            new WorkspaceSearchIndexSearchFailed({
              cwd: env.cwd,
              queryLength,
              pageSize,
              reason: "Failed to scan workspace entries.",
              cause,
            }),
        ),
        Effect.onExit((exit) => {
          pendingSnapshot = undefined;
          return Deferred.done(deferred, exit);
        }),
        Effect.forkIn(indexScope),
      );
      yield* Deferred.await(deferred);
    }
  };

  return { invalidate, getPathSnapshot };
};

export const make = Effect.fn("WorkspaceSearchIndex.make")(function* (
  cwd: string,
  variant: WorkspaceSearchIndexVariant = "paths",
) {
  if (yield* RuntimePolicy.isProjectlessCwd(cwd)) {
    return yield* new WorkspaceSearchIndexCreateFailed({
      cwd,
      reason: "Workspace search index is disabled for projectless workspaces.",
    });
  }
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostIsWindows = yield* HostProcess.isWindows;
  const envVars = yield* HostProcess.Environment;
  const hostHome = yield* HostProcess.HomeDirectory;
  const homeRaw = (hostIsWindows ? envVars.USERPROFILE : envVars.HOME)?.trim() || hostHome.trim();
  const resolvedCwd = path.resolve(cwd);
  const resolveReal = (p: string) => fileSystem.realPath(p).pipe(Effect.orElseSucceed(() => p));
  const root = yield* resolveReal(resolvedCwd);
  const homeReal = homeRaw ? yield* resolveReal(path.resolve(homeRaw)) : undefined;
  if (
    root === path.parse(root).root ||
    (homeReal !== undefined && (root === homeReal || resolvedCwd === path.resolve(homeRaw)))
  ) {
    return yield* new WorkspaceSearchIndexCreateFailed({
      cwd,
      reason: "Refusing to index a workspace rooted at the home directory or filesystem root.",
    });
  }

  const env: IndexEnv = {
    fileSystem,
    path,
    cwd,
    root,
    hostIsWindows,
    vcsProcess: yield* VcsProcess.VcsProcess,
  };
  const { invalidate, getPathSnapshot } = createPathSnapshotLoader(env, yield* Effect.scope);

  return WorkspaceSearchIndex.of({
    refresh: Effect.fn("WorkspaceSearchIndex.refresh")(function* () {
      yield* invalidate;
    }),
    list: Effect.fn("WorkspaceSearchIndex.list")(function* () {
      const snapshot = yield* getPathSnapshot(0, WORKSPACE_INDEX_MAX_ENTRIES);
      return { entries: [...snapshot.entries], truncated: snapshot.truncated };
    }),
    search: Effect.fn("WorkspaceSearchIndex.search")(function* (rawQuery, limit, kind, imageOnly) {
      const snapshot = yield* getPathSnapshot(rawQuery.length, limit);
      return filterAndRankEntries(
        snapshot.entries,
        snapshot.truncated,
        rawQuery,
        limit,
        kind,
        imageOnly,
      );
    }),
    searchContents: Effect.fn("WorkspaceSearchIndex.searchContents")(function* (input) {
      void variant;
      return yield* runTiered(env, {
        onRg: (rgPath, gitTopLevel) => searchContentsWithRipgrep(env, rgPath, gitTopLevel, input),
        onGit: () => searchContentsWithGit(env, input),
        onPlain: () => searchContentsWithPlainScan(env, input),
      });
    }),
  });
});

export const WORKSPACE_SEARCH_INDEX_VARIANTS = ["paths", "content"] as const;
export type WorkspaceSearchIndexVariant = (typeof WORKSPACE_SEARCH_INDEX_VARIANTS)[number];

export const workspaceSearchIndexKey = (cwd: string, variant: WorkspaceSearchIndexVariant) =>
  `${variant}\n${cwd}`;

/** @public */
export const layer = (key: string) => {
  const sep = key.indexOf("\n");
  return Layer.effect(
    WorkspaceSearchIndex,
    make(key.slice(sep + 1), key.slice(0, sep) as WorkspaceSearchIndexVariant),
  );
};

export class WorkspaceSearchIndexMap extends LayerMap.Service<WorkspaceSearchIndexMap>()(
  "@exodus/server/workspace/files/fs/WorkspaceSearchIndex/WorkspaceSearchIndexMap",
  {
    lookup: layer,
    idleTimeToLive: WORKSPACE_INDEX_IDLE_TTL,
  },
) {}
