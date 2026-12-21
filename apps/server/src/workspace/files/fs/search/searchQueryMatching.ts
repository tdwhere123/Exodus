import type {
  ProjectEntry,
  ProjectEntryKind,
  ProjectSearchContentsResult,
  ProjectSearchEntriesResult,
} from "@exodus/contracts/workspace";
import { isProjectFaviconPath } from "@exodus/shared/projectFavicon";
import { type RankedSearchResult, scoreQueryMatch } from "@exodus/shared/searchRanking";

export const WORKSPACE_INDEX_MAX_ENTRIES = 25_000;
const CONTENT_LINE_MAX_LENGTH = 512;
const MAX_BRACE_EXPANSIONS = 64;
const WORD_CHARACTER = /[\p{Letter}\p{Mark}\p{Number}_]/u;

export type ContentMatch = ProjectSearchContentsResult["matches"][number];

// Only the host separator becomes `/`: on POSIX `\` is a file name character.
export const toPosixPath = (input: string, hostIsWindows: boolean) =>
  hostIsWindows ? input.replaceAll("\\", "/") : input;

export const normalizeRelOutput = (input: string, hostIsWindows: boolean) =>
  toPosixPath(input, hostIsWindows).replace(/^\.\//, "");

export const parentPathOf = (input: string) => {
  const idx = input.lastIndexOf("/");
  return idx === -1 ? undefined : input.slice(0, idx);
};

export const hasDotGit = (rel: string) => /(?:^|\/)\.git(?:\/|$)/.test(rel);

export const isWithinPrefix = (entryPath: string, dir: string) =>
  dir === "" || entryPath === dir || entryPath.startsWith(`${dir}/`);

export const collectKnownDirs = (paths: ReadonlyArray<string>): Set<string> => {
  const dirs = new Set<string>([""]);
  for (const p of paths) {
    for (let cur = parentPathOf(p); cur && !dirs.has(cur); cur = parentPathOf(cur)) dirs.add(cur);
  }
  return dirs;
};

const escapeRegExp = (input: string) => input.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

export const splitNullRecords = (stdout: string, truncated: boolean) => {
  const raw = stdout.split("\0");
  if (truncated || raw.at(-1) === "") raw.pop();
  return raw;
};

export function mapContentMatchRanges(
  line: string,
  byteRanges: ReadonlyArray<readonly [number, number]>,
): Array<{ readonly start: number; readonly end: number }> {
  const lineBytes = Buffer.from(line);
  const toUtf16 = (byteOffset: number) => lineBytes.subarray(0, byteOffset).toString().length;
  return byteRanges.map(([startByte, endByte]) => ({
    start: toUtf16(startByte),
    end: toUtf16(endByte),
  }));
}

// Git before 2.55 reports wrong `--column` values past a line's first match; later matches locate by text.
export function locateRegexMatches(
  line: string,
  matches: { readonly column: number; readonly texts: ReadonlyArray<string> } | undefined,
): Array<readonly [number, number]> {
  if (!matches) return [];
  const lineBytes = Buffer.from(line);
  const ranges: Array<readonly [number, number]> = [];
  let start = matches.column - 1;
  for (const text of matches.texts) {
    const textBytes = Buffer.from(text);
    if (ranges.length > 0) start = lineBytes.indexOf(textBytes, ranges.at(-1)![1]);
    if (start < 0) break;
    ranges.push([start, start + textBytes.length]);
  }
  return ranges;
}

export function parseGitGrepRecords(
  stdout: string,
  fieldCount: number,
  truncated: boolean,
): string[][] {
  const lines = stdout.split("\n");
  if (truncated || lines.at(-1) === "") lines.pop();
  const records: string[][] = [];
  for (const line of lines) {
    const fields = line.split("\0");
    if (fields.length < fieldCount) continue;
    records.push([...fields.slice(0, fieldCount - 1), fields.slice(fieldCount - 1).join("\0")]);
  }
  return records;
}

function isWholeWordRange(
  line: string,
  range: { readonly start: number; readonly end: number },
): boolean {
  if (range.end <= range.start) return false;
  const isW = (s: string | undefined) => s !== undefined && WORD_CHARACTER.test(s);
  const at = (i: number) => {
    const cp = line.codePointAt(i);
    return cp === undefined ? undefined : String.fromCodePoint(cp);
  };
  const before = (i: number) =>
    i <= 0 ? undefined : Array.from(line.slice(Math.max(0, i - 2), i)).at(-1);
  return (
    (range.start === 0 || !isW(before(range.start)) || !isW(at(range.start))) &&
    (range.end >= line.length || !isW(at(range.end)) || !isW(before(range.end)))
  );
}

export function buildContentSearchResult(
  matches: ContentMatch[],
  limit: number,
  truncated: boolean,
  regexFallbackError?: string,
) {
  return {
    matches: matches.slice(0, limit),
    truncated: truncated || matches.length > limit,
    ...(regexFallbackError !== undefined ? { regexFallbackError } : {}),
  };
}

export function finalizeContentLineMatch(
  path: string,
  lineNumber: number,
  cleanLine: string,
  rawRanges: ReadonlyArray<{ readonly start: number; readonly end: number }>,
  wholeWord: boolean,
): ContentMatch | null {
  const lineContent = cleanLine.slice(0, CONTENT_LINE_MAX_LENGTH);
  const matchRanges = rawRanges.filter(
    (r) => r.end <= lineContent.length && (!wholeWord || isWholeWordRange(lineContent, r)),
  );
  return wholeWord && matchRanges.length === 0
    ? null
    : { path, lineNumber, lineContent, matchRanges };
}

function withDirectoryAncestors(entries: ReadonlyArray<ProjectEntry>): ProjectEntry[] {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  for (const entry of entries) {
    for (let p = parentPathOf(entry.path); p; p = parentPathOf(p)) {
      if (!byPath.has(p)) byPath.set(p, { path: p, kind: "directory" });
    }
  }
  return [...byPath.values()];
}

export function finalizeEntries(items: ReadonlyArray<ProjectEntry>, upstreamTruncated: boolean) {
  const sorted = withDirectoryAncestors(items).toSorted((a, b) => a.path.localeCompare(b.path));
  return {
    entries: sorted.slice(0, WORKSPACE_INDEX_MAX_ENTRIES),
    truncated: upstreamTruncated || sorted.length > WORKSPACE_INDEX_MAX_ENTRIES,
  };
}

export function compilePlainRegex(query: string, caseSensitive: boolean, useRegex = false) {
  const flags = caseSensitive ? "gu" : "giu";
  const literal = () => new RegExp(escapeRegExp(query), flags);
  if (!useRegex) return { regex: literal(), regexFallbackError: undefined };
  try {
    return { regex: new RegExp(query, flags), regexFallbackError: undefined };
  } catch (error) {
    return {
      regex: literal(),
      regexFallbackError: error instanceof Error ? error.message : "Invalid regex",
    };
  }
}

export function findRegexMatchRanges(line: string, regex: RegExp) {
  regex.lastIndex = 0;
  const ranges: Array<{ readonly start: number; readonly end: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line)) !== null) {
    if (match[0].length === 0) regex.lastIndex = match.index + 1;
    else ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  return ranges;
}

function compileGlobRegex(pattern: string): RegExp {
  const lower = pattern.toLowerCase();
  const dirOnly = lower.endsWith("/");
  const clean = (dirOnly ? lower.slice(0, -1) : lower).replace(/^\/+|\/+$/g, "");
  if (!clean) return /(?!)/;
  const seg = (s: string) => escapeRegExp(s).replaceAll("\\*", "[^/]*").replaceAll("\\?", "[^/]");
  if (!clean.includes("/"))
    return new RegExp(`(?:^|/)${seg(clean)}${dirOnly ? "(?:/|$)" : "$"}`, "u");
  const parts = clean.split("/").filter(Boolean);
  let body = "";
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i] === "**") {
      const first = i === 0;
      while (parts[i + 1] === "**") i += 1;
      const last = i === parts.length - 1;
      body += first && last ? ".*" : last ? "(?:/.*)?" : first ? "(?:.+/)?" : "(?:/|/.+/)";
    } else {
      body += (body && !body.endsWith("/") && !body.endsWith("/)") ? "/" : "") + seg(parts[i]!);
    }
  }
  return new RegExp(`^${body}${dirOnly && !body.endsWith(".*)") ? "(?:/.*)?" : ""}$`, "u");
}

function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf("{");
  if (open === -1) return [pattern];
  const parts: string[] = [];
  let depth = 0;
  let close = -1;
  for (let i = open, start = open + 1; i < pattern.length; i += 1) {
    if (pattern[i] === "{") depth += 1;
    else if (pattern[i] === "}" && --depth === 0) {
      parts.push(pattern.slice(start, i));
      close = i;
      break;
    } else if (pattern[i] === "," && depth === 1) {
      parts.push(pattern.slice(start, i));
      start = i + 1;
    }
  }
  if (close === -1) return [pattern];
  const prefix = pattern.slice(0, open);
  const suffix = pattern.slice(close + 1);
  return parts
    .flatMap((part) => expandBraces(`${prefix}${part}${suffix}`))
    .slice(0, MAX_BRACE_EXPANSIONS);
}

type CompiledPathTerm = (pathLower: string, baseLower: string) => number | null;

const scorePathText = (value: string, query: string, isBase: boolean, anchored: boolean) =>
  scoreQueryMatch({
    value,
    query,
    exactBase: isBase || anchored ? 0 : 5,
    prefixBase: isBase || anchored ? 10 : 15,
    boundaryBase: isBase ? 20 : 25,
    includesBase: isBase ? 30 : 40,
    fuzzyBase: isBase ? 60 : anchored ? 80 : 85,
    boundaryMarkers: isBase ? ["-", "_", ".", " "] : ["/", "-", "_", ".", " "],
  });

function compilePathTerms(rawQuery: string, expandBraceExpressions: boolean): CompiledPathTerm[] {
  const terms: CompiledPathTerm[] = [];
  for (const rawToken of rawQuery.trim().split(/\s+/u)) {
    if (!rawToken) continue;
    const negated = rawToken.startsWith("!") && rawToken.length > 1;
    let body = negated ? rawToken.slice(1) : rawToken;
    body = body.replace(/:\d+(?::\d+)?$/u, "") || body;
    const anchored = body.startsWith("/");
    body = body.replace(/^\/+/, "");
    if (!body) continue;
    const trailingSlash = body.endsWith("/") && body.length > 1;
    const braceExpanded = expandBraceExpressions && /\{.*\}/u.test(body);
    if (body.includes("*") || body.includes("?") || braceExpanded) {
      const patterns = (braceExpanded ? expandBraces(body) : [body]).map(compileGlobRegex);
      terms.push((p) => {
        const hit = patterns.some((re) => re.test(p));
        return (negated ? hit : !hit) ? null : negated ? 0 : 50 + Math.min(64, p.length);
      });
      continue;
    }
    const query = (trailingSlash ? body.slice(0, -1) : body).toLowerCase();
    terms.push((pathLower, baseLower) => {
      if (trailingSlash) {
        const dirHit =
          pathLower === query ||
          pathLower.startsWith(`${query}/`) ||
          ((!anchored || negated) && pathLower.includes(`/${query}/`)) ||
          (!anchored && !negated && pathLower.endsWith(`/${query}`));
        return negated
          ? dirHit
            ? null
            : 0
          : dirHit
            ? (pathLower.startsWith(query) ? 10 : 30) + Math.min(64, pathLower.length)
            : null;
      }
      if (negated) return pathLower.includes(query) ? null : 0;
      const p = scorePathText(pathLower, query, false, anchored);
      const b = anchored ? null : scorePathText(baseLower, query, true, false);
      return b === null ? p : p === null ? b : Math.min(b, p);
    });
  }
  return terms;
}

export function filterAndRankEntries(
  allEntries: ReadonlyArray<ProjectEntry>,
  scanTruncated: boolean,
  rawQuery: string,
  limit: number,
  kind?: ProjectEntryKind,
  imageOnly?: boolean,
): ProjectSearchEntriesResult {
  const candidates = allEntries.filter((entry) =>
    imageOnly
      ? entry.kind === "file" && isProjectFaviconPath(entry.path)
      : kind === undefined || entry.kind === kind,
  );
  if (!rawQuery.trim()) {
    return {
      entries: candidates.slice(0, limit),
      truncated: scanTruncated || candidates.length > limit,
    };
  }
  const runPass = (expandBracesFlag: boolean): RankedSearchResult<ProjectEntry>[] => {
    const terms = compilePathTerms(rawQuery, expandBracesFlag);
    return candidates.flatMap((item) => {
      const p = item.path.toLowerCase();
      const b = p.slice(p.lastIndexOf("/") + 1);
      let score = 0;
      for (const term of terms) {
        const s = term(p, b);
        if (s === null) return [];
        score += s;
      }
      return [{ item, score, tieBreaker: item.path }];
    });
  };
  let ranked = runPass(true);
  if (ranked.length === 0 && rawQuery.includes("{")) ranked = runPass(false);
  ranked.sort((a, b) => a.score - b.score || a.tieBreaker.localeCompare(b.tieBreaker));
  return {
    entries: ranked.slice(0, limit).map((r) => r.item),
    truncated: scanTruncated || ranked.length > limit,
  };
}
