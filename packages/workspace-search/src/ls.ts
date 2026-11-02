import type { LsOptions, LsResult, WorkspaceFsOps } from "./types.js";

const DEFAULT_LIMIT = 500;

/**
 * List one directory. Entries sorted case-insensitively; directories get a trailing '/'.
 */
export async function listWorkspaceDir(
  ops: WorkspaceFsOps,
  opts: LsOptions,
): Promise<LsResult> {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  if (!(await ops.exists(opts.absolutePath))) {
    throw new Error(`Path not found: ${opts.absolutePath}`);
  }
  if (!(await ops.isDirectory(opts.absolutePath))) {
    throw new Error(`Not a directory: ${opts.absolutePath}`);
  }
  const entriesRaw = await ops.listDir(opts.absolutePath);
  const sorted = [...entriesRaw].sort((a, b) =>
    a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
  );
  const entries: string[] = [];
  let entryLimitReached = false;
  for (const e of sorted) {
    if (entries.length >= limit) {
      entryLimitReached = true;
      break;
    }
    entries.push(e.kind === "directory" ? `${e.name}/` : e.name);
  }
  return { entries, entryLimitReached };
}

export function formatLsResult(result: LsResult): string {
  if (result.entries.length === 0) return "(empty directory)";
  const body = result.entries.join("\n");
  return result.entryLimitReached ? `${body}\n\n[entry limit reached]` : body;
}
