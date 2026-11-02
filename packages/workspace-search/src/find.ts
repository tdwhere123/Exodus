import { matchGlob } from "./glob.js";
import { DEFAULT_SKIP_DIRS, walkTree } from "./walk.js";
import type { FindOptions, FindResult, WorkspaceFsOps } from "./types.js";

const DEFAULT_LIMIT = 200;

/**
 * Find files by glob pattern under root. Paths returned are relative (posix).
 * Does not invoke a shell or external fd binary.
 */
export async function findWorkspace(
  ops: WorkspaceFsOps,
  opts: FindOptions,
): Promise<FindResult> {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const skip = opts.skipDirNames ?? DEFAULT_SKIP_DIRS;
  const paths: string[] = [];
  let resultLimitReached = false;

  if (!(await ops.exists(opts.root)) || !(await ops.isDirectory(opts.root))) {
    return { paths, resultLimitReached: false };
  }

  for await (const visit of walkTree(ops, opts.root, skip)) {
    if (visit.entry.kind !== "file") continue;
    if (!matchGlob(visit.relativePath, opts.pattern) && !matchGlob(visit.entry.name, opts.pattern)) {
      continue;
    }
    if (paths.length >= limit) {
      resultLimitReached = true;
      break;
    }
    paths.push(visit.relativePath);
  }

  paths.sort((a, b) => a.localeCompare(b));
  return { paths, resultLimitReached };
}

export function formatFindResult(result: FindResult): string {
  if (result.paths.length === 0) return "(no files)";
  const body = result.paths.join("\n");
  return result.resultLimitReached ? `${body}\n\n[result limit reached]` : body;
}
