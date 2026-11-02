import { lstat, realpath } from "node:fs/promises";
import { dirname, basename, isAbsolute, join, normalize, resolve, sep } from "node:path";

/**
 * Path containment for the secure local ExecutionEnv.
 * cwd is NOT the sandbox: visibleRoot / writeRoot are. Every user path is
 * resolved with realpath (existing prefix) and rejected if it escapes the root,
 * including via absolute paths, `..`, or symlinks that land outside.
 */

export class PathEscapeError extends Error {
  readonly code = "path_escape" as const;
  readonly root: string;
  readonly userPath: string;
  readonly resolved?: string;

  constructor(message: string, root: string, userPath: string, resolved?: string) {
    super(message);
    this.name = "PathEscapeError";
    this.root = root;
    this.userPath = userPath;
    if (resolved !== undefined) this.resolved = resolved;
  }
}

export function isPathInsideRoot(rootReal: string, candidateReal: string): boolean {
  const root = normalize(rootReal);
  const candidate = normalize(candidateReal);
  if (candidate === root) return true;
  const prefix = root.endsWith(sep) ? root : root + sep;
  return candidate.startsWith(prefix);
}

/**
 * Resolve the longest existing prefix with realpath, then re-append missing
 * trailing segments (already lexically normalized by path.resolve).
 */
export async function resolveExistingPrefix(absolutePath: string): Promise<string> {
  const normalized = normalize(absolutePath);
  const missing: string[] = [];
  let probe = normalized;
  for (;;) {
    try {
      const real = await realpath(probe);
      let out = real;
      for (let i = missing.length - 1; i >= 0; i--) {
        out = join(out, missing[i]!);
      }
      return normalize(out);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== "ENOENT") throw error;
      const parent = dirname(probe);
      if (parent === probe) throw error;
      missing.push(basename(probe));
      probe = parent;
    }
  }
}

/**
 * Authority path resolver: realpath + containment check against `root`.
 * Rejects traversal and symlink escape. Does not create paths.
 */
export async function resolveContainedPath(root: string, userPath: string): Promise<string> {
  if (typeof userPath !== "string" || userPath.length === 0) {
    throw new PathEscapeError("empty path", root, userPath);
  }
  let rootReal: string;
  try {
    rootReal = await realpath(root);
  } catch (error) {
    throw new PathEscapeError(
      `sandbox root is not resolvable: ${root}`,
      root,
      userPath,
    );
  }

  const candidate = isAbsolute(userPath)
    ? resolve(normalize(userPath))
    : resolve(rootReal, userPath);

  let resolved: string;
  try {
    resolved = await resolveExistingPrefix(candidate);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    throw new PathEscapeError(
      `path could not be resolved: ${userPath} (${err.code ?? "error"})`,
      rootReal,
      userPath,
    );
  }

  // If an existing symlink (or final component) is a symlink, ensure we also
  // reject when the path exists as a link pointing outside — realpath on the
  // full path when it exists.
  try {
    const st = await lstat(candidate).catch(() => undefined);
    if (st?.isSymbolicLink() || st?.isFile() || st?.isDirectory()) {
      try {
        resolved = await realpath(candidate);
      } catch {
        // keep prefix-resolved value for broken links / races
      }
    }
  } catch {
    // ignore
  }

  if (!isPathInsideRoot(rootReal, resolved)) {
    throw new PathEscapeError(
      `path escapes sandbox root: ${userPath}`,
      rootReal,
      userPath,
      resolved,
    );
  }
  return resolved;
}
