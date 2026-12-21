// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";
import * as NodeFS from "node:fs";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as HostProcess from "../process/HostProcess.ts";
import * as Context from "effect/Context";

export const WINDOWS_PATH_DELIMITER = ";";
export const POSIX_PATH_DELIMITER = ":";
function canExecuteFile(filePath: string): boolean {
  try {
    NodeFS.accessSync(filePath, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export interface CommandAvailabilityOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly extendEnv?: boolean;
}

export type CommandAvailabilityChecker = (
  command: string,
  options?: CommandAvailabilityOptions,
) => Effect.Effect<boolean, never, FileSystem.FileSystem | Path.Path>;

export type XcodeGitLocator = (env: NodeJS.ProcessEnv) => string | undefined;

export type SpawnExecutableResolver = (
  command: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
) => string | undefined | Promise<string | undefined>;

async function resolveSpawnExecutableWithNode(
  command: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  const path = platform === "win32" ? NodePath.win32 : NodePath.posix;
  const windowsPathExtensions = platform === "win32" ? resolveWindowsPathExtensions(env) : [];
  const candidates = resolveCommandCandidates(
    command,
    platform,
    windowsPathExtensions,
    path.extname,
  );
  const isExecutable = async (candidate: string) => {
    try {
      if (!(await NodeFS.promises.stat(candidate)).isFile()) return false;
      if (platform === "win32") {
        return windowsPathExtensions.includes(path.extname(candidate).toUpperCase());
      }
      await NodeFS.promises.access(candidate, NodeFS.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };

  if (command.includes("/") || command.includes("\\")) {
    for (const candidate of candidates) {
      if (await isExecutable(candidate)) return candidate;
    }
    return undefined;
  }

  for (const pathEntry of (readEnvPath(env) ?? "").split(pathDelimiterForPlatform(platform))) {
    const normalizedPathEntry = normalizePathEntry(pathEntry, platform);
    if (normalizedPathEntry.length === 0) continue;
    const names =
      platform === "win32"
        ? await listResolverPathDirectory(normalizedPathEntry, path.isAbsolute)
        : undefined;
    for (const candidate of candidates) {
      if (isAbsentFromListing(names, candidate)) continue;
      const candidatePath = path.join(normalizedPathEntry, candidate);
      if (await isExecutable(candidatePath)) return candidatePath;
    }
  }
  return undefined;
}

export const SpawnExecutableResolution = Context.Reference<SpawnExecutableResolver>(
  "@exodus/shared/shell/SpawnExecutableResolution",
  {
    defaultValue: () => resolveSpawnExecutableWithNode,
  },
);

export const CommandAvailability = Context.Reference<CommandAvailabilityChecker>(
  "@exodus/shared/shell/CommandAvailability",
  {
    defaultValue: () => isCommandAvailable,
  },
);

export function trimPathEntry(entry: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? entry.trim() : entry;
}

// POSIX PATH entries are literal: whitespace and quotes are part of the directory name.
function normalizePathEntry(entry: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? entry.trim().replace(/^"+|"+$/g, "") : entry;
}

function pathDelimiterForPlatform(platform: NodeJS.Platform): string {
  return platform === "win32" ? WINDOWS_PATH_DELIMITER : POSIX_PATH_DELIMITER;
}

function normalizePathEntryForComparison(entry: string, platform: NodeJS.Platform): string {
  const normalized = normalizePathEntry(entry, platform);
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

function sanitizePathEntry(entry: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? entry.replaceAll('"', "") : entry;
}

export function mergePathValues(
  preferredPath: string | undefined,
  inheritedPath: string | undefined,
  platform: NodeJS.Platform,
): string | undefined {
  const delimiter = pathDelimiterForPlatform(platform);
  const merged: string[] = [];
  const seen = new Set<string>();

  for (const rawValue of [preferredPath, inheritedPath]) {
    if (!rawValue) continue;

    for (const entry of rawValue.split(delimiter)) {
      const sanitized = sanitizePathEntry(trimPathEntry(entry, platform), platform);
      if (sanitized.length === 0) continue;

      const normalized = normalizePathEntryForComparison(sanitized, platform);
      if (normalized.length === 0 || seen.has(normalized)) continue;

      seen.add(normalized);
      merged.push(sanitized);
    }
  }

  return merged.length > 0 ? merged.join(delimiter) : undefined;
}

export function readEnvPath(env: NodeJS.ProcessEnv): string | undefined {
  return env.PATH ?? env.Path ?? env.path;
}

export function resolvePathEnvironmentVariable(env: NodeJS.ProcessEnv): string {
  return readEnvPath(env) ?? "";
}

export function resolveWindowsPathExtensions(env: NodeJS.ProcessEnv): ReadonlyArray<string> {
  const rawValue =
    env.PATHEXT ??
    Object.entries(env).find(
      ([key, value]) => key.toUpperCase() === "PATHEXT" && value !== undefined,
    )?.[1];
  const fallback = [".COM", ".EXE", ".BAT", ".CMD"];
  if (!rawValue) return fallback;

  const parsed: string[] = [];
  for (const entry of rawValue.split(";")) {
    const trimmed = entry.trim();
    if (trimmed.length === 0) continue;
    parsed.push(trimmed.startsWith(".") ? trimmed.toUpperCase() : `.${trimmed.toUpperCase()}`);
  }
  return parsed.length > 0 ? Array.from(new Set(parsed)) : fallback;
}

function resolveCommandCandidates(
  command: string,
  platform: NodeJS.Platform,
  windowsPathExtensions: ReadonlyArray<string>,
  extname: (path: string) => string,
): ReadonlyArray<string> {
  if (platform !== "win32") return [command];
  const extension = extname(command);
  const normalizedExtension = extension.toUpperCase();

  if (extension.length > 0 && windowsPathExtensions.includes(normalizedExtension)) {
    const commandWithoutExtension = command.slice(0, -extension.length);
    return Array.from(
      new Set([
        command,
        `${commandWithoutExtension}${normalizedExtension}`,
        `${commandWithoutExtension}${normalizedExtension.toLowerCase()}`,
      ]),
    );
  }

  const candidates: string[] = [];
  for (const candidateExtension of windowsPathExtensions) {
    candidates.push(`${command}${candidateExtension}`);
    candidates.push(`${command}${candidateExtension.toLowerCase()}`);
  }
  return Array.from(new Set(candidates));
}

// Explicit paths bypass the cache for new installs; cached misses can otherwise hide binaries for 30 seconds.
const COMMAND_RESOLUTION_CACHE_TTL_NANOS = 30_000_000_000n;
const COMMAND_RESOLUTION_CACHE_MAX_ENTRIES = 512;
export const COMMAND_RESOLUTION_CACHE_KEY_SEPARATOR = String.fromCharCode(0);

interface CommandResolutionCacheEntry {
  readonly resolvedPath: string | null;
  readonly expiresAtNanos: bigint;
}

export const CommandResolutionCache = Context.Reference<Map<string, CommandResolutionCacheEntry>>(
  "@exodus/shared/shell/CommandResolutionCache",
  {
    defaultValue: () => new Map(),
  },
);

interface PathDirectoryListing {
  readonly modified: number | null | undefined;
  /** Lowercased entry names; undefined when the directory cannot be listed. */
  readonly names: ReadonlySet<string> | undefined;
  readonly reusable: boolean;
}

const PATH_DIRECTORY_LISTINGS_MAX_ENTRIES = 1024;
// A directory changed within a coarse filesystem's timestamp step (FAT: 2 s) can change again
// without moving its mtime, so its listing serves the lookups waiting on it but is not kept.
const PATH_DIRECTORY_SETTLE_MS = 2_000;
const NO_DIRECTORY_NAMES: ReadonlySet<string> = new Set();

// A listing only speaks for names Windows matches by ASCII case folding. It omits 8.3 aliases
// (`~`), Windows trims a trailing dot, and other characters fold differently than in JS.
const LISTED_NAME_PATTERN = /^[\w.+-]*[\w+-]$/;

function isAbsentFromListing(names: ReadonlySet<string> | undefined, candidate: string): boolean {
  return (
    names !== undefined &&
    LISTED_NAME_PATTERN.test(candidate) &&
    !names.has(candidate.toLowerCase())
  );
}

// The listing must start after the mtime's timestamp step has passed, and a relative entry
// names another directory once the working directory changes.
function isReusableListing(
  directory: string,
  modified: number,
  listedAtMs: number,
  isAbsolute: (path: string) => boolean,
): boolean {
  return isAbsolute(directory) && listedAtMs - modified >= PATH_DIRECTORY_SETTLE_MS;
}

const directoryMtime = (directory: string) =>
  FileSystem.FileSystem.use((fileSystem) => fileSystem.stat(directory)).pipe(
    Effect.map((info) =>
      info.type === "Directory" ? Option.getOrUndefined(info.mtime)?.getTime() : undefined,
    ),
    Effect.catch((error) => Effect.succeed(error.reason._tag === "NotFound" ? null : undefined)),
  );

// Directory and file probes share the command resolver span.
// Timestamp before reading so concurrent additions change the next mtime check; missing listings fall back to direct probes.
const listPathDirectory = Effect.fnUntraced(function* (
  directory: string,
): Effect.fn.Return<PathDirectoryListing, never, FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  const modified = yield* directoryMtime(directory);
  if (modified === null) {
    return { modified, names: NO_DIRECTORY_NAMES, reusable: path.isAbsolute(directory) };
  }
  if (modified === undefined) return { modified, names: undefined, reusable: false };
  const listedAtMs = yield* Clock.currentTimeMillis;
  const entries = yield* FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readDirectory(directory),
  ).pipe(Effect.orElseSucceed(() => undefined));
  return {
    modified,
    names: entries && new Set(entries.map((entry) => entry.toLowerCase())),
    reusable:
      entries !== undefined && isReusableListing(directory, modified, listedAtMs, path.isAbsolute),
  };
});

export const makePathDirectoryListings = Cache.makeWith(listPathDirectory, {
  capacity: PATH_DIRECTORY_LISTINGS_MAX_ENTRIES,
  timeToLive: (exit) =>
    Exit.isSuccess(exit) && exit.value.reusable ? Duration.infinity : Duration.zero,
  requireServicesAt: "lookup",
});

/** Windows PATH directory listings for the process; each use rechecks the directory's mtime. */
export const PathDirectoryListings = Context.Reference(
  "@exodus/shared/shell/PathDirectoryListings",
  { defaultValue: () => Effect.runSync(makePathDirectoryListings) },
);

const resolverPathDirectoryListings = new Map<
  string,
  { readonly modified: number; readonly names: ReadonlySet<string> }
>();

// The spawn resolver's counterpart of `PathDirectoryListings`, under the same rules.
async function listResolverPathDirectory(
  directory: string,
  isAbsolute: (path: string) => boolean,
): Promise<ReadonlySet<string> | undefined> {
  let modified: number;
  try {
    const stats = await NodeFS.promises.stat(directory);
    if (!stats.isDirectory()) return undefined;
    modified = stats.mtimeMs;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? NO_DIRECTORY_NAMES : undefined;
  }
  const cached = resolverPathDirectoryListings.get(directory);
  if (cached?.modified === modified) return cached.names;
  resolverPathDirectoryListings.delete(directory);
  // This resolver runs outside Effect, so it has no Clock to read.
  // @effect-diagnostics-next-line globalDate:off
  const listedAtMs = Date.now();
  let names: ReadonlySet<string>;
  try {
    names = new Set((await NodeFS.promises.readdir(directory)).map((entry) => entry.toLowerCase()));
  } catch {
    return undefined;
  }
  if (isReusableListing(directory, modified, listedAtMs, isAbsolute)) {
    if (resolverPathDirectoryListings.size >= PATH_DIRECTORY_LISTINGS_MAX_ENTRIES) {
      const oldest = resolverPathDirectoryListings.keys().next().value;
      if (oldest !== undefined) resolverPathDirectoryListings.delete(oldest);
    }
    resolverPathDirectoryListings.set(directory, { modified, names });
  }
  return names;
}

// An injected resolver or locator may answer differently for the same search, so its
// entries are kept apart from every other resolver's.
let spawnResolverCacheIdCount = 0;
const spawnResolverCacheIds = new WeakMap<SpawnExecutableResolver | XcodeGitLocator, number>();
export function spawnResolverCacheId(resolver: SpawnExecutableResolver | XcodeGitLocator): number {
  const known = spawnResolverCacheIds.get(resolver);
  if (known !== undefined) return known;
  const id = spawnResolverCacheIdCount++;
  spawnResolverCacheIds.set(resolver, id);
  return id;
}

export function cacheCommandResolution(
  cache: Map<string, CommandResolutionCacheEntry>,
  cacheKey: string,
  resolvedPath: string | null,
  nowNanos: bigint,
): void {
  if (cache.size >= COMMAND_RESOLUTION_CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(cacheKey, {
    resolvedPath,
    expiresAtNanos: nowNanos + COMMAND_RESOLUTION_CACHE_TTL_NANOS,
  });
}

// Avoid a span for every PATH candidate.
const isExecutableFile = Effect.fnUntraced(function* (
  filePath: string,
  platform: NodeJS.Platform,
  windowsPathExtensions: ReadonlyArray<string>,
): Effect.fn.Return<boolean, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stat = yield* fileSystem.stat(filePath).pipe(Effect.orElseSucceed(() => null));
  if (stat === null || stat.type !== "File") return false;

  if (platform === "win32") {
    const extension = path.extname(filePath);
    if (extension.length === 0) return false;
    return windowsPathExtensions.includes(extension.toUpperCase());
  }

  return canExecuteFile(filePath);
});

// Called within the traced command resolvers.
const findOnPath = Effect.fnUntraced(function* (
  pathValue: string,
  commandCandidates: ReadonlyArray<string>,
  platform: NodeJS.Platform,
  windowsPathExtensions: ReadonlyArray<string>,
  isLast: (match: string) => boolean,
): Effect.fn.Return<ReadonlyArray<string>, never, FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  // Keep case variants: Windows can make PATH directories case-sensitive.
  const pathEntries: string[] = [];
  const seenPathEntries = new Set<string>();
  for (const entry of pathValue.split(pathDelimiterForPlatform(platform))) {
    const pathEntry = normalizePathEntry(entry, platform);
    if (pathEntry.length === 0 || seenPathEntries.has(pathEntry)) continue;

    seenPathEntries.add(pathEntry);
    pathEntries.push(pathEntry);
  }

  // Only Windows multiplies the candidates per directory; elsewhere a listing saves no probe.
  const listings = platform === "win32" ? yield* PathDirectoryListings : undefined;
  const matches: string[] = [];
  for (const pathEntry of pathEntries) {
    let listing = listings && (yield* Cache.get(listings, pathEntry));
    if (listings && listing?.names && listing.modified !== (yield* directoryMtime(pathEntry))) {
      yield* Cache.invalidate(listings, pathEntry);
      listing = yield* Cache.get(listings, pathEntry);
    }
    for (const candidate of commandCandidates) {
      if (isAbsentFromListing(listing?.names, candidate)) continue;
      const candidatePath = path.join(pathEntry, candidate);
      if (yield* isExecutableFile(candidatePath, platform, windowsPathExtensions)) {
        matches.push(candidatePath);
        if (isLast(candidatePath)) return matches;
        break;
      }
    }
  }
  return matches;
});

const resolveCommandPathForPlatform = Effect.fn("shell.resolveCommandPathForPlatform")(function* (
  command: string,
  options: CommandAvailabilityOptions & { readonly platform: NodeJS.Platform },
): Effect.fn.Return<string | null, never, FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  const platform = options.platform;
  const env = options.env ?? process.env;
  const windowsPathExtensions = platform === "win32" ? resolveWindowsPathExtensions(env) : [];
  const commandCandidates = resolveCommandCandidates(
    command,
    platform,
    windowsPathExtensions,
    path.extname,
  );

  if (command.includes("/") || command.includes("\\")) {
    for (const candidate of commandCandidates) {
      if (yield* isExecutableFile(candidate, platform, windowsPathExtensions)) {
        return candidate;
      }
    }
    return null;
  }

  const pathValue = resolvePathEnvironmentVariable(env);
  if (pathValue.length === 0) {
    return null;
  }

  const cacheKey = [platform, pathValue, windowsPathExtensions.join(";"), command].join(
    COMMAND_RESOLUTION_CACHE_KEY_SEPARATOR,
  );
  const cache = yield* CommandResolutionCache;
  const nowNanos = yield* Clock.monotonicTimeNanos;
  const cached = cache.get(cacheKey);
  if (cached !== undefined && cached.expiresAtNanos > nowNanos) {
    return cached.resolvedPath;
  }

  const [resolvedPath = null] = yield* findOnPath(
    pathValue,
    commandCandidates,
    platform,
    windowsPathExtensions,
    () => true,
  );
  cacheCommandResolution(cache, cacheKey, resolvedPath, nowNanos);
  return resolvedPath;
});

export const resolveCommandPath = Effect.fn("shell.resolveCommandPath")(function* (
  command: string,
  options: CommandAvailabilityOptions = {},
) {
  return yield* resolveCommandPathForPlatform(command, {
    env: options.env ?? (yield* HostProcess.Environment),
    platform: yield* HostProcess.Platform,
  });
});

// Matches for a bare command in PATH order, up to the first one `until` accepts; not cached.
export const resolveCommandPaths = Effect.fn("shell.resolveCommandPaths")(function* (
  command: string,
  options: CommandAvailabilityOptions & { readonly until: (match: string) => boolean },
) {
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const env = options.env ?? (yield* HostProcess.Environment);
  const windowsPathExtensions = platform === "win32" ? resolveWindowsPathExtensions(env) : [];
  return yield* findOnPath(
    resolvePathEnvironmentVariable(env),
    resolveCommandCandidates(command, platform, windowsPathExtensions, path.extname),
    platform,
    windowsPathExtensions,
    options.until,
  );
});

export const isCommandAvailable = Effect.fn("shell.isCommandAvailable")(function* (
  command: string,
  options: CommandAvailabilityOptions = {},
) {
  return (yield* resolveCommandPath(command, options)) !== null;
});
