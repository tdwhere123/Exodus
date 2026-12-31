/** Worktrees use isolated .exodus state; ambient EXODUS_HOME could otherwise select the live userdata database. */

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";

import { hasInvalidWindowsPathSyntax, isNetworkPath, isWindowsDrivePath } from "../path.ts";

export function isPathWithin(
  path: Pick<Path.Path, "relative" | "sep" | "isAbsolute">,
  directory: string,
  candidate: string,
): boolean {
  const relative = path.relative(directory, candidate);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export const canonicalStatePath = Effect.fn("devHome.canonicalStatePath")(function* (
  target: string,
): Effect.fn.Return<string, PlatformError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs.realPath(target).pipe(
    Effect.catchReason("PlatformError", "NotFound", (_reason, error) =>
      Effect.gen(function* () {
        const parent = path.dirname(target);
        if (parent === target) return yield* error;
        // Missing paths inherit their parent's canonical location. Unresolvable links fail closed.
        const exists = yield* fs.lstat(target).pipe(
          Effect.as(true),
          Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
        );
        if (exists) return yield* error;
        return path.join(yield* canonicalStatePath(parent), path.basename(target));
      }),
    ),
  );
});

// A durable release identity; do not change it when a package version changes.
export const RELEASE_HOME_NAME = ".exodus-release";
export const PROTECTED_STATE_DIR_NAMES = [".t3", ".pi", ".codex", ".claude"] as const;

// The managed Pi extension embeds this data because it runs outside the host package graph.
export const DESKTOP_DIRECTORY_POLICY = {
  home: [".ssh", ".gnupg"],
  macOSHome: [["Library", "Keychains"]],
  windowsHome: [
    ["AppData", "Roaming", "Microsoft", "Protect"],
    ["AppData", "Roaming", "Microsoft", "Credentials"],
    ["AppData", "Local", "Microsoft", "Credentials"],
  ],
  windowsEnvironmentChildren: [
    { env: "appdata", segments: ["Microsoft", "Protect"] },
    { env: "appdata", segments: ["Microsoft", "Credentials"] },
    { env: "localappdata", segments: ["Microsoft", "Credentials"] },
  ],
  windows: [
    "Windows",
    "ProgramData",
    "Program Files",
    "Program Files (x86)",
    "System Volume Information",
    "$Recycle.Bin",
    "Recovery",
  ],
  windowsEnvironment: ["systemroot", "windir", "programdata", "programfiles", "programfiles(x86)"],
  posix: ["/etc", "/dev", "/bin", "/sbin", "/usr/bin", "/usr/sbin", "/usr/lib"],
  macOS: [
    "/System",
    "/Library",
    "/private/etc",
    "/cores",
    "/var/db",
    "/private/var/db",
    "/var/root",
    "/private/var/root",
    "/var/run",
    "/private/var/run",
    "/var/audit",
    "/private/var/audit",
    "/var/protected",
    "/private/var/protected",
  ],
} as const;

// Personal read scopes add exclusions to the existing protected/system policy.
export const PERSONAL_READ_EXCLUSIONS = {
  segments: [
    "appdata",
    "library",
    "applications",
    "application data",
    "local settings",
    "credentials",
    "secrets",
    "passwords",
    "keychains",
    "private keys",
    "auth.json",
  ],
  suffixes: [".pem", ".key", ".p12", ".pfx", ".ppk", ".kdbx"],
} as const;

// Also embedded in the managed Pi extension; keep this helper self-contained.
export function isExcludedPersonalReadRelativePath(relative: string): boolean {
  return relative
    .split(/[\\/]+/)
    .filter(Boolean)
    .some((segment) => {
      const key = segment.normalize("NFC").toLowerCase();
      return (
        key.startsWith(".") ||
        PERSONAL_READ_EXCLUSIONS.segments.some((entry) => entry === key) ||
        PERSONAL_READ_EXCLUSIONS.suffixes.some((suffix) => key.endsWith(suffix))
      );
    });
}

const isValidWindowsDirectory = (value: string): boolean =>
  value.trim().length > 0 &&
  !value.includes("\0") &&
  !isNetworkPath(value) &&
  isWindowsDrivePath(value) &&
  !hasInvalidWindowsPathSyntax(value);

/**
 * Platform-specific desktop credential directories derived from DESKTOP_DIRECTORY_POLICY.
 * Covers macOS Keychains and Windows DPAPI/Credential Manager roots (default and env-relocated).
 */
export function desktopCredentialRoots(
  path: Pick<Path.Path, "join" | "resolve">,
  platform: NodeJS.Platform,
  home: string,
  env: NodeJS.ProcessEnv,
): string[] {
  const roots = new Set<string>();
  const add = (candidate: string) => {
    roots.add(path.resolve(candidate));
  };
  if (platform === "darwin") {
    for (const segments of DESKTOP_DIRECTORY_POLICY.macOSHome) {
      add(path.join(home, ...segments));
    }
    return [...roots];
  }
  if (platform !== "win32") return [];
  const windowsHomes = [home];
  let homeDrive: string | undefined;
  let homePath: string | undefined;
  for (const [key, value] of Object.entries(env)) {
    if (!value) continue;
    const lower = key.toLowerCase();
    if ((lower === "userprofile" || lower === "home") && isValidWindowsDirectory(value)) {
      windowsHomes.push(value);
    } else if (lower === "homedrive") {
      homeDrive = value;
    } else if (lower === "homepath") {
      homePath = value;
    } else {
      for (const entry of DESKTOP_DIRECTORY_POLICY.windowsEnvironmentChildren) {
        if (entry.env === lower && isValidWindowsDirectory(value)) {
          add(path.join(value, ...entry.segments));
        }
      }
    }
  }
  if (homeDrive && homePath) {
    const combined = `${homeDrive}${homePath}`;
    if (isValidWindowsDirectory(combined)) windowsHomes.push(combined);
  }
  for (const windowsHome of windowsHomes) {
    for (const segments of DESKTOP_DIRECTORY_POLICY.windowsHome) {
      add(path.join(windowsHome, ...segments));
    }
  }
  return [...roots];
}

export function protectedStateRoots(
  path: Pick<Path.Path, "resolve">,
  home: string,
  retired = false,
): string[] {
  const names = retired ? [...PROTECTED_STATE_DIR_NAMES, ".exodus"] : PROTECTED_STATE_DIR_NAMES;
  return names.map((directory) => path.resolve(home, directory));
}

export const isProtectedStatePath = Effect.fn("devHome.isProtectedStatePath")(
  function* (target: string, home: string, retired = false) {
    const path = yield* Path.Path;
    const roots = protectedStateRoots(path, home, retired);
    if (roots.some((root) => isPathWithin(path, root, target))) return true;
    const canonicalTarget = yield* canonicalStatePath(target);
    const canonicalRoots = yield* Effect.forEach(roots, (root) =>
      canonicalStatePath(root).pipe(Effect.orElseSucceed(() => root)),
    );
    return [...roots, ...canonicalRoots].some((root) => isPathWithin(path, root, canonicalTarget));
  },
  (effect) => effect.pipe(Effect.orElseSucceed(() => true)),
);

export const isIsolatedDevHome = Effect.fn("devHome.isIsolatedDevHome")(
  function* (baseDir: string, home: string) {
    const path = yield* Path.Path;
    const roots = [".exodus", RELEASE_HOME_NAME].map((name) => path.resolve(home, name));
    const protectedHomes = protectedStateRoots(path, home);
    const candidates = [baseDir, path.join(baseDir, "userdata")];
    const liveState = roots.map((root) => path.join(root, "userdata"));
    const allowed = (
      targets: readonly string[],
      exact: readonly string[],
      trees: readonly string[],
    ) =>
      targets.every(
        (target) =>
          !exact.some((root) => path.relative(root, target) === "") &&
          !trees.some((root) => isPathWithin(path, root, target)),
      );
    if (!allowed(candidates, roots, [...liveState, ...protectedHomes])) return false;
    const canonical = (values: readonly string[]) =>
      Effect.forEach(values, (value) => canonicalStatePath(value));
    const [targets, exact, states, foreign] = yield* Effect.all([
      canonical(candidates),
      canonical(roots),
      canonical(liveState),
      Effect.forEach(protectedHomes, (root) =>
        canonicalStatePath(root).pipe(Effect.orElseSucceed(() => root)),
      ),
    ]);
    return allowed(targets, exact, [...states, ...foreign]);
  },
  (effect) => effect.pipe(Effect.orElseSucceed(() => false)),
);

// Match worktrees/<name>; bare repos and GIT_COMMON_DIR need not use a directory named .git.
const pointsAtLinkedWorktree = (gitFileContents: string, path: Path.Path): boolean => {
  const gitdir = gitFileContents
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith("gitdir:"))
    ?.slice("gitdir:".length)
    .trim();
  if (gitdir === undefined || gitdir.length === 0) {
    return false;
  }
  const segments = path
    .normalize(gitdir.replaceAll("\\", "/"))
    .split(/[/\\]/)
    .filter((segment) => segment.length > 0);
  return segments.length >= 3 && segments.at(-2) === "worktrees";
};

export const resolveGitWorktreePath = Effect.fn("devHome.resolveGitWorktreePath")(function* (
  cwd: string,
): Effect.fn.Return<string | undefined, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  let directory = path.resolve(cwd);
  for (;;) {
    const gitPath = path.join(directory, ".git");
    const info = yield* fileSystem.stat(gitPath).pipe(Effect.option);
    if (Option.isSome(info)) {
      if (info.value.type !== "File") {
        return undefined;
      }
      const contents = yield* fileSystem
        .readFileString(gitPath)
        .pipe(Effect.orElseSucceed(() => ""));
      return pointsAtLinkedWorktree(contents, path) ? directory : undefined;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      return undefined;
    }
    directory = parent;
  }
});

/**
 * Deliberately does not require the directory to exist yet: falling back
 * because it is missing would send callers at the shared home.
 */
export const resolveWorktreeT3Home = Effect.fn("devHome.resolveWorktreeT3Home")(function* (
  cwd: string,
): Effect.fn.Return<string | undefined, never, FileSystem.FileSystem | Path.Path> {
  const worktreePath = yield* resolveGitWorktreePath(cwd);
  if (worktreePath === undefined) {
    return undefined;
  }
  const path = yield* Path.Path;
  return path.join(worktreePath, ".exodus");
});
