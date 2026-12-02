import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  GitCommandError,
  SourceControlProviderError,
  type GitManagerServiceError,
  type ThreadPullRequestKey,
  type VcsStatusLocalResult,
  type VcsStatusRemoteResult,
} from "@exodus/contracts/workspace";
import { mergeGitStatusParts } from "@exodus/shared/git";
import {
  normalizeThreadPullRequestKey,
  threadPullRequestKeyOf,
} from "../../../forge/threadPullRequests.ts";
import { sourceControlDefinitions } from "../../../forge/sourceControlDefinitions.ts";
import { detachStackFrame } from "../../worktrees/detachStackFrame.ts";
import * as GitVcsDriver from "../../driver/GitVcsDriver.ts";
import { isNonRepositoryGitStderr } from "../../driver/GitVcsDriverCore.ts";
import * as RuntimePolicy from "../../../../project/store/WorkspaceRuntimePolicy.ts";
import type { GitManager, GitRemoteStatusOptions } from "../GitManagerContract.ts";
import { toStatusPr, type BranchHeadContext, type PullRequestInfo } from "./GitManagerPullRequestBranch.ts";

const STATUS_RESULT_CACHE_TTL = Duration.seconds(1);
const STATUS_RESULT_CACHE_CAPACITY = 2_048;
const PR_LOOKUP_CACHE_TTL = Duration.seconds(60);
const PR_LOOKUP_NO_OPEN_PR_CACHE_TTL = Duration.minutes(5);
const PR_LOOKUP_FAILURE_BASE_TTL = Duration.seconds(20);
const PR_LOOKUP_FAILURE_MAX_TTL = Duration.minutes(15);
const PR_LOOKUP_CACHE_CAPACITY = 2_048;
const PR_LOOKUP_GIT_STATE_TTL = Duration.minutes(5);
// Turn end looks up the PR ~0.5 s after local status; older reads are read again.
const LOCAL_STATUS_GIT_READS_HANDOFF_TTL = Duration.seconds(5);
const SETTLED_PR_LOOKUP_RECHECK_INTERVAL = Duration.minutes(15);
// Shared by every background caller (backfill, settlement, cleanup), so startup discovery
// cannot fill the git and forge process slots that foreground work also needs.
const BRANCH_PR_LOOKUP_CONCURRENCY = 4;

const isSourceControlProviderError = Schema.is(SourceControlProviderError);

function prLookupFailureTtl(consecutiveFailures: number): Duration.Duration {
  const exponent = Math.max(0, consecutiveFailures - 1);
  const backoffMs = Duration.toMillis(PR_LOOKUP_FAILURE_BASE_TTL) * Math.pow(2, exponent);
  return Duration.min(Duration.millis(backoffMs), PR_LOOKUP_FAILURE_MAX_TTL);
}

function isNotGitRepositoryError(error: GitCommandError): boolean {
  return isNonRepositoryGitStderr(error.message);
}

export interface RememberedPrLookupValue {
  readonly readAtMs: number;
  readonly value: string | null;
}

// Inherited by fibers forked inside one lookup (including prLookupCache loaders), so it is
// closed and cleared when the lookup ends and bypassed if invalidateStatus bumps the epoch.
export interface SharedPrLookupGitReads {
  open: boolean;
  queriedProvider: boolean;
  readonly cwd: string;
  readonly epoch: number;
  remotes: ReadonlyArray<string> | undefined;
  readonly configValues: Map<string, RememberedPrLookupValue>;
  readonly remoteUrls: Map<string, RememberedPrLookupValue>;
}

export const prLookupGitReads = Context.Reference<SharedPrLookupGitReads | null>(
  "@exodus/server/workspace/source-control/git/workflows/GitManager/prLookupGitReads",
  { defaultValue: () => null },
);


export {
  STATUS_RESULT_CACHE_TTL,
  STATUS_RESULT_CACHE_CAPACITY,
  PR_LOOKUP_CACHE_TTL,
  PR_LOOKUP_NO_OPEN_PR_CACHE_TTL,
  PR_LOOKUP_FAILURE_BASE_TTL,
  PR_LOOKUP_FAILURE_MAX_TTL,
  PR_LOOKUP_CACHE_CAPACITY,
  PR_LOOKUP_GIT_STATE_TTL,
  LOCAL_STATUS_GIT_READS_HANDOFF_TTL,
  SETTLED_PR_LOOKUP_RECHECK_INTERVAL,
  BRANCH_PR_LOOKUP_CONCURRENCY,
};

export const makePrLookupGitReads = (deps: {
  readonly canonicalizeExistingPath: (value: string) => Effect.Effect<string, never>;
}) => {
  const { canonicalizeExistingPath } = deps;
  const normalizeStatusCacheKey = canonicalizeExistingPath;
  const prLookupEpochByCwd = new Map<string, number>();
  const prLookupEpoch = (cwd: string) => prLookupEpochByCwd.get(cwd) ?? 0;
  const bumpPrLookupEpoch = (cwd: string) =>
    normalizeStatusCacheKey(cwd).pipe(
      Effect.map((cacheKey) => {
        prLookupEpochByCwd.set(cacheKey, prLookupEpoch(cacheKey) + 1);
      }),
    );
  const isActivePrLookupGitReads = (
    shared: SharedPrLookupGitReads | null,
    cwd: string,
  ): shared is SharedPrLookupGitReads =>
    shared !== null && shared.open && shared.cwd === cwd && prLookupEpoch(cwd) === shared.epoch;
  const localStatusGitReads = new Map<
    string,
    Pick<SharedPrLookupGitReads, "epoch" | "configValues" | "remoteUrls">
  >();
  const recentLocalStatusGitReads = (cwd: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        const handoff = localStatusGitReads.get(cwd);
        if (handoff === undefined || handoff.epoch !== prLookupEpoch(cwd)) return undefined;
        const isFresh = (entry: RememberedPrLookupValue) =>
          now - entry.readAtMs < Duration.toMillis(LOCAL_STATUS_GIT_READS_HANDOFF_TTL);
        return {
          configValues: new Map([...handoff.configValues].filter(([, entry]) => isFresh(entry))),
          remoteUrls: new Map([...handoff.remoteUrls].filter(([, entry]) => isFresh(entry))),
        };
      }),
    );
  const openPrLookupGitReads = <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    cwd: string,
    handoff: Pick<SharedPrLookupGitReads, "configValues" | "remoteUrls"> | undefined,
  ) =>
    Effect.suspend(() => {
      const shared: SharedPrLookupGitReads = {
        open: true,
        queriedProvider: false,
        cwd,
        epoch: prLookupEpoch(cwd),
        remotes: undefined,
        configValues: handoff?.configValues ?? new Map(),
        remoteUrls: handoff?.remoteUrls ?? new Map(),
      };
      return effect.pipe(
        Effect.provideService(prLookupGitReads, shared),
        Effect.ensuring(
          Effect.sync(() => {
            shared.open = false;
            shared.queriedProvider = false;
            shared.remotes = undefined;
            shared.configValues.clear();
            shared.remoteUrls.clear();
          }),
        ),
      );
    });
  const withPrLookupGitReads = <A, E, R>(effect: Effect.Effect<A, E, R>, cwd: string) =>
    openPrLookupGitReads(effect, cwd, undefined);
  const withRecentLocalStatusGitReads = <A, E, R>(effect: Effect.Effect<A, E, R>, cwd: string) =>
    Effect.flatMap(recentLocalStatusGitReads(cwd), (handoff) =>
      openPrLookupGitReads(effect, cwd, handoff),
    );
  const withActivePrLookupGitReads = <A, E, R>(cwd: string, effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(prLookupGitReads, (shared) =>
      isActivePrLookupGitReads(shared, cwd) ? effect : withRecentLocalStatusGitReads(effect, cwd),
    );
  return {
    normalizeStatusCacheKey,
    prLookupEpoch,
    bumpPrLookupEpoch,
    isActivePrLookupGitReads,
    localStatusGitReads,
    recentLocalStatusGitReads,
    openPrLookupGitReads,
    withPrLookupGitReads,
    withRecentLocalStatusGitReads,
    withActivePrLookupGitReads,
  };
};

export type PrLookupGitReads = ReturnType<typeof makePrLookupGitReads>;

export interface GitManagerStatusDeps {
  readonly gitCore: GitVcsDriver.GitVcsDriver["Service"];
  readonly isProjectlessCwd: (cwd: string) => Effect.Effect<boolean, never>;
  readonly gitReads: PrLookupGitReads;
  readonly remote: {
    readonly resolveHostingProviderForLocalStatus: (
      cwd: string,
      branch: string | null,
    ) => Effect.Effect<
      import("@exodus/source-control-core/shared/definition").SourceControlProviderInfo | null,
      GitManagerServiceError,
      never
    >;
    readonly resolveLookupHeadContext: (
      cwd: string,
      details: {
        branch: string;
        upstreamRef: string | null;
        defaultBranch: string | null;
        remoteName?: string;
      },
    ) => Effect.Effect<
      { readonly headContext: BranchHeadContext; readonly lookup: boolean },
      GitManagerServiceError,
      never
    >;
    readonly isUnpublishedBranch: (
      cwd: string,
      headContext: Pick<BranchHeadContext, "headBranch" | "localBranch">,
    ) => Effect.Effect<boolean, GitCommandError | GitManagerServiceError, never>;
    readonly findLatestPrForHeadContext: (
      cwd: string,
      headContext: BranchHeadContext,
      defaultBranch: string | null,
    ) => Effect.Effect<PullRequestInfo | null, GitManagerServiceError, never>;
  };
}

export const makeGitManagerStatus = (deps: GitManagerStatusDeps) =>
  Effect.gen(function* () {
    const { gitCore, isProjectlessCwd, gitReads, remote } = deps;
    const {
      normalizeStatusCacheKey,
      withActivePrLookupGitReads,
      isActivePrLookupGitReads,
      prLookupEpoch,
      bumpPrLookupEpoch,
    } = gitReads;
    const resolveHostingProviderForLocalStatus = remote.resolveHostingProviderForLocalStatus;
    const resolveLookupHeadContext = remote.resolveLookupHeadContext;
    const isUnpublishedBranch = remote.isUnpublishedBranch;
    const findLatestPrForHeadContext = remote.findLatestPrForHeadContext;

    const nonRepositoryStatusDetails: GitVcsDriver.GitStatusDetails = {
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
    };
    const readLocalStatus = Effect.fn("readLocalStatus")(function* (
      cwd: string,
      includeBranchChanges: boolean,
    ) {
      if (yield* isProjectlessCwd(cwd)) return RuntimePolicy.NON_REPOSITORY_LOCAL_STATUS;
      const details = yield* gitCore
        .statusDetailsLocal(cwd, { includeDivergence: false, includeBranchChanges })
        .pipe(
          Effect.catchIf(isNotGitRepositoryError, () => Effect.succeed(nonRepositoryStatusDetails)),
        );
      const hostingProvider = details.hasOriginRemote
        ? yield* resolveHostingProviderForLocalStatus(cwd, details.branch)
        : null;

      return {
        isRepo: details.isRepo,
        ...(hostingProvider ? { sourceControlProvider: hostingProvider } : {}),
        hasPrimaryRemote: details.hasOriginRemote,
        isDefaultRef: details.isDefaultBranch,
        refName: details.branch,
        hasWorkingTreeChanges: details.hasWorkingTreeChanges,
        workingTree: details.workingTree,
        ...(details.branchChanges ? { branchChanges: details.branchChanges } : {}),
      } satisfies VcsStatusLocalResult;
    });
    const makeLocalStatusResultCache = (includeBranchChanges: boolean) =>
      Cache.makeWith((cwd: string) => readLocalStatus(cwd, includeBranchChanges), {
        capacity: STATUS_RESULT_CACHE_CAPACITY,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? STATUS_RESULT_CACHE_TTL : Duration.zero),
      });
    // Separate entries, so a read without totals is never served to a caller that shows them.
    const localStatusResultCache = yield* makeLocalStatusResultCache(true);
    const localStatusWithoutBranchChangesCache = yield* makeLocalStatusResultCache(false);
    const invalidateLocalStatusResultCache = (cwd: string) =>
      normalizeStatusCacheKey(cwd).pipe(
        Effect.flatMap((cacheKey) =>
          Effect.all([
            Cache.invalidate(localStatusResultCache, cacheKey),
            Cache.invalidate(localStatusWithoutBranchChangesCache, cacheKey),
          ]),
        ),
      );
    const prLookupCacheKey = (
      cwd: string,
      details: {
        branch: string;
        upstreamRef: string | null;
        defaultBranch: string | null;
        localBranchExists?: boolean;
        remoteName?: string | null;
      },
    ) =>
      [
        cwd,
        details.branch,
        details.upstreamRef ?? "",
        details.defaultBranch ?? "",
        details.localBranchExists === false ? "0" : "1",
        details.remoteName ?? "",
        String(prLookupEpoch(cwd)),
      ].join("\u0000");
    const prLookupFailureStreakByKey = new Map<string, number>();
    const nextPrLookupFailureTtl = (key: string) => {
      if (
        !prLookupFailureStreakByKey.has(key) &&
        prLookupFailureStreakByKey.size >= PR_LOOKUP_CACHE_CAPACITY
      ) {
        const oldestKey = prLookupFailureStreakByKey.keys().next().value;
        if (oldestKey !== undefined) {
          prLookupFailureStreakByKey.delete(oldestKey);
        }
      }
      const streak = (prLookupFailureStreakByKey.get(key) ?? 0) + 1;
      prLookupFailureStreakByKey.set(key, streak);
      return prLookupFailureTtl(streak);
    };
    const pullRequestStateChanges = yield* PubSub.sliding<ThreadPullRequestKey>(64);
    const lookupStates = new Map<
      string,
      { readonly state: PullRequestInfo["state"]; readonly isDraft: boolean }
    >();
    const noteLookupState = (pr: PullRequestInfo) =>
      Effect.suspend(() => {
        const parsed = sourceControlDefinitions.parseChangeRequestUrl(pr.url)?.link;
        if (parsed === undefined || parsed.number !== pr.number) return Effect.void;
        const key = normalizeThreadPullRequestKey(parsed);
        const id = threadPullRequestKeyOf(key);
        const previous = lookupStates.get(id);
        lookupStates.delete(id);
        if (lookupStates.size >= PR_LOOKUP_CACHE_CAPACITY) {
          const oldest = lookupStates.keys().next().value;
          if (oldest !== undefined) lookupStates.delete(oldest);
        }
        lookupStates.set(id, { state: pr.state, isDraft: pr.isDraft === true });
        return (previous?.state ?? "open") === pr.state &&
          (previous?.isDraft === true) === (pr.isDraft === true)
          ? Effect.void
          : PubSub.publish(pullRequestStateChanges, key);
      });
    const prLookupCache = yield* Cache.makeWith(
      (key: string) => {
        const [
          cwd = "",
          branch = "",
          upstreamRef = "",
          defaultBranch = "",
          branchExists = "1",
          remoteName = "",
        ] = key.split("\u0000");
        const details = {
          branch,
          upstreamRef: upstreamRef.length > 0 ? upstreamRef : null,
          defaultBranch: defaultBranch.length > 0 ? defaultBranch : null,
          localBranchExists: branchExists !== "0",
          ...(remoteName.length > 0 ? { remoteName } : {}),
        };
        return withActivePrLookupGitReads(
          cwd,
          Effect.gen(function* () {
            const { headContext, lookup } = yield* resolveLookupHeadContext(cwd, details);
            if (!lookup) {
              return { latest: null, headContext };
            }
            if (
              details.localBranchExists &&
              (details.upstreamRef === null || headContext.remoteName === null) &&
              (yield* isUnpublishedBranch(cwd, headContext))
            ) {
              return { latest: null, headContext };
            }
            const shared = yield* prLookupGitReads;
            if (isActivePrLookupGitReads(shared, cwd)) {
              shared.queriedProvider = true;
            }
            const latest = yield* findLatestPrForHeadContext(cwd, headContext, details.defaultBranch);
            if (latest !== null) yield* noteLookupState(latest);
            return { latest, headContext };
          }),
        );
      },
      {
        capacity: PR_LOOKUP_CACHE_CAPACITY,
        timeToLive: (exit, key) => {
          if (Exit.isSuccess(exit)) {
            prLookupFailureStreakByKey.delete(key);
            return exit.value.latest?.state === "open"
              ? PR_LOOKUP_CACHE_TTL
              : PR_LOOKUP_NO_OPEN_PR_CACHE_TTL;
          }
          return nextPrLookupFailureTtl(key);
        },
      },
    );
    const getPrLookup = (key: string) => detachStackFrame(Cache.get(prLookupCache, key));
    interface LastKnownPr {
      readonly pr: ReturnType<typeof toStatusPr> | null;
      readonly headSha: string | null;
      readonly upstreamRef: string | null;
      readonly headBranch: string;
      readonly remoteName: string | null;
      readonly headRemoteUrlKey: string | null;
    }
    const lastKnownPrByBranchKey = new Map<string, LastKnownPr>();
    const rememberLastKnownPr = (branchKey: string, entry: LastKnownPr) => {
      if (
        !lastKnownPrByBranchKey.has(branchKey) &&
        lastKnownPrByBranchKey.size >= PR_LOOKUP_CACHE_CAPACITY
      ) {
        const oldestKey = lastKnownPrByBranchKey.keys().next().value;
        if (oldestKey !== undefined) {
          lastKnownPrByBranchKey.delete(oldestKey);
        }
      }
      lastKnownPrByBranchKey.set(branchKey, entry);
    };
    const resolveLastKnownPr = (
      branchKey: string,
      current: Pick<LastKnownPr, "upstreamRef" | "headBranch" | "remoteName" | "headRemoteUrlKey">,
    ): LastKnownPr | null => {
      const lastKnown = lastKnownPrByBranchKey.get(branchKey);
      if (!lastKnown) return null;
      if (lastKnown.headBranch !== current.headBranch) {
        return null;
      }

      // Config read failures become null; require both remote URLs before treating a mismatch as real.
      if (lastKnown.headRemoteUrlKey !== null && current.headRemoteUrlKey !== null) {
        return lastKnown.headRemoteUrlKey === current.headRemoteUrlKey ? lastKnown : null;
      }

      if (
        lastKnown.upstreamRef !== null &&
        current.upstreamRef !== null &&
        lastKnown.remoteName !== null &&
        current.remoteName !== null
      ) {
        return lastKnown.remoteName === current.remoteName ? lastKnown : null;
      }
      return lastKnown;
    };
    const lookupStatusPr = Effect.fn("lookupStatusPr")(function* (
      cwd: string,
      details: {
        branch: string;
        upstreamRef: string | null;
        defaultBranch: string | null;
        isDefaultBranch: boolean;
      },
      refreshMissingPullRequest = false,
    ) {
      // Upstream changes must not orphan the same branch's fallback value.
      const branchKey = `${cwd}\u0000${details.branch}`;
      const cacheKey = prLookupCacheKey(cwd, details);
      if (refreshMissingPullRequest) {
        const cached = yield* Cache.getOption(prLookupCache, cacheKey).pipe(
          Effect.orElseSucceed(() => Option.none()),
        );
        if (Option.isSome(cached) && cached.value.latest === null) {
          yield* Cache.invalidate(prLookupCache, cacheKey);
        }
      }
      return yield* getPrLookup(cacheKey).pipe(
        Effect.map(({ latest, headContext }) => {
          if (!latest) return { pr: null, headSha: null, headContext };
          // Merged/closed matches are usually reverse-merge history, not the thread's PR context.
          if (details.isDefaultBranch && latest.state !== "open") {
            return { pr: null, headSha: null, headContext };
          }
          return { pr: toStatusPr(latest), headSha: latest.headSha ?? null, headContext };
        }),
        Effect.tap(({ pr, headSha, headContext }) =>
          Effect.sync(() =>
            rememberLastKnownPr(branchKey, {
              pr,
              headSha,
              upstreamRef: details.upstreamRef,
              headBranch: headContext.headBranch,
              remoteName: headContext.remoteName,
              headRemoteUrlKey: headContext.headRemoteUrlKey,
            }),
          ),
        ),
        Effect.map(({ pr, headSha }) => ({ pr, headSha })),
        Effect.catch((error) => {
          const fallback = lastKnownPrByBranchKey.get(branchKey)?.pr
            ? resolveLookupHeadContext(cwd, details).pipe(
                Effect.map(({ headContext }) =>
                  resolveLastKnownPr(branchKey, {
                    upstreamRef: details.upstreamRef,
                    headBranch: headContext.headBranch,
                    remoteName: headContext.remoteName,
                    headRemoteUrlKey: headContext.headRemoteUrlKey,
                  }),
                ),
              )
            : Effect.succeed(null);
          return Effect.logWarning("PR lookup failed.").pipe(
            Effect.annotateLogs({
              operation: "lookupStatusPr",
              branch: details.branch,
              errorTag:
                typeof error === "object" && error !== null && "_tag" in error
                  ? String(error._tag)
                  : typeof error,
              ...(isSourceControlProviderError(error)
                ? {
                    provider: error.provider,
                    providerOperation: error.operation,
                    ...(error.command === undefined ? {} : { providerCommand: error.command }),
                    errorDetail: error.detail,
                  }
                : {}),
            }),
            Effect.andThen(fallback),
            Effect.map((lastKnown) => ({
              pr: lastKnown?.pr ?? null,
              headSha: lastKnown?.headSha ?? null,
            })),
          );
        }),
      );
    });
    const readRemoteStatus = Effect.fn("readRemoteStatus")(function* (
      cwd: string,
      options?: GitRemoteStatusOptions,
    ) {
      if (yield* isProjectlessCwd(cwd)) return null;
      const details =
        options?.statusDetails ??
        (yield* gitCore
          .statusDetailsRemote(cwd, options)
          .pipe(Effect.catchIf(isNotGitRepositoryError, () => Effect.succeed(null))));
      if (details === null || !details.isRepo) {
        return null;
      }

      const { pr, headSha } =
        details.branch !== null && details.hasPrimaryRemote
          ? yield* lookupStatusPr(
              cwd,
              {
                branch: details.branch,
                upstreamRef: details.upstreamRef,
                defaultBranch: details.defaultBranch,
                isDefaultBranch: details.isDefaultBranch,
              },
              options?.refreshMissingPullRequest,
            )
          : { pr: null, headSha: null };
      // Squash and rebase merges land new commits, so HEAD never becomes reachable from the base.
      const shippedByMergedPr =
        pr?.state === "merged" &&
        headSha !== null &&
        (yield* Effect.gen(function* () {
          const defaultBranch =
            details.defaultBranch ??
            (yield* gitCore.resolvePrimaryRemoteName(cwd).pipe(
              Effect.flatMap((remoteName) => gitCore.resolveDefaultBranchName(cwd, remoteName)),
              Effect.orElseSucceed(() => null),
            ));
          const mergedIntoDefault =
            defaultBranch === null
              ? pr.baseRef === "main" || pr.baseRef === "master"
              : pr.baseRef === defaultBranch;
          if (!mergedIntoDefault) return false;
          return yield* gitCore.resolveCommit({ cwd, revision: "HEAD" }).pipe(
            Effect.map(({ commitSha }) => commitSha === headSha),
            Effect.orElseSucceed(() => false),
          );
        }));

      return {
        hasUpstream: details.hasUpstream,
        // A real upstream delta stays; only the no-upstream fallback counts against the base.
        aheadCount: shippedByMergedPr && !details.hasUpstream ? 0 : details.aheadCount,
        behindCount: details.behindCount,
        aheadOfDefaultCount: shippedByMergedPr ? 0 : details.aheadOfDefaultCount,
        pr,
      } satisfies VcsStatusRemoteResult;
    });
    const remoteStatusResultCache = yield* Cache.makeWith((cwd: string) => readRemoteStatus(cwd), {
      capacity: STATUS_RESULT_CACHE_CAPACITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? STATUS_RESULT_CACHE_TTL : Duration.zero),
    });
    const invalidateRemoteStatusResultCache = (cwd: string) =>
      normalizeStatusCacheKey(cwd).pipe(
        Effect.flatMap((cacheKey) => Cache.invalidate(remoteStatusResultCache, cacheKey)),
      );
    const localStatus: GitManager["Service"]["localStatus"] = Effect.fn("localStatus")(
      function* (input, options) {
        if (yield* isProjectlessCwd(input.cwd)) return RuntimePolicy.NON_REPOSITORY_LOCAL_STATUS;
        const cacheKey = yield* normalizeStatusCacheKey(input.cwd);
        return yield* Cache.get(
          options?.includeBranchChanges === false
            ? localStatusWithoutBranchChangesCache
            : localStatusResultCache,
          cacheKey,
        );
      },
    );
    const remoteStatus: GitManager["Service"]["remoteStatus"] = Effect.fn("remoteStatus")(
      function* (input, options) {
        if (yield* RuntimePolicy.isProjectlessCwd(input.cwd)) return null;
        const cacheKey = yield* normalizeStatusCacheKey(input.cwd);
        return yield* options?.refreshUpstream === false || options?.refreshMissingPullRequest
          ? readRemoteStatus(cacheKey, options)
          : Cache.get(remoteStatusResultCache, cacheKey);
      },
    );
    const status: GitManager["Service"]["status"] = Effect.fn("status")(function* (input) {
      const [local, remote] = yield* Effect.all([localStatus(input), remoteStatus(input)], {
        concurrency: "unbounded",
      });
      return mergeGitStatusParts(local, remote);
    });
    const invalidateLocalStatus: GitManager["Service"]["invalidateLocalStatus"] = Effect.fn(
      "invalidateLocalStatus",
    )(function* (cwd) {
      yield* invalidateLocalStatusResultCache(cwd);
    });
    const invalidateRemoteStatus: GitManager["Service"]["invalidateRemoteStatus"] = Effect.fn(
      "invalidateRemoteStatus",
    )(function* (cwd) {
      yield* invalidateRemoteStatusResultCache(cwd);
    });
    const invalidateStatus = (cwd: string) =>
      Effect.gen(function* () {
        yield* invalidateLocalStatusResultCache(cwd);
        yield* invalidateRemoteStatusResultCache(cwd);
        yield* bumpPrLookupEpoch(cwd);
      });

    const subscribePullRequestStateChanges = PubSub.subscribe(pullRequestStateChanges).pipe(
      Effect.map((subscription) => Stream.fromSubscription(subscription)),
    );

    return {
      localStatus,
      remoteStatus,
      status,
      invalidateLocalStatus,
      invalidateRemoteStatus,
      invalidateStatus,
      lookupStatusPr,
      readRemoteStatus,
      prLookupCache,
      getPrLookup,
      prLookupCacheKey,
      subscribePullRequestStateChanges,
      normalizeStatusCacheKey,
    };
  });

export type GitManagerStatus = Effect.Effect.Success<ReturnType<typeof makeGitManagerStatus>>;
