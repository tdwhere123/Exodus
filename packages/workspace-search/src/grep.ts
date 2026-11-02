import path from "node:path";
import { matchGlob } from "./glob.js";
import { DEFAULT_SKIP_DIRS, walkTree } from "./walk.js";
import type { GrepMatch, GrepOptions, GrepResult, WorkspaceFsOps } from "./types.js";

const DEFAULT_LIMIT = 100;

function buildMatcher(opts: GrepOptions): RegExp {
  const source = opts.literal
    ? opts.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    : opts.pattern;
  const flags = opts.ignoreCase ? "i" : "";
  return new RegExp(source, flags);
}

function collectFromText(
  text: string,
  relativePath: string,
  matcher: RegExp,
  limit: number,
  context: number,
  matches: GrepMatch[],
): boolean {
  let matchLimitReached = false;
  if (text.includes("\0")) return false;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!matcher.test(line)) continue;
    if (matches.length >= limit) {
      matchLimitReached = true;
      break;
    }
    if (context > 0) {
      const start = Math.max(0, i - context);
      const end = Math.min(lines.length - 1, i + context);
      for (let j = start; j <= end; j++) {
        if (matches.length >= limit) {
          matchLimitReached = true;
          break;
        }
        matches.push({
          path: relativePath,
          line: j + 1,
          text: lines[j]!,
        });
      }
    } else {
      matches.push({
        path: relativePath,
        line: i + 1,
        text: line,
      });
    }
  }
  return matchLimitReached;
}

/**
 * Search file contents under root via pluggable ops.
 * Paths in matches are relative to root (posix). Does not invoke a shell.
 */
export async function grepWorkspace(
  ops: WorkspaceFsOps,
  opts: GrepOptions,
): Promise<GrepResult> {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const matcher = buildMatcher(opts);
  const matches: GrepMatch[] = [];
  let filesScanned = 0;
  let matchLimitReached = false;
  const skip = opts.skipDirNames ?? DEFAULT_SKIP_DIRS;
  const context = opts.context ?? 0;

  if (!(await ops.exists(opts.root))) {
    return { matches, matchLimitReached: false, filesScanned: 0 };
  }

  if (!(await ops.isDirectory(opts.root))) {
    filesScanned = 1;
    try {
      const text = await ops.readText(opts.root);
      matchLimitReached = collectFromText(
        text,
        path.basename(opts.root),
        matcher,
        limit,
        context,
        matches,
      );
    } catch {
      return { matches: [], matchLimitReached: false, filesScanned: 0 };
    }
    return { matches, matchLimitReached, filesScanned };
  }

  for await (const visit of walkTree(ops, opts.root, skip)) {
    if (visit.entry.kind !== "file") continue;
    if (opts.glob && !matchGlob(visit.relativePath, opts.glob)) continue;
    filesScanned += 1;
    let text: string;
    try {
      text = await ops.readText(visit.absolutePath);
    } catch {
      continue;
    }
    if (
      collectFromText(text, visit.relativePath, matcher, limit, context, matches)
    ) {
      matchLimitReached = true;
      break;
    }
    if (matches.length >= limit) {
      matchLimitReached = true;
      break;
    }
  }

  return { matches, matchLimitReached, filesScanned };
}

/** Format grep matches as a stable text report. */
export function formatGrepResult(result: GrepResult): string {
  if (result.matches.length === 0) return "(no matches)";
  const body = result.matches
    .map((m) => `${m.path}:${m.line}:${m.text}`)
    .join("\n");
  return result.matchLimitReached
    ? `${body}\n\n[match limit reached]`
    : body;
}

export function joinUnderRoot(root: string, relativeOrAbs: string): string {
  if (path.isAbsolute(relativeOrAbs)) return relativeOrAbs;
  return path.join(root, relativeOrAbs);
}
