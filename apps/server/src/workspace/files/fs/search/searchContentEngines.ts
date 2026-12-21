// @effect-diagnostics nodeBuiltinImport:off - O_NOFOLLOW avoids symlink TOCTOU escapes when reading files for plain content search
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import type { ProjectEntry, ProjectSearchContentsInput } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as VcsProcess from "../../../source-control/git/driver/VcsProcess.ts";
import {
  GIT_GREP_ARGS,
  RG_BASE_ARGS,
  RG_FILES_MAX_OUTPUT_BYTES,
  collectListedContext,
  decideByIgnoreStack,
  finishListedEntries,
  isExcludedByIgnoreStack,
  isIgnoredPath,
  loadGitIgnoreState,
  makeLazyIgnoreDecider,
  rgScopeArgs,
  runCommand,
  runGit,
  traverseDirectories,
  type IndexEnv,
} from "./searchDirectoryScan.ts";
import {
  buildContentSearchResult,
  compilePlainRegex,
  finalizeContentLineMatch,
  findRegexMatchRanges,
  hasDotGit,
  locateRegexMatches,
  mapContentMatchRanges,
  normalizeRelOutput,
  parseGitGrepRecords,
  splitNullRecords,
  toPosixPath,
  type ContentMatch,
} from "./searchQueryMatching.ts";

const CONTENT_SEARCH_MAX_MATCHES_PER_FILE = 100;
const CONTENT_SEARCH_MAX_FILE_BYTES = 4 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8 * 1024;
const CONTENT_SCAN_CONCURRENCY = 8;
const RG_JSON_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const NO_FOLLOW_FLAG = NodeFS.constants.O_NOFOLLOW ?? 0;
const ASCII_WORD = /^\w+$/;

type ContentSearchInput = Omit<ProjectSearchContentsInput, "cwd">;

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

export const loadWithRipgrep = Effect.fn("WorkspaceSearchIndex.loadWithRipgrep")(function* (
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
      { repoCwd, maxOutputBytes: RG_FILES_MAX_OUTPUT_BYTES },
    ),
    runGit(
      env,
      "WorkspaceSearchIndex.gitLsFilesCachedIgnored",
      ["ls-files", "-z", "--cached", "--ignored", "--exclude-standard"],
      { repoCwd, timeoutMs: 10_000 },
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

export const loadWithGit = Effect.fn("WorkspaceSearchIndex.loadWithGit")(function* (env: IndexEnv) {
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

export const searchContentsWithRipgrep = Effect.fn(
  "WorkspaceSearchIndex.searchContentsWithRipgrep",
)(function* (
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
});

export const searchContentsWithGit = Effect.fn("WorkspaceSearchIndex.searchContentsWithGit")(
  function* (env: IndexEnv, input: ContentSearchInput) {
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
  },
);

export const searchContentsWithPlainScan = Effect.fn(
  "WorkspaceSearchIndex.searchContentsWithPlainScan",
)(function* (env: IndexEnv, input: ContentSearchInput) {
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
});
