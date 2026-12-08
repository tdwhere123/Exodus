// @effect-diagnostics nodeBuiltinImport:off -- the watch handle and inotify ceiling are host filesystem operations
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { ObservationInstant, type ObservationSubscription } from "@exodus/contracts/observation";
import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { NormalizedObservationFactInput } from "@exodus/observation-core/collector";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import type { ObservationCursor, ObservationHistoryGap } from "@exodus/observation-core/source";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { classifyWorkspaceFileChanges, workspaceEntityKey } from "./workspaceFileChanges.ts";
import {
  loadIgnoreRules,
  pathIsUnread,
  readWorkspaceFileEntry,
  scanWorkspaceFileRoot,
  type LiveEntry,
} from "./workspaceFileSnapshot.ts";
import {
  WORKSPACE_FILE_DIRECTORY_BUDGET,
  WORKSPACE_FILE_FACT_LIMIT,
  WORKSPACE_FILE_SCAN_BUDGET,
  buildWorkspaceFileBatch,
  isDeniedWatchRoot,
  passesWorkspaceFileFilter,
  pathWithinRoot,
  readWorkspaceFileEntityState,
  workspaceFileCollectionConfig,
  workspaceFileSourceDefinition,
  type CanonicalWorkspaceFileConfig,
  type WorkspaceFileEntityState,
} from "./workspaceFileSource.ts";

/** Observation owns the authoritative reads; workspace only owns the filesystem watch. */
export interface WorkspaceFileObservationReads {
  readonly readBaselineState: (id: ObservationSubscriptionId) => Effect.Effect<
    {
      readonly cursor: ObservationCursor | null;
      readonly hasCompleteBaseline: boolean;
      readonly entities: ReadonlyArray<{ readonly entityKey: string; readonly state: unknown }>;
    },
    Schema.SchemaError | SqlError,
    SqlClient.SqlClient
  >;
  readonly readCursor: (
    id: ObservationSubscriptionId,
  ) => Effect.Effect<ObservationCursor | null, Schema.SchemaError | SqlError, SqlClient.SqlClient>;
  readonly readSubscription: (
    id: ObservationSubscriptionId,
  ) => Effect.Effect<
    ObservationSubscription | undefined,
    Schema.SchemaError | SqlError,
    SqlClient.SqlClient
  >;
}

const requireForFff = NodeModule.createRequire(import.meta.url);
const decodeFact = Schema.decodeUnknownOption(NormalizedObservationFactInput);
const decodeStoredJson = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown));

export class WorkspaceFileWatchRejected extends Schema.TaggedError<WorkspaceFileWatchRejected>()(
  "WorkspaceFileWatchRejected",
  { detail: Schema.String },
) {}

export interface WorkspaceFileWatchOptions {
  readonly directoryBudget?: number;
  readonly fileBudget?: number;
}

interface NativeWatchEvent {
  readonly path: string;
  readonly kind: "created" | "modified" | "removed" | "rescan" | "renamed";
  readonly from?: string;
}

interface WatchMount {
  readonly close: () => void;
}

let handles = 0;
const sessions = new Map<
  string,
  { readonly version: number; readonly close: () => Promise<void> }
>();
// Sessions are process-local; start and stop must observe the same per-subscription order.
// Constructing the lock mounts nothing. Idle keys and interrupted waiters are released.
const sessionLocks = Effect.runSync(KeyedLock.make<ObservationSubscriptionId>());

// Once a close owns the key, drain its in-flight commit before a replacement reads its cursor.
// Waiting for the key (including a queued stop) remains interruptible.
const drainClose = (close: () => Promise<void>) => Effect.uninterruptible(Effect.promise(close));

/** Native watcher handles held for active subscriptions. Loading this module mounts none. */
export const workspaceFileWatchHandleCount = () => handles;

export const workspaceFileDirectoryBudget = (override?: number) => {
  if (override !== undefined) return override;
  try {
    const raw = NodeFS.readFileSync("/proc/sys/fs/inotify/max_user_watches", "utf8").trim();
    const max = Number(raw);
    if (Number.isFinite(max) && max > 0) {
      return Math.max(1, Math.min(WORKSPACE_FILE_DIRECTORY_BUDGET, Math.floor(max / 4)));
    }
  } catch {
    // macOS FSEvents and Windows ReadDirectoryChangesW are NOT_VERIFIED; the fixed budget still applies.
  }
  return WORKSPACE_FILE_DIRECTORY_BUDGET;
};

const toPosix = (relative: string) => relative.split(NodePath.sep).join("/");

const relativeFrom = (root: string, candidate: string) => {
  const relative = toPosix(NodePath.relative(root, candidate));
  return pathWithinRoot(relative) ? relative : undefined;
};

const within = (root: string, candidate: string) => {
  const relative = NodePath.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${NodePath.sep}`) &&
      !NodePath.isAbsolute(relative))
  );
};

const historyGap = (
  reason: string,
  now: ObservationInstant,
  from: ObservationInstant | null,
): ObservationHistoryGap => ({
  reason,
  gapFromAt: from,
  gapThroughAt: now,
  detectedAt: now,
});

const mountFinder = async (
  root: string,
  onEvents: (events: ReadonlyArray<NativeWatchEvent>) => void,
  own: (mount: WatchMount) => void,
): Promise<WatchMount | undefined> => {
  let finder: { destroy: () => void } | undefined;
  let unsubscribe: (() => void) | undefined;
  let closed = false;
  const mount = {
    close: () => {
      if (closed) return;
      closed = true;
      try {
        unsubscribe?.();
      } finally {
        finder?.destroy();
      }
    },
  };
  try {
    const loaded = requireForFff("@ff-labs/fff-node") as {
      FileFinder: {
        create: (options: {
          readonly basePath: string;
          readonly disableMmapCache?: boolean;
          readonly disableContentIndexing?: boolean;
          readonly aiMode?: boolean;
          readonly followSymlinks?: boolean;
        }) =>
          | {
              ok: true;
              value: {
                destroy: () => void;
                watchAsync?: (
                  callback: (events: ReadonlyArray<NativeWatchEvent>) => void,
                ) => Promise<{ ok: boolean; value?: () => void }>;
              };
            }
          | { ok: false; error: string };
      };
    };
    const created = loaded.FileFinder.create({
      basePath: root,
      disableMmapCache: true,
      disableContentIndexing: true,
      aiMode: false,
      followSymlinks: false,
    });
    if (!created.ok || created.value.watchAsync === undefined) {
      if (created.ok) created.value.destroy();
      return undefined;
    }
    finder = created.value;
    // The handle already exists while watchAsync waits for native indexing.
    // Publish its cleanup synchronously; Promise interruption cannot cancel FFI.
    own(mount);
    const subscribed = await created.value.watchAsync(onEvents);
    if (closed) return undefined;
    if (!subscribed.ok || subscribed.value === undefined) {
      mount.close();
      return undefined;
    }
    unsubscribe = subscribed.value;
    return mount;
  } catch {
    mount.close();
    return undefined;
  }
};

const mountFsWatch = (
  root: string,
  recursive: boolean,
  onEvents: (events: ReadonlyArray<NativeWatchEvent>) => void,
): WatchMount | undefined => {
  try {
    const watcher = NodeFS.watch(root, { recursive }, (_event, filename) => {
      if (filename === null) return;
      const relative = toPosix(filename.toString());
      if (!pathWithinRoot(relative)) return;
      onEvents([{ kind: "modified", path: NodePath.join(root, relative) }]);
    });
    return { close: () => watcher.close() };
  } catch {
    return undefined;
  }
};

const realPath = (candidate: string) => NodeFSP.realpath(candidate).catch(() => undefined);

const readProjectRoots = Effect.fn("WorkspaceFileWatch.readProjectRoots")(function* (
  projectId: string | undefined,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ workspaceRoot: string; trackedFolders: string | null }>`
    SELECT workspace_root AS workspaceRoot, tracked_folders_json AS trackedFolders
    FROM projection_projects
    WHERE deleted_at IS NULL
      ${projectId === undefined ? sql`` : sql`AND project_id = ${projectId}`}
  `;
});

const resolveWatchRoot = Effect.fn("WorkspaceFileWatch.resolveRoot")(function* (
  config: CanonicalWorkspaceFileConfig,
  subscription: ObservationSubscription,
) {
  if (
    config.projectId !== undefined &&
    subscription.projectId !== null &&
    config.projectId !== subscription.projectId
  ) {
    return yield* new WorkspaceFileWatchRejected({
      detail: "The file subscription project does not match its watch configuration",
    });
  }
  const rows = yield* readProjectRoots(config.projectId);
  const home = NodeOS.homedir();
  const authorized: string[] = [];
  const notedRoots = new Set<string>();
  for (const row of rows) {
    notedRoots.add(NodePath.resolve(row.workspaceRoot));
    const root = yield* Effect.promise(() => realPath(row.workspaceRoot));
    if (root !== undefined) {
      authorized.push(root);
      notedRoots.add(root);
    }
    if (row.trackedFolders === null) continue;
    const parsed = Option.getOrUndefined(decodeStoredJson(row.trackedFolders));
    if (!Array.isArray(parsed)) continue;
    for (const folder of parsed) {
      if (typeof folder !== "object" || folder === null || !("path" in folder)) continue;
      const folderPath = (folder as { readonly path?: unknown }).path;
      if (typeof folderPath !== "string") continue;
      notedRoots.add(NodePath.resolve(folderPath));
      const real = yield* Effect.promise(() => realPath(folderPath));
      if (real !== undefined) {
        authorized.push(real);
        notedRoots.add(real);
      }
    }
  }
  const requested = config.directory ?? rows[0]?.workspaceRoot;
  if (requested === undefined) {
    return yield* new WorkspaceFileWatchRejected({
      detail: "The file subscription does not name a registered project or managed directory",
    });
  }
  notedRoots.add(NodePath.resolve(requested));
  const real = yield* Effect.promise(() => realPath(requested));
  if (real === undefined) {
    return yield* new WorkspaceFileWatchRejected({ detail: "The watch directory does not exist" });
  }
  notedRoots.add(real);
  if (real === NodePath.parse(real).root || isDeniedWatchRoot(real, home, NodePath.sep)) {
    return yield* new WorkspaceFileWatchRejected({
      detail: "The watch directory is outside the authorized workspace set",
    });
  }
  if (!authorized.some((root) => within(root, real))) {
    return yield* new WorkspaceFileWatchRejected({
      detail: "The watch directory is not a registered project or managed workspace",
    });
  }
  return { root: real, roots: notedRoots };
});

const decodeStoredEntities = Effect.fn("WorkspaceFileWatch.decodeEntities")(function* (
  entities: ReadonlyArray<{ readonly entityKey: string; readonly state: unknown }>,
) {
  const stored = new Map<string, WorkspaceFileEntityState>();
  let needsRekey = false;
  for (const row of entities) {
    const state = readWorkspaceFileEntityState(row.state);
    if (state === undefined || stored.has(state.relativePath)) {
      return yield* new WorkspaceFileWatchRejected({ detail: "Invalid workspace file baseline" });
    }
    stored.set(state.relativePath, state);
    if (row.entityKey !== workspaceEntityKey(state.relativePath)) needsRekey = true;
  }
  return { stored, needsRekey };
});

const observedNow = Effect.fn("WorkspaceFileWatch.observedNow")(function* () {
  return ObservationInstant.make(DateTime.formatIso(yield* DateTime.now));
});

const commitChanges = Effect.fn("WorkspaceFileWatch.commit")(function* (
  reads: WorkspaceFileObservationReads,
  input: {
    readonly subscription: ObservationSubscription;
    readonly cursor: ObservationCursor | null;
    readonly facts: ReadonlyArray<NormalizedObservationFactInput>;
    readonly selfWrites: ReadonlyArray<WorkspaceFileEntityState>;
    readonly baselineEntities: ReadonlyArray<WorkspaceFileEntityState>;
    readonly replacesBaseline: boolean;
    readonly gap: ObservationHistoryGap | null;
  },
) {
  const sink = yield* ObservationFactSink;
  const now = yield* observedNow();
  const live = yield* reads.readSubscription(input.subscription.subscriptionId);
  if (live?.status !== "active" || live.version !== input.subscription.version) return input.cursor;
  const accepted: NormalizedObservationFactInput[] = [];
  let rejected = 0;
  for (const fact of input.facts) {
    if (decodeFact(fact)._tag === "Some") accepted.push(fact);
    else rejected += 1;
  }
  const gap =
    rejected === 0 || input.gap !== null || (input.cursor?.historyGap ?? null) !== null
      ? input.gap
      : historyGap(
          "observation fact exceeded collector limits",
          now,
          input.cursor?.syncedAt ?? null,
        );
  const entities = input.replacesBaseline ? input.baselineEntities : input.selfWrites;
  const baseline =
    entities.length === 0 && !input.replacesBaseline
      ? undefined
      : {
          baselineId: `workspace-files:${input.subscription.subscriptionId}:${now}`,
          capturedAt: now,
          replacesPriorBaseline: input.replacesBaseline,
          entities: entities
            .filter((state) => state.relativePath.length > 0)
            .map((state) => ({
              entityKey: workspaceEntityKey(state.relativePath),
              observedAt: now,
              state,
            })),
        };
  if (accepted.length === 0 && baseline === undefined && gap === null) return input.cursor;
  let cursor = input.cursor;
  const chunks: NormalizedObservationFactInput[][] = accepted.length === 0 ? [[]] : [];
  for (let index = 0; index < accepted.length; index += WORKSPACE_FILE_FACT_LIMIT) {
    chunks.push(accepted.slice(index, index + WORKSPACE_FILE_FACT_LIMIT));
  }
  for (const [index, facts] of chunks.entries()) {
    const receipt = yield* sink.commit(
      buildWorkspaceFileBatch({
        subscriptionId: input.subscription.subscriptionId,
        cursor,
        now,
        facts,
        ...(index === 0 && baseline !== undefined ? { baseline } : {}),
        gap: index === 0 ? gap : (cursor?.historyGap ?? null),
      }),
      cursor?.version ?? null,
    );
    cursor = receipt.cursor;
  }
  return cursor;
});

export const startWorkspaceFileWatch = Effect.fn("WorkspaceFileWatch.start")(function* (
  subscription: ObservationSubscription,
  reads: WorkspaceFileObservationReads,
  options?: WorkspaceFileWatchOptions,
) {
  if (subscription.sourceKind !== workspaceFileSourceDefinition.kind) {
    return yield* new WorkspaceFileWatchRejected({
      detail: "The subscription is not a workspace file source",
    });
  }
  yield* sessionLocks.withLock(
    subscription.subscriptionId,
    startWorkspaceFileSession(subscription, reads, options),
  );
});

const startWorkspaceFileSession = Effect.fn("WorkspaceFileWatch.startSession")(function* (
  subscription: ObservationSubscription,
  reads: WorkspaceFileObservationReads,
  options?: WorkspaceFileWatchOptions,
) {
  const config = workspaceFileCollectionConfig(subscription.targetKey, subscription.filterDigest);
  if (config === undefined) {
    return yield* new WorkspaceFileWatchRejected({
      detail: "The workspace file subscription config is invalid",
    });
  }
  const resolved = yield* resolveWatchRoot(config, subscription);
  const current = sessions.get(subscription.subscriptionId);
  if (current?.version === subscription.version) return;
  if (current !== undefined) yield* drainClose(current.close);

  // Native watch callbacks run after the startup fiber has returned.
  const services = yield* Effect.context<SqlClient.SqlClient | ObservationFactSink>();
  const runPromise = Effect.runPromiseWith(services);
  const runTimer = Effect.runCallbackWith(services);
  const clock = yield* Clock.Clock;
  const directoryBudget = workspaceFileDirectoryBudget(options?.directoryBudget);
  const fileBudget = options?.fileBudget ?? WORKSPACE_FILE_SCAN_BUDGET;
  const rules = config.respectGitignore
    ? yield* Effect.promise(() => loadIgnoreRules(resolved.root, directoryBudget))
    : [];
  // Preserve the pre-mount directory cap on recursive native listeners.
  // The preflight only needs the truncation reason, never an observation or content digest.
  const recursive =
    (yield* Effect.promise(() =>
      scanWorkspaceFileRoot(resolved.root, config, rules, directoryBudget, fileBudget, "capacity"),
    )).truncated !== "directories";
  const prior = yield* reads.readBaselineState(subscription.subscriptionId);
  let cursor = prior.cursor;
  const inodes = new Map<string, string>();
  let index = new Map<string, WorkspaceFileEntityState>();
  let ready = false;
  const dirty = new Set<string>();
  let dirtyTick = 0;
  const dirtyTicks = new Map<string, number>();
  const forcedRenames: { from: string; to: string }[] = [];
  // A scan gap is already on the cursor. A later snapshot must not replace it.
  let overflowGeneration = 0;
  let coveredOverflow = 0;
  let cancelTimer: (() => void) | undefined;
  let timerGeneration = 0;
  let commitRetryMs = config.debounceMs;
  let closed = false;
  let chain = Promise.resolve();
  let mount: WatchMount | undefined;
  let counted = false;

  interface PendingFlush {
    readonly facts: ReadonlyArray<NormalizedObservationFactInput>;
    readonly selfWrites: ReadonlyArray<WorkspaceFileEntityState>;
    readonly gap: ObservationHistoryGap | null;
    readonly indexUpdates: ReadonlyMap<string, WorkspaceFileEntityState>;
    readonly inodeUpdates: ReadonlyMap<string, string>;
    readonly generations: ReadonlyMap<string, number>;
    readonly renames: readonly { from: string; to: string }[];
    readonly overflowGeneration: number;
    readonly retain: ReadonlySet<string>;
  }
  let pending: PendingFlush | null = null;

  const markDirty = (relativePath: string) => {
    dirtyTick += 1;
    dirty.add(relativePath);
    dirtyTicks.set(relativePath, dirtyTick);
  };

  const reloadCursor = () => runPromise(reads.readCursor(subscription.subscriptionId));

  const prepareFlush = async (): Promise<PendingFlush> => {
    const paths = [...dirty];
    const generations = new Map(
      paths.map((relativePath) => [relativePath, dirtyTicks.get(relativePath) ?? 0]),
    );
    const renames = forcedRenames.slice();
    const previous = new Map<string, WorkspaceFileEntityState>();
    for (const relativePath of new Set([
      ...paths,
      ...renames.flatMap((rename) => [rename.from, rename.to]),
    ])) {
      const state = index.get(relativePath);
      if (state !== undefined) previous.set(relativePath, state);
    }
    const live = new Map<string, LiveEntry>();
    const inodeUpdates = new Map<string, string>();
    const retain = new Set<string>();
    for (const relativePath of paths) {
      const entry = await readWorkspaceFileEntry(resolved.root, relativePath);
      if (entry === "unreadable") {
        retain.add(relativePath);
        previous.delete(relativePath);
        continue;
      }
      if (entry === "missing") continue;
      if (!passesWorkspaceFileFilter(config, rules, relativePath, entry.entryKind === "directory"))
        continue;
      live.set(relativePath, entry);
      inodeUpdates.set(relativePath, entry.ino);
    }
    const observedAtMs = clock.currentTimeMillisUnsafe();
    const at = ObservationInstant.make(DateTime.formatIso(DateTime.makeUnsafe(observedAtMs)));
    const classified = classifyWorkspaceFileChanges(
      previous,
      live,
      (relativePath) => inodeUpdates.get(relativePath) ?? inodes.get(relativePath),
      renames,
      resolved.roots,
      at,
      observedAtMs,
      true,
    );
    const capturedOverflow = overflowGeneration;
    const gap =
      (cursor?.historyGap ?? null) !== null
        ? null
        : capturedOverflow > coveredOverflow
          ? historyGap("file watcher overflow", at, cursor?.syncedAt ?? null)
          : retain.size > 0
            ? historyGap("file read failed", at, cursor?.syncedAt ?? null)
            : null;
    return {
      facts: classified.external,
      selfWrites: classified.selfWrites,
      gap,
      indexUpdates: classified.index,
      inodeUpdates,
      generations,
      renames,
      overflowGeneration: capturedOverflow,
      retain,
    };
  };

  const settleFlush = (batch: PendingFlush) => {
    for (const [relativePath, ino] of batch.inodeUpdates) inodes.set(relativePath, ino);
    for (const [relativePath, state] of batch.indexUpdates) index.set(relativePath, state);
    if (overflowGeneration === batch.overflowGeneration) coveredOverflow = batch.overflowGeneration;
    for (const rename of batch.renames) {
      const at = forcedRenames.indexOf(rename);
      if (at >= 0) forcedRenames.splice(at, 1);
    }
    for (const [relativePath, generation] of batch.generations) {
      if (batch.retain.has(relativePath)) continue;
      if (dirtyTicks.get(relativePath) === generation) {
        dirty.delete(relativePath);
        dirtyTicks.delete(relativePath);
      }
    }
    pending = null;
  };

  const scheduleAfter = (delayMs: number) => {
    if (closed) return;
    const generation = ++timerGeneration;
    cancelTimer?.();
    cancelTimer = runTimer(
      Effect.sleep(delayMs).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (closed || generation !== timerGeneration) return;
            cancelTimer = undefined;
            chain = chain.then(flush, flush);
          }),
        ),
      ),
    );
  };

  const schedule = () => scheduleAfter(config.debounceMs);

  const scheduleRetry = () => {
    const delay = commitRetryMs;
    commitRetryMs = Math.min(commitRetryMs * 2, 30_000);
    scheduleAfter(delay);
  };

  const flush = async () => {
    if (
      pending === null &&
      (closed ||
        (dirty.size === 0 && forcedRenames.length === 0 && overflowGeneration === coveredOverflow))
    ) {
      return;
    }
    if (pending === null) pending = await prepareFlush();
    const batch = pending;
    const nothingToCommit =
      batch.facts.length === 0 && batch.selfWrites.length === 0 && batch.gap === null;
    if (!nothingToCommit) {
      let committed = false;
      for (let attempt = 0; attempt < 2 && !committed; attempt += 1) {
        try {
          const next = await runPromise(
            commitChanges(reads, {
              subscription,
              cursor,
              facts: batch.facts,
              selfWrites: batch.selfWrites,
              baselineEntities: [],
              replacesBaseline: false,
              gap: batch.gap,
            }),
          );
          if (next !== null) cursor = next;
          committed = true;
          commitRetryMs = config.debounceMs;
        } catch {
          const loaded = await reloadCursor().catch(() => undefined);
          if (loaded !== undefined) cursor = loaded;
        }
      }
      if (!committed) {
        scheduleRetry();
        return;
      }
    }
    settleFlush(batch);
    if (
      !closed &&
      (dirty.size > 0 || forcedRenames.length > 0 || overflowGeneration !== coveredOverflow)
    )
      schedule();
  };

  const onEvents = (events: ReadonlyArray<NativeWatchEvent>) => {
    for (const event of events) {
      if (event.kind === "rescan") overflowGeneration += 1;
      const relative = relativeFrom(resolved.root, event.path);
      if (relative !== undefined) markDirty(relative);
      if (event.kind === "renamed" && event.from !== undefined) {
        const from = relativeFrom(resolved.root, event.from);
        if (from !== undefined && relative !== undefined) {
          markDirty(from);
          forcedRenames.push({ from, to: relative });
        }
      }
    }
    if (ready) schedule();
  };

  const close = async () => {
    if (closed) return;
    closed = true;
    timerGeneration += 1;
    cancelTimer?.();
    cancelTimer = undefined;
    try {
      mount?.close();
    } finally {
      if (counted) handles -= 1;
      counted = false;
      sessions.delete(subscription.subscriptionId);
      await chain;
    }
  };
  yield* Effect.gen(function* () {
    mount =
      recursive && config.respectGitignore
        ? yield* Effect.promise(() =>
            mountFinder(resolved.root, onEvents, (owned) => {
              mount = owned;
            }),
          )
        : undefined;
    if (mount === undefined) mount = mountFsWatch(resolved.root, recursive, onEvents);
    let degraded = !recursive;
    if (mount === undefined && recursive) {
      mount = mountFsWatch(resolved.root, false, onEvents);
      degraded = mount !== undefined;
    }
    counted = mount !== undefined;
    if (counted) handles += 1;
    sessions.set(subscription.subscriptionId, { version: subscription.version, close });
    // The mounted listener buffers invalidations until the authoritative snapshot commits.
    const scanned = yield* Effect.promise(() =>
      scanWorkspaceFileRoot(resolved.root, config, rules, directoryBudget, fileBudget),
    );
    const { stored, needsRekey } = yield* decodeStoredEntities(prior.entities);
    cursor = prior.cursor;
    for (const [relativePath, entry] of scanned.entries) inodes.set(relativePath, entry.ino);
    const observedAtMs = clock.currentTimeMillisUnsafe();
    const now = ObservationInstant.make(DateTime.formatIso(DateTime.makeUnsafe(observedAtMs)));
    const comparable = new Map(stored);
    const retained = new Map<string, WorkspaceFileEntityState>();
    for (const [relativePath, state] of stored) {
      if (!pathIsUnread(relativePath, scanned.unreadable)) continue;
      comparable.delete(relativePath);
      retained.set(relativePath, state);
    }
    const gapReason =
      scanned.truncated === "directories"
        ? "inotify directory budget exceeded"
        : scanned.truncated === "files"
          ? "baseline scan exceeded the safe file limit"
          : scanned.unreadable.length > 0
            ? "directory read failed"
            : null;
    const gap =
      gapReason === null || (scanned.truncated === null && (cursor?.historyGap ?? null) !== null)
        ? null
        : historyGap(gapReason, now, cursor?.syncedAt ?? null);
    const initial =
      scanned.truncated === null
        ? classifyWorkspaceFileChanges(
            comparable,
            scanned.entries,
            (relativePath) => inodes.get(relativePath),
            [],
            resolved.roots,
            now,
            observedAtMs,
            false,
            {
              seedUnseen: !prior.hasCompleteBaseline,
              inferRenames: prior.hasCompleteBaseline && scanned.unreadable.length === 0,
            },
          )
        : { external: [], selfWrites: [], index: new Map(comparable) };
    for (const [relativePath, state] of retained) initial.index.set(relativePath, state);
    const scanComplete = scanned.truncated === null && scanned.unreadable.length === 0;
    if (
      initial.external.length > 0 ||
      initial.selfWrites.length > 0 ||
      (scanComplete && (!prior.hasCompleteBaseline || needsRekey)) ||
      gap !== null
    ) {
      cursor =
        (yield* commitChanges(reads, {
          subscription,
          cursor,
          facts: initial.external,
          selfWrites: initial.selfWrites,
          baselineEntities: [...initial.index.values()].filter(
            (state) => state.present || stored.has(state.relativePath),
          ),
          replacesBaseline: scanComplete,
          gap,
        })) ?? cursor;
    }

    index = initial.index;
    if ((degraded || mount === undefined) && (cursor?.historyGap ?? null) === null) {
      cursor =
        (yield* commitChanges(reads, {
          subscription,
          cursor,
          facts: [],
          selfWrites: [],
          baselineEntities: [],
          replacesBaseline: false,
          // A baseline commit above may have advanced the cursor past the snapshot time.
          gap: historyGap(
            "recursive watch unavailable",
            yield* observedNow(),
            cursor?.syncedAt ?? null,
          ),
        })) ?? cursor;
    }
    ready = true;
    if (dirty.size > 0 || forcedRenames.length > 0 || overflowGeneration > 0) schedule();
  }).pipe(Effect.onError(() => drainClose(close)));
});

export const stopWorkspaceFileWatch = Effect.fn("WorkspaceFileWatch.stop")(function* (
  subscriptionId: ObservationSubscriptionId,
) {
  yield* sessionLocks.withLock(
    subscriptionId,
    Effect.suspend(() => {
      const session = sessions.get(subscriptionId);
      return session === undefined ? Effect.void : drainClose(session.close);
    }),
  );
});
