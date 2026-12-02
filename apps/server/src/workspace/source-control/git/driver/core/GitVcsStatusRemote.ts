import * as Cache from "effect/Cache";
import * as Data from "effect/Data";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { GitCommandError } from "@exodus/contracts/workspace";
import { parseRemoteNames, parseRemoteRefWithRemoteNames } from "../../status/remoteRefs.ts";
import { gitCommandContext } from "../../admission/gitResourceAdmission.ts";
import * as GitVcsDriver from "../GitVcsDriverContract.ts";
import {
  branchNameFromHeadRef,
  isMissingGitCwdError,
  isNonRepositoryGitStderr,
  isUnbornHeadStderr,
} from "./GitVcsExecFailure.ts";
import type { GitVcsExec, GitVcsRepositoryPaths } from "./GitVcsExec.ts";

export const branchBaseConfigKey = (branch: string) => `branch.${branch}.t3-merge-base`;
/**
 * Where T3 kept that record before it had a key of its own, for every host alike: the GitHub
 * CLI's key, which branches cut before then still carry instead.
 */
export const legacyBranchBaseConfigKey = (branch: string) => `branch.${branch}.gh-merge-base`;
// Differently named upstreams are bases, not publish targets; pushing HEAD there would write features to shared branches.
export const isAliasOfUpstreamHead = (branch: string, upstreamBranch: string, upstreamRef: string) =>
  branch === upstreamBranch ||
  (branch.endsWith(`/${upstreamBranch}`) && upstreamRef.endsWith(`/${branch}`));
const BASE_BRANCH_CACHE_TTL = Duration.minutes(5);
const DEFAULT_BASE_BRANCH_CANDIDATES = ["main", "master"] as const;
const NON_REPOSITORY_REMOTE_STATUS_DETAILS = Object.freeze<GitVcsDriver.GitRemoteStatusDetails>({
  isRepo: false,
  hasPrimaryRemote: false,
  defaultBranch: null,
  isDefaultBranch: false,
  branch: null,
  upstreamRef: null,
  hasUpstream: false,
  aheadCount: 0,
  behindCount: 0,
  aheadOfDefaultCount: 0,
});

class BaseBranchCacheKey extends Data.Class<{
  cwd: string;
  refName: string;
  allowRemoteOfCurrent: boolean;
  inputsStamp: string;
}> {}
function parseUpstreamRefWithRemoteNames(
  upstreamRef: string,
  remoteNames: ReadonlyArray<string>,
): { upstreamRef: string; remoteName: string; branchName: string } | null {
  const parsed = parseRemoteRefWithRemoteNames(upstreamRef, remoteNames);
  if (!parsed) {
    return null;
  }

  return {
    upstreamRef,
    remoteName: parsed.remoteName,
    branchName: parsed.branchName,
  };
}

function parseUpstreamRefByFirstSeparator(
  upstreamRef: string,
): { upstreamRef: string; remoteName: string; branchName: string } | null {
  const separatorIndex = upstreamRef.indexOf("/");
  if (separatorIndex <= 0 || separatorIndex === upstreamRef.length - 1) {
    return null;
  }

  const remoteName = upstreamRef.slice(0, separatorIndex).trim();
  const branchName = upstreamRef.slice(separatorIndex + 1).trim();
  if (remoteName.length === 0 || branchName.length === 0) {
    return null;
  }

  return {
    upstreamRef,
    remoteName,
    branchName,
  };
}
export interface GitVcsStatusRemoteDeps {
  readonly exec: GitVcsExec;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly automaticFetchInterval: Effect.Effect<Duration.Duration, never, never>;
  readonly resolveGitCommonDir: (cwd: string) => Effect.Effect<string, GitCommandError, never>;
  readonly resolveRepositoryPaths: (
    cwd: string,
    refresh?: boolean,
  ) => Effect.Effect<GitVcsRepositoryPaths | null, GitCommandError, never>;
  readonly readWorktreeRoot: (cwd: string) => Effect.Effect<string | null, GitCommandError, never>;
  readonly readCurrentBranch: (
    operation: string,
    cwd: string,
  ) => Effect.Effect<string | null, GitCommandError, never>;
  readonly readGitCommonDir: (cwd: string) => Effect.Effect<string | null, GitCommandError, never>;
  readonly readConfigValue: GitVcsDriver.GitVcsDriver["Service"]["readConfigValue"];
  readonly listRemoteNames: (
    cwd: string,
    gitDirArgs?: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>, GitCommandError, never>;
  readonly hasAnyRemote: (cwd: string) => Effect.Effect<boolean, GitCommandError, never>;
  readonly findPrimaryRemoteName: (cwd: string) => Effect.Effect<string | null, GitCommandError, never>;
  readonly resolvePrimaryDefaultBranchName: (
    cwd: string,
    gitDirArgs?: ReadonlyArray<string>,
  ) => Effect.Effect<string | null, GitCommandError, never>;
  readonly originRemoteExists: (cwd: string) => Effect.Effect<boolean, GitCommandError, never>;
  readonly refreshStatusRemote: (
    gitCommonDir: string,
    remoteName: string,
  ) => Effect.Effect<void, GitCommandError, never>;
  readonly readBranchBase: GitVcsDriver.GitVcsDriver["Service"]["readBranchBase"];
  readonly branchExists: (cwd: string, refName: string) => Effect.Effect<boolean, GitCommandError, never>;
  readonly resolveDefaultBranchName: (
    cwd: string,
    remoteName: string,
    gitDirArgs?: ReadonlyArray<string>,
  ) => Effect.Effect<string | null, GitCommandError, never>;
  readonly remoteBranchExists: GitVcsDriver.GitVcsDriver["Service"]["remoteBranchExists"];
  readonly normalizeRepositoryPathsCacheKey: (cwd: string) => string;
}

export const makeGitVcsStatusRemote = Effect.fn("makeGitVcsStatusRemote")(function* (
  deps: GitVcsStatusRemoteDeps,
) {
  const {
    exec,
    fileSystem,
    path,
    automaticFetchInterval,
    resolveGitCommonDir,
    resolveRepositoryPaths,
    readWorktreeRoot,
    readCurrentBranch,
    readGitCommonDir,
    readConfigValue,
    listRemoteNames,
    hasAnyRemote,
    findPrimaryRemoteName,
    resolvePrimaryDefaultBranchName,
    originRemoteExists,
    refreshStatusRemote,
    readBranchBase,
    branchExists,
    resolveDefaultBranchName,
    remoteBranchExists,
    normalizeRepositoryPathsCacheKey,
  } = deps;
  const digest = yield* Digest.Digest;
  const { executeGit, executeGitWithStableDiagnostics, runGit, runGitStdout } = exec;

  const readCurrentUpstreamRef = Effect.fn("readCurrentUpstreamRef")(function* (cwd: string) {
    const upstreamRef = yield* runGitStdout(
      "GitVcsDriver.resolveCurrentUpstream",
      cwd,
      ["rev-parse", "--symbolic-full-name", "@{upstream}"],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim().replace(/^refs\/(?:remotes|heads)\//, "")));

    if (upstreamRef.length === 0 || upstreamRef === "@{upstream}") {
      return null;
    }
    return upstreamRef;
  });

  const resolveCurrentUpstream = Effect.fn("resolveCurrentUpstream")(function* (
    cwd: string,
    knownUpstreamRef?: string,
  ) {
    const upstreamRef = knownUpstreamRef ?? (yield* readCurrentUpstreamRef(cwd));
    if (upstreamRef === null) {
      return null;
    }

    const remoteNames = yield* runGitStdout("GitVcsDriver.listRemoteNames", cwd, ["remote"]).pipe(
      Effect.map(parseRemoteNames),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );
    return (
      parseUpstreamRefWithRemoteNames(upstreamRef, remoteNames) ??
      parseUpstreamRefByFirstSeparator(upstreamRef)
    );
  });

  const refreshStatusUpstreamIfStale = Effect.fn("refreshStatusUpstreamIfStale")(function* (
    cwd: string,
    knownHeadRef?: string,
  ) {
    if (Duration.isZero(yield* automaticFetchInterval)) return undefined;
    const headRef =
      knownHeadRef ??
      (yield* runGitStdout(
        "GitVcsDriver.refreshStatusUpstreamIfStale.headRef",
        cwd,
        ["symbolic-ref", "--quiet", "HEAD"],
        true,
      ).pipe(Effect.map((stdout) => stdout.trim())));
    if (headRef.length === 0) return undefined;
    const upstreamRemote = yield* executeGit(
      "GitVcsDriver.refreshStatusUpstreamIfStale.upstreamRemote",
      cwd,
      ["for-each-ref", "--format=%(upstream:remotename)", headRef],
      { allowNonZeroExit: true },
    );
    if (upstreamRemote.exitCode !== 0) return undefined;
    const remoteName = upstreamRemote.stdout.trim();
    // Empty means no upstream; `.` means the upstream is a local branch.
    if (remoteName.length === 0 || remoteName === ".") return remoteName;
    const gitCommonDir = yield* resolveGitCommonDir(cwd);
    yield* refreshStatusRemote(gitCommonDir, remoteName);
    return remoteName;
  });
  const resolveComparisonBaseRef = Effect.fn("resolveComparisonBaseRef")(function* (
    cwd: string,
    baseRef: string,
  ) {
    const comparisonRef =
      baseRef.startsWith("refs/heads/") || baseRef.startsWith("refs/remotes/")
        ? baseRef
        : baseRef.includes("/") && !baseRef.startsWith("refs/")
          ? `refs/remotes/${baseRef}`
          : null;
    if (comparisonRef === null) return null;
    const resolved = yield* executeGit(
      "GitVcsDriver.resolveComparisonBaseRef",
      cwd,
      ["show-ref", "--verify", "--quiet", comparisonRef],
      { allowNonZeroExit: true },
    );
    return resolved.exitCode === 0 ? { baseRef, comparisonRef } : null;
  });

  // Tracking may point to a different remote than the primary one. Resolve its
  // full ref so a similarly named local branch or tag cannot shadow it.
  const resolveTrackedRemoteBaseRef = Effect.fn("resolveTrackedRemoteBaseRef")(function* (
    cwd: string,
    refName: string,
  ) {
    const upstream = yield* executeGit(
      "GitVcsDriver.resolveTrackedRemoteBaseRef",
      cwd,
      ["rev-parse", "--symbolic-full-name", `${refName}@{upstream}`],
      { allowNonZeroExit: true },
    );
    const comparisonRef = upstream.stdout.trim();
    if (upstream.exitCode !== 0 || !comparisonRef.startsWith("refs/remotes/")) return null;
    return { baseRef: comparisonRef.slice("refs/remotes/".length), comparisonRef };
  });

  const findBaseBranchForNoUpstream = Effect.fn("resolveBaseBranchForNoUpstream")(function* (
    cwd: string,
    refName: string,
    options?: { readonly allowRemoteOfCurrent?: boolean },
    trace?: { dependsOnRemoteOfCurrent: boolean; degraded: boolean },
  ) {
    const configuredBaseRef = yield* readConfigValue(cwd, `branch.${refName}.t3-merge-base-ref`);
    if (
      configuredBaseRef?.startsWith("refs/heads/") ||
      configuredBaseRef?.startsWith("refs/remotes/")
    ) {
      const base = yield* resolveComparisonBaseRef(cwd, configuredBaseRef);
      if (base !== null) {
        const shortRef = configuredBaseRef.replace(/^refs\/remotes\//, "");
        return {
          ...base,
          baseRef: (yield* branchExists(cwd, shortRef)) ? configuredBaseRef : shortRef,
        };
      }
    }

    const configuredBaseBranch = (yield* readBranchBase(cwd, refName)) ?? "";
    const configuredBase = yield* resolveComparisonBaseRef(cwd, configuredBaseBranch);
    if (
      configuredBase !== null &&
      configuredBaseBranch.includes("/") &&
      !configuredBaseBranch.startsWith("refs/") &&
      (yield* branchExists(cwd, configuredBaseBranch))
    ) {
      const comparisonRef = `refs/heads/${configuredBaseBranch}`;
      return { baseRef: comparisonRef, comparisonRef };
    }
    if (configuredBase !== null) return configuredBase;
    if (configuredBaseBranch.length > 0 && configuredBaseBranch !== refName) {
      const trackedBase = yield* resolveTrackedRemoteBaseRef(cwd, configuredBaseBranch);
      if (trackedBase !== null) return trackedBase;
    }

    const primaryRemoteName = yield* findPrimaryRemoteName(cwd).pipe(
      Effect.orElseSucceed(() => {
        if (trace) trace.degraded = true;
        return null;
      }),
    );
    const candidates = [
      Effect.succeed(configuredBaseBranch),
      primaryRemoteName === null
        ? Effect.succeed(null)
        : resolveDefaultBranchName(cwd, primaryRemoteName),
      ...DEFAULT_BASE_BRANCH_CANDIDATES.map(Effect.succeed),
    ];

    for (const readCandidate of candidates) {
      const candidate = yield* readCandidate;
      if (!candidate) {
        continue;
      }

      const remotePrefix =
        primaryRemoteName && primaryRemoteName !== "origin" ? `${primaryRemoteName}/` : null;
      const normalizedCandidate = candidate.startsWith("origin/")
        ? candidate.slice("origin/".length)
        : remotePrefix && candidate.startsWith(remotePrefix)
          ? candidate.slice(remotePrefix.length)
          : candidate;
      if (normalizedCandidate.length === 0) {
        continue;
      }
      if (normalizedCandidate === refName) {
        // Without allowRemoteOfCurrent the answer it would have given here is unknown.
        if (trace) trace.dependsOnRemoteOfCurrent = true;
        if (options?.allowRemoteOfCurrent) {
          const trackedRemoteBase = yield* resolveTrackedRemoteBaseRef(cwd, refName);
          if (trackedRemoteBase !== null) return trackedRemoteBase;
          if (trace) trace.dependsOnRemoteOfCurrent = false;
          if (
            primaryRemoteName &&
            (yield* remoteBranchExists({
              cwd,
              remoteName: primaryRemoteName,
              refName: normalizedCandidate,
            }))
          ) {
            if (trace) trace.dependsOnRemoteOfCurrent = true;
            return {
              baseRef: `${primaryRemoteName}/${normalizedCandidate}`,
              comparisonRef: `refs/remotes/${primaryRemoteName}/${normalizedCandidate}`,
            };
          }
        }
        continue;
      }

      if (
        primaryRemoteName &&
        (yield* remoteBranchExists({
          cwd,
          remoteName: primaryRemoteName,
          refName: normalizedCandidate,
        }))
      ) {
        return {
          baseRef: `${primaryRemoteName}/${normalizedCandidate}`,
          comparisonRef: `refs/remotes/${primaryRemoteName}/${normalizedCandidate}`,
        };
      }

      if (yield* branchExists(cwd, normalizedCandidate)) {
        return {
          baseRef: normalizedCandidate,
          comparisonRef: `refs/heads/${normalizedCandidate}`,
        };
      }
    }

    return null;
  });

  // The effective config listing covers included, global, system and worktree config. Git writes
  // packed-refs and each loose ref by rename, so their stats change whenever a ref could. Directory
  // stats are left out: Git for Windows' no-op fetch touches refs/remotes/<remote>.
  // Cost: one git process, a listing per refs directory and a stat per loose ref.
  const readBaseBranchInputsStamp = Effect.fn("GitVcsDriverCore.readBaseBranchInputsStamp")(
    function* (cwd: string, gitCommonDir: string) {
      const effectiveConfig = yield* executeGit(
        "GitVcsDriver.readBaseBranchInputsStamp",
        cwd,
        ["config", "--list", "-z"],
        { allowNonZeroExit: true },
      );
      if (effectiveConfig.exitCode !== 0 || effectiveConfig.stdoutTruncated) return null;
      const configHash = Hex.encode(
        yield* digest.digest(Digest.sha256, new TextEncoder().encode(effectiveConfig.stdout)),
      );
      const statToken = (target: string) =>
        fileSystem.stat(target).pipe(
          Effect.map(
            (info) =>
              `${Option.getOrElse(info.ino, () => "")}:${info.size}:${Option.match(info.mtime, {
                onNone: () => "",
                onSome: (mtime) => mtime.getTime(),
              })}`,
          ),
          Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("-")),
        );
      const tokens = yield* Effect.forEach(
        ["packed-refs", "reftable/tables.list"],
        (name) => statToken(path.join(gitCommonDir, name)),
        { concurrency: "unbounded" },
      );
      const directories = [
        path.join(gitCommonDir, "refs", "heads"),
        path.join(gitCommonDir, "refs", "remotes"),
      ];
      const looseRefs: Array<string> = [];
      for (let index = 0; index < directories.length; index++) {
        const directory = directories[index]!;
        const entries = yield* fileSystem
          .readDirectoryEntries(directory)
          .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([])));
        for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
          const entryPath = path.join(directory, entry.name);
          if (entry.type === "Directory") directories.push(entryPath);
          else looseRefs.push(entryPath);
        }
      }
      tokens.push(
        ...(yield* Effect.forEach(
          looseRefs,
          (ref) => Effect.map(statToken(ref), (token) => `${ref}=${token}`),
          { concurrency: 16 },
        )),
      );
      tokens.push(configHash);
      return tokens.join("\0");
    },
  );
  const baseBranchCache = yield* Cache.makeWith(
    Effect.fnUntraced(function* (key: BaseBranchCacheKey) {
      const trace = { dependsOnRemoteOfCurrent: false, degraded: false };
      const base = yield* findBaseBranchForNoUpstream(
        key.cwd,
        key.refName,
        { allowRemoteOfCurrent: key.allowRemoteOfCurrent },
        trace,
      );
      return { base, ...trace };
    }),
    {
      capacity: 2_048,
      timeToLive: Exit.match({
        onSuccess: () => BASE_BRANCH_CACHE_TTL,
        onFailure: () => Duration.zero,
      }),
    },
  );
  const resolveBaseBranchForNoUpstream = Effect.fn("resolveBaseBranchForNoUpstream.cached")(
    function* (
      cwd: string,
      refName: string,
      options?: { readonly allowRemoteOfCurrent?: boolean },
    ) {
      const gitCommonDir = (yield* resolveRepositoryPaths(cwd).pipe(
        Effect.orElseSucceed(() => null),
      ))?.gitCommonDir;
      const inputsStamp =
        gitCommonDir === undefined
          ? null
          : yield* readBaseBranchInputsStamp(cwd, gitCommonDir).pipe(
              Effect.orElseSucceed(() => null),
            );
      if (inputsStamp === null) {
        return yield* findBaseBranchForNoUpstream(cwd, refName, options);
      }
      const key = {
        cwd: normalizeRepositoryPathsCacheKey(cwd),
        refName,
        inputsStamp,
      };
      const allowRemoteOfCurrent = options?.allowRemoteOfCurrent === true;
      const cacheKey = new BaseBranchCacheKey({ ...key, allowRemoteOfCurrent });
      const entry = yield* Cache.get(baseBranchCache, cacheKey);
      // A fallback forced by a failed remote lookup must not outlive the failure.
      if (entry.degraded) {
        yield* Cache.invalidate(baseBranchCache, cacheKey);
      } else if (!entry.dependsOnRemoteOfCurrent) {
        yield* Cache.set(
          baseBranchCache,
          new BaseBranchCacheKey({ ...key, allowRemoteOfCurrent: !allowRemoteOfCurrent }),
          entry,
        );
      }
      return entry.base;
    },
  );

  const computeAheadCountAgainstBase: (
    cwd: string,
    refName: string,
  ) => Effect.Effect<number, GitCommandError, never> = Effect.fn("computeAheadCountAgainstBase")(
    function* (cwd: string, refName: string) {
    const base = yield* resolveBaseBranchForNoUpstream(cwd, refName);
    if (!base) {
      return 0;
    }

    const result = yield* executeGit(
      "GitVcsDriver.computeAheadCountAgainstBase",
      cwd,
      ["rev-list", "--count", "--end-of-options", `${base.comparisonRef}..HEAD`],
      { allowNonZeroExit: true },
    );
    if (result.exitCode !== 0) {
      return 0;
    }

    const parsed = Number.parseInt(result.stdout.trim(), 10);
    return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
  });

  const readStatusDetailsRemote = Effect.fn("readStatusDetailsRemote")(function* (
    cwd: string,
    refreshUpstream: boolean,
    includeAheadOfDefault = true,
  ) {
    const branchResult = yield* executeGitWithStableDiagnostics(
      "GitVcsDriver.statusDetailsRemote.branch",
      cwd,
      ["rev-parse", "--symbolic-full-name", "HEAD"],
      { allowNonZeroExit: true },
    ).pipe(
      Effect.catchTags({
        GitCommandError: (error) =>
          isMissingGitCwdError(error) ? Effect.succeed(null) : Effect.fail(error),
      }),
    );

    if (branchResult === null) {
      return NON_REPOSITORY_REMOTE_STATUS_DETAILS;
    }
    let branch: string | null;
    let headRef: string;
    if (branchResult.exitCode !== 0) {
      if (isNonRepositoryGitStderr(branchResult.stderr)) {
        return NON_REPOSITORY_REMOTE_STATUS_DETAILS;
      }
      if (!isUnbornHeadStderr(branchResult.stderr)) {
        return yield* new GitCommandError({
          ...gitCommandContext({
            operation: "GitVcsDriver.statusDetailsRemote.branch",
            cwd,
            args: ["rev-parse", "--symbolic-full-name", "HEAD"],
          }),
          detail: "Git branch lookup failed.",
          exitCode: branchResult.exitCode,
          stdoutLength: branchResult.stdout.length,
          stderrLength: branchResult.stderr.length,
        });
      }

      const branchValue = yield* runGitStdout(
        "GitVcsDriver.statusDetailsRemote.unbornBranch",
        cwd,
        ["symbolic-ref", "--quiet", "HEAD"],
      );
      branch = branchNameFromHeadRef(branchValue);
      // An unborn branch has no ref, so for-each-ref below cannot report its upstream.
      headRef = "";
    } else {
      branch = branchNameFromHeadRef(branchResult.stdout);
      headRef = branchResult.stdout.trim();
    }
    let upstreamRemoteName: string | undefined;
    if (refreshUpstream) {
      // A detached HEAD prints `HEAD`, which has no upstream to refresh.
      yield* refreshStatusUpstreamIfStale(cwd, headRef.startsWith("refs/") ? headRef : "").pipe(
        Effect.map((remoteName) => {
          upstreamRemoteName = remoteName;
        }),
        Effect.catchTags({
          GitCommandError: (error) =>
            isMissingGitCwdError(error) ? Effect.void : Effect.fail(error),
        }),
        Effect.ignoreCause({ log: true }),
      );
    }
    // `%(upstream:remotename)` is empty exactly when `@{upstream}` does not resolve.
    const currentUpstreamRef =
      upstreamRemoteName === "" ? null : yield* readCurrentUpstreamRef(cwd);
    let upstreamRef = currentUpstreamRef;
    // Trimming a remote that starts with Unicode whitespace can leave a leading slash.
    if (currentUpstreamRef?.startsWith("/")) {
      upstreamRef = (yield* resolveCurrentUpstream(cwd, currentUpstreamRef))?.upstreamRef ?? null;
    }
    let aheadCount = 0;
    let behindCount = 0;

    if (upstreamRef) {
      const divergence = yield* executeGit(
        "GitVcsDriver.statusDetailsRemote.divergence",
        cwd,
        ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
        { allowNonZeroExit: true },
      );
      if (divergence.exitCode === 0) {
        const [aheadRaw, behindRaw] = divergence.stdout.trim().split(/\s+/);
        const parsedAhead = Number.parseInt(aheadRaw ?? "0", 10);
        const parsedBehind = Number.parseInt(behindRaw ?? "0", 10);
        aheadCount = Number.isFinite(parsedAhead) ? Math.max(0, parsedAhead) : 0;
        behindCount = Number.isFinite(parsedBehind) ? Math.max(0, parsedBehind) : 0;
      }
    } else if (branch) {
      aheadCount = yield* computeAheadCountAgainstBase(cwd, branch).pipe(
        Effect.orElseSucceed(() => 0),
      );
    }

    const hasPrimaryRemote = yield* hasAnyRemote(cwd);
    const defaultBranch = hasPrimaryRemote ? yield* resolvePrimaryDefaultBranchName(cwd) : null;
    const isDefaultBranch =
      branch !== null &&
      (branch === defaultBranch ||
        (defaultBranch === null && (branch === "main" || branch === "master")));
    const aheadOfDefaultCount =
      branch && !isDefaultBranch && includeAheadOfDefault
        ? upstreamRef === null
          ? aheadCount
          : yield* computeAheadCountAgainstBase(cwd, branch).pipe(Effect.orElseSucceed(() => 0))
        : 0;

    return {
      isRepo: true,
      hasPrimaryRemote,
      defaultBranch,
      isDefaultBranch,
      branch,
      upstreamRef,
      hasUpstream: upstreamRef !== null,
      aheadCount,
      behindCount,
      aheadOfDefaultCount,
    };
  });


  return {
    readCurrentUpstreamRef,
    resolveCurrentUpstream,
    refreshStatusUpstreamIfStale,
    resolveComparisonBaseRef,
    resolveTrackedRemoteBaseRef,
    findBaseBranchForNoUpstream,
    readBaseBranchInputsStamp,
    resolveBaseBranchForNoUpstream,
    computeAheadCountAgainstBase,
    readStatusDetailsRemote,
  };
});
