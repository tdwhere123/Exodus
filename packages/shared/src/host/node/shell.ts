// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HostProcess from "../process/HostProcess.ts";
import * as Context from "effect/Context";
import {
  type XcodeGitLocator,
  type SpawnExecutableResolver,
  CommandResolutionCache,
  spawnResolverCacheId,
  resolvePathEnvironmentVariable,
  COMMAND_RESOLUTION_CACHE_KEY_SEPARATOR,
  cacheCommandResolution,
  type CommandAvailabilityOptions,
  SpawnExecutableResolution,
  resolveWindowsPathExtensions,
} from "./commandResolution.ts";
export {
  type CommandAvailabilityOptions,
  type CommandAvailabilityChecker,
  type XcodeGitLocator,
  type SpawnExecutableResolver,
  SpawnExecutableResolution,
  CommandAvailability,
  mergePathValues,
  CommandResolutionCache,
  makePathDirectoryListings,
  PathDirectoryListings,
  resolveCommandPath,
  resolveCommandPaths,
  isCommandAvailable,
} from "./commandResolution.ts";
export {
  type WindowsEnvironmentProbeOptions,
  readUserLoginShell,
  listLoginShellCandidates,
  readPathFromLaunchctl,
  mergePathEntries,
  buildEnvironmentCaptureCommand,
  windowsEnvironmentValueCommand,
  extractEnvironmentValues,
  type ShellEnvironmentReader,
  readEnvironmentFromLoginShell,
  type WindowsShellEnvironmentReader,
  WindowsShellEnvironment,
  readEnvironmentFromWindowsShell,
  setWindowsPath,
  resolveWindowsEnvironment,
  applyShellEnvironment,
  pathSetup,
  pathSetupCommand,
} from "./shellEnvironment.ts";

const WINDOWS_SHELL_META_CHARS = /([()\][%!^"`<>&|;, *?])/g;

// Escape dynamic arguments for both cmd.exe and the target's CommandLineToArgvW parsing.
function escapeWindowsShellArg(arg: string): string {
  let escaped = arg.replace(/(\\*)"/g, '$1$1\\"');
  // Double up trailing backslashes so the closing quote is not escaped away.
  escaped = escaped.replace(/(\\*)$/, "$1$1");
  escaped = `"${escaped}"`;
  return escaped.replace(WINDOWS_SHELL_META_CHARS, "^$1");
}

export interface ResolvedSpawnCommand {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly shell: boolean;
}

// Git 2.56 x64 uses ucrt64; ARM64 uses clangarm64; older x64/32-bit builds use mingw64/mingw32.
const GIT_FOR_WINDOWS_BUILDS = ["ucrt64", "clangarm64", "mingw64", "mingw32"] as const;

function isFileSync(filePath: string): boolean {
  try {
    return NodeFS.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** Bypass the launcher's extra process and kernel-token leak. Retain it when MSYSTEM is set, or git.exe omits hook/helper PATH entries. */
export function preferGitForWindowsBinary(
  executable: string,
  env: NodeJS.ProcessEnv,
  isFile: (filePath: string) => boolean = isFileSync,
): string {
  if (env.MSYSTEM) return executable;
  const path = NodePath.win32;
  if (path.basename(executable).toLowerCase() !== "git.exe") return executable;
  const launcherDirectory = path.dirname(executable);
  const launcherFolder = path.basename(launcherDirectory).toLowerCase();
  if (launcherFolder !== "cmd" && launcherFolder !== "bin") return executable;
  const installRoot = path.dirname(launcherDirectory);
  for (const build of GIT_FOR_WINDOWS_BUILDS) {
    const candidate = path.join(installRoot, build, "bin", "git.exe");
    if (isFile(candidate)) return candidate;
  }
  return executable;
}

/** Git for Windows' bash beside a git.exe from its install, never WSL's System32 bash.exe. */
export function gitForWindowsBash(
  gitExecutable: string,
  isFile: (filePath: string) => boolean = isFileSync,
): string | undefined {
  const path = NodePath.win32;
  if (path.basename(gitExecutable).toLowerCase() !== "git.exe") return undefined;
  // git.exe lives in <root>\cmd, <root>\bin, or <root>\<build>\bin.
  const launcherRoot = path.dirname(path.dirname(gitExecutable));
  return [launcherRoot, path.dirname(launcherRoot)]
    .map((root) => path.join(root, "bin", "bash.exe"))
    .find(isFile);
}

// npm cmd-shim format for native executables.
const NPM_EXECUTABLE_SHIM_PREFIX = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
];
const NPM_EXECUTABLE_SHIM_RUN = /^"%dp0%\\([^"%]+\.exe)" +%\*$/;

function readFileSyncOrUndefined(filePath: string): string | undefined {
  try {
    return NodeFS.readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
}

/** Resolve shims that only launch native executables so direct spawning keeps them in libuv's kill-on-close job. */
export function npmShimExecutable(
  shimPath: string,
  readFile: (filePath: string) => string | undefined = readFileSyncOrUndefined,
  isFile: (filePath: string) => boolean = isFileSync,
): string | undefined {
  const path = NodePath.win32;
  if (path.extname(shimPath).toLowerCase() !== ".cmd") return undefined;
  // Match exactly because preserved SET whitespace can select a different file.
  const lines = readFile(shimPath)
    ?.split(/\r?\n/)
    .filter((line) => line.length > 0);
  if (lines?.length !== NPM_EXECUTABLE_SHIM_PREFIX.length + 1) return undefined;
  if (NPM_EXECUTABLE_SHIM_PREFIX.some((expected, index) => lines[index] !== expected)) {
    return undefined;
  }
  const target = NPM_EXECUTABLE_SHIM_RUN.exec(lines.at(-1)!)?.[1];
  if (target === undefined) return undefined;
  const executable = path.join(path.dirname(shimPath), target);
  return isFile(executable) ? executable : undefined;
}

// xcrun honors DEVELOPER_DIR and the `xcode-select` choice, as the shim does.
function locateXcodeGitWithXcrun(env: NodeJS.ProcessEnv): string | undefined {
  try {
    const located = NodeChildProcess.execFileSync("/usr/bin/xcrun", ["--find", "git"], {
      encoding: "utf8",
      env,
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return NodePath.isAbsolute(located) ? located : undefined;
  } catch {
    return undefined;
  }
}

export const XcodeGitLocation = Context.Reference<XcodeGitLocator>(
  "@exodus/shared/shell/XcodeGitLocation",
  { defaultValue: () => locateXcodeGitWithXcrun },
);

const MACOS_GIT_SHIM = "/usr/bin/git";

/**
 * Skip the xcrun shim's per-spawn lookup only when git resolves to /usr/bin/git.
 * User-selected git on PATH still wins, children keep PATH, and lookup failures use `git`.
 */
// Executable lookup shares the caller’s spawn span.
const resolveMacosGit = Effect.fnUntraced(function* (
  env: NodeJS.ProcessEnv,
  resolveExecutable: SpawnExecutableResolver,
) {
  const locateXcodeGit = yield* XcodeGitLocation;
  const cache = yield* CommandResolutionCache;
  const cacheKey = [
    "xcode-git",
    String(spawnResolverCacheId(resolveExecutable)),
    String(spawnResolverCacheId(locateXcodeGit)),
    resolvePathEnvironmentVariable(env),
    env.DEVELOPER_DIR ?? "",
  ].join(COMMAND_RESOLUTION_CACHE_KEY_SEPARATOR);
  const nowNanos = yield* Clock.currentTimeNanos;
  const cached = cache.get(cacheKey);
  // An Xcode update or removal deletes the binary; look again instead of failing the spawn.
  if (cached !== undefined && cached.expiresAtNanos > nowNanos) {
    const cachedPath = cached.resolvedPath;
    if (
      cachedPath === null ||
      (yield* Effect.promise(async () => resolveExecutable(cachedPath, "darwin", env))) !==
        undefined
    ) {
      return cachedPath ?? "git";
    }
  }
  const onPath = yield* Effect.promise(async () => resolveExecutable("git", "darwin", env));
  const located = onPath === MACOS_GIT_SHIM ? locateXcodeGit(env) : undefined;
  const realGit =
    located !== undefined &&
    (yield* Effect.promise(async () => resolveExecutable(located, "darwin", env))) !== undefined
      ? located
      : null;
  cacheCommandResolution(cache, cacheKey, realGit, nowNanos);
  return realGit ?? "git";
});

export interface SpawnCommandOptions extends CommandAvailabilityOptions {
  /** Bypass npm cmd-shims; see npmShimExecutable for process-lifetime semantics. */
  readonly bypassNpmShim?: boolean;
}

// `*` is one argument that is not an option. These forms read refs or config
// only, so git starts no hook, helper, pager, editor or lazy fetch for them.
const CONSOLE_FREE_GIT_READS = [
  "rev-parse --git-path index",
  "rev-parse --git-common-dir",
  "rev-parse --show-toplevel",
  "rev-parse --git-common-dir --show-toplevel",
  "rev-parse --path-format=absolute --git-path index --git-common-dir --show-toplevel",
  "rev-parse --symbolic-full-name HEAD",
  "rev-parse --abbrev-ref --symbolic-full-name @{upstream}",
  "symbolic-ref --quiet HEAD",
  "symbolic-ref *",
  "remote",
  "remote get-url *",
  "remote get-url -- *",
  "config --get *",
].map((form) => form.split(" "));

export function runsGitWithoutConsole(
  platform: NodeJS.Platform,
  executable: string,
  args: ReadonlyArray<string>,
): boolean {
  if (platform !== "win32") return false;
  const { basename, dirname } = NodePath.win32;
  const bin = dirname(executable);
  const build = basename(dirname(bin)).toLowerCase();
  if (basename(executable).toLowerCase() !== "git.exe" || basename(bin).toLowerCase() !== "bin") {
    return false;
  }
  if (!GIT_FOR_WINDOWS_BUILDS.some((candidate) => candidate === build)) return false;
  const rest =
    args[0] === "--git-dir" && args[1] !== undefined && !args[1].startsWith("-")
      ? args.slice(2)
      : args;
  return CONSOLE_FREE_GIT_READS.some(
    (form) =>
      form.length === rest.length &&
      form.every((part, i) => part === rest[i] || (part === "*" && !rest[i]!.startsWith("-"))),
  );
}

// Spawn callers own tracing so path resolution does not emit a span per command.
export const resolveSpawnCommand = Effect.fnUntraced(function* (
  command: string,
  args: ReadonlyArray<string>,
  options: SpawnCommandOptions = {},
): Effect.fn.Return<ResolvedSpawnCommand> {
  const platform = yield* HostProcess.Platform;
  const isMacosGit = platform === "darwin" && command === "git";
  if (platform !== "win32" && !isMacosGit) {
    return { command, args: [...args], shell: false };
  }

  const hostEnvironment = yield* HostProcess.Environment;
  const env =
    options.env === undefined
      ? hostEnvironment
      : options.extendEnv
        ? { ...hostEnvironment, ...options.env }
        : options.env;
  const resolveExecutable = yield* SpawnExecutableResolution;
  if (isMacosGit) {
    return {
      command: yield* resolveMacosGit(env, resolveExecutable),
      args: [...args],
      shell: false,
    };
  }
  // Cache successful PATH lookups. Explicit paths and misses stay uncached so
  // newly installed executables are discoverable immediately.
  const explicitPath = command.includes("/") || command.includes("\\");
  const cache = yield* CommandResolutionCache;
  const cacheKey = [
    "spawn",
    String(spawnResolverCacheId(resolveExecutable)),
    platform,
    resolvePathEnvironmentVariable(env),
    resolveWindowsPathExtensions(env).join(";"),
    env.MSYSTEM ? "msystem" : "",
    command,
  ].join(COMMAND_RESOLUTION_CACHE_KEY_SEPARATOR);
  const nowNanos = yield* Clock.currentTimeNanos;
  const cached = explicitPath ? undefined : cache.get(cacheKey);
  let resolvedExecutable: string | null;
  if (cached !== undefined && cached.expiresAtNanos > nowNanos) {
    resolvedExecutable = cached.resolvedPath;
  } else {
    const found = yield* Effect.promise(async () => resolveExecutable(command, platform, env));
    resolvedExecutable = found === undefined ? null : preferGitForWindowsBinary(found, env);
    if (!explicitPath && resolvedExecutable !== null) {
      cacheCommandResolution(cache, cacheKey, resolvedExecutable, nowNanos);
    }
  }
  const resolvedCommand = resolvedExecutable ?? command;
  const extension = NodePath.win32.extname(resolvedCommand).toLowerCase();
  if (extension !== ".cmd" && extension !== ".bat") {
    return { command: resolvedCommand, args: [...args], shell: false };
  }
  const shimExecutable = options.bypassNpmShim ? npmShimExecutable(resolvedCommand) : undefined;
  if (shimExecutable !== undefined) {
    return { command: shimExecutable, args: [...args], shell: false };
  }

  // Build the escaped command line without separate args to avoid Node DEP0190 with shell:true.
  return {
    command: [resolvedCommand, ...args].map(escapeWindowsShellArg).join(" "),
    args: [],
    shell: true,
  };
});
