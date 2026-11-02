import path from "node:path";
import type { DirEntry, WorkspaceFsOps } from "./types.js";

export const DEFAULT_SKIP_DIRS = [
  "node_modules",
  ".git",
  "dist",
  ".pnpm-store",
  "coverage",
] as const;

export type WalkVisit = {
  readonly absolutePath: string;
  readonly relativePath: string;
  readonly entry: DirEntry;
};

/**
 * Depth-first walk under root using pluggable ops.
 * relativePath uses posix separators.
 */
export async function* walkTree(
  ops: WorkspaceFsOps,
  root: string,
  skipDirNames: readonly string[] = DEFAULT_SKIP_DIRS,
): AsyncGenerator<WalkVisit> {
  const skip = new Set(skipDirNames);
  const queue: Array<{ abs: string; rel: string }> = [{ abs: root, rel: "" }];

  while (queue.length > 0) {
    const cur = queue.pop()!;
    let entries: readonly DirEntry[];
    try {
      entries = await ops.listDir(cur.abs);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.kind === "directory" && skip.has(entry.name)) continue;
      const abs = path.join(cur.abs, entry.name);
      const rel = cur.rel ? `${cur.rel}/${entry.name}` : entry.name;
      const posixRel = rel.replace(/\\/g, "/");
      yield { absolutePath: abs, relativePath: posixRel, entry };
      if (entry.kind === "directory") {
        queue.push({ abs, rel: posixRel });
      }
    }
  }
}
