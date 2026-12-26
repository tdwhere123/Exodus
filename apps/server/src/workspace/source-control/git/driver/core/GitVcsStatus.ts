import * as Cache from "effect/Cache";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { GitCommandError } from "@exodus/contracts/workspace";
import { gitCommandContext } from "../../admission/gitResourceAdmission.ts";
import * as GitVcsDriver from "../GitVcsDriverContract.ts";
import {
  branchNameFromHeadRef,
  isMissingGitCwdError,
  isNonRepositoryGitStderr,
  isUnbornHeadStderr,
} from "./GitVcsExecFailure.ts";
import {
  REVIEW_METADATA_MAX_OUTPUT_BYTES,
  type GitVcsExec,
  type GitVcsRepositoryPaths,
} from "./GitVcsExec.ts";
import { worktreeStateDigests } from "./review/gitWorktreeFileState.ts";

const REPOSITORY_PATHS_CACHE_CAPACITY = 2_048;
const REPOSITORY_PATHS_CACHE_TTL = Duration.minutes(10);
const REPOSITORY_PATHS_REFRESH_COALESCE_TTL = Duration.seconds(5);
const NON_REPOSITORY_PATHS_CACHE_TTL = Duration.seconds(1);
const STATUS_DEFAULT_BRANCH_CACHE_TTL = Duration.minutes(5);
const STATUS_ORIGIN_EXISTS_CACHE_TTL = Duration.minutes(5);
const NON_REPOSITORY_STATUS_DETAILS = Object.freeze<GitVcsDriver.GitStatusDetails>({
  isRepo: false,
  hasOriginRemote: false,
  isDefaultBranch: false,
  branch: null,
  upstreamRef: null,
  hasWorkingTreeChanges: false,
  workingTree: { files: [], insertions: 0, deletions: 0 },
  hasUpstream: false,
  aheadCount: 0,
  behindCount: 0,
  aheadOfDefaultCount: 0,
});
function parseBranchAb(value: string): { ahead: number; behind: number } {
  const match = value.match(/^\+(\d+)\s+-(\d+)$/);
  if (!match) return { ahead: 0, behind: 0 };
  return {
    ahead: Number(match[1] ?? "0"),
    behind: Number(match[2] ?? "0"),
  };
}
const PORCELAIN_V2_FIELDS_BEFORE_PATH: Record<string, number> = {
  "1": 8,
  "2": 9,
  u: 10,
  "?": 1,
};

function parsePorcelainPath(record: string): string | null {
  const fieldsBeforePath = PORCELAIN_V2_FIELDS_BEFORE_PATH[record[0] ?? ""];
  if (fieldsBeforePath === undefined) return null;
  const filePath = record.split(" ").slice(fieldsBeforePath).join(" ");
  return filePath.length > 0 ? filePath : null;
}

type WorkingTreeFile = GitVcsDriver.GitStatusDetails["workingTree"]["files"][number];
type WorkingTreeFileFlags = Omit<WorkingTreeFile, "path" | "insertions" | "deletions">;

function workingTreeFileFlags(record: string, oldPath?: string): WorkingTreeFileFlags {
  const xy = record.slice(2, 4);
  const untracked = record.startsWith("? ");
  const conflicted = record.startsWith("u ");
  let status: NonNullable<WorkingTreeFile["status"]> = "modified";
  if (conflicted) status = "conflicted";
  else if (untracked) status = "untracked";
  else if (xy.includes("R")) status = "renamed";
  else if (xy.includes("D")) status = "deleted";
  else if (xy.includes("A") || xy.includes("C")) status = "added";
  return {
    staged: !untracked && xy[0] !== "." && xy[0] !== "?",
    unstaged: untracked || xy[1] !== ".",
    untracked,
    conflicted,
    status,
    ...(status === "renamed" && oldPath ? { oldPath } : {}),
  };
}
const UNTRACKED_FILES_SHOWN_CONFIG_VALUES = new Set(["normal", "all", "true", "yes", "on", "1"]);
function untrackedFilesHiddenByConfig(value: string | null): boolean {
  return value !== null && !UNTRACKED_FILES_SHOWN_CONFIG_VALUES.has(value.toLowerCase());
}

export interface GitVcsStatusDeps {
  readonly exec: GitVcsExec;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly digest: Digest.Digest["Service"];
  readonly readConfigValue: GitVcsDriver.GitVcsDriver["Service"]["readConfigValue"];
  readonly currentListRefsGeneration: (gitCommonDir: string) => number;
  readonly parseReviewNumstat: (
    stdout: string,
  ) => import("@exodus/contracts/workspace").ReviewDiffFileStat[];
  readonly readEmptyTreeHash: (cwd: string) => Effect.Effect<string, GitCommandError, never>;
  readonly listRemoteNames: (
    cwd: string,
    gitDirArgs?: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>, GitCommandError, never>;
  readonly resolvePrimaryDefaultBranchName: (
    cwd: string,
    gitDirArgs?: ReadonlyArray<string>,
  ) => Effect.Effect<string | null, GitCommandError, never>;
  readonly computeAheadCountAgainstBase: (
    cwd: string,
    refName: string,
  ) => Effect.Effect<number, GitCommandError, never>;
  readonly readBranchChangeTotals: (
    cwd: string,
    branch: string | null,
    options?: {
      readonly untrackedRoots: ReadonlyArray<string>;
      readonly headOid: string | null;
      readonly indexPath?: string;
    },
  ) => Effect.Effect<GitVcsDriver.GitStatusDetails["branchChanges"], GitCommandError, never>;
  readonly refreshStatusUpstreamIfStale: (
    cwd: string,
    knownHeadRef?: string,
  ) => Effect.Effect<string | undefined, GitCommandError, never>;
  readonly readStatusDetailsRemote: (
    cwd: string,
    refreshUpstream: boolean,
    includeAheadOfDefault: boolean,
  ) => Effect.Effect<GitVcsDriver.GitRemoteStatusDetails, GitCommandError, never>;
}

export const makeGitVcsStatus = Effect.fn("makeGitVcsStatus")(function* (deps: GitVcsStatusDeps) {
  const {
    exec,
    fileSystem,
    path,
    digest,
    readConfigValue,
    currentListRefsGeneration,
    parseReviewNumstat,
    readEmptyTreeHash,
    listRemoteNames,
    resolvePrimaryDefaultBranchName,
    computeAheadCountAgainstBase,
    readBranchChangeTotals,
    refreshStatusUpstreamIfStale,
    readStatusDetailsRemote,
  } = deps;
  const { executeGit, executeGitWithStableDiagnostics } = exec;

  const resolveGitCommonDirOutput = Effect.fn("resolveGitCommonDirOutput")(function* (
    cwd: string,
    commonDirOutput: string,
  ) {
    // Git reports relative paths from the physical cwd, which can differ from a symlink.
    const physicalCwd = yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
    const resolvedGitCommonDir = path.isAbsolute(commonDirOutput)
      ? path.normalize(commonDirOutput)
      : path.resolve(physicalCwd, commonDirOutput);
    return yield* fileSystem
      .realPath(resolvedGitCommonDir)
      .pipe(Effect.orElseSucceed(() => resolvedGitCommonDir));
  });

  const readGitCommonDir = Effect.fn("readGitCommonDir")(function* (cwd: string) {
    const commonDirResult = yield* executeGitWithStableDiagnostics(
      "GitVcsDriver.resolveRepositoryPaths.commonDir",
      cwd,
      ["rev-parse", "--git-common-dir"],
      {
        timeoutMs: 5_000,
        allowNonZeroExit: true,
      },
    );
    if (commonDirResult.exitCode !== 0) {
      const stderr = commonDirResult.stderr.trim();
      if (isNonRepositoryGitStderr(stderr)) {
        return null;
      }
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.resolveRepositoryPaths.commonDir",
          cwd,
          args: ["rev-parse", "--git-common-dir"],
        }),
        detail: "Failed to resolve the Git common directory.",
        exitCode: commonDirResult.exitCode,
        stdoutLength: commonDirResult.stdout.length,
        stderrLength: commonDirResult.stderr.length,
      });
    }

    return yield* resolveGitCommonDirOutput(cwd, commonDirResult.stdout.replace(/\n$/, ""));
  });

  const normalizeWorktreeRootOutput = (cwd: string, output: string) =>
    output.length > 0
      ? path.normalize(path.isAbsolute(output) ? output : path.resolve(cwd, output))
      : null;

  const readWorktreeRoot = Effect.fn("readWorktreeRoot")(function* (cwd: string) {
    const result = yield* executeGit(
      "GitVcsDriver.resolveRepositoryPaths.worktreeRoot",
      cwd,
      ["rev-parse", "--show-toplevel"],
      {
        timeoutMs: 5_000,
        allowNonZeroExit: true,
      },
    );
    // Git terminates --show-toplevel with exactly one "\n" on every platform (stdout is
    // binary mode on Windows). Whitespace before it belongs to the path and must survive,
    // because this root becomes the editor target for every repository-relative status path.
    const output = result.stdout.endsWith("\n") ? result.stdout.slice(0, -1) : result.stdout;
    return result.exitCode === 0 ? normalizeWorktreeRootOutput(cwd, output) : null;
  });

  const readCurrentBranch = (operation: string, cwd: string) =>
    executeGit(operation, cwd, ["symbolic-ref", "--quiet", "HEAD"], {
      timeoutMs: 5_000,
      allowNonZeroExit: true,
    }).pipe(
      Effect.map((result) => (result.exitCode === 0 ? branchNameFromHeadRef(result.stdout) : null)),
    );

  const resolveRepositoryPathsUncached = Effect.fn("resolveRepositoryPathsUncached")(function* (
    cwd: string,
  ) {
    const layout = yield* executeGitWithStableDiagnostics(
      "GitVcsDriver.resolveRepositoryPaths.layout",
      cwd,
      ["rev-parse", "--git-common-dir", "--show-toplevel"],
      { timeoutMs: 5_000, allowNonZeroExit: true },
    );
    // --show-toplevel fails outside a work tree (a bare repository), and a newline in either
    // path splits the output further; both fall back to separate reads.
    const fields = layout.stdout.replace(/\n$/, "").split("\n");
    const [commonDirOutput, worktreeRootOutput] =
      layout.exitCode === 0 && fields.length === 2 && fields.every((field) => field.length > 0)
        ? fields
        : [];
    const gitCommonDir =
      commonDirOutput === undefined
        ? yield* readGitCommonDir(cwd)
        : yield* resolveGitCommonDirOutput(cwd, commonDirOutput);
    if (gitCommonDir === null) return null;
    const worktreeRoot =
      worktreeRootOutput !== undefined
        ? normalizeWorktreeRootOutput(cwd, worktreeRootOutput)
        : layout.exitCode === 0
          ? yield* readWorktreeRoot(cwd)
          : null;
    // Git reports physical roots, so resolve project aliases before comparing.
    const isAtRepositoryRoot =
      worktreeRoot === null
        ? undefined
        : yield* fileSystem.realPath(cwd).pipe(
            Effect.map((physicalCwd) => path.relative(worktreeRoot, physicalCwd) === ""),
            Effect.orElseSucceed(() => undefined),
          );

    return {
      gitCommonDir,
      worktreeRoot,
      isAtRepositoryRoot,
    } satisfies GitVcsRepositoryPaths;
  });

  const repositoryPathsCache = yield* Cache.makeWith(
    (cwd: string) => resolveRepositoryPathsUncached(cwd),
    {
      capacity: REPOSITORY_PATHS_CACHE_CAPACITY,
      timeToLive: Exit.match({
        onSuccess: (repositoryPaths) =>
          repositoryPaths === null ? NON_REPOSITORY_PATHS_CACHE_TTL : REPOSITORY_PATHS_CACHE_TTL,
        onFailure: () => Duration.zero,
      }),
    },
  );
  const repositoryPathsRefreshCache = yield* Cache.makeWith(
    (cwd: string) =>
      Cache.invalidate(repositoryPathsCache, cwd).pipe(
        Effect.andThen(Cache.get(repositoryPathsCache, cwd)),
      ),
    {
      capacity: REPOSITORY_PATHS_CACHE_CAPACITY,
      timeToLive: Exit.match({
        onSuccess: (repositoryPaths) =>
          repositoryPaths === null
            ? NON_REPOSITORY_PATHS_CACHE_TTL
            : REPOSITORY_PATHS_REFRESH_COALESCE_TTL,
        onFailure: () => Duration.zero,
      }),
    },
  );
  const normalizeRepositoryPathsCacheKey = (cwd: string) => path.normalize(path.resolve(cwd));
  const resolveRepositoryPaths = (cwd: string, refresh = false) => {
    const cacheKey = normalizeRepositoryPathsCacheKey(cwd);
    return Cache.get(refresh ? repositoryPathsRefreshCache : repositoryPathsCache, cacheKey);
  };
  const defaultBranchCache = yield* Cache.makeWith(
    (gitCommonDir: string) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fetchCwd =
          path.basename(gitCommonDir) === ".git" ? path.dirname(gitCommonDir) : gitCommonDir;
        return yield* resolvePrimaryDefaultBranchName(fetchCwd, ["--git-dir", gitCommonDir]);
      }),
    {
      capacity: 2_048,
      timeToLive: Exit.match({
        onSuccess: () => STATUS_DEFAULT_BRANCH_CACHE_TTL,
        onFailure: () => Duration.zero,
      }),
    },
  );
  const primaryRemoteExistsCache = yield* Cache.makeWith(
    (gitCommonDir: string) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fetchCwd =
          path.basename(gitCommonDir) === ".git" ? path.dirname(gitCommonDir) : gitCommonDir;
        return yield* executeGit(
          "GitVcsDriver.statusDetails.primaryRemoteExists",
          fetchCwd,
          ["--git-dir", gitCommonDir, "remote"],
          { allowNonZeroExit: true },
        ).pipe(Effect.map((result) => result.exitCode === 0 && result.stdout.trim().length > 0));
      }),
    {
      capacity: 2_048,
      // A remote added outside T3 Code must show on the next status read, so only a hit is kept.
      timeToLive: Exit.match({
        onSuccess: (exists) => (exists ? STATUS_ORIGIN_EXISTS_CACHE_TTL : Duration.zero),
        onFailure: () => Duration.zero,
      }),
    },
  );
  const invalidateStatusStaticCaches = Effect.fn("GitVcsDriverCore.invalidateStatusStaticCaches")(
    function* (cwd: string, gitCommonDir?: string | null) {
      const commonDir =
        gitCommonDir === undefined
          ? yield* readGitCommonDir(cwd).pipe(
              Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
            )
          : gitCommonDir;
      const cacheKey = commonDir ?? normalizeRepositoryPathsCacheKey(cwd);
      yield* Cache.invalidate(defaultBranchCache, cacheKey);
      yield* Cache.invalidate(primaryRemoteExistsCache, cacheKey);
    },
  );

  const resolveGitCommonDir = Effect.fn("resolveGitCommonDir")(function* (cwd: string) {
    const repositoryPaths = yield* resolveRepositoryPaths(cwd);
    if (repositoryPaths !== null) {
      return repositoryPaths.gitCommonDir;
    }
    return yield* new GitCommandError({
      ...gitCommandContext({
        operation: "GitVcsDriver.resolveGitCommonDir",
        cwd,
        args: ["rev-parse", "--git-common-dir"],
      }),
      detail: "Cannot resolve a Git common directory outside a repository.",
    });
  });
  const readStatusDetailsLocal = Effect.fn("readStatusDetailsLocal")(function* (
    cwd: string,
    options?: GitVcsDriver.GitLocalStatusOptions,
  ) {
    const includeDivergence = options?.includeDivergence !== false;
    // Hidden untracked files could not be committed; `all` stays as configured.
    const untrackedFilesHidden = untrackedFilesHiddenByConfig(
      yield* readConfigValue(cwd, "status.showUntrackedFiles").pipe(
        Effect.orElseSucceed(() => null),
      ),
    );
    const statusArgs = [
      "status",
      "--porcelain=2",
      "--branch",
      "-z",
      ...(untrackedFilesHidden ? ["--untracked-files=normal"] : []),
      ...(includeDivergence ? [] : ["--no-ahead-behind"]),
    ];
    const readPaths = (...args: string[]) =>
      executeGitWithStableDiagnostics(
        "GitVcsDriver.statusDetails.indexPath",
        cwd,
        ["rev-parse", ...args],
        { allowNonZeroExit: true },
      ).pipe(
        Effect.catchTags({
          GitCommandError: (error) =>
            isMissingGitCwdError(error) ? Effect.succeed(null) : Effect.fail(error),
        }),
      );
    const paths = yield* readPaths(
      "--path-format=absolute",
      "--git-path",
      "index",
      "--git-common-dir",
      "--show-toplevel",
    );
    if (paths === null || (paths.exitCode !== 0 && isNonRepositoryGitStderr(paths.stderr))) {
      return NON_REPOSITORY_STATUS_DETAILS;
    }
    // Older Git may echo the flag. Newlines in paths also require the separate lookups.
    const fields = paths.stdout.replace(/\n$/, "").split("\n");
    const [index, commonDir, root] =
      paths.exitCode === 0 && fields.length === 3 && fields.every(path.isAbsolute) ? fields : [];
    const indexResult = index === undefined ? yield* readPaths("--git-path", "index") : undefined;
    if (indexResult === null) return NON_REPOSITORY_STATUS_DETAILS;
    const indexPath =
      index ?? (indexResult?.exitCode === 0 ? indexResult.stdout.replace(/\n$/, "") : undefined);
    if (indexPath) {
      const lockPath = `${path.resolve(cwd, indexPath)}.lock`;
      const lockError = new GitCommandError({
        operation: "GitVcsDriver.statusDetails.indexPath",
        command: "git",
        cwd,
        detail: "Git index is locked. Status will resume when the index lock is removed.",
      });
      // Status can succeed while locked, repeatedly running LFS clean filters without caching.
      if (
        yield* fileSystem.exists(lockPath).pipe(
          Effect.mapError(
            (cause) =>
              new GitCommandError({
                ...lockError,
                detail: "Failed to check the Git index lock.",
                cause,
              }),
          ),
        )
      ) {
        return yield* lockError;
      }
    }
    const repositoryPaths =
      commonDir && root
        ? {
            gitCommonDir: yield* fileSystem
              .realPath(commonDir)
              .pipe(Effect.orElseSucceed(() => path.normalize(commonDir))),
            worktreeRoot: path.normalize(root),
          }
        : yield* resolveRepositoryPaths(cwd).pipe(
            Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
          );
    const statusCacheKey = repositoryPaths?.gitCommonDir;
    const refsGeneration =
      statusCacheKey === undefined ? undefined : currentListRefsGeneration(statusCacheKey);
    const readStatus = executeGitWithStableDiagnostics(
      "GitVcsDriver.statusDetails.status",
      cwd,
      statusArgs,
      {
        allowNonZeroExit: true,
        maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES,
      },
    ).pipe(
      Effect.catchTags({
        GitCommandError: (error) =>
          isMissingGitCwdError(error) ? Effect.succeed(null) : Effect.fail(error),
      }),
    );
    // Porcelain diff rewrites indexes despite GIT_OPTIONAL_LOCKS=0; plumbing with -M preserves rename detection.
    const readNumstat = (ref: string) =>
      executeGitWithStableDiagnostics(
        "GitVcsDriver.statusDetails.numstat",
        cwd,
        ["diff-index", "-M", "--numstat", "-z", ref, "--"],
        { allowNonZeroExit: true, maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
      );
    // diff-index does not read status output, so both spawn together; a non-repository discards it.
    const [statusResult, numstatResult, [hasPrimaryRemote, defaultBranch]] = yield* Effect.all(
      [
        readStatus,
        readNumstat("HEAD").pipe(
          Effect.filterOrElse(
            (result) => result.exitCode === 0 || !isUnbornHeadStderr(result.stderr),
            () => Effect.flatMap(readEmptyTreeHash(cwd), readNumstat),
          ),
          Effect.flatMap((result) => {
            if (result.exitCode === 0) return Effect.succeed(parseReviewNumstat(result.stdout));
            return Effect.fail(
              new GitCommandError({
                ...gitCommandContext({
                  operation: "GitVcsDriver.statusDetails.numstat",
                  cwd,
                  args: ["diff-index", "-M", "--numstat", "-z", "HEAD", "--"],
                }),
                detail: "git diff-index HEAD --numstat failed.",
                exitCode: result.exitCode,
                stdoutLength: result.stdout.length,
                stderrLength: result.stderr.length,
              }),
            );
          }),
          Effect.result,
        ),
        (statusCacheKey
          ? Cache.get(primaryRemoteExistsCache, statusCacheKey)
          : listRemoteNames(cwd).pipe(Effect.map((remoteNames) => remoteNames.length > 0))
        ).pipe(
          Effect.orElseSucceed(() => false),
          Effect.flatMap((hasRemote) =>
            (hasRemote
              ? statusCacheKey
                ? Cache.get(defaultBranchCache, statusCacheKey)
                : resolvePrimaryDefaultBranchName(cwd)
              : Effect.succeed(null)
            ).pipe(
              Effect.orElseSucceed(() => null),
              Effect.map((defaultBranch) => [hasRemote, defaultBranch] as const),
            ),
          ),
        ),
      ],
      { concurrency: "unbounded" },
    );
    if (statusResult === null) {
      return NON_REPOSITORY_STATUS_DETAILS;
    }

    if (statusResult.exitCode !== 0) {
      if (isNonRepositoryGitStderr(statusResult.stderr)) {
        return NON_REPOSITORY_STATUS_DETAILS;
      }
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.statusDetails.status",
          cwd,
          args: statusArgs,
        }),
        detail: "Git status failed.",
        exitCode: statusResult.exitCode,
        stdoutLength: statusResult.stdout.length,
        stderrLength: statusResult.stderr.length,
      });
    }

    const numstatEntries = yield* Effect.fromResult(numstatResult);
    const statusStdout = statusResult.stdout;

    let refName: string | null = null;
    let upstreamRef: string | null = null;
    // Git omits branch.ab when the upstream ref is gone, e.g. deleted after its PR merged,
    // and also for an unborn HEAD, which can still track a fetched upstream.
    let upstreamRefExists = false;
    let isUnbornHead = false;
    let headOid: string | null = null;
    let aheadCount = 0;
    let behindCount = 0;
    let aheadOfDefaultCount = 0;
    let hasWorkingTreeChanges = false;
    const fileFlags = new Map<string, WorkingTreeFileFlags>();
    const untrackedRoots: string[] = [];

    const statusRecords = statusStdout.split("\0");
    for (let index = 0; index < statusRecords.length; index++) {
      const line = statusRecords[index]!;
      if (line === "# branch.oid (initial)") {
        isUnbornHead = true;
        continue;
      }
      if (line.startsWith("# branch.oid ")) {
        headOid = line.slice("# branch.oid ".length).trim();
        continue;
      }
      if (line.startsWith("# branch.head ")) {
        const value = line.slice("# branch.head ".length).trim();
        // `(unknown)` is printed while HEAD names no resolvable branch, e.g. mid-`git clone`.
        refName = value === "(detached)" || value === "(unknown)" ? null : value;
        continue;
      }
      if (line.startsWith("# branch.upstream ")) {
        const value = line.slice("# branch.upstream ".length).trim();
        upstreamRef = value.length > 0 ? value : null;
        continue;
      }
      if (line.startsWith("# branch.ab ")) {
        upstreamRefExists = true;
        if (includeDivergence) {
          const parsed = parseBranchAb(line.slice("# branch.ab ".length).trim());
          aheadCount = parsed.ahead;
          behindCount = parsed.behind;
        }
        continue;
      }
      const pathValue = parsePorcelainPath(line);
      const oldPath = line.startsWith("2 ") ? statusRecords[++index] : undefined;
      if (!pathValue) continue;
      hasWorkingTreeChanges = true;
      const flags = workingTreeFileFlags(line, oldPath);
      const previous = fileFlags.get(pathValue);
      if (flags.untracked) untrackedRoots.push(pathValue);
      // A staged deletion can share its path with an untracked replacement.
      fileFlags.set(
        pathValue,
        previous && flags.untracked ? { ...previous, unstaged: true, untracked: true } : flags,
      );
      // Keep the source of a rename selectable for existing partial-commit callers.
      if (flags.oldPath && !fileFlags.has(flags.oldPath)) {
        fileFlags.set(flags.oldPath, {
          staged: line[2] === "R",
          unstaged: line[3] === "R",
          untracked: false,
          conflicted: false,
          status: "deleted",
        });
      }
    }

    if (commonDir && root && repositoryPaths?.worktreeRoot) {
      const { gitCommonDir, worktreeRoot } = repositoryPaths;
      const cacheKey = normalizeRepositoryPathsCacheKey(cwd);
      if (!(yield* Cache.has(repositoryPathsCache, cacheKey))) {
        const isAtRepositoryRoot = yield* fileSystem.realPath(cwd).pipe(
          Effect.map((physicalCwd) => path.relative(worktreeRoot, physicalCwd) === ""),
          Effect.orElseSucceed(() => undefined),
        );
        if (
          currentListRefsGeneration(gitCommonDir) === refsGeneration &&
          !(yield* Cache.has(repositoryPathsCache, cacheKey))
        ) {
          yield* Cache.set(repositoryPathsCache, cacheKey, {
            gitCommonDir,
            worktreeRoot,
            isAtRepositoryRoot,
          });
        }
      }
    }

    if (!upstreamRefExists && !isUnbornHead) upstreamRef = null;

    const isDefaultBranch =
      refName !== null &&
      (refName === defaultBranch ||
        (defaultBranch === null && (refName === "main" || refName === "master")));
    const needsFallbackAhead = includeDivergence && !upstreamRef && refName !== null;
    const needsAheadOfDefault = includeDivergence && refName !== null && !isDefaultBranch;
    const [baseAheadCount, branchChanges] = yield* Effect.all(
      [
        refName !== null && (needsFallbackAhead || needsAheadOfDefault)
          ? computeAheadCountAgainstBase(cwd, refName).pipe(Effect.orElseSucceed(() => 0))
          : Effect.succeed(0),
        options?.includeBranchChanges
          ? readBranchChangeTotals(repositoryPaths?.worktreeRoot ?? cwd, refName, {
              untrackedRoots,
              headOid,
              ...(index ? { indexPath: index } : {}),
            }).pipe(Effect.orElseSucceed(() => undefined))
          : Effect.undefined,
      ],
      { concurrency: "unbounded" },
    );

    if (needsFallbackAhead) {
      aheadCount = baseAheadCount;
      behindCount = 0;
    }
    if (needsAheadOfDefault) {
      aheadOfDefaultCount = baseAheadCount;
    }

    const fileStatMap = new Map<string, { insertions: number; deletions: number }>();
    for (const entry of numstatEntries) {
      const stat = fileStatMap.get(entry.path) ?? { insertions: 0, deletions: 0 };
      stat.insertions += entry.additions;
      stat.deletions += entry.deletions;
      fileStatMap.set(entry.path, stat);
    }

    const stateDigests = yield* worktreeStateDigests(
      { fileSystem, path, digest, worktreeRoot: repositoryPaths?.worktreeRoot ?? cwd },
      statusStdout,
    );

    let insertions = 0;
    let deletions = 0;
    const files: WorkingTreeFile[] = Array.from(fileStatMap.entries()).map(([filePath, stat]) => {
      insertions += stat.insertions;
      deletions += stat.deletions;
      return {
        path: filePath,
        ...stat,
        ...fileFlags.get(filePath),
        stateDigest: stateDigests.get(filePath),
      };
    });

    for (const [filePath, flags] of fileFlags) {
      if (fileStatMap.has(filePath)) continue;
      files.push({
        path: filePath,
        insertions: 0,
        deletions: 0,
        ...flags,
        stateDigest: stateDigests.get(filePath),
      });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));

    return {
      isRepo: true,
      hasOriginRemote: hasPrimaryRemote,
      isDefaultBranch,
      branch: refName,
      upstreamRef,
      hasWorkingTreeChanges,
      workingTree: {
        ...(repositoryPaths?.worktreeRoot ? { rootPath: repositoryPaths.worktreeRoot } : {}),
        files,
        insertions,
        deletions,
      },
      ...(branchChanges ? { branchChanges } : {}),
      hasUpstream: upstreamRef !== null,
      aheadCount,
      behindCount,
      aheadOfDefaultCount,
    };
  });

  const statusDetailsLocal: GitVcsDriver.GitVcsDriver["Service"]["statusDetailsLocal"] = Effect.fn(
    "statusDetailsLocal",
  )(function* (cwd, options) {
    return yield* readStatusDetailsLocal(cwd, options);
  });

  const refreshStatusUpstream = (cwd: string) =>
    refreshStatusUpstreamIfStale(cwd).pipe(
      Effect.catchTags({
        GitCommandError: (error) =>
          isMissingGitCwdError(error) ? Effect.void : Effect.fail(error),
      }),
      Effect.ignoreCause({ log: true }),
    );

  const statusDetails: GitVcsDriver.GitVcsDriver["Service"]["statusDetails"] = Effect.fn(
    "statusDetails",
  )(function* (cwd) {
    yield* refreshStatusUpstream(cwd);
    return yield* readStatusDetailsLocal(cwd);
  });

  const statusDetailsRemote: GitVcsDriver.GitVcsDriver["Service"]["statusDetailsRemote"] =
    Effect.fn("statusDetailsRemote")(function* (cwd, options) {
      return yield* readStatusDetailsRemote(
        cwd,
        options?.refreshUpstream !== false,
        options?.includeAheadOfDefault !== false,
      );
    });

  const status: GitVcsDriver.GitVcsDriver["Service"]["status"] = (input) =>
    statusDetails(input.cwd).pipe(
      Effect.map((details) => ({
        isRepo: details.isRepo,
        hasPrimaryRemote: details.hasOriginRemote,
        isDefaultRef: details.isDefaultBranch,
        refName: details.branch,
        hasWorkingTreeChanges: details.hasWorkingTreeChanges,
        workingTree: details.workingTree,
        hasUpstream: details.hasUpstream,
        aheadCount: details.aheadCount,
        behindCount: details.behindCount,
        aheadOfDefaultCount: details.aheadOfDefaultCount,
        pr: null,
      })),
    );

  return {
    resolveRepositoryPaths,
    readGitCommonDir,
    readWorktreeRoot,
    readCurrentBranch,
    normalizeRepositoryPathsCacheKey,
    repositoryPathsCache,
    repositoryPathsRefreshCache,
    invalidateStatusStaticCaches,
    resolveGitCommonDir,
    readStatusDetailsLocal,
    statusDetailsLocal,
    refreshStatusUpstream,
    statusDetails,
    statusDetailsRemote,
    status,
    primaryRemoteExistsCached: (gitCommonDir: string) =>
      Cache.get(primaryRemoteExistsCache, gitCommonDir),
  };
});
