// @effect-diagnostics nodeBuiltinImport:off - readdir with file types and O_NOFOLLOW avoid per-child lstat and symlink TOCTOU escapes
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as LayerMap from "effect/LayerMap";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type {
  ProjectEntry,
  ProjectEntryKind,
  ProjectListEntriesResult,
  ProjectSearchContentsInput,
  ProjectSearchContentsResult,
  ProjectSearchEntriesResult,
} from "@exodus/contracts/workspace";
import * as HostProcess from "@exodus/shared/HostProcess";
import { isProjectFaviconPath } from "@exodus/shared/projectFavicon";
import { type RankedSearchResult, scoreQueryMatch } from "@exodus/shared/searchRanking";
import { resolveCommandPath } from "@exodus/shared/shell";

import { isWithinRoot } from "../../../platform/filesystem/rootPath.ts";
import * as RuntimePolicy from "../../project/store/WorkspaceRuntimePolicy.ts";
import * as VcsProcess from "../../source-control/git/driver/VcsProcess.ts";
import { type IgnoreDecision, type IgnoreFile, parseIgnoreFile } from "./IgnorePatterns.ts";

const WORKSPACE_INDEX_MAX_ENTRIES = 25_000;
export const WORKSPACE_INDEX_IDLE_TTL = "15 minutes";
const PATHS_CACHE_TTL_MS = 2_000;
const CONTENT_SEARCH_MAX_MATCHES_PER_FILE = 100;
const CONTENT_SEARCH_MAX_FILE_BYTES = 4 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8 * 1024;
const CONTENT_SCAN_CONCURRENCY = 8;
const GIT_GREP_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const RG_FILES_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const RG_JSON_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const TIER_PROCESS_TIMEOUT_MS = 30_000;
const CONTENT_LINE_MAX_LENGTH = 512;
const SYMLINK_SCAN_CONCURRENCY = 16;
const MAX_BRACE_EXPANSIONS = 64;
const NO_FOLLOW_FLAG = NodeFS.constants.O_NOFOLLOW ?? 0;
const WORD_CHARACTER = /[\p{Letter}\p{Mark}\p{Number}_]/u;
const ASCII_WORD = /^\w+$/;
type ContentMatch = ProjectSearchContentsResult["matches"][number];
type ContentSearchInput = Omit<ProjectSearchContentsInput, "cwd">;

export class WorkspaceSearchIndexCreateFailed extends Schema.TaggedError<WorkspaceSearchIndexCreateFailed>()(
  "WorkspaceSearchIndexCreateFailed",
  { cwd: Schema.String, reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Failed to create the workspace search index for '${this.cwd}'.`;
  }
}

export class WorkspaceSearchIndexScanTimedOut extends Schema.TaggedError<WorkspaceSearchIndexScanTimedOut>()(
  "WorkspaceSearchIndexScanTimedOut",
  { cwd: Schema.String, timeout: Schema.String },
) {
  override get message(): string {
    return `Workspace search index for '${this.cwd}' did not finish scanning within ${this.timeout}`;
  }
}

export class WorkspaceSearchIndexSearchFailed extends Schema.TaggedError<WorkspaceSearchIndexSearchFailed>()(
  "WorkspaceSearchIndexSearchFailed",
  {
    cwd: Schema.String,
    queryLength: Schema.Number,
    pageSize: Schema.Number,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Workspace search failed for '${this.cwd}'.`;
  }
}

export class WorkspaceSearchIndexRefreshFailed extends Schema.TaggedError<WorkspaceSearchIndexRefreshFailed>()(
  "WorkspaceSearchIndexRefreshFailed",
  { cwd: Schema.String, reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Failed to refresh the workspace search index for '${this.cwd}'.`;
  }
}

export class WorkspaceSearchIndex extends Context.Service<
  WorkspaceSearchIndex,
  {
    readonly list: () => Effect.Effect<ProjectListEntriesResult, WorkspaceSearchIndexSearchFailed>;
    readonly search: (
      query: string,
      limit: number,
      kind?: ProjectEntryKind,
      imageOnly?: boolean,
    ) => Effect.Effect<ProjectSearchEntriesResult, WorkspaceSearchIndexSearchFailed>;
    readonly searchContents: (
      input: Omit<ProjectSearchContentsInput, "cwd">,
    ) => Effect.Effect<
      ProjectSearchContentsResult,
      WorkspaceSearchIndexScanTimedOut | WorkspaceSearchIndexSearchFailed
    >;
    readonly refresh: () => Effect.Effect<void, WorkspaceSearchIndexRefreshFailed>;
  }
>()("@exodus/server/workspace/files/fs/WorkspaceSearchIndex") {}

// Only the host separator becomes `/`: on POSIX `\` is a file name character.
const toPosixPath = (input: string, hostIsWindows: boolean) =>
  hostIsWindows ? input.replaceAll("\\", "/") : input;

const normalizeRelOutput = (input: string, hostIsWindows: boolean) =>
  toPosixPath(input, hostIsWindows).replace(/^\.\//, "");

const parentPathOf = (input: string) => {
  const idx = input.lastIndexOf("/");
  return idx === -1 ? undefined : input.slice(0, idx);
};

const hasDotGit = (rel: string) => /(?:^|\/)\.git(?:\/|$)/.test(rel);

const isWithinPrefix = (entryPath: string, dir: string) =>
  dir === "" || entryPath === dir || entryPath.startsWith(`${dir}/`);

const collectKnownDirs = (paths: ReadonlyArray<string>): Set<string> => {
  const dirs = new Set<string>([""]);
  for (const p of paths) {
    for (let cur = parentPathOf(p); cur && !dirs.has(cur); cur = parentPathOf(cur)) dirs.add(cur);
  }
  return dirs;
};

const GIT_READ_FLAGS = ["-c", "core.quotePath=false", "-c", "core.fsmonitor=false"] as const;

const escapeRegExp = (input: string) => input.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

const splitNullRecords = (stdout: string, truncated: boolean) => {
  const raw = stdout.split("\0");
  if (truncated || raw.at(-1) === "") raw.pop();
  return raw;
};

function mapContentMatchRanges(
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
function locateRegexMatches(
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

function parseGitGrepRecords(stdout: string, fieldCount: number, truncated: boolean): string[][] {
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

function buildContentSearchResult(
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

function finalizeContentLineMatch(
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

const isExcludedByIgnoreStack = (ignoreFiles: ReadonlyArray<IgnoreStackEntry>, relPath: string) =>
  relPath
    .split("/")
    .some(
      (_, i, segs) =>
        decideByIgnoreStack(ignoreFiles, segs.slice(0, i + 1).join("/"), i + 1 < segs.length) ===
        "ignored",
    );

function withDirectoryAncestors(entries: ReadonlyArray<ProjectEntry>): ProjectEntry[] {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  for (const entry of entries) {
    for (let p = parentPathOf(entry.path); p; p = parentPathOf(p)) {
      if (!byPath.has(p)) byPath.set(p, { path: p, kind: "directory" });
    }
  }
  return [...byPath.values()];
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

function filterAndRankEntries(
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

const RG_BASE_ARGS = ["--no-config", "--hidden", "--glob", "!.git"] as const;
const GIT_GREP_ARGS = ["grep", "--untracked", "--no-color", "-I", "-n", "-z", "-m", "100"] as const;

type IgnoreStackEntry = { readonly directory: string; readonly file: IgnoreFile };

interface ScannedDirectory {
  readonly directory: string;
  readonly subdirectories: string[];
  readonly files: string[];
  readonly links: ProjectEntry[];
  readonly linkPaths: string[];
  isRepository: boolean;
  hasNegatedIgnore: boolean;
  ignore: IgnoreFile | undefined;
  gitignore: IgnoreFile | undefined;
}

function decideByIgnoreStack(
  ignoreFiles: ReadonlyArray<IgnoreStackEntry>,
  relativePath: string,
  isFolder: boolean,
): IgnoreDecision | undefined {
  for (const { directory, file } of ignoreFiles) {
    if (!isWithinPrefix(relativePath, directory) || relativePath === directory) continue;
    const decision = file.decide(
      directory ? relativePath.slice(directory.length + 1) : relativePath,
      isFolder,
    );
    if (decision) return decision;
  }
  return undefined;
}

function isIgnoredPath(ignoredPaths: ReadonlySet<string>, rel: string, hostIsWindows: boolean) {
  if (ignoredPaths.size === 0) return false;
  for (
    let cur: string | undefined = toPosixPath(rel, hostIsWindows).replace(/\/$/, "");
    cur;
    cur = parentPathOf(cur)
  ) {
    if (ignoredPaths.has(cur)) return true;
  }
  return false;
}

function* scanDirectory(env: IndexEnv, directory: string): Effect.fn.Return<ScannedDirectory> {
  const { fileSystem, path, cwd, root } = env;
  const children = yield* Effect.promise(() =>
    NodeFSP.readdir(path.join(cwd, directory), { withFileTypes: true }).catch(() => []),
  );
  const res: ScannedDirectory = {
    directory,
    subdirectories: [],
    files: [],
    links: [],
    linkPaths: [],
    isRepository: false,
    hasNegatedIgnore: false,
    ignore: undefined,
    gitignore: undefined,
  };
  const readIgnoreText = (rel: string) =>
    fileSystem.readFileString(path.join(cwd, rel)).pipe(Effect.orElseSucceed(() => undefined));

  for (const child of children) {
    if (child.name === ".git") {
      res.isRepository = true;
      continue;
    }
    const entryPath = directory ? `${directory}/${child.name}` : child.name;
    if (child.isFile()) {
      res.files.push(entryPath);
      if (child.name === ".ignore") {
        const raw = yield* readIgnoreText(entryPath);
        if (raw !== undefined) {
          res.hasNegatedIgnore = /(?:^|\n)\s*!/m.test(raw);
          res.ignore = parseIgnoreFile(raw);
        }
      } else if (child.name === ".gitignore") {
        const raw = yield* readIgnoreText(entryPath);
        if (raw !== undefined) res.gitignore = parseIgnoreFile(raw);
      }
    } else if (child.isDirectory()) {
      res.subdirectories.push(entryPath);
    } else if (child.isSymbolicLink()) {
      res.linkPaths.push(entryPath);
      const abs = path.join(cwd, entryPath);
      const target = yield* Effect.all([fileSystem.realPath(abs), fileSystem.stat(abs)]).pipe(
        Effect.orElseSucceed(() => undefined),
      );
      if (
        target &&
        isWithinRoot(path, target[0], root) &&
        !path.relative(root, target[0]).split(path.sep).includes(".git") &&
        (target[1].type === "Directory" || target[1].type === "File")
      ) {
        res.links.push({
          path: entryPath,
          kind: target[1].type === "Directory" ? "directory" : "file",
        });
      }
    }
  }
  return res;
}

const OptStr = Schema.optional(Schema.String);
const RgField = Schema.Struct({ text: OptStr, bytes: OptStr });
const RgJsonLine = Schema.Struct({
  type: OptStr,
  data: Schema.optional(
    Schema.Struct({
      path: Schema.optional(RgField),
      lines: Schema.optional(RgField),
      line_number: Schema.optional(Schema.Number),
      submatches: Schema.optional(
        Schema.Array(Schema.Struct({ start: Schema.Number, end: Schema.Number })),
      ),
    }),
  ),
});
const decodeRgJsonLine = Schema.decodeUnknownOption(Schema.fromJsonString(RgJsonLine));
const decodeRgField = (field: Schema.Schema.Type<typeof RgField> | undefined) =>
  field?.text ??
  (field?.bytes !== undefined ? Buffer.from(field.bytes, "base64").toString("utf8") : undefined);

function compilePlainRegex(query: string, caseSensitive: boolean, useRegex = false) {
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

function findRegexMatchRanges(line: string, regex: RegExp) {
  regex.lastIndex = 0;
  const ranges: Array<{ readonly start: number; readonly end: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line)) !== null) {
    if (match[0].length === 0) regex.lastIndex = match.index + 1;
    else ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  return ranges;
}

async function scanFileForContentMatches(
  absolutePath: string,
  relativePath: string,
  regex: RegExp,
  wholeWord: boolean,
  maxFileMatches: number,
): Promise<ContentMatch[]> {
  let handle: NodeFSP.FileHandle | undefined;
  try {
    handle = await NodeFSP.open(absolutePath, NodeFS.constants.O_RDONLY | NO_FOLLOW_FLAG);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size === 0 || stat.size > CONTENT_SEARCH_MAX_FILE_BYTES) return [];
    const readRange = async (len: number, pos: number) => {
      const buf = Buffer.allocUnsafe(len);
      let off = 0;
      while (off < len) {
        const { bytesRead } = await handle!.read(buf, off, len - off, pos + off);
        if (bytesRead <= 0) break;
        off += bytesRead;
      }
      return buf.subarray(0, off);
    };
    const sniff = await readRange(Math.min(stat.size, BINARY_SNIFF_BYTES), 0);
    if (sniff.includes(0)) return [];
    const content =
      stat.size > sniff.length
        ? Buffer.concat([sniff, await readRange(stat.size - sniff.length, sniff.length)])
        : sniff;
    const matches: ContentMatch[] = [];
    for (const [index, rawLine] of content.toString("utf8").split("\n").entries()) {
      if (matches.length >= maxFileMatches) break;
      const cleanLine = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      const rawRanges = findRegexMatchRanges(cleanLine, regex);
      const finalized = rawRanges.length
        ? finalizeContentLineMatch(relativePath, index + 1, cleanLine, rawRanges, wholeWord)
        : null;
      if (finalized) matches.push(finalized);
    }
    return matches;
  } catch {
    return [];
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

interface IndexEnv {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly cwd: string;
  readonly root: string;
  readonly hostIsWindows: boolean;
  readonly vcsProcess: VcsProcess.VcsProcess["Service"];
}

const runCommand = (
  env: IndexEnv,
  operation: string,
  command: string,
  args: ReadonlyArray<string>,
  extra?: { repoCwd?: string; stdin?: string; maxOutputBytes?: number; timeoutMs?: number },
) =>
  env.vcsProcess
    .run({
      operation,
      command,
      args,
      cwd: extra?.repoCwd ?? env.cwd,
      ...(extra?.stdin !== undefined ? { stdin: extra.stdin } : {}),
      allowNonZeroExit: true,
      timeoutMs: extra?.timeoutMs ?? TIER_PROCESS_TIMEOUT_MS,
      maxOutputBytes: extra?.maxOutputBytes ?? GIT_GREP_MAX_OUTPUT_BYTES,
      outputMode: "truncate",
      appendTruncationMarker: false,
    })
    .pipe(Effect.option);

const runGit = (
  env: IndexEnv,
  operation: string,
  args: ReadonlyArray<string>,
  extra?: { repoCwd?: string; stdin?: string; maxOutputBytes?: number; timeoutMs?: number },
) => runCommand(env, operation, "git", [...GIT_READ_FLAGS, ...args], extra);

const resolveBinary = (env: IndexEnv, command: string) =>
  resolveCommandPath(command).pipe(
    Effect.provideService(FileSystem.FileSystem, env.fileSystem),
    Effect.provideService(Path.Path, env.path),
  );

function* detectGitTopLevel(env: IndexEnv) {
  if ((yield* resolveBinary(env, "git")) === null) return undefined;
  const res = yield* runGit(
    env,
    "WorkspaceSearchIndex.detectGitTopLevel",
    ["rev-parse", "--show-toplevel"],
    { timeoutMs: 5_000 },
  );
  const rawTop = Option.isSome(res) && res.value.exitCode === 0 ? res.value.stdout.trim() : "";
  return rawTop
    ? yield* env.fileSystem
        .realPath(rawTop)
        .pipe(Effect.orElseSucceed(() => env.path.resolve(rawTop)))
    : undefined;
}

function makeLazyIgnoreDecider(env: IndexEnv) {
  const cache = new Map<string, IgnoreFile | undefined>();
  function* decide(rel: string, isFolder: boolean) {
    const segments = rel.split("/");
    for (let ancestor = segments.length - 1; ancestor >= 0; ancestor -= 1) {
      const dir = segments.slice(0, ancestor).join("/");
      if (!cache.has(dir)) {
        const raw = yield* env.fileSystem
          .readFileString(env.path.join(env.cwd, dir, ".ignore"))
          .pipe(Effect.option);
        cache.set(dir, Option.isSome(raw) ? parseIgnoreFile(raw.value) : undefined);
      }
      const decision = cache.get(dir)?.decide(dir ? rel.slice(dir.length + 1) : rel, isFolder);
      if (decision) return decision;
    }
    return undefined;
  }
  function* isExcluded(rel: string) {
    const segments = rel.split("/");
    for (let i = 1; i <= segments.length; i += 1) {
      if ((yield* decide(segments.slice(0, i).join("/"), i < segments.length)) === "ignored")
        return true;
    }
    return false;
  }
  return { decide, isExcluded };
}

function* loadGitIgnoreState(env: IndexEnv) {
  const res = yield* runGit(
    env,
    "WorkspaceSearchIndex.listGitIgnoredPaths",
    ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"],
    { timeoutMs: 10_000, maxOutputBytes: RG_FILES_MAX_OUTPUT_BYTES },
  );
  const rawIgnoredEntries =
    Option.isSome(res) && res.value.exitCode === 0 && !res.value.stdoutTruncated
      ? splitNullRecords(res.value.stdout, false)
          .filter(Boolean)
          .map((p) => toPosixPath(p, env.hostIsWindows))
      : [];
  const { decide } = makeLazyIgnoreDecider(env);
  const ignored = new Set<string>();
  for (const entry of rawIgnoredEntries) {
    const rel = entry.replace(/\/$/, "");
    if ((yield* decide(rel, entry.endsWith("/"))) !== "included") ignored.add(rel);
  }
  return { ignored, rawIgnoredEntries };
}

function* listGitIgnoredForLinks(
  env: IndexEnv,
  repository: string,
  entries: ReadonlyArray<ProjectEntry>,
) {
  const rels = entries.map((e) => (repository ? e.path.slice(repository.length + 1) : e.path));
  const res = yield* runGit(
    env,
    "WorkspaceSearchIndex.listGitIgnored",
    ["check-ignore", "--no-index", "-z", "--stdin"],
    {
      repoCwd: repository ? env.path.join(env.cwd, repository) : env.cwd,
      stdin: `${rels.join("\0")}\0`,
      timeoutMs: 10_000,
      maxOutputBytes: RG_FILES_MAX_OUTPUT_BYTES,
    },
  );
  if (Option.isNone(res) || res.value.exitCode !== 0 || res.value.stdoutTruncated) return [];
  return splitNullRecords(res.value.stdout, false)
    .filter(Boolean)
    .map((r) => (repository ? `${repository}/${r}` : r));
}

function* filterSymlinks(
  env: IndexEnv,
  scanned: ReadonlyArray<ScannedDirectory>,
  ignoreFiles: ReadonlyArray<IgnoreStackEntry>,
  ignoredPaths: ReadonlySet<string>,
) {
  const candidates = scanned.flatMap((dir) => dir.links);
  if (candidates.length === 0) return [];
  const decisions = new Map(
    candidates.map((e) => [e.path, decideByIgnoreStack(ignoreFiles, e.path, false)]),
  );
  const repos = [
    "",
    ...scanned.flatMap((d) => (d.isRepository && d.directory ? [d.directory] : [])),
  ].toSorted((a, b) => b.length - a.length);
  const byRepo = Map.groupBy(
    candidates.filter((e) => decisions.get(e.path) === undefined),
    (e) => repos.find((r) => isWithinPrefix(e.path, r) && e.path !== r) ?? "",
  );
  const gitIgnored = new Set(
    (yield* Effect.forEach(
      byRepo,
      ([repo, entries]) => Effect.gen(() => listGitIgnoredForLinks(env, repo, entries)),
      { concurrency: 4 },
    )).flat(),
  );
  return candidates.filter((e) => {
    const decision = decisions.get(e.path);
    return decision !== undefined
      ? decision === "included"
      : !gitIgnored.has(e.path) && !isIgnoredPath(ignoredPaths, e.path, env.hostIsWindows);
  });
}

const traverseDirectories = Effect.fn("WorkspaceSearchIndex.traverseDirectories")(function* (
  env: IndexEnv,
  options: {
    readonly seedDirectories?: ReadonlyArray<string>;
    readonly knownDirs?: ReadonlySet<string>;
    readonly ignoredPaths?: ReadonlySet<string>;
    readonly initialIgnoreFiles?: ReadonlyArray<IgnoreStackEntry>;
    readonly initialGitignoreFiles?: ReadonlyArray<IgnoreStackEntry>;
    readonly collectFiles: boolean;
  },
) {
  const seeds = options.seedDirectories ?? [""];
  const ignoredPaths = options.ignoredPaths ?? new Set<string>();
  const queue = seeds.map((directory) => ({
    directory,
    ignore: options.initialIgnoreFiles ?? ([] as ReadonlyArray<IgnoreStackEntry>),
    gitignore: options.initialGitignoreFiles ?? ([] as ReadonlyArray<IgnoreStackEntry>),
  }));
  const visited = new Set(seeds);
  const scanned: ScannedDirectory[] = [];
  const parsedIgnores: IgnoreStackEntry[] = [];
  const parsedGitignores: IgnoreStackEntry[] = [];
  const entries: ProjectEntry[] = [];
  const extraDirs: string[] = [];
  let truncated = false;
  const push = (entry: ProjectEntry) =>
    entries.length >= WORKSPACE_INDEX_MAX_ENTRIES
      ? ((truncated = true), false)
      : (entries.push(entry), true);

  while (
    queue.length > 0 &&
    (options.collectFiles ? entries.length : visited.size) < WORKSPACE_INDEX_MAX_ENTRIES
  ) {
    const batch = queue.splice(0, SYMLINK_SCAN_CONCURRENCY);
    const batchScanned = yield* Effect.forEach(
      batch,
      (item) => Effect.gen(() => scanDirectory(env, item.directory)),
      {
        concurrency: SYMLINK_SCAN_CONCURRENCY,
      },
    );
    for (let i = 0; i < batchScanned.length; i += 1) {
      const dir = batchScanned[i]!;
      const parent = batch[i]!;
      scanned.push(dir);
      const nextIgn = dir.ignore
        ? (parsedIgnores.push({ directory: dir.directory, file: dir.ignore }),
          [parsedIgnores.at(-1)!, ...parent.ignore])
        : parent.ignore;
      const nextGit = dir.gitignore
        ? (parsedGitignores.push({ directory: dir.directory, file: dir.gitignore }),
          [parsedGitignores.at(-1)!, ...parent.gitignore])
        : parent.gitignore;
      const isHidden = (rel: string, isFolder: boolean) =>
        (decideByIgnoreStack(nextIgn, rel, isFolder) ??
          decideByIgnoreStack(nextGit, rel, isFolder)) === "ignored";
      if (options.collectFiles) {
        for (const p of dir.files)
          if (!isHidden(p, false) && !push({ path: p, kind: "file" })) break;
        for (const l of dir.links) if (!isHidden(l.path, false) && !push(l)) break;
      }
      for (const subDir of dir.subdirectories) {
        if (visited.has(subDir)) continue;
        const inKnown = options.knownDirs?.has(subDir) ?? false;
        if (
          !inKnown &&
          (isIgnoredPath(ignoredPaths, subDir, env.hostIsWindows) || isHidden(subDir, true))
        )
          continue;
        if (options.collectFiles) {
          if (!push({ path: subDir, kind: "directory" })) break;
        } else if (!inKnown) extraDirs.push(subDir);
        visited.add(subDir);
        queue.push({ directory: subDir, ignore: nextIgn, gitignore: nextGit });
      }
    }
  }
  if (queue.length > 0) truncated = true;
  const byDepthDesc = (a: IgnoreStackEntry, b: IgnoreStackEntry) =>
    b.directory.length - a.directory.length;
  return {
    scanned,
    entries,
    extraDirs,
    ignoreFiles: parsedIgnores.toSorted(byDepthDesc),
    gitignoreFiles: parsedGitignores.toSorted(byDepthDesc),
    truncated,
  };
});

function finalizeEntries(items: ReadonlyArray<ProjectEntry>, upstreamTruncated: boolean) {
  const sorted = withDirectoryAncestors(items).toSorted((a, b) => a.path.localeCompare(b.path));
  return {
    entries: sorted.slice(0, WORKSPACE_INDEX_MAX_ENTRIES),
    truncated: upstreamTruncated || sorted.length > WORKSPACE_INDEX_MAX_ENTRIES,
  };
}

const rgScopeArgs = (root: string, gitTopLevel: string | undefined) =>
  gitTopLevel === undefined
    ? ["--no-require-git", "--no-ignore-parent"]
    : gitTopLevel === root
      ? ["--no-ignore-parent"]
      : [];

function* collectListedContext(
  env: IndexEnv,
  listedFiles: ReadonlyArray<string>,
  useGitIgnore: boolean,
) {
  const ignoreState = useGitIgnore
    ? yield* loadGitIgnoreState(env)
    : { ignored: new Set<string>(), rawIgnoredEntries: [] as string[] };
  const traversed = yield* traverseDirectories(env, {
    knownDirs: collectKnownDirs(listedFiles),
    ignoredPaths: ignoreState.ignored,
    collectFiles: false,
  });
  const validSymlinks = yield* filterSymlinks(
    env,
    traversed.scanned,
    traversed.ignoreFiles,
    ignoreState.ignored,
  );
  return { ...traversed, ignoredPaths: ignoreState.ignored, ...ignoreState, validSymlinks };
}

function finishListedEntries(
  files: ReadonlyArray<string>,
  ctx: {
    readonly validSymlinks: ReadonlyArray<ProjectEntry>;
    readonly extraDirs: ReadonlyArray<string>;
  },
  extraEntries: ReadonlyArray<ProjectEntry>,
  truncated: boolean,
) {
  return finalizeEntries(
    [
      ...files.map((p): ProjectEntry => ({ path: p, kind: "file" })),
      ...extraEntries,
      ...ctx.validSymlinks,
      ...ctx.extraDirs.map((dir): ProjectEntry => ({ path: dir, kind: "directory" })),
    ],
    truncated,
  );
}

const loadWithRipgrep = Effect.fn("WorkspaceSearchIndex.loadWithRipgrep")(function* (
  env: IndexEnv,
  rgPath: string,
  gitTopLevel: string | undefined,
) {
  const res = yield* runCommand(
    env,
    "WorkspaceSearchIndex.rgFiles",
    rgPath,
    ["--files", "--null", ...RG_BASE_ARGS, ...rgScopeArgs(env.root, gitTopLevel), "--", "."],
    { maxOutputBytes: RG_FILES_MAX_OUTPUT_BYTES },
  );
  if (Option.isNone(res) || (res.value.exitCode > 1 && res.value.stdout.length === 0))
    return Option.none();
  const preliminary = splitNullRecords(res.value.stdout, res.value.stdoutTruncated).flatMap(
    (raw) => {
      const rel = raw ? normalizeRelOutput(raw, env.hostIsWindows) : "";
      return rel && !rel.startsWith("..") && !hasDotGit(rel) ? [rel] : [];
    },
  );
  const ctx = yield* collectListedContext(env, preliminary, gitTopLevel !== undefined);
  const files = preliminary.filter(
    (rel) => !isIgnoredPath(ctx.ignoredPaths, rel, env.hostIsWindows),
  );
  return Option.some(finishListedEntries(files, ctx, [], res.value.stdoutTruncated));
});

function* listGitRepoPaths(env: IndexEnv, repoCwd: string, prefix: string) {
  const [listed, cachedIgnored] = yield* Effect.all([
    runGit(
      env,
      "WorkspaceSearchIndex.gitLsFiles",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      {
        repoCwd,
        maxOutputBytes: RG_FILES_MAX_OUTPUT_BYTES,
      },
    ),
    runGit(
      env,
      "WorkspaceSearchIndex.gitLsFilesCachedIgnored",
      ["ls-files", "-z", "--cached", "--ignored", "--exclude-standard"],
      {
        repoCwd,
        timeoutMs: 10_000,
      },
    ),
  ]);
  if (Option.isNone(listed) || listed.value.exitCode !== 0) return Option.none();
  const trackedIgnored = new Set(
    Option.isSome(cachedIgnored) && cachedIgnored.value.exitCode === 0
      ? splitNullRecords(cachedIgnored.value.stdout, false)
          .filter(Boolean)
          .map((p) => toPosixPath(p, env.hostIsWindows))
      : [],
  );
  const files = splitNullRecords(listed.value.stdout, listed.value.stdoutTruncated).flatMap(
    (raw) => {
      const rel = raw ? toPosixPath(raw, env.hostIsWindows) : "";
      return rel && !rel.startsWith("..") && !hasDotGit(rel) && !trackedIgnored.has(rel)
        ? [prefix ? `${prefix}/${rel}` : rel]
        : [];
    },
  );
  return Option.some({ files, truncated: listed.value.stdoutTruncated });
}

const loadWithGit = Effect.fn("WorkspaceSearchIndex.loadWithGit")(function* (env: IndexEnv) {
  const listed = yield* listGitRepoPaths(env, env.cwd, "");
  if (Option.isNone(listed)) return Option.none();
  const ctx = yield* collectListedContext(env, listed.value.files, true);
  const linkPaths = new Set(ctx.scanned.flatMap((dir) => dir.linkPaths));
  const directorySet = new Set([
    ...ctx.scanned.flatMap((dir) => dir.subdirectories),
    ...ctx.extraDirs,
  ]);

  const nestedRepoFiles: string[] = [];
  let nestedTruncated = false;
  for (const dir of ctx.scanned) {
    if (!dir.isRepository || dir.directory === "") continue;
    const sub = yield* listGitRepoPaths(env, env.path.join(env.cwd, dir.directory), dir.directory);
    if (Option.isSome(sub)) {
      nestedRepoFiles.push(...sub.value.files);
      if (sub.value.truncated) nestedTruncated = true;
    }
  }

  const reIncludedEntries: ProjectEntry[] = [];
  if (ctx.scanned.some((dir) => dir.hasNegatedIgnore)) {
    const reincludedRoots: string[] = [];
    for (const rawEntry of ctx.rawIgnoredEntries) {
      const trimmed = rawEntry.replace(/\/$/, "");
      const isDir = rawEntry.endsWith("/");
      if (decideByIgnoreStack(ctx.ignoreFiles, trimmed, isDir) !== "included") continue;
      if (isDir) reincludedRoots.push(trimmed);
      reIncludedEntries.push({ path: trimmed, kind: isDir ? "directory" : "file" });
    }
    if (reincludedRoots.length > 0) {
      const reIncluded = yield* traverseDirectories(env, {
        seedDirectories: reincludedRoots,
        initialIgnoreFiles: ctx.ignoreFiles,
        initialGitignoreFiles: ctx.gitignoreFiles,
        collectFiles: true,
      });
      reIncludedEntries.push(...reIncluded.entries);
    }
  }

  const files = [...listed.value.files, ...nestedRepoFiles].filter(
    (p) =>
      !linkPaths.has(p) && !directorySet.has(p) && !isExcludedByIgnoreStack(ctx.ignoreFiles, p),
  );
  return Option.some(
    finishListedEntries(files, ctx, reIncludedEntries, listed.value.truncated || nestedTruncated),
  );
});

const runContentQueryWithFallback = function* <E>(
  useRegex: boolean,
  run: (regexMode: boolean) => Effect.Effect<Option.Option<VcsProcess.VcsProcessOutput>, E>,
  isSyntaxError: (res: VcsProcess.VcsProcessOutput) => boolean,
  unsupportedRegex: RegExp,
) {
  let result = yield* run(useRegex);
  if (Option.isNone(result)) return Option.none();
  let regexMode = useRegex;
  let regexFallbackError: string | undefined;
  if (useRegex && isSyntaxError(result.value)) {
    if (unsupportedRegex.test(result.value.stderr)) return Option.none();
    regexFallbackError = result.value.stderr.trim().split("\n")[0] || "Invalid regex";
    regexMode = false;
    result = yield* run(false);
    if (Option.isNone(result)) return Option.none();
  }
  return Option.some({ result: result.value, regexMode, regexFallbackError });
};

function contentPrefilterFlags(input: ContentSearchInput) {
  return [
    ...(input.wholeWord && !input.useRegex && ASCII_WORD.test(input.query) ? ["-w"] : []),
    ...(["-e", input.query, "--", "."] as const),
  ];
}

const searchContentsWithRipgrep = Effect.fn("WorkspaceSearchIndex.searchContentsWithRipgrep")(
  function* (
    env: IndexEnv,
    rgPath: string,
    gitTopLevel: string | undefined,
    input: ContentSearchInput,
  ) {
    const queried = yield* runContentQueryWithFallback(
      input.useRegex,
      (regexMode) =>
        runCommand(
          env,
          "WorkspaceSearchIndex.rgJson",
          rgPath,
          [
            "--json",
            ...RG_BASE_ARGS,
            "--max-count",
            String(CONTENT_SEARCH_MAX_MATCHES_PER_FILE),
            "--max-filesize",
            "4M",
            ...rgScopeArgs(env.root, gitTopLevel),
            input.caseSensitive ? "--case-sensitive" : "--ignore-case",
            ...(regexMode ? [] : ["-F"]),
            ...contentPrefilterFlags(input),
          ],
          { maxOutputBytes: RG_JSON_MAX_OUTPUT_BYTES },
        ),
      (res) => res.exitCode === 2 && res.stdout.trim() === "",
      /look-around|backreference|PCRE2/i,
    );
    if (Option.isNone(queried)) return Option.none();
    const { result, regexFallbackError } = queried.value;
    if (result.exitCode > 1 && result.stdout.length === 0) return Option.none();

    const ignoredPaths =
      gitTopLevel !== undefined ? (yield* loadGitIgnoreState(env)).ignored : new Set<string>();
    const lines = result.stdout.split("\n");
    if (result.stdoutTruncated || lines.at(-1) === "") lines.pop();
    const matches: ContentMatch[] = [];
    for (const rawJsonLine of lines) {
      if (!rawJsonLine) continue;
      const decoded = decodeRgJsonLine(rawJsonLine);
      if (Option.isNone(decoded) || decoded.value.type !== "match") continue;
      const data = decoded.value.data;
      const rawPath = decodeRgField(data?.path);
      const rawLine = decodeRgField(data?.lines);
      const lineNumber = data?.line_number;
      const rel = rawPath ? normalizeRelOutput(rawPath, env.hostIsWindows) : "";
      if (
        !rel ||
        rawLine === undefined ||
        !lineNumber ||
        lineNumber < 1 ||
        rel.startsWith("..") ||
        isIgnoredPath(ignoredPaths, rel, env.hostIsWindows)
      )
        continue;
      const cleanLine = rawLine.replace(/\r?\n$/, "");
      const byteRanges = (data?.submatches ?? []).map((m) => [m.start, m.end] as const);
      const finalized = finalizeContentLineMatch(
        rel,
        lineNumber,
        cleanLine,
        mapContentMatchRanges(cleanLine, byteRanges),
        input.wholeWord,
      );
      if (finalized && matches.push(finalized) > input.limit) break;
    }
    return Option.some(
      buildContentSearchResult(matches, input.limit, result.stdoutTruncated, regexFallbackError),
    );
  },
);

const searchContentsWithGit = Effect.fn("WorkspaceSearchIndex.searchContentsWithGit")(function* (
  env: IndexEnv,
  input: ContentSearchInput,
) {
  const runGrep = (regexMode: boolean, onlyMatching: boolean) =>
    runGit(env, "WorkspaceSearchIndex.gitGrep", [
      ...GIT_GREP_ARGS,
      ...(onlyMatching ? ["-o", "--column"] : []),
      ...(!input.caseSensitive ? ["-i"] : []),
      regexMode ? "-P" : "-F",
      ...contentPrefilterFlags(input),
    ]);
  const queried = yield* runContentQueryWithFallback(
    input.useRegex,
    (rm) => runGrep(rm, false),
    (r) => r.exitCode === 128,
    /USE_LIBPCRE|Perl-compatible/i,
  );
  if (Option.isNone(queried)) return Option.none();
  const { result, regexMode, regexFallbackError } = queried.value;
  if (result.exitCode > 1) return Option.none();

  const regexMatches = new Map<string, { readonly column: number; readonly texts: string[] }>();
  let rangesTruncated = false;
  if (regexMode) {
    const ranges = yield* runGrep(true, true);
    if (Option.isNone(ranges) || ranges.value.exitCode > 1) return Option.none();
    rangesTruncated = ranges.value.stdoutTruncated;
    if (ranges.value.exitCode === 0) {
      for (const [rel, lineNumber, column, text] of parseGitGrepRecords(
        ranges.value.stdout,
        4,
        ranges.value.stdoutTruncated,
      )) {
        const key = `${rel!}\0${lineNumber!}`;
        const existing = regexMatches.get(key);
        if (existing) existing.texts.push(text!);
        else regexMatches.set(key, { column: Number(column), texts: [text!] });
      }
    }
  }
  const literalRegex = regexMode
    ? undefined
    : compilePlainRegex(input.query, input.caseSensitive).regex;
  const { isExcluded } = makeLazyIgnoreDecider(env);
  const matches: ContentMatch[] = [];
  let rangesCutOff = false;
  for (const [rel, lineNumber, rawLine] of parseGitGrepRecords(
    result.stdout,
    3,
    result.stdoutTruncated,
  )) {
    if (rel!.startsWith("..") || (yield* isExcluded(rel!))) continue;
    const key = `${rel!}\0${lineNumber!}`;
    if (rangesTruncated && !regexMatches.has(key)) {
      rangesCutOff = true;
      break;
    }
    const cleanLine = rawLine!.endsWith("\r") ? rawLine!.slice(0, -1) : rawLine!;
    const rawRanges = literalRegex
      ? findRegexMatchRanges(cleanLine, literalRegex)
      : mapContentMatchRanges(cleanLine, locateRegexMatches(cleanLine, regexMatches.get(key)));
    const finalized = finalizeContentLineMatch(
      rel!,
      Number(lineNumber),
      cleanLine,
      rawRanges,
      input.wholeWord,
    );
    if (finalized && matches.push(finalized) > input.limit) break;
  }
  return Option.some(
    buildContentSearchResult(
      matches,
      input.limit,
      result.stdoutTruncated || rangesCutOff,
      regexFallbackError,
    ),
  );
});

const searchContentsWithPlainScan = Effect.fn("WorkspaceSearchIndex.searchContentsWithPlainScan")(
  function* (env: IndexEnv, input: ContentSearchInput) {
    if (!input.query) return buildContentSearchResult([], input.limit, false);
    const plainTree = yield* traverseDirectories(env, { collectFiles: true });
    const filePaths = plainTree.entries
      .filter((e) => e.kind === "file")
      .map((e) => e.path)
      .toSorted((a, b) => a.localeCompare(b));
    const { regex, regexFallbackError } = compilePlainRegex(
      input.query,
      input.caseSensitive,
      input.useRegex,
    );
    const matches: ContentMatch[] = [];
    for (let offset = 0; offset < filePaths.length; offset += CONTENT_SCAN_CONCURRENCY) {
      const batchResults = yield* Effect.promise(() =>
        Promise.all(
          filePaths
            .slice(offset, offset + CONTENT_SCAN_CONCURRENCY)
            .map((rel) =>
              scanFileForContentMatches(
                env.path.join(env.cwd, rel),
                rel,
                regex,
                input.wholeWord,
                CONTENT_SEARCH_MAX_MATCHES_PER_FILE,
              ),
            ),
        ),
      );
      for (const match of batchResults.flat()) {
        if (matches.push(match) > input.limit)
          return buildContentSearchResult(matches, input.limit, true, regexFallbackError);
      }
    }
    return buildContentSearchResult(matches, input.limit, plainTree.truncated, regexFallbackError);
  },
);

const runTiered = function* <T, E>(
  env: IndexEnv,
  tiers: {
    readonly onRg: (
      rgPath: string,
      gitTopLevel: string | undefined,
    ) => Effect.Effect<Option.Option<T>, E>;
    readonly onGit: () => Effect.Effect<Option.Option<T>, E>;
    readonly onPlain: () => Effect.Effect<T, E>;
  },
) {
  const rgPath = yield* resolveBinary(env, "rg");
  const gitTopLevel = yield* detectGitTopLevel(env);
  if (rgPath !== null) {
    const rgResult = yield* tiers.onRg(rgPath, gitTopLevel);
    if (Option.isSome(rgResult)) return rgResult.value;
  }
  if (gitTopLevel !== undefined) {
    const gitResult = yield* tiers.onGit();
    if (Option.isSome(gitResult)) return gitResult.value;
  }
  return yield* tiers.onPlain();
};

export const make = Effect.fn("WorkspaceSearchIndex.make")(function* (
  cwd: string,
  variant: WorkspaceSearchIndexVariant = "paths",
) {
  if (yield* RuntimePolicy.isProjectlessCwd(cwd)) {
    return yield* new WorkspaceSearchIndexCreateFailed({
      cwd,
      reason: "Workspace search index is disabled for projectless workspaces.",
    });
  }
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostIsWindows = yield* HostProcess.isWindows;
  const envVars = yield* HostProcess.Environment;
  const hostHome = yield* HostProcess.HomeDirectory;
  const homeRaw = (hostIsWindows ? envVars.USERPROFILE : envVars.HOME)?.trim() || hostHome.trim();
  const resolvedCwd = path.resolve(cwd);
  const resolveReal = (p: string) => fileSystem.realPath(p).pipe(Effect.orElseSucceed(() => p));
  const root = yield* resolveReal(resolvedCwd);
  const homeReal = homeRaw ? yield* resolveReal(path.resolve(homeRaw)) : undefined;
  if (
    root === path.parse(root).root ||
    (homeReal !== undefined && (root === homeReal || resolvedCwd === path.resolve(homeRaw)))
  ) {
    return yield* new WorkspaceSearchIndexCreateFailed({
      cwd,
      reason: "Refusing to index a workspace rooted at the home directory or filesystem root.",
    });
  }

  const env: IndexEnv = {
    fileSystem,
    path,
    cwd,
    root,
    hostIsWindows,
    vcsProcess: yield* VcsProcess.VcsProcess,
  };
  type PathSnapshot = {
    readonly entries: ReadonlyArray<ProjectEntry>;
    readonly truncated: boolean;
    readonly loadedAtMs: number;
  };
  let cachedSnapshot: PathSnapshot | undefined;
  let pendingSnapshot: Deferred.Deferred<void, WorkspaceSearchIndexSearchFailed> | undefined;
  let snapshotEpoch = 0;
  const indexScope = yield* Effect.scope;

  const getPathSnapshot = function* (queryLength: number, pageSize: number) {
    while (true) {
      const now = yield* Clock.currentTimeMillis;
      if (cachedSnapshot !== undefined && now - cachedSnapshot.loadedAtMs < PATHS_CACHE_TTL_MS)
        return cachedSnapshot;
      // A refresh can invalidate a scan before or after any caller joins it.
      // Completion only wakes readers; only the current epoch populates the cache.
      if (pendingSnapshot !== undefined) {
        yield* Deferred.await(pendingSnapshot);
        continue;
      }
      const startEpoch = snapshotEpoch;
      const deferred = yield* Deferred.make<void, WorkspaceSearchIndexSearchFailed>();
      pendingSnapshot = deferred;
      yield* Effect.gen(function* () {
        const result = yield* runTiered(env, {
          onRg: (rgPath, gitTopLevel) => loadWithRipgrep(env, rgPath, gitTopLevel),
          onGit: () => loadWithGit(env),
          onPlain: () =>
            traverseDirectories(env, { collectFiles: true }).pipe(
              Effect.map((r) => finalizeEntries(r.entries, r.truncated)),
            ),
        });
        const loadedAtMs = yield* Clock.currentTimeMillis;
        if (snapshotEpoch === startEpoch) cachedSnapshot = { ...result, loadedAtMs };
      }).pipe(
        Effect.mapError(
          (cause) =>
            new WorkspaceSearchIndexSearchFailed({
              cwd,
              queryLength,
              pageSize,
              reason: "Failed to scan workspace entries.",
              cause,
            }),
        ),
        Effect.onExit((exit) => {
          pendingSnapshot = undefined;
          return Deferred.done(deferred, exit);
        }),
        Effect.forkIn(indexScope),
      );
      yield* Deferred.await(deferred);
    }
  };

  return WorkspaceSearchIndex.of({
    refresh: Effect.fn("WorkspaceSearchIndex.refresh")(function* () {
      yield* Effect.sync(() => {
        snapshotEpoch += 1;
        cachedSnapshot = undefined;
      });
    }),
    list: Effect.fn("WorkspaceSearchIndex.list")(function* () {
      const snapshot = yield* getPathSnapshot(0, WORKSPACE_INDEX_MAX_ENTRIES);
      return { entries: [...snapshot.entries], truncated: snapshot.truncated };
    }),
    search: Effect.fn("WorkspaceSearchIndex.search")(function* (rawQuery, limit, kind, imageOnly) {
      const snapshot = yield* getPathSnapshot(rawQuery.length, limit);
      return filterAndRankEntries(
        snapshot.entries,
        snapshot.truncated,
        rawQuery,
        limit,
        kind,
        imageOnly,
      );
    }),
    searchContents: Effect.fn("WorkspaceSearchIndex.searchContents")(function* (input) {
      void variant;
      return yield* runTiered(env, {
        onRg: (rgPath, gitTopLevel) => searchContentsWithRipgrep(env, rgPath, gitTopLevel, input),
        onGit: () => searchContentsWithGit(env, input),
        onPlain: () => searchContentsWithPlainScan(env, input),
      });
    }),
  });
});

export const WORKSPACE_SEARCH_INDEX_VARIANTS = ["paths", "content"] as const;
export type WorkspaceSearchIndexVariant = (typeof WORKSPACE_SEARCH_INDEX_VARIANTS)[number];

export const workspaceSearchIndexKey = (cwd: string, variant: WorkspaceSearchIndexVariant) =>
  `${variant}\n${cwd}`;

/** @public */
export const layer = (key: string) => {
  const sep = key.indexOf("\n");
  return Layer.effect(
    WorkspaceSearchIndex,
    make(key.slice(sep + 1), key.slice(0, sep) as WorkspaceSearchIndexVariant),
  );
};

export class WorkspaceSearchIndexMap extends LayerMap.Service<WorkspaceSearchIndexMap>()(
  "@exodus/server/workspace/files/fs/WorkspaceSearchIndex/WorkspaceSearchIndexMap",
  {
    lookup: layer,
    idleTimeToLive: WORKSPACE_INDEX_IDLE_TTL,
  },
) {}
