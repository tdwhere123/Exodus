/** Worktrees use isolated .exodus state; ambient EXODUS_HOME could otherwise select the live userdata database. */

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";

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

export const PROTECTED_STATE_DIR_NAMES = [".t3", ".pi", ".codex", ".claude"] as const;

export function protectedStateRoots(path: Pick<Path.Path, "resolve">, home: string): string[] {
  return PROTECTED_STATE_DIR_NAMES.map((directory) => path.resolve(home, directory));
}

export const isProtectedStatePath = Effect.fn("devHome.isProtectedStatePath")(
  function* (target: string, home: string) {
    const path = yield* Path.Path;
    const roots = protectedStateRoots(path, home);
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
    const exodusHome = path.resolve(home, ".exodus");
    const exodusState = path.join(exodusHome, "userdata");
    const protectedHomes = protectedStateRoots(path, home);
    const stateDir = path.join(baseDir, "userdata");
    const isProtected = (
      candidate: string,
      foreignHomes: readonly string[],
      exodus: string,
      state: string,
    ) =>
      path.relative(exodus, candidate) === "" ||
      isPathWithin(path, state, candidate) ||
      foreignHomes.some((root) => isPathWithin(path, root, candidate));
    if (
      [baseDir, stateDir].some((candidate) =>
        isProtected(candidate, protectedHomes, exodusHome, exodusState),
      )
    )
      return false;
    const [
      canonicalBase,
      canonicalState,
      canonicalProtected,
      canonicalExodus,
      canonicalExodusState,
    ] = yield* Effect.all([
      canonicalStatePath(baseDir),
      canonicalStatePath(stateDir),
      Effect.forEach(protectedHomes, (root) =>
        canonicalStatePath(root).pipe(Effect.orElseSucceed(() => root)),
      ),
      canonicalStatePath(exodusHome),
      canonicalStatePath(exodusState),
    ]);
    return [canonicalBase, canonicalState].every(
      (candidate) =>
        !isProtected(candidate, protectedHomes, exodusHome, exodusState) &&
        !isProtected(candidate, canonicalProtected, canonicalExodus, canonicalExodusState),
    );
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
