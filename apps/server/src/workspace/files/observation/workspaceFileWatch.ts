// @effect-diagnostics nodeBuiltinImport:off -- the watch handle, inotify ceiling, and no-follow stat are host filesystem operations
import * as NodeCrypto from "node:crypto";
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
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { selfWritesSince } from "../leases/selfWriteLog.ts";
import {
  WORKSPACE_FILE_DIGEST_MAX_BYTES,
  WORKSPACE_FILE_DIRECTORY_BUDGET,
  WORKSPACE_FILE_FACT_LIMIT,
  WORKSPACE_FILE_SCAN_BUDGET,
  buildWorkspaceFileBatch,
  compileGlob,
  isDeniedWatchRoot,
  passesWorkspaceFileFilter,
  pathWithinRoot,
  readWorkspaceFileEntityState,
  workspaceFileCollectionConfig,
  workspaceFileSourceDefinition,
  workspaceFileSummary,
  type CanonicalWorkspaceFileConfig,
  type IgnoreRule,
  type WorkspaceFileChangeKind,
  type WorkspaceFileEntityState,
  type WorkspaceFileEntryKind,
  type WorkspaceFileOrigin,
} from "./workspaceFileSource.ts";

/** Observation owns the authoritative reads; workspace only owns the filesystem watch. */
export interface WorkspaceFileObservationReads {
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
const noFollow = NodeFS.constants.O_NOFOLLOW ?? 0;
const decodeStoredJson = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown));

export class WorkspaceFileWatchRejected extends Schema.TaggedError<WorkspaceFileWatchRejected>()(
  "WorkspaceFileWatchRejected",
  { detail: Schema.String },
) {}

export interface WorkspaceFileWatchOptions {
  readonly directoryBudget?: number;
  readonly fileBudget?: number;
}

interface LiveEntry {
  readonly relativePath: string;
  readonly byteSize: number;
  readonly mtimeNs: string;
  readonly ino: string;
  readonly digest?: string;
  readonly entryKind: WorkspaceFileEntryKind;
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
const starting = new Set<string>();
const startWaiters = new Map<string, Array<() => void>>();

const acquireStart = (subscriptionId: string) => {
  if (!starting.has(subscriptionId)) {
    starting.add(subscriptionId);
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const waiting = startWaiters.get(subscriptionId) ?? [];
    waiting.push(resolve);
    startWaiters.set(subscriptionId, waiting);
  });
};

const releaseStart = (subscriptionId: string) => {
  const waiting = startWaiters.get(subscriptionId);
  const next = waiting?.shift();
  if (waiting !== undefined && waiting.length === 0) startWaiters.delete(subscriptionId);
  if (next === undefined) starting.delete(subscriptionId);
  else next();
};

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

const digestFile = async (absolute: string, byteSize: number) => {
  if (byteSize > WORKSPACE_FILE_DIGEST_MAX_BYTES || byteSize < 0) return undefined;
  const handle = await NodeFSP.open(absolute, NodeFS.constants.O_RDONLY | noFollow);
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) return undefined;
    const hash = NodeCrypto.createHash("sha256");
    const buffer = Buffer.alloc(64 * 1024);
    let position = 0;
    while (position < byteSize) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead <= 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
};

const absentDirectoryCode = (error: unknown) => {
  const code =
    typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  return code === "ENOENT" || code === "ENOTDIR";
};

const readEntry = async (
  root: string,
  relativePath: string,
): Promise<LiveEntry | "missing" | "unreadable"> => {
  const absolute = NodePath.join(root, ...relativePath.split("/"));
  let stat: NodeFS.BigIntStats;
  try {
    stat = await NodeFSP.lstat(absolute, { bigint: true });
  } catch (error) {
    return absentDirectoryCode(error) ? "missing" : "unreadable";
  }
  const entryKind: WorkspaceFileEntryKind | undefined = stat.isSymbolicLink()
    ? "symlink"
    : stat.isDirectory()
      ? "directory"
      : stat.isFile()
        ? "file"
        : undefined;
  if (entryKind === undefined) return "missing";
  const byteSize = Number(stat.size);
  const digest =
    entryKind === "file" ? await digestFile(absolute, byteSize).catch(() => undefined) : undefined;
  return {
    relativePath,
    byteSize,
    mtimeNs: stat.mtimeNs.toString(),
    ino: stat.ino.toString(),
    ...(digest === undefined ? {} : { digest }),
    entryKind,
  };
};

const loadIgnoreRules = async (
  root: string,
  directoryBudget: number,
): Promise<ReadonlyArray<IgnoreRule>> => {
  const rules: IgnoreRule[] = [];
  let directories = 0;
  const visit = async (directory: string) => {
    directories += 1;
    if (directories > directoryBudget) return;
    const absolute = NodePath.join(root, ...directory.split("/").filter((part) => part !== ""));
    let names: string[];
    try {
      names = await NodeFSP.readdir(absolute);
    } catch {
      return;
    }
    const chunks: string[] = [];
    for (const name of [".gitignore", ".ignore"]) {
      if (!names.includes(name)) continue;
      chunks.push(await NodeFSP.readFile(NodePath.join(absolute, name), "utf8").catch(() => ""));
    }
    if (chunks.some((chunk) => chunk !== "")) {
      rules.push({
        directory,
        file: compileGlob(chunks.filter((chunk) => chunk !== "").join("\n")),
      });
    }
    for (const name of names) {
      if (name === ".git") continue;
      const relative = directory === "" ? name : `${directory}/${name}`;
      const stat = await NodeFSP.lstat(NodePath.join(absolute, name)).catch(() => undefined);
      if (stat?.isDirectory() && !stat.isSymbolicLink()) await visit(relative);
    }
  };
  await visit("");
  return rules.toSorted((left, right) => right.directory.length - left.directory.length);
};

interface ScanResult {
  readonly entries: ReadonlyMap<string, LiveEntry>;
  readonly truncated: "directories" | "files" | null;
  /** Directories or files whose read failed. Absence is not recorded here. */
  readonly unreadable: readonly string[];
}

const pathIsUnread = (relativePath: string, prefixes: readonly string[]) =>
  prefixes.some(
    (prefix) => prefix === "" || relativePath === prefix || relativePath.startsWith(`${prefix}/`),
  );

const scanRoot = async (
  root: string,
  config: CanonicalWorkspaceFileConfig,
  rules: ReadonlyArray<IgnoreRule>,
  directoryBudget: number,
  fileBudget: number,
): Promise<ScanResult> => {
  const entries = new Map<string, LiveEntry>();
  const unreadable: string[] = [];
  let directories = 0;
  let truncated: ScanResult["truncated"] = null;
  const visit = async (directory: string) => {
    if (truncated !== null) return;
    directories += 1;
    if (directories > directoryBudget) {
      truncated = "directories";
      return;
    }
    const absolute = NodePath.join(root, ...directory.split("/").filter((part) => part !== ""));
    let names: NodeFS.Dirent[];
    try {
      names = await NodeFSP.readdir(absolute, { withFileTypes: true });
    } catch (error) {
      if (!absentDirectoryCode(error)) unreadable.push(directory);
      return;
    }
    for (const name of names.toSorted((left, right) => left.name.localeCompare(right.name))) {
      if (truncated !== null) return;
      const relativePath = directory === "" ? name.name : `${directory}/${name.name}`;
      const isDirectory = name.isDirectory() && !name.isSymbolicLink();
      if (!passesWorkspaceFileFilter(config, rules, relativePath, isDirectory)) continue;
      if (isDirectory) {
        await visit(relativePath);
        continue;
      }
      if (entries.size >= fileBudget) {
        truncated = "files";
        return;
      }
      const entry = await readEntry(root, relativePath);
      if (entry === "unreadable") {
        unreadable.push(relativePath);
        continue;
      }
      if (entry !== "missing") entries.set(relativePath, entry);
    }
  };
  await visit("");
  return { entries, truncated, unreadable };
};

const stateOf = (
  entry: LiveEntry,
  origin: WorkspaceFileOrigin,
  present: boolean,
): WorkspaceFileEntityState => ({
  relativePath: entry.relativePath,
  byteSize: entry.byteSize,
  mtimeNs: entry.mtimeNs,
  ...(entry.digest === undefined ? {} : { digest: entry.digest }),
  origin,
  present,
  entryKind: entry.entryKind,
});

const absentState = (previous: WorkspaceFileEntityState): WorkspaceFileEntityState => ({
  ...previous,
  present: false,
});

const sameContent = (previous: WorkspaceFileEntityState, entry: LiveEntry) =>
  previous.present &&
  previous.byteSize === entry.byteSize &&
  previous.mtimeNs === entry.mtimeNs &&
  previous.entryKind === entry.entryKind &&
  (previous.digest === undefined || entry.digest === undefined || previous.digest === entry.digest);

const exodusOrigin = (
  roots: ReadonlySet<string>,
  entry: LiveEntry,
  nowMs: number,
): WorkspaceFileOrigin => {
  const matched = selfWritesSince(nowMs - 5_000).some((write) => {
    if (toPosix(write.relativePath) !== entry.relativePath) return false;
    if (!roots.has(NodePath.resolve(write.cwd))) return false;
    return write.digest === entry.digest || write.mtimeNs === entry.mtimeNs;
  });
  return matched ? "exodus_write" : "external";
};

const COLLECTOR_KEY_LIMIT = 512;
const decodeFact = Schema.decodeUnknownOption(NormalizedObservationFactInput);

// dedupeKey and entityKey are capped at 512. A deep path, or a rename of two paths, can exceed that.
// The hash is stable across retries. The payload and state snapshot keep the real path.
const boundedCollectorKey = (value: string) =>
  value.length <= COLLECTOR_KEY_LIMIT ? value : NodeCrypto.createHash("sha256").update(value).digest("hex");

// Workspace paths are relative, so a leading slash reserves a separate key namespace.
const workspaceEntityKey = (relativePath: string) =>
  relativePath.length <= COLLECTOR_KEY_LIMIT
    ? relativePath
    : `/sha256/${NodeCrypto.createHash("sha256").update(relativePath).digest("hex")}`;

const factFor = (
  kind: WorkspaceFileChangeKind,
  state: WorkspaceFileEntityState,
  now: ObservationInstant,
  fromPath: string | undefined,
  snapshot: boolean,
): NormalizedObservationFactInput => ({
  dedupeKey: boundedCollectorKey(
    `file:${kind}:${state.relativePath}:${state.mtimeNs}:${state.byteSize}:${fromPath ?? ""}`,
  ),
  occurredAt: now,
  summary: workspaceFileSummary(kind, state.relativePath),
  payload: {
    kind,
    relativePath: state.relativePath,
    ...(fromPath === undefined ? {} : { fromPath }),
    byteSize: state.byteSize,
    mtimeNs: state.mtimeNs,
    ...(state.digest === undefined ? {} : { digest: state.digest }),
    origin: state.origin,
    entryKind: state.entryKind,
  },
  ...(snapshot ? { entityKey: workspaceEntityKey(state.relativePath), stateSnapshot: state } : {}),
});

interface ClassifiedChange {
  readonly external: ReadonlyArray<NormalizedObservationFactInput>;
  readonly selfWrites: ReadonlyArray<WorkspaceFileEntityState>;
  readonly index: Map<string, WorkspaceFileEntityState>;
}

const classify = (
  previous: ReadonlyMap<string, WorkspaceFileEntityState>,
  current: ReadonlyMap<string, LiveEntry>,
  inodes: ReadonlyMap<string, string>,
  forcedRenames: ReadonlyArray<{ readonly from: string; readonly to: string }>,
  roots: ReadonlySet<string>,
  now: ObservationInstant,
  nowMs: number,
  snapshot: boolean,
): ClassifiedChange => {
  const claimed = new Set<string>();
  const external: NormalizedObservationFactInput[] = [];
  const selfWrites: WorkspaceFileEntityState[] = [];
  const index = new Map(previous);
  const record = (
    kind: WorkspaceFileChangeKind,
    state: WorkspaceFileEntityState,
    fromPath?: string,
  ) => {
    index.set(state.relativePath, state);
    if (fromPath !== undefined) {
      const prior = previous.get(fromPath);
      if (prior !== undefined) {
        const removed = absentState(prior);
        index.set(fromPath, removed);
        if (state.origin === "exodus_write") selfWrites.push(removed);
      }
    }
    if (state.origin === "exodus_write") {
      selfWrites.push(state);
      return;
    }
    external.push(factFor(kind, state, now, fromPath, snapshot));
  };

  for (const rename of forcedRenames) {
    const entry = current.get(rename.to);
    if (entry === undefined) continue;
    claimed.add(rename.from);
    claimed.add(rename.to);
    record("renamed", stateOf(entry, exodusOrigin(roots, entry, nowMs), true), rename.from);
  }

  const missing = [...previous.entries()].filter(
    ([relativePath, state]) =>
      state.present && !current.has(relativePath) && !claimed.has(relativePath),
  );
  const added = [...current.entries()].filter(([relativePath]) => {
    const prior = previous.get(relativePath);
    return (prior === undefined || !prior.present) && !claimed.has(relativePath);
  });
  for (const [from, prior] of missing) {
    const fromIno = inodes.get(from);
    const matches = added.filter(([relativePath, entry]) => {
      if (claimed.has(relativePath)) return false;
      if (fromIno !== undefined && entry.ino === fromIno) return true;
      return (
        prior.digest !== undefined &&
        entry.digest === prior.digest &&
        entry.byteSize === prior.byteSize
      );
    });
    const unique =
      matches.length === 1 &&
      (fromIno !== undefined
        ? matches[0]![1].ino === fromIno
        : missing.filter(
            ([, state]) => state.digest === prior.digest && state.byteSize === prior.byteSize,
          ).length === 1);
    const match = unique ? matches[0] : undefined;
    if (match === undefined) continue;
    claimed.add(from);
    claimed.add(match[0]);
    record("renamed", stateOf(match[1], exodusOrigin(roots, match[1], nowMs), true), from);
  }

  for (const [relativePath, entry] of current) {
    if (claimed.has(relativePath)) continue;
    const prior = previous.get(relativePath);
    if (prior !== undefined && sameContent(prior, entry)) continue;
    const kind: WorkspaceFileChangeKind =
      prior === undefined || !prior.present ? "created" : "modified";
    record(kind, stateOf(entry, exodusOrigin(roots, entry, nowMs), true));
  }
  for (const [relativePath, prior] of missing) {
    if (claimed.has(relativePath)) continue;
    const selfWritten = selfWritesSince(nowMs - 5_000).some(
      (write) =>
        toPosix(write.relativePath) === relativePath && roots.has(NodePath.resolve(write.cwd)),
    );
    const removed = absentState({ ...prior, origin: selfWritten ? "exodus_write" : "external" });
    index.set(relativePath, removed);
    if (selfWritten) selfWrites.push(removed);
    else external.push(factFor("deleted", removed, now, undefined, snapshot));
  }
  return { external, selfWrites, index };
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
): Promise<WatchMount | undefined> => {
  let finder: { destroy: () => void } | undefined;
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
    const subscribed = await created.value.watchAsync(onEvents);
    if (!subscribed.ok || subscribed.value === undefined) {
      created.value.destroy();
      finder = undefined;
      return undefined;
    }
    const unsubscribe = subscribed.value;
    return {
      close: () => {
        unsubscribe();
        finder?.destroy();
        finder = undefined;
      },
    };
  } catch {
    finder?.destroy();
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

const readStoredEntities = Effect.fn("WorkspaceFileWatch.readEntities")(function* (
  subscriptionId: ObservationSubscriptionId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ state: string; entityKey: string }>`
    SELECT state_json AS state, entity_key AS entityKey FROM exodus_observation_entities
    WHERE subscription_id = ${subscriptionId}
  `;
  const stored = new Map<string, WorkspaceFileEntityState>();
  let needsRekey = false;
  for (const row of rows) {
    const parsed = Option.getOrUndefined(decodeStoredJson(row.state));
    const state = readWorkspaceFileEntityState(parsed);
    if (state !== undefined) {
      stored.set(state.relativePath, state);
      if (row.entityKey !== workspaceEntityKey(state.relativePath)) needsRekey = true;
    }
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
    entities.length === 0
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
  yield* Effect.promise(() => acquireStart(subscription.subscriptionId));
  yield* startWorkspaceFileSession(subscription, reads, options).pipe(
    Effect.ensuring(Effect.sync(() => releaseStart(subscription.subscriptionId))),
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
  if (current !== undefined) yield* Effect.promise(() => current.close());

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
  const scanned = yield* Effect.promise(() =>
    scanRoot(resolved.root, config, rules, directoryBudget, fileBudget),
  );
  const { stored, needsRekey } = yield* readStoredEntities(subscription.subscriptionId);
  let cursor = yield* reads.readCursor(subscription.subscriptionId);
  const inodes = new Map<string, string>();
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
  const classified =
    scanned.truncated === null
      ? classify(comparable, scanned.entries, inodes, [], resolved.roots, now, observedAtMs, false)
      : { external: [], selfWrites: [], index: new Map(comparable) };
  for (const [relativePath, state] of retained) classified.index.set(relativePath, state);
  // A first snapshot records the baseline only. Existing files are not a burst of created facts.
  // An unread subtree is not a created-fact burst and is not a deletion.
  const initial =
    stored.size === 0
      ? { external: [], selfWrites: classified.selfWrites, index: classified.index }
      : classified;
  const baselineEntities = [...initial.index.values()].filter(
    (state) => state.present || stored.has(state.relativePath),
  );
  const scanComplete = scanned.truncated === null && scanned.unreadable.length === 0;
  const firstSnapshot = stored.size === 0 && scanComplete && scanned.entries.size > 0;
  if (
    initial.external.length > 0 ||
    initial.selfWrites.length > 0 ||
    firstSnapshot ||
    (scanComplete && needsRekey) ||
    gap !== null
  ) {
    cursor =
      (yield* commitChanges(reads, {
        subscription,
        cursor,
        facts: initial.external,
        selfWrites: initial.selfWrites,
        baselineEntities,
        replacesBaseline: scanComplete,
        gap,
      })) ?? cursor;
  }

  let index = initial.index;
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
      const entry = await readEntry(resolved.root, relativePath);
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
    const classifyInodes = new Map(inodes);
    for (const [relativePath, ino] of inodeUpdates) classifyInodes.set(relativePath, ino);
    const classified = classify(
      previous,
      live,
      classifyInodes,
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
    schedule();
  };

  const recursive = scanned.truncated !== "directories";
  mount =
    recursive && config.respectGitignore
      ? yield* Effect.promise(() => mountFinder(resolved.root, onEvents))
      : undefined;
  if (mount === undefined) mount = mountFsWatch(resolved.root, recursive, onEvents);
  let degraded = false;
  if (mount === undefined && recursive) {
    mount = mountFsWatch(resolved.root, false, onEvents);
    degraded = mount !== undefined;
  }
  if (mount !== undefined) {
    handles += 1;
    counted = true;
  }
  const close = async () => {
    if (closed) return;
    closed = true;
    timerGeneration += 1;
    cancelTimer?.();
    cancelTimer = undefined;
    mount?.close();
    if (counted) handles -= 1;
    counted = false;
    sessions.delete(subscription.subscriptionId);
    await chain;
  };
  sessions.set(subscription.subscriptionId, { version: subscription.version, close });
  if ((degraded || mount === undefined) && (cursor?.historyGap ?? null) === null) {
    cursor =
      (yield* commitChanges(reads, {
        subscription,
        cursor,
        facts: [],
        selfWrites: [],
        baselineEntities: [],
        replacesBaseline: false,
        gap: historyGap("recursive watch unavailable", now, cursor?.syncedAt ?? null),
      })) ?? cursor;
  }
});

export const stopWorkspaceFileWatch = Effect.fn("WorkspaceFileWatch.stop")(function* (
  subscriptionId: ObservationSubscriptionId,
) {
  const session = sessions.get(subscriptionId);
  if (session === undefined) return;
  yield* Effect.promise(() => session.close());
});
