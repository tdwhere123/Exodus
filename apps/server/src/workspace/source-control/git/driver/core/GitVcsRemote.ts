import * as Effect from "effect/Effect";
import { GitCommandError } from "@exodus/contracts/workspace";
import {
  parseRemoteNamesInGitOrder,
  parseRemoteRefWithRemoteNames,
} from "../../status/remoteRefs.ts";
import { gitCommandContext } from "../../admission/gitResourceAdmission.ts";
import { sourceControlDefinitions } from "../../../forge/sourceControlDefinitions.ts";
import * as GitVcsDriver from "../GitVcsDriverContract.ts";
import {
  parseRemoteFetchUrls,
  sanitizeRemoteName,
  type GitVcsExec,
  type GitVcsRepositoryPaths,
} from "./GitVcsExec.ts";
import type { GitVcsStatusFetchEntry } from "./GitVcsFetch.ts";
import { makeGitVcsRemotePull } from "./remote/GitVcsRemotePull.ts";
import { makeGitVcsRemotePush } from "./remote/GitVcsRemotePush.ts";

export interface GitVcsRemoteDeps {
  readonly exec: GitVcsExec;
  readonly readCurrentBranch: (
    operation: string,
    cwd: string,
  ) => Effect.Effect<string | null, GitCommandError, never>;
  readonly readConfigValue: GitVcsDriver.GitVcsDriver["Service"]["readConfigValue"];
  readonly writeConfigValue: GitVcsDriver.GitVcsDriver["Service"]["writeConfigValue"];
  readonly resolveDefaultBranchName: (
    cwd: string,
    remoteName: string,
    gitDirArgs?: ReadonlyArray<string>,
  ) => Effect.Effect<string | null, GitCommandError, never>;
  readonly resolveBaseBranchForNoUpstream: (
    cwd: string,
    branch: string,
    options?: { allowRemoteOfCurrent?: boolean },
  ) => Effect.Effect<{ baseRef: string | null } | null, GitCommandError, never>;
  readonly readCurrentUpstreamRef: (
    cwd: string,
  ) => Effect.Effect<string | null, GitCommandError, never>;
  readonly resolveCurrentUpstream: (
    cwd: string,
    upstreamRef?: string,
  ) => Effect.Effect<
    { remoteName: string; branchName: string; upstreamRef: string } | null,
    GitCommandError,
    never
  >;
  readonly resolveGitCommonDir: (cwd: string) => Effect.Effect<string, GitCommandError, never>;
  readonly resolveRepositoryPaths: (
    cwd: string,
    refresh?: boolean,
  ) => Effect.Effect<GitVcsRepositoryPaths | null, GitCommandError, never>;
  readonly primaryRemoteExistsCached: (
    gitCommonDir: string,
  ) => Effect.Effect<boolean, GitCommandError, never>;
  readonly retryWhileConfigLocked: <A>(
    effect: Effect.Effect<A, GitCommandError, never>,
  ) => Effect.Effect<A, GitCommandError, never>;
  readonly refreshStatusUpstream: (cwd: string) => Effect.Effect<void>;
  readonly readStatusDetailsRemote: (
    cwd: string,
    refreshUpstream: boolean,
    includeAheadOfDefault: boolean,
  ) => Effect.Effect<GitVcsDriver.GitRemoteStatusDetails, GitCommandError, never>;
  readonly fetchRemoteTrackingBranch: GitVcsDriver.GitVcsDriver["Service"]["fetchRemoteTrackingBranch"];
  readonly readBranchBase: GitVcsDriver.GitVcsDriver["Service"]["readBranchBase"];
  readonly statusFetches: Map<string, GitVcsStatusFetchEntry>;
}

export const makeGitVcsRemote = (deps: GitVcsRemoteDeps) => {
  const {
    exec,
    readCurrentBranch,
    readConfigValue,
    writeConfigValue,
    resolveDefaultBranchName,
    resolveBaseBranchForNoUpstream,
    readCurrentUpstreamRef,
    resolveCurrentUpstream,
    resolveGitCommonDir,
    resolveRepositoryPaths,
    primaryRemoteExistsCached,
    retryWhileConfigLocked,
    refreshStatusUpstream,
    readStatusDetailsRemote,
    fetchRemoteTrackingBranch,
    readBranchBase,
    statusFetches,
  } = deps;
  const { executeGit, executeGitWithStableDiagnostics, runGitStdout } = exec;

  const remoteBranchExists: GitVcsDriver.GitVcsDriver["Service"]["remoteBranchExists"] = (input) =>
    executeGit(
      "GitVcsDriver.remoteBranchExists",
      input.cwd,
      ["show-ref", "--verify", "--quiet", `refs/remotes/${input.remoteName}/${input.refName}`],
      {
        allowNonZeroExit: true,
      },
    ).pipe(Effect.map((result) => result.exitCode === 0));

  const remoteExists: GitVcsDriver.GitVcsDriver["Service"]["remoteExists"] = (input) =>
    executeGit(
      "GitVcsDriver.remoteExists",
      input.cwd,
      ["remote", "get-url", "--", input.remoteName],
      {
        allowNonZeroExit: true,
      },
    ).pipe(Effect.map((result) => result.exitCode === 0));

  const originRemoteExists = (cwd: string): Effect.Effect<boolean, GitCommandError, never> =>
    remoteExists({ cwd, remoteName: "origin" });

  const listRemoteNames = (
    cwd: string,
    gitDirArgs: ReadonlyArray<string> = [],
  ): Effect.Effect<ReadonlyArray<string>, GitCommandError, never> =>
    runGitStdout("GitVcsDriver.listRemoteNames", cwd, [...gitDirArgs, "remote"]).pipe(
      Effect.map(parseRemoteNamesInGitOrder),
    );

  // Only the destination remote's prefix is dropped; `alice/fix` pushed to origin keeps its full name.
  const resolvePublishBranchName = (branchName: string, remoteName: string) =>
    parseRemoteRefWithRemoteNames(branchName, [remoteName])?.branchName ?? branchName;

  const hasAnyRemote = (cwd: string) =>
    resolveRepositoryPaths(cwd).pipe(
      Effect.orElseSucceed(() => null),
      Effect.flatMap((paths) =>
        paths === null
          ? listRemoteNames(cwd).pipe(Effect.map((remoteNames) => remoteNames.length > 0))
          : primaryRemoteExistsCached(paths.gitCommonDir),
      ),
    );

  // Local-only repositories are normal and status polls them, so the span succeeds with null.
  // Callers that need a remote fail in their own span.
  const findPrimaryRemoteName = Effect.fn("resolvePrimaryRemoteName")(function* (cwd: string) {
    if (!(yield* hasAnyRemote(cwd))) {
      return null;
    }
    if (yield* originRemoteExists(cwd)) {
      return "origin";
    }
    const [firstRemote] = yield* listRemoteNames(cwd);
    return firstRemote ?? null;
  });

  const resolvePrimaryDefaultBranchName = Effect.fn("GitVcsDriver.resolvePrimaryDefaultBranchName")(
    function* (cwd: string, gitDirArgs: ReadonlyArray<string> = []) {
      const originDefault = yield* resolveDefaultBranchName(cwd, "origin", gitDirArgs);
      if (originDefault !== null) return originDefault;
      const remoteNames = yield* listRemoteNames(cwd, gitDirArgs);
      const [firstRemote] = remoteNames;
      return firstRemote === undefined || remoteNames.includes("origin")
        ? null
        : yield* resolveDefaultBranchName(cwd, firstRemote, gitDirArgs);
    },
  );

  const resolvePrimaryRemoteName = (cwd: string) =>
    findPrimaryRemoteName(cwd).pipe(
      Effect.filterOrFail(
        (remoteName): remoteName is string => remoteName !== null,
        () =>
          new GitCommandError({
            ...gitCommandContext({
              operation: "GitVcsDriver.resolvePrimaryRemoteName",
              cwd,
              args: ["remote"],
            }),
            detail: "No git remote is configured for this repository.",
          }),
      ),
    );
  const ensureRemote: GitVcsDriver.GitVcsDriver["Service"]["ensureRemote"] = Effect.fn(
    "ensureRemote",
  )(function* (input) {
    const preferredName = sanitizeRemoteName(input.preferredName);
    const normalizedTargetUrl = sourceControlDefinitions.repositoryKeyFromRemote(input.url);
    const listRemoteFetchUrls = runGitStdout(
      "GitVcsDriver.ensureRemote.listRemoteUrls",
      input.cwd,
      ["remote", "-v"],
    ).pipe(Effect.map((stdout) => parseRemoteFetchUrls(stdout)));
    const findMatchingRemote = (remoteFetchUrls: Map<string, string>) =>
      Array.from(remoteFetchUrls.entries()).find(
        ([, remoteUrl]) =>
          sourceControlDefinitions.repositoryKeyFromRemote(remoteUrl) === normalizedTargetUrl,
      )?.[0];

    const remoteFetchUrls = yield* listRemoteFetchUrls;
    const existing = findMatchingRemote(remoteFetchUrls);
    if (existing !== undefined) return existing;

    let remoteName = preferredName;
    let suffix = 1;
    while (remoteFetchUrls.has(remoteName)) {
      remoteName = `${preferredName}-${suffix}`;
      suffix += 1;
    }

    return yield* executeGitWithStableDiagnostics(
      "GitVcsDriver.ensureRemote.add",
      input.cwd,
      ["remote", "add", "--", remoteName, input.url],
      { writesSharedConfig: true },
    ).pipe(
      retryWhileConfigLocked,
      Effect.as(remoteName),
      // A parallel launch for the same fork may have added it since the listing above.
      Effect.catch((error) =>
        listRemoteFetchUrls.pipe(
          Effect.flatMap((current) => {
            const added = findMatchingRemote(current);
            return added === undefined ? Effect.fail(error) : Effect.succeed(added);
          }),
        ),
      ),
    );
  });

  const push = makeGitVcsRemotePush({
    exec,
    readConfigValue,
    writeConfigValue,
    resolveBaseBranchForNoUpstream,
    readCurrentUpstreamRef,
    resolveCurrentUpstream,
    resolvePrimaryRemoteName,
    resolvePublishBranchName,
    refreshStatusUpstream,
    readStatusDetailsRemote,
    fetchRemoteTrackingBranch,
    readBranchBase,
  });
  const pull = makeGitVcsRemotePull({
    exec,
    readCurrentBranch,
    readConfigValue,
    readCurrentUpstreamRef,
    resolveGitCommonDir,
    statusFetches,
  });

  return {
    remoteBranchExists,
    remoteExists,
    originRemoteExists,
    listRemoteNames,
    resolvePublishBranchName,
    hasAnyRemote,
    findPrimaryRemoteName,
    resolvePrimaryDefaultBranchName,
    resolvePrimaryRemoteName,
    ensureRemote,
    ...push,
    ...pull,
  };
};
