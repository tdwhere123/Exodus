// @effect-diagnostics nodeBuiltinImport:off - readdir with file types avoids per-child lstat and symlink TOCTOU escapes
import * as NodeFSP from "node:fs/promises";

import type { ProjectEntry } from "@exodus/contracts/workspace";
import { resolveCommandPath } from "@exodus/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { isWithinRoot } from "../../../../platform/filesystem/rootPath.ts";
import type * as VcsProcess from "../../../source-control/git/driver/VcsProcess.ts";
import { type IgnoreDecision, type IgnoreFile, parseIgnoreFile } from "../IgnorePatterns.ts";
import {
  WORKSPACE_INDEX_MAX_ENTRIES,
  collectKnownDirs,
  finalizeEntries,
  isWithinPrefix,
  parentPathOf,
  splitNullRecords,
  toPosixPath,
} from "./searchQueryMatching.ts";

const GIT_GREP_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
export const RG_FILES_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const TIER_PROCESS_TIMEOUT_MS = 30_000;
const SYMLINK_SCAN_CONCURRENCY = 16;
const GIT_READ_FLAGS = ["-c", "core.quotePath=false", "-c", "core.fsmonitor=false"] as const;
export const RG_BASE_ARGS = ["--no-config", "--hidden", "--glob", "!.git"] as const;
export const GIT_GREP_ARGS = [
  "grep",
  "--untracked",
  "--no-color",
  "-I",
  "-n",
  "-z",
  "-m",
  "100",
] as const;

export interface IndexEnv {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly cwd: string;
  readonly root: string;
  readonly hostIsWindows: boolean;
  readonly vcsProcess: VcsProcess.VcsProcess["Service"];
}

export type IgnoreStackEntry = { readonly directory: string; readonly file: IgnoreFile };

export interface ScannedDirectory {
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

export function decideByIgnoreStack(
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

export const isExcludedByIgnoreStack = (
  ignoreFiles: ReadonlyArray<IgnoreStackEntry>,
  relPath: string,
) =>
  relPath
    .split("/")
    .some(
      (_, i, segs) =>
        decideByIgnoreStack(ignoreFiles, segs.slice(0, i + 1).join("/"), i + 1 < segs.length) ===
        "ignored",
    );

export function isIgnoredPath(
  ignoredPaths: ReadonlySet<string>,
  rel: string,
  hostIsWindows: boolean,
) {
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

export const rgScopeArgs = (root: string, gitTopLevel: string | undefined) =>
  gitTopLevel === undefined
    ? ["--no-require-git", "--no-ignore-parent"]
    : gitTopLevel === root
      ? ["--no-ignore-parent"]
      : [];

export const runCommand = (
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

export const runGit = (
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

export const runTiered = function* <T, E>(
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

export function makeLazyIgnoreDecider(env: IndexEnv) {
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

export function* loadGitIgnoreState(env: IndexEnv) {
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

export const traverseDirectories = Effect.fn("WorkspaceSearchIndex.traverseDirectories")(function* (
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
      { concurrency: SYMLINK_SCAN_CONCURRENCY },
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

export function* collectListedContext(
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

export function finishListedEntries(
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
