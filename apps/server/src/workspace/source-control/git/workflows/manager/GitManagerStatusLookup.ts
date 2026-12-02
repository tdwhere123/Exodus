import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { GitManagerError, type GitManagerServiceError } from "@exodus/contracts/workspace";
import { sourceControlDefinitions } from "../../../forge/sourceControlDefinitions.ts";
import * as GitVcsDriver from "../../driver/GitVcsDriver.ts";
import type { GitManager } from "../GitManagerContract.ts";
import {
  BRANCH_PR_LOOKUP_CONCURRENCY,
  PR_LOOKUP_CACHE_CAPACITY,
  PR_LOOKUP_GIT_STATE_TTL,
  SETTLED_PR_LOOKUP_RECHECK_INTERVAL,
  prLookupGitReads,
  type GitManagerStatus,
  type PrLookupGitReads,
  type RememberedPrLookupValue,
  type SharedPrLookupGitReads,
} from "./GitManagerStatus.ts";
import {
  parseRemoteNames,
  publishedRemoteName,
  type GitManagerRemote,
} from "./GitManagerRemote.ts";
import {
  pullRequestRepositoryKey,
  toStatusPr,
  type BranchHeadContext,
} from "./GitManagerPullRequestBranch.ts";

export interface GitManagerStatusLookupDeps {
  readonly gitCore: GitVcsDriver.GitVcsDriver["Service"];
  readonly isProjectlessCwd: (cwd: string) => Effect.Effect<boolean, never>;
  readonly readRemoteUrl: (
    cwd: string,
    remoteName: string,
  ) => Effect.Effect<string | null, GitManagerServiceError>;
  readonly gitReads: PrLookupGitReads;
  readonly status: GitManagerStatus;
  readonly remote: GitManagerRemote;
}

export const makeGitManagerStatusLookup = (deps: GitManagerStatusLookupDeps) =>
  Effect.gen(function* () {
    const { gitCore, isProjectlessCwd, readRemoteUrl, gitReads, status, remote } = deps;
    const {
      prLookupEpoch,
      isActivePrLookupGitReads,
      withPrLookupGitReads,
      withRecentLocalStatusGitReads,
      normalizeStatusCacheKey,
    } = gitReads;
    const { prLookupCache, getPrLookup, prLookupCacheKey } = status;
    const { readLookupRemotes, findMergedPrInHeadRepository } = remote;

    // Closed PR results can settle threads or remove worktrees; confirm fresh git state before
    // persisting, and before acting when a caller skipped confirmation (`confirmTerminal: false`).
    const prLookupGitStateByKey = new Map<string, RememberedPrLookupValue>();
    const rememberPrLookupGitState = Effect.fn("GitManager.rememberPrLookupGitState")(function* <E>(
      cwd: string,
      key: string,
      fresh: boolean,
      read: Effect.Effect<string | null, E>,
      memoized?: RememberedPrLookupValue,
    ) {
      const entryKey = `${cwd}\u0000${key}`;
      const now = yield* Clock.currentTimeMillis;
      const remembered = prLookupGitStateByKey.get(entryKey);
      if (
        !fresh &&
        remembered !== undefined &&
        now - remembered.readAtMs < Duration.toMillis(PR_LOOKUP_GIT_STATE_TTL)
      ) {
        return remembered.value;
      }
      // invalidateStatus bumps the epoch. A read that started before a T3 git
      // action, or before a newer read finished, must not replace their state.
      const epoch = prLookupEpoch(cwd);
      const useMemoized =
        memoized !== undefined &&
        (remembered === undefined || remembered.readAtMs <= memoized.readAtMs);
      const readAtMs = useMemoized ? memoized.readAtMs : now;
      const value = useMemoized ? memoized.value : yield* read;
      const latest = prLookupGitStateByKey.get(entryKey);
      if (prLookupEpoch(cwd) !== epoch || (latest !== undefined && latest.readAtMs > readAtMs)) {
        return value;
      }
      prLookupGitStateByKey.delete(entryKey);
      if (prLookupGitStateByKey.size >= PR_LOOKUP_CACHE_CAPACITY) {
        const oldestKey = prLookupGitStateByKey.keys().next().value;
        if (oldestKey !== undefined) prLookupGitStateByKey.delete(oldestKey);
      }
      prLookupGitStateByKey.set(entryKey, { readAtMs, value });
      return value;
    });
    const branchPrLookups = yield* Semaphore.make(BRANCH_PR_LOOKUP_CONCURRENCY);
    const settledPrLookupByBranchKey = new Map<
      string,
      { readonly url: string; readonly fingerprint: string; readonly confirmedAtMs: number }
    >();
    const forgetPrLookupGitState = (cwd: string) =>
      normalizeStatusCacheKey(cwd).pipe(
        Effect.map((cacheCwd) => {
          const prefix = `${cacheCwd}\u0000`;
          for (const key of prLookupGitStateByKey.keys()) {
            if (key.startsWith(prefix)) prLookupGitStateByKey.delete(key);
          }
        }),
      );
    const resolvePrLookupRepositoryIdentity = Effect.fn("resolvePrLookupRepositoryIdentity")(
      function* (
        cwd: string,
        branch: string,
        remoteNameOverride: string | undefined,
        fresh: boolean,
      ) {
        // Reads after a provider call must re-read git to catch external remote changes.
        const canReuseMemo = (
          shared: SharedPrLookupGitReads | null,
        ): shared is SharedPrLookupGitReads =>
          isActivePrLookupGitReads(shared, cwd) && !shared.queriedProvider;
        const readConfig = (key: string) =>
          Effect.flatMap(prLookupGitReads, (shared) =>
            rememberPrLookupGitState(
              cwd,
              `config\u0000${key}`,
              fresh,
              gitCore.readConfigValue(cwd, key),
              canReuseMemo(shared) ? shared.configValues.get(key) : undefined,
            ),
          ).pipe(Effect.orElseSucceed(() => null));
        const readRemoteUrlKey = (remoteName: string | null) =>
          remoteName === null
            ? Effect.succeed(null)
            : Effect.flatMap(prLookupGitReads, (shared) =>
                rememberPrLookupGitState(
                  cwd,
                  `remoteUrl\u0000${remoteName}`,
                  fresh,
                  readRemoteUrl(cwd, remoteName),
                  canReuseMemo(shared) ? shared.remoteUrls.get(remoteName) : undefined,
                ),
              ).pipe(
                Effect.orElseSucceed(() => null),
                Effect.map((remoteUrl) =>
                  remoteUrl ? sourceControlDefinitions.repositoryKeyFromRemote(remoteUrl) : null,
                ),
              );
        const remoteName = publishedRemoteName(
          remoteNameOverride ?? (yield* readConfig(`branch.${branch}.remote`)),
        );
        const [headRemoteUrlKey, targetRemoteUrlKey] =
          remoteName === "origin"
            ? yield* readRemoteUrlKey("origin").pipe(Effect.map((key) => [key, key] as const))
            : yield* Effect.all([readRemoteUrlKey(remoteName), readRemoteUrlKey("origin")], {
                concurrency: "unbounded",
              });
        return {
          remoteName,
          headRemoteUrlKey: headRemoteUrlKey ?? (remoteName === null ? targetRemoteUrlKey : null),
          targetRemoteUrlKey,
        };
      },
    );
    // objectname lets a settled PR result notice new commits on its branch.
    const readPrLookupBranchRef = (cacheCwd: string, branch: string, fresh: boolean) =>
      rememberPrLookupGitState(
        cacheCwd,
        `branchRef\u0000${branch}`,
        fresh,
        gitCore
          .execute({
            operation: "GitManager.branchPullRequest.branchRef",
            cwd: cacheCwd,
            args: [
              "for-each-ref",
              "--format=%(refname)%00%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(objectname)",
              `refs/heads/${branch}`,
            ],
          })
          .pipe(Effect.map((result) => result.stdout)),
      );
    const readSettledPrLookupFingerprint = (cacheCwd: string, branch: string) =>
      Effect.all(
        [
          readPrLookupBranchRef(cacheCwd, branch, true),
          gitCore
            .execute({
              operation: "GitManager.branchPullRequest.remoteUrls",
              cwd: cacheCwd,
              args: ["config", "--get-regexp", "^remote\\..*\\.url$"],
              allowNonZeroExit: true,
            })
            .pipe(Effect.map((result) => result.stdout)),
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.map((parts) => parts.join("\u0000")));
    // A fresh identity check, which confirms terminal results, must read git itself.
    const withBranchPullRequestGitReads = <A, E, R>(
      effect: Effect.Effect<A, E, R>,
      cacheCwd: string,
      _branch: string,
      options: { readonly freshGitState: boolean },
    ) =>
      options.freshGitState
        ? withPrLookupGitReads(effect, cacheCwd)
        : withRecentLocalStatusGitReads(effect, cacheCwd);
    const lookupBranchPullRequest = Effect.fn("lookupBranchPullRequest")(function* (
      cacheCwd: string,
      branch: string,
      options: {
        readonly refresh: boolean;
        readonly freshGitState: boolean;
        readonly includeHeadRepository?: boolean | undefined;
      },
    ) {
      const remember = <E>(key: string, read: Effect.Effect<string | null, E>) =>
        rememberPrLookupGitState(cacheCwd, key, options.freshGitState, read);
      // Seed shared.remotes only when git remote actually runs, never from a TTL hit.
      const remotes = yield* remember(
        "remotes",
        readLookupRemotes(cacheCwd, "GitManager.branchPullRequest.remotes").pipe(
          Effect.map((names) => names.join("\n")),
        ),
      );
      const remoteNames = parseRemoteNames(remotes ?? "");
      const [firstRemoteName] = remoteNames;
      if (firstRemoteName === undefined) return null;
      const branchRef = yield* readPrLookupBranchRef(cacheCwd, branch, options.freshGitState);
      const expectedRefName = `refs/heads/${branch}`;
      const exactBranch = (branchRef ?? "")
        .split("\n")
        .find((line) => line.split("\u0000", 1)[0] === expectedRefName);
      const [refName = "", savedUpstream = "", savedRemoteName = "", savedRemoteRef = ""] =
        exactBranch?.split("\u0000") ?? [];
      const localBranchExists = refName.length > 0;
      let upstreamRef: string | null = null;
      let remoteName: string | null = null;
      if (savedUpstream.length > 0) {
        if (savedRemoteName.length === 0 || savedRemoteRef.length === 0) {
          return yield* new GitManagerError({
            operation: "branchPullRequest",
            cwd: cacheCwd,
            detail: `Saved upstream for ${branch} is incomplete.`,
          });
        }
        remoteName = savedRemoteName;
        const upstreamBranch = savedRemoteRef.replace(/^refs\/heads\//, "");
        upstreamRef = `${remoteName}/${upstreamBranch}`;
      } else if (!localBranchExists) {
        const trackingRemotes = yield* remember(
          `trackingRemotes\u0000${branch}`,
          gitCore
            .execute({
              operation: "GitManager.branchPullRequest.remoteTrackingRefs",
              cwd: cacheCwd,
              args: ["for-each-ref", "--format=%(refname)", "refs/remotes"],
            })
            .pipe(
              Effect.map((trackingRefs) => {
                const refNames = new Set(
                  trackingRefs.stdout
                    .split("\n")
                    .map((remoteRef) => remoteRef.trim())
                    .filter((remoteRef) => remoteRef.length > 0),
                );
                return remoteNames
                  .filter((candidate) => refNames.has(`refs/remotes/${candidate}/${branch}`))
                  .join("\n");
              }),
            ),
        );
        const matchingRemoteNames = (trackingRemotes ?? "")
          .split("\n")
          .filter((candidate) => candidate.length > 0);
        if (matchingRemoteNames.length > 1) {
          return yield* new GitManagerError({
            operation: "branchPullRequest",
            cwd: cacheCwd,
            detail: `Multiple remotes track ${branch}. Its pull request is ambiguous.`,
          });
        }
        remoteName = matchingRemoteNames[0] ?? null;
        if (remoteName !== null) {
          upstreamRef = `${remoteName}/${branch}`;
        }
      }
      const defaultRemoteName = remoteNames.includes("origin") ? "origin" : firstRemoteName;
      const defaultBranch = yield* remember(
        `defaultBranch\u0000${defaultRemoteName}`,
        gitCore.resolveDefaultBranchName(cacheCwd, defaultRemoteName),
      ).pipe(Effect.orElseSucceed(() => null));
      const cacheKey = prLookupCacheKey(cacheCwd, {
        branch,
        upstreamRef,
        defaultBranch,
        localBranchExists,
        ...(localBranchExists ? {} : { remoteName }),
      });
      if (options.refresh) {
        const cached = yield* Cache.getOption(prLookupCache, cacheKey).pipe(
          Effect.orElseSucceed(() => Option.none()),
        );
        if (Option.isSome(cached)) yield* Cache.invalidate(prLookupCache, cacheKey);
      }
      let cached = yield* getPrLookup(cacheKey);
      // Lookup may use a fork instead of the saved upstream; verify the remote actually queried.
      const identityRemoteName = (headContext: BranchHeadContext) =>
        headContext.remoteName ?? remoteName ?? undefined;
      const currentIdentity = yield* resolvePrLookupRepositoryIdentity(
        cacheCwd,
        branch,
        identityRemoteName(cached.headContext),
        options.freshGitState,
      );
      const canVerifyIdentity = (headContext: BranchHeadContext, identity: typeof currentIdentity) =>
        !(
          (headContext.headRemoteUrlKey !== null && identity.headRemoteUrlKey === null) ||
          (headContext.targetRemoteUrlKey !== null && identity.targetRemoteUrlKey === null)
        );
      const hasSameIdentity = (headContext: BranchHeadContext, identity: typeof currentIdentity) =>
        headContext.headRemoteUrlKey === identity.headRemoteUrlKey &&
        headContext.targetRemoteUrlKey === identity.targetRemoteUrlKey;
      if (!canVerifyIdentity(cached.headContext, currentIdentity)) {
        return yield* new GitManagerError({
          operation: "branchPullRequest",
          cwd: cacheCwd,
          detail: `Repository identity for ${branch} could not be verified.`,
        });
      }
      if (!hasSameIdentity(cached.headContext, currentIdentity)) {
        yield* Cache.invalidate(prLookupCache, cacheKey);
        cached = yield* withPrLookupGitReads(getPrLookup(cacheKey), cacheCwd);
        const refreshedIdentity = yield* Effect.provideService(
          resolvePrLookupRepositoryIdentity(
            cacheCwd,
            branch,
            identityRemoteName(cached.headContext),
            true,
          ),
          prLookupGitReads,
          null,
        );
        if (
          !canVerifyIdentity(cached.headContext, refreshedIdentity) ||
          !hasSameIdentity(cached.headContext, refreshedIdentity)
        ) {
          return yield* new GitManagerError({
            operation: "branchPullRequest",
            cwd: cacheCwd,
            detail: `Repository identity for ${branch} changed during pull request lookup.`,
          });
        }
      }
      const latest =
        cached.latest ??
        (options.includeHeadRepository === true
          ? yield* findMergedPrInHeadRepository(cacheCwd, cached.headContext)
          : null);
      if (latest === null) return null;
      if (
        (branch === defaultBranch ||
          (defaultBranch === null && (branch === "main" || branch === "master"))) &&
        latest.state !== "open"
      ) {
        return null;
      }
      return {
        ...toStatusPr(latest),
        closedAt: latest.closedAt ?? null,
        mergedAt: latest.mergedAt ?? null,
        headSha: latest.headSha ?? null,
        // Hosting CLIs may target upstream; the PR URL identifies its actual repository.
        repositoryKey: pullRequestRepositoryKey(latest.url),
      };
    }, withBranchPullRequestGitReads);

    const branchPullRequest: GitManager["Service"]["branchPullRequest"] = Effect.fn(
      "branchPullRequest",
    )(function* ({ cwd, branch }, options) {
      if (yield* isProjectlessCwd(cwd)) return null;
      const cacheCwd = yield* normalizeStatusCacheKey(cwd);
      const refresh = options?.refresh === true;
      const freshGitState = refresh || options?.freshGitState === true;
      const pullRequest = yield* lookupBranchPullRequest(cacheCwd, branch, {
        refresh,
        freshGitState,
        includeHeadRepository: options?.includeHeadRepository,
      });
      if (
        pullRequest === null ||
        pullRequest.state === "open" ||
        freshGitState ||
        options?.confirmTerminal === false
      ) {
        return pullRequest;
      }
      // A confirmed closed or merged result stays final until the branch or remotes change,
      // with a periodic fresh lookup so a new PR from a reused branch still shows up.
      const settledKey = `${cacheCwd}\u0000${branch}`;
      const now = yield* Clock.currentTimeMillis;
      const settled = settledPrLookupByBranchKey.get(settledKey);
      // Read before any fresh lookup, so a change made during it forces another one.
      const fingerprint = yield* readSettledPrLookupFingerprint(cacheCwd, branch);
      if (
        settled !== undefined &&
        settled.url === pullRequest.url &&
        settled.fingerprint === fingerprint &&
        now - settled.confirmedAtMs < Duration.toMillis(SETTLED_PR_LOOKUP_RECHECK_INTERVAL)
      ) {
        return pullRequest;
      }
      const confirmed = yield* lookupBranchPullRequest(cacheCwd, branch, {
        refresh: false,
        freshGitState: true,
        includeHeadRepository: options?.includeHeadRepository,
      });
      settledPrLookupByBranchKey.delete(settledKey);
      if (confirmed !== null && confirmed.state !== "open") {
        if (settledPrLookupByBranchKey.size >= PR_LOOKUP_CACHE_CAPACITY) {
          const oldestKey = settledPrLookupByBranchKey.keys().next().value;
          if (oldestKey !== undefined) settledPrLookupByBranchKey.delete(oldestKey);
        }
        settledPrLookupByBranchKey.set(settledKey, {
          url: confirmed.url,
          fingerprint,
          confirmedAtMs: now,
        });
      }
      return confirmed;
    }, branchPrLookups.withPermits(1));

    return {
      branchPullRequest,
      forgetPrLookupGitState,
    };
  });

export type GitManagerStatusLookup = Effect.Effect.Success<
  ReturnType<typeof makeGitManagerStatusLookup>
>;
