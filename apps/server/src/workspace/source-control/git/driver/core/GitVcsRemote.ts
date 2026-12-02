import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { GitCommandError } from "@exodus/contracts/workspace";
import { parseRemoteNamesInGitOrder, parseRemoteRefWithRemoteNames } from "../../status/remoteRefs.ts";
import { gitCommandContext } from "../../admission/gitResourceAdmission.ts";
import { sourceControlDefinitions } from "../../../forge/sourceControlDefinitions.ts";
import * as GitVcsDriver from "../GitVcsDriverContract.ts";
import {
  branchNameFromHeadRef,
  classifyGitFailure,
  fetchFailureDetail,
  isRefLockFailure,
} from "./GitVcsExecFailure.ts";
import {
  parseRemoteFetchUrls,
  sanitizeRemoteName,
  type GitVcsExec,
  type GitVcsRepositoryPaths,
} from "./GitVcsExec.ts";
import type { GitVcsStatusFetchEntry } from "./GitVcsFetch.ts";
import { branchBaseConfigKey, isAliasOfUpstreamHead } from "./GitVcsStatusRemote.ts";
export interface GitVcsRemoteDeps {
  readonly exec: GitVcsExec;
  readonly readCurrentBranch: (operation: string, cwd: string) => Effect.Effect<string | null, GitCommandError, never>;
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
  readonly readCurrentUpstreamRef: (cwd: string) => Effect.Effect<string | null, GitCommandError, never>;
  readonly resolveCurrentUpstream: (
    cwd: string,
    upstreamRef: string,
  ) => Effect.Effect<{ remoteName: string; branchName: string; upstreamRef: string } | null, GitCommandError, never>;
  readonly resolveGitCommonDir: (cwd: string) => Effect.Effect<string, GitCommandError, never>;
  readonly resolveRepositoryPaths: (
    cwd: string,
    refresh?: boolean,
  ) => Effect.Effect<GitVcsRepositoryPaths | null, GitCommandError, never>;
  readonly primaryRemoteExistsCached: (gitCommonDir: string) => Effect.Effect<boolean, GitCommandError, never>;
  readonly retryWhileConfigLocked: <A>(
    effect: Effect.Effect<A, GitCommandError, never>,
  ) => Effect.Effect<A, GitCommandError, never>;
  readonly refreshStatusUpstream: (cwd: string) => Effect.Effect<string | undefined, GitCommandError, never>;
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
  const { executeGit, executeGitWithStableDiagnostics, runGit, runGitStdout, runGitStdoutWithOptions } = exec;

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

  const resolveConfiguredPushRemoteName = Effect.fn("resolveConfiguredPushRemoteName")(function* (
    cwd: string,
    refName: string,
  ) {
    const branchPushRemote = yield* runGitStdout(
      "GitVcsDriver.resolvePushRemoteName.branchPushRemote",
      cwd,
      ["config", "--get", `branch.${refName}.pushRemote`],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));
    if (branchPushRemote.length > 0) {
      return branchPushRemote;
    }

    const pushDefaultRemote = yield* runGitStdout(
      "GitVcsDriver.resolvePushRemoteName.remotePushDefault",
      cwd,
      ["config", "--get", "remote.pushDefault"],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));
    return pushDefaultRemote.length > 0 ? pushDefaultRemote : null;
  });

  const resolvePushRemoteName = Effect.fn("resolvePushRemoteName")(function* (
    cwd: string,
    refName: string,
    fallbackRemoteName: string | null = null,
  ) {
    const configuredRemote = yield* resolveConfiguredPushRemoteName(cwd, refName);
    if (configuredRemote) {
      return configuredRemote;
    }

    if (fallbackRemoteName) {
      return fallbackRemoteName;
    }

    return yield* resolvePrimaryRemoteName(cwd).pipe(Effect.orElseSucceed(() => null));
  });

  const remoteRefContainsHead = (cwd: string, remoteRef: string) =>
    executeGit(
      "GitVcsDriver.pushCurrentBranch.publishContainsHead",
      cwd,
      ["merge-base", "--is-ancestor", "HEAD", `refs/remotes/${remoteRef}`],
      { allowNonZeroExit: true },
    ).pipe(
      Effect.map((result) => result.exitCode === 0),
      Effect.orElseSucceed(() => false),
    );

  // A fetch reads only the remote's first url, while a push writes every push URL (pushurl, else
  // each url). A fetched ref is evidence of the push destination only when those are the same one.
  const pushesOnlyToFetchUrl = Effect.fn("GitVcsDriver.pushesOnlyToFetchUrl")(
    function* (cwd: string, remoteName: string) {
      const [fetchUrl, pushUrls] = yield* Effect.all([
        runGitStdout("GitVcsDriver.pushesOnlyToFetchUrl.fetchUrl", cwd, [
          "remote",
          "get-url",
          "--",
          remoteName,
        ]),
        runGitStdout("GitVcsDriver.pushesOnlyToFetchUrl.pushUrls", cwd, [
          "remote",
          "get-url",
          "--push",
          "--all",
          "--",
          remoteName,
        ]),
      ]);
      // Preserve whitespace in URLs and reject ambiguous multiline fetch URLs.
      return (
        fetchUrl.endsWith("\n") && !fetchUrl.slice(0, -1).includes("\n") && pushUrls === fetchUrl
      );
    },
    Effect.orElseSucceed(() => false),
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

  const recordPushedUpstream = Effect.fn("recordPushedUpstream")(
    function* (cwd: string, branch: string, remoteName: string, publishBranch: string) {
      // Without a prior upstream, Git ignores a merge ref with no remote, so losing the second
      // write leaves none rather than a wrong one.
      yield* writeConfigValue({
        cwd,
        key: `branch.${branch}.merge`,
        value: `refs/heads/${publishBranch}`,
      });
      yield* writeConfigValue({ cwd, key: `branch.${branch}.remote`, value: remoteName });
      // Matches what `push -u` sets for a remote upstream.
      const autoSetupRebase = yield* readConfigValue(cwd, "branch.autoSetupRebase");
      if (autoSetupRebase === "always" || autoSetupRebase === "remote") {
        yield* writeConfigValue({ cwd, key: `branch.${branch}.rebase`, value: "true" });
      }
      return true;
    },
    Effect.catch((cause) =>
      Effect.logWarning("pushed, but could not record the branch upstream", { cause }).pipe(
        Effect.as(false),
      ),
    ),
  );

  // `publishes` is false only when HEAD goes to the head of its current `upstream`.
  const resolvePushDestination = Effect.fn("resolvePushDestination")(function* (
    cwd: string,
    branch: string,
    hasUpstream: boolean,
  ) {
    if (!hasUpstream) {
      // A deleted upstream keeps its config: republish to it when it was this branch's own,
      // otherwise it was the base, so keep that before publishing.
      let goneUpstream: { remoteName: string; branchName: string } | null = null;
      let goneBaseUpstream: { remoteName: string; branchName: string; upstreamRef: string } | null =
        null;
      const mergeRef = yield* readConfigValue(cwd, `branch.${branch}.merge`);
      const mergeBranch = mergeRef?.startsWith("refs/heads/")
        ? mergeRef.slice("refs/heads/".length)
        : null;
      const configuredRemoteName = yield* readConfigValue(cwd, `branch.${branch}.remote`);
      if (mergeBranch && configuredRemoteName && configuredRemoteName !== ".") {
        if (isAliasOfUpstreamHead(branch, mergeBranch, `${configuredRemoteName}/${mergeBranch}`)) {
          goneUpstream = { remoteName: configuredRemoteName, branchName: mergeBranch };
        } else {
          goneBaseUpstream = {
            remoteName: configuredRemoteName,
            branchName: mergeBranch,
            upstreamRef: `${configuredRemoteName}/${mergeBranch}`,
          };
        }
      }
      const remoteName = yield* resolvePushRemoteName(cwd, branch, goneUpstream?.remoteName);
      if (!remoteName) return null;
      // A gone local upstream still gets the full local name, as below.
      const branchName =
        goneUpstream?.branchName ??
        (configuredRemoteName === "." ? branch : resolvePublishBranchName(branch, remoteName));
      return {
        remoteName,
        branchName,
        publishes: true,
        upstream: goneBaseUpstream,
        pushRemote: null,
      };
    }

    if ((yield* readConfigValue(cwd, `branch.${branch}.remote`)) === ".") {
      const localUpstream = yield* readCurrentUpstreamRef(cwd).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (localUpstream === null) return null;
      // A local upstream is a base; publish under the full local name so `origin/main` never lands on remote `main`.
      const remoteName = yield* resolvePushRemoteName(cwd, branch).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (!remoteName) return null;
      return {
        remoteName,
        branchName: branch,
        publishes: true,
        upstream: { remoteName: ".", branchName: localUpstream, upstreamRef: localUpstream },
        pushRemote: null,
      };
    }

    const upstream = yield* resolveCurrentUpstream(cwd).pipe(Effect.orElseSucceed(() => null));
    if (!upstream) return null;
    if (isAliasOfUpstreamHead(branch, upstream.branchName, upstream.upstreamRef)) {
      // A fork workflow pushes to the configured push remote and keeps the upstream for pulls, as plain `git push` does.
      const configuredPushRemote = yield* resolveConfiguredPushRemoteName(cwd, branch).pipe(
        Effect.orElseSucceed(() => null),
      );
      const pushRemote =
        configuredPushRemote && configuredPushRemote !== upstream.remoteName
          ? configuredPushRemote
          : null;
      return {
        remoteName: pushRemote ?? upstream.remoteName,
        branchName: upstream.branchName,
        publishes: false,
        upstream,
        pushRemote,
      };
    }
    const publishRemoteName = yield* resolvePushRemoteName(cwd, branch).pipe(
      Effect.orElseSucceed(() => null),
    );
    const remoteName = publishRemoteName ?? upstream.remoteName;
    return {
      remoteName,
      branchName: resolvePublishBranchName(branch, remoteName),
      publishes: true,
      upstream,
      pushRemote: null,
    };
  });

  const resolvePushTarget: GitVcsDriver.GitVcsDriver["Service"]["resolvePushTarget"] = Effect.fn(
    "resolvePushTarget",
  )(function* (cwd, current) {
    const destination = yield* resolvePushDestination(cwd, current.branch, current.hasUpstream);
    return destination
      ? {
          remoteName: destination.remoteName,
          branchName: destination.branchName,
          viaPushRemote: destination.pushRemote !== null,
        }
      : null;
  });

  const pushCurrentBranch: GitVcsDriver.GitVcsDriver["Service"]["pushCurrentBranch"] = Effect.fn(
    "pushCurrentBranch",
  )(function* (cwd, fallbackBranch, options) {
    // Refresh first so the branch, upstream and divergence reads below stay close together.
    yield* refreshStatusUpstream(cwd);
    const details = yield* readStatusDetailsRemote(cwd, false, false);
    const branch = details.branch ?? fallbackBranch;
    if (!branch) {
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.pushCurrentBranch",
          cwd,
          args: ["push"],
        }),
        detail: "Cannot push from detached HEAD.",
      });
    }

    const requestedRemoteName = options?.remoteName?.trim() || null;
    if (requestedRemoteName) {
      const publishBranch = resolvePublishBranchName(branch, requestedRemoteName);
      yield* executeGitWithStableDiagnostics(
        "GitVcsDriver.pushCurrentBranch.pushWithRequestedRemote",
        cwd,
        ["push", "--", requestedRemoteName, `HEAD:refs/heads/${publishBranch}`],
        { timeoutMs: null },
      );
      return {
        status: "pushed" as const,
        branch,
        upstreamBranch: `${requestedRemoteName}/${publishBranch}`,
        setUpstream: yield* recordPushedUpstream(cwd, branch, requestedRemoteName, publishBranch),
      };
    }

    const hasNoLocalDelta = details.aheadCount === 0 && details.behindCount === 0;
    const destination = yield* resolvePushDestination(cwd, branch, details.hasUpstream);
    if (hasNoLocalDelta && details.hasUpstream) {
      if (!destination?.pushRemote) {
        // A local upstream and a separate push URL both leave the publish destination unchecked.
        if (
          !destination ||
          (destination.upstream?.remoteName !== "." &&
            (yield* pushesOnlyToFetchUrl(cwd, destination.remoteName)))
        ) {
          return {
            status: "skipped_up_to_date" as const,
            branch,
            ...(details.upstreamRef ? { upstreamBranch: details.upstreamRef } : {}),
          };
        }
      } else {
        const { pushRemote, branchName } = destination;
        const pushRemoteRef = `${pushRemote}/${branchName}`;
        // The local ref can be stale when the branch was deleted or rewound elsewhere.
        const pushRemoteHasHead =
          (yield* pushesOnlyToFetchUrl(cwd, pushRemote)) &&
          (yield* fetchRemoteTrackingBranch({
            cwd,
            remoteName: pushRemote,
            remoteBranch: branchName,
          }).pipe(
            Effect.andThen(remoteRefContainsHead(cwd, pushRemoteRef)),
            Effect.orElseSucceed(() => false),
          ));
        if (pushRemoteHasHead) {
          return {
            status: "skipped_up_to_date" as const,
            branch,
            upstreamBranch: pushRemoteRef,
            pushRemote,
          };
        }
      }
    } else if (hasNoLocalDelta) {
      const comparableBaseBranch = yield* resolveBaseBranchForNoUpstream(cwd, branch).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (comparableBaseBranch) {
        if (!destination) {
          return {
            status: "skipped_up_to_date" as const,
            branch,
          };
        }

        // The configured diff base can contain HEAD while the publish branch is still behind.
        if (
          (yield* remoteRefContainsHead(
            cwd,
            `${destination.remoteName}/${destination.branchName}`,
          )) &&
          (yield* pushesOnlyToFetchUrl(cwd, destination.remoteName))
        ) {
          return {
            status: "skipped_up_to_date" as const,
            branch,
          };
        }
      }
    }

    if (
      !destination &&
      (!details.hasUpstream || (yield* readConfigValue(cwd, `branch.${branch}.remote`)) === ".")
    ) {
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.pushCurrentBranch",
          cwd,
          args: ["push"],
        }),
        detail: "Cannot push because no git remote is configured for this repository.",
      });
    }

    if (destination?.publishes) {
      const { remoteName, branchName: publishBranch, upstream } = destination;
      // Publishing retargets the upstream, so preserve its comparison base first.
      if (upstream && (yield* readBranchBase(cwd, branch)) === null) {
        yield* writeConfigValue({
          cwd,
          key: branchBaseConfigKey(branch),
          value: upstream.branchName,
        });
        if (!(yield* readConfigValue(cwd, `branch.${branch}.t3-merge-base-ref`))) {
          yield* writeConfigValue({
            cwd,
            key: `branch.${branch}.t3-merge-base-ref`,
            value:
              upstream.remoteName === "."
                ? `refs/heads/${upstream.branchName}`
                : `refs/remotes/${upstream.upstreamRef}`,
          });
        }
      }
      yield* executeGitWithStableDiagnostics(
        upstream
          ? "GitVcsDriver.pushCurrentBranch.pushOwnBranch"
          : "GitVcsDriver.pushCurrentBranch.pushWithUpstream",
        cwd,
        ["push", "--", remoteName, `HEAD:refs/heads/${publishBranch}`],
        { timeoutMs: null },
      );
      return {
        status: "pushed" as const,
        branch,
        upstreamBranch: `${remoteName}/${publishBranch}`,
        setUpstream: yield* recordPushedUpstream(cwd, branch, remoteName, publishBranch),
      };
    }

    if (destination?.upstream) {
      yield* executeGitWithStableDiagnostics(
        "GitVcsDriver.pushCurrentBranch.pushUpstream",
        cwd,
        ["push", "--", destination.remoteName, `HEAD:refs/heads/${destination.branchName}`],
        { timeoutMs: null },
      );
      return {
        status: "pushed" as const,
        branch,
        ...(destination.pushRemote
          ? {
              upstreamBranch: `${destination.remoteName}/${destination.branchName}`,
              pushRemote: destination.pushRemote,
            }
          : { upstreamBranch: destination.upstream.upstreamRef }),
        setUpstream: false,
      };
    }

    yield* executeGitWithStableDiagnostics("GitVcsDriver.pushCurrentBranch.push", cwd, ["push"], {
      timeoutMs: null,
    });
    return {
      status: "pushed" as const,
      branch,
      ...(details.upstreamRef ? { upstreamBranch: details.upstreamRef } : {}),
      setUpstream: false,
    };
  });

  const pullCurrentBranch: GitVcsDriver.GitVcsDriver["Service"]["pullCurrentBranch"] = Effect.fn(
    "pullCurrentBranch",
  )(function* (cwd) {
    const [refName, currentUpstreamRef] = yield* Effect.all(
      [
        readCurrentBranch("GitVcsDriver.pullCurrentBranch.branch", cwd),
        readCurrentUpstreamRef(cwd),
      ],
      { concurrency: 2 },
    );
    let upstreamRef = currentUpstreamRef;
    // `@{upstream}` needs the tracking ref, which an unborn branch's first pull has not fetched.
    if (upstreamRef === null && refName) {
      const head = yield* executeGit(
        "GitVcsDriver.pullCurrentBranch.head",
        cwd,
        ["rev-parse", "--verify", "--quiet", "HEAD"],
        { allowNonZeroExit: true },
      );
      if (head.exitCode !== 0) {
        const [configuredRemote, mergeRef] = yield* Effect.all([
          readConfigValue(cwd, `branch.${refName}.remote`),
          readConfigValue(cwd, `branch.${refName}.merge`),
        ]);
        const mergeBranch = mergeRef?.replace(/^refs\/heads\//, "");
        if (configuredRemote && mergeBranch) {
          upstreamRef =
            configuredRemote === "." ? mergeBranch : `${configuredRemote}/${mergeBranch}`;
        }
      }
    }
    if (!refName) {
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.pullCurrentBranch",
          cwd,
          args: ["pull", "--ff-only"],
        }),
        detail: "Cannot pull from detached HEAD.",
      });
    }
    if (upstreamRef === null) {
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.pullCurrentBranch",
          cwd,
          args: ["pull", "--ff-only"],
        }),
        detail: "Current branch has no upstream configured. Push with upstream first.",
      });
    }
    const remote = yield* readConfigValue(cwd, `branch.${refName}.remote`);
    // The upstream-only retry leaves other remote-tracking refs stale, so a claimed status
    // fetch must still run after it.
    let fetchedUpstreamOnly = false;
    if (remote) {
      const gitCommonDir = yield* resolveGitCommonDir(cwd);
      const pending = statusFetches.get(`${gitCommonDir}\0${remote}`);
      // The status wait can finish while its fetch still owns reference locks.
      // Let our existing writer finish before starting the pull's fetch.
      if (pending) {
        const claimed = yield* Effect.uninterruptible(
          Effect.gen(function* () {
            if (pending.state.phase !== "queued") return false;
            pending.state.phase = "claimed";
            yield* Effect.addFinalizer((exit) =>
              Deferred.succeed(
                pending.state.finished,
                Exit.isSuccess(exit) && !fetchedUpstreamOnly,
              ),
            );
            yield* Deferred.succeed(pending.state.claimed, undefined);
            return true;
          }),
        );
        if (!claimed) yield* Fiber.await(pending.fiber);
      }
    }
    const beforeSha = yield* runGitStdout(
      "GitVcsDriver.pullCurrentBranch.beforeSha",
      cwd,
      ["rev-parse", "HEAD"],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));
    // After a successful pull, HEAD before and after decides the result, so its output is not
    // needed. A large fast-forward's diffstat can exceed the output cap, which must not fail a
    // pull Git applied.
    // A deadline would kill git mid-checkout (e.g. a slow LFS smudge) and strand a half-updated tree.
    const options = {
      timeoutMs: null,
      appendTruncationMarker: true,
      allowNonZeroExit: true,
    };
    let args = ["pull", "--ff-only"];
    let result = yield* executeGitWithStableDiagnostics(
      "GitVcsDriver.pullCurrentBranch.pull",
      cwd,
      args,
      options,
    );
    if (result.exitCode !== 0 && isRefLockFailure(result.stderr)) {
      const [remote, mergeRefs, currentBranch, currentSha] = yield* Effect.all([
        readConfigValue(cwd, `branch.${refName}.remote`),
        runGitStdout(
          "GitVcsDriver.pullCurrentBranch.mergeRefs",
          cwd,
          ["config", "--get-all", `branch.${refName}.merge`],
          true,
        ).pipe(Effect.map((stdout) => stdout.trim().split("\n").filter(Boolean))),
        runGitStdout(
          "GitVcsDriver.pullCurrentBranch.currentBranch",
          cwd,
          ["symbolic-ref", "--quiet", "HEAD"],
          true,
        ).pipe(Effect.map(branchNameFromHeadRef)),
        runGitStdout("GitVcsDriver.pullCurrentBranch.currentSha", cwd, ["rev-parse", "HEAD"]).pipe(
          Effect.map((stdout) => stdout.trim()),
        ),
      ]);
      // A full fetch can fail on an unrelated branch's lock. Keep that fetch as the
      // default, but retry only the configured upstream before any checkout movement.
      const [mergeRef] = mergeRefs;
      if (
        remote &&
        mergeRef &&
        mergeRefs.length === 1 &&
        currentBranch === refName &&
        currentSha === beforeSha
      ) {
        args = ["pull", "--ff-only", "--", remote, mergeRef];
        fetchedUpstreamOnly = true;
        result = yield* executeGitWithStableDiagnostics(
          "GitVcsDriver.pullCurrentBranch.pull",
          cwd,
          args,
          options,
        );
      }
    }
    if (result.exitCode !== 0) {
      const reason = classifyGitFailure(result.stderr);
      return yield* new GitCommandError({
        ...gitCommandContext({ operation: "GitVcsDriver.pullCurrentBranch.pull", cwd, args }),
        ...(reason === null ? {} : { reason }),
        detail: fetchFailureDetail(result.stderr) ?? "git pull failed",
        exitCode: result.exitCode,
        stdoutLength: result.stdout.length,
        stderrLength: result.stderr.length,
      });
    }
    const afterSha = yield* runGitStdout(
      "GitVcsDriver.pullCurrentBranch.afterSha",
      cwd,
      ["rev-parse", "HEAD"],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));

    return {
      status:
        beforeSha.length > 0 && beforeSha === afterSha
          ? ("skipped_up_to_date" as const)
          : ("pulled" as const),
      refName,
      upstreamRef,
    };
  }, Effect.scoped);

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
    resolveConfiguredPushRemoteName,
    resolvePushRemoteName,
    remoteRefContainsHead,
    pushesOnlyToFetchUrl,
    ensureRemote,
    recordPushedUpstream,
    resolvePushDestination,
    resolvePushTarget,
    pushCurrentBranch,
    pullCurrentBranch,
  };
};
