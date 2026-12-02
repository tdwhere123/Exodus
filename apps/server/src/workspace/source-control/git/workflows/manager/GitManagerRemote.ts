import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { GitCommandError, type GitManagerServiceError } from "@exodus/contracts/workspace";
import { extractBranchNameFromRemoteRef } from "../../status/remoteRefs.ts";
import { sourceControlDefinitions } from "../../../forge/sourceControlDefinitions.ts";
import * as GitVcsDriver from "../../driver/GitVcsDriver.ts";
import * as SourceControlProvider from "@exodus/source-control-core/server/SourceControlProvider";
import * as SourceControlProviderRegistry from "../../../forge/SourceControlProviderRegistry.ts";
import {
  prLookupGitReads,
  STATUS_RESULT_CACHE_CAPACITY,
  type PrLookupGitReads,
  type SharedPrLookupGitReads,
} from "./GitManagerStatus.ts";
import {
  isPullRequestWorktreeLocalBranchName,
  matchesBranchHeadContext,
  parseRepositoryNameWithOwnerFromRemoteUrl,
  parseRepositoryOwnerLogin,
  pullRequestUpdatedAtDescOrder,
  toPullRequestInfo,
  type BranchHeadContext,
  type PullRequestInfo,
} from "./GitManagerPullRequestBranch.ts";

export function parseRemoteNames(stdout: string): ReadonlyArray<string> {
  return stdout
    .split("\n")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
}

// A branch remote of "." tracks another local branch, which no change request can have as its head.
export function publishedRemoteName(branchRemote: string | null): string | null {
  return branchRemote === "." ? null : branchRemote;
}

function headBranchProbe(
  provider: SourceControlProvider.SourceControlProvider["Service"],
  headSelectors: ReadonlyArray<string>,
  state: "open" | "all",
  ownerHeadSelector?: string,
) {
  return (
    provider.headBranchProbe?.({ headSelectors, state, ownerHeadSelector }) ?? {
      headSelectors,
      limit: state === "open" ? 1 : 20,
    }
  );
}

function appendUnique(values: string[], next: string | null | undefined): void {
  const trimmed = next?.trim() ?? "";
  if (trimmed.length === 0 || values.includes(trimmed)) {
    return;
  }
  values.push(trimmed);
}


export interface GitManagerRemoteDeps {
  readonly gitCore: GitVcsDriver.GitVcsDriver["Service"];
  readonly sourceControlProviders: SourceControlProviderRegistry.SourceControlProviderRegistry["Service"];
  readonly sourceControlProvider: (
    cwd: string,
  ) => Effect.Effect<
    SourceControlProvider.SourceControlProvider["Service"],
    GitManagerServiceError,
    never
  >;
  readonly readRemoteUrl: (
    cwd: string,
    remoteName: string,
  ) => Effect.Effect<string | null, GitManagerServiceError, never>;
  readonly gitReads: PrLookupGitReads;
}

export const makeGitManagerRemote = (deps: GitManagerRemoteDeps) => {
  const { gitCore, sourceControlProviders, sourceControlProvider, readRemoteUrl, gitReads } = deps;
  const { prLookupEpoch, isActivePrLookupGitReads, localStatusGitReads } = gitReads;

    const readLookupRemotes = (cwd: string, operation: string) =>
      Effect.flatMap(prLookupGitReads, (shared) => {
        if (isActivePrLookupGitReads(shared, cwd) && shared.remotes !== undefined) {
          return Effect.succeed(shared.remotes);
        }
        return gitCore
          .execute({
            operation,
            cwd,
            args: ["remote"],
            timeoutMs: 5_000,
          })
          .pipe(
            Effect.map((result) => parseRemoteNames(result.stdout)),
            Effect.tap((remoteNames) =>
              Effect.sync(() => {
                if (isActivePrLookupGitReads(shared, cwd)) {
                  shared.remotes = remoteNames;
                }
              }),
            ),
          );
      });
    const readLookupConfigValue = (cwd: string, key: string) =>
      Effect.flatMap(prLookupGitReads, (shared) => {
        if (isActivePrLookupGitReads(shared, cwd)) {
          const cached = shared.configValues.get(key);
          if (cached !== undefined) return Effect.succeed(cached.value);
        }
        return Clock.currentTimeMillis.pipe(
          Effect.flatMap((readAtMs) =>
            gitCore.readConfigValue(cwd, key).pipe(
              Effect.tap((value) =>
                Effect.sync(() => {
                  if (isActivePrLookupGitReads(shared, cwd)) {
                    shared.configValues.set(key, { readAtMs, value });
                  }
                }),
              ),
            ),
          ),
        );
      });
    const readLookupRemoteUrl = (cwd: string, remoteName: string) =>
      Effect.flatMap(prLookupGitReads, (shared) => {
        if (isActivePrLookupGitReads(shared, cwd)) {
          const cached = shared.remoteUrls.get(remoteName);
          if (cached !== undefined) return Effect.succeed(cached.value);
        }
        return Clock.currentTimeMillis.pipe(
          Effect.flatMap((readAtMs) =>
            readRemoteUrl(cwd, remoteName).pipe(
              Effect.tap((remoteUrl) =>
                Effect.sync(() => {
                  if (isActivePrLookupGitReads(shared, cwd)) {
                    shared.remoteUrls.set(remoteName, { readAtMs, value: remoteUrl });
                  }
                }),
              ),
            ),
          ),
        );
      });

    const readConfigValueNullable = (cwd: string, key: string) =>
      readLookupConfigValue(cwd, key).pipe(Effect.orElseSucceed(() => null));
    const readRemoteUrlNullable = (cwd: string, remoteName: string) =>
      readLookupRemoteUrl(cwd, remoteName).pipe(Effect.orElseSucceed(() => null));

    // Whether the remote's host creates change requests in this remote's repository. A host's tools
    // can let configuration, such as gh's default repository, name another one.
    const targetsRemote = Effect.fn("targetsRemote")(function* (
      cwd: string,
      remoteName: string,
      remote: { readonly remoteUrl: string | null; readonly repositoryNameWithOwner: string | null },
    ) {
      const provider =
        remote.remoteUrl === null ? null : sourceControlDefinitions.recognizeRemote(remote.remoteUrl);
      if (remote.remoteUrl === null || provider === null) return true;
      const context = { provider, remoteName, remoteUrl: remote.remoteUrl };
      const handle = yield* sourceControlProviders
        .resolveHandle({ cwd, context })
        .pipe(Effect.orElseSucceed(() => null));
      const createsChangeRequestsIn = handle?.provider.createsChangeRequestsIn;
      if (createsChangeRequestsIn === undefined) return true;
      return yield* createsChangeRequestsIn({
        cwd,
        context: handle?.context ?? context,
        repository: remote.repositoryNameWithOwner,
      });
    });

    const resolveHostingProvider = Effect.fn("resolveHostingProvider")(function* (
      cwd: string,
      branch: string | null,
    ) {
      const preferredRemoteName =
        branch === null
          ? "origin"
          : ((yield* readConfigValueNullable(cwd, `branch.${branch}.remote`)) ?? "origin");
      const remoteUrl =
        (yield* readRemoteUrlNullable(cwd, preferredRemoteName)) ??
        (yield* readRemoteUrlNullable(cwd, "origin"));

      const provider = remoteUrl ? sourceControlDefinitions.recognizeRemote(remoteUrl) : null;
      if (!remoteUrl || provider?.kind !== "unknown") return provider;
      const handle = yield* sourceControlProviders
        .resolveHandle({
          cwd,
          context: { provider, remoteName: preferredRemoteName, remoteUrl },
        })
        .pipe(Effect.orElseSucceed(() => null));
      return handle?.context?.provider ?? provider;
    });
    const resolveHostingProviderForLocalStatus = (cwd: string, branch: string | null) =>
      Effect.suspend(() => {
        const reads: SharedPrLookupGitReads = {
          open: true,
          queriedProvider: false,
          cwd,
          epoch: prLookupEpoch(cwd),
          remotes: undefined,
          configValues: new Map(),
          remoteUrls: new Map(),
        };
        return resolveHostingProvider(cwd, branch).pipe(
          Effect.provideService(prLookupGitReads, reads),
          Effect.ensuring(
            Effect.sync(() => {
              reads.open = false;
              localStatusGitReads.delete(cwd);
              if (localStatusGitReads.size >= STATUS_RESULT_CACHE_CAPACITY) {
                const oldestCwd = localStatusGitReads.keys().next().value;
                if (oldestCwd !== undefined) localStatusGitReads.delete(oldestCwd);
              }
              localStatusGitReads.set(cwd, reads);
            }),
          ),
        );
      });

    const resolveRemoteRepositoryContext = Effect.fn("resolveRemoteRepositoryContext")(function* (
      cwd: string,
      remoteName: string | null,
    ) {
      if (!remoteName) {
        return {
          remoteUrl: null,
          remoteUrlKey: null,
          repositoryNameWithOwner: null,
          ownerLogin: null,
        };
      }

      const remoteUrl = yield* readRemoteUrlNullable(cwd, remoteName);
      let repositoryNameWithOwner = parseRepositoryNameWithOwnerFromRemoteUrl(remoteUrl);
      if (
        remoteUrl !== null &&
        /^https?:\/\//iu.test(remoteUrl) &&
        (repositoryNameWithOwner?.split("/").length ?? 0) > 2
      ) {
        const kind = sourceControlDefinitions.recognizeRemote(remoteUrl)?.kind;
        const provider =
          kind === undefined
            ? undefined
            : yield* (
                kind === "unknown" ? sourceControlProvider(cwd) : sourceControlProviders.get(kind)
              ).pipe(Effect.orElseSucceed(() => undefined));
        repositoryNameWithOwner = parseRepositoryNameWithOwnerFromRemoteUrl(remoteUrl, provider);
      }
      return {
        remoteUrl,
        remoteUrlKey: remoteUrl ? sourceControlDefinitions.repositoryKeyFromRemote(remoteUrl) : null,
        repositoryNameWithOwner,
        ownerLogin: parseRepositoryOwnerLogin(repositoryNameWithOwner),
      };
    });

    const resolveHeadAndOriginContexts = (cwd: string, remoteName: string | null) =>
      remoteName === "origin"
        ? resolveRemoteRepositoryContext(cwd, "origin").pipe(
            Effect.map((origin) => [origin, origin] as const),
          )
        : Effect.all(
            [
              resolveRemoteRepositoryContext(cwd, remoteName),
              resolveRemoteRepositoryContext(cwd, "origin"),
            ],
            { concurrency: "unbounded" },
          );

    const resolveBranchHeadContext = Effect.fn("resolveBranchHeadContext")(function* (
      cwd: string,
      details: { branch: string; upstreamRef: string | null; remoteName?: string },
    ) {
      const branchRemote =
        details.remoteName ??
        (yield* readConfigValueNullable(cwd, `branch.${details.branch}.remote`));
      const remoteName = publishedRemoteName(branchRemote);
      const headBranchFromUpstream =
        details.upstreamRef && branchRemote !== "."
          ? extractBranchNameFromRemoteRef(details.upstreamRef, { remoteName })
          : "";
      const headBranch = headBranchFromUpstream.length > 0 ? headBranchFromUpstream : details.branch;
      const shouldProbeLocalBranchSelector =
        headBranchFromUpstream.length === 0 || headBranch === details.branch;

      const [remoteRepository, originRepository] = yield* resolveHeadAndOriginContexts(
        cwd,
        remoteName,
      );

      // With no origin to compare against, the only remote is the repository change requests
      // are created in unless the host's own configuration names another, so a branch on it is
      // not a fork. With several remotes, or with that other target, it may still be a fork.
      const isOnlyRemote =
        remoteName !== null &&
        remoteName !== "origin" &&
        originRepository.remoteUrlKey === null &&
        (yield* readLookupRemotes(cwd, "GitManager.resolveBranchHeadContext.remotes").pipe(
          Effect.map((remotes) => remotes.length),
          Effect.orElseSucceed(() => 0),
        )) === 1 &&
        (yield* targetsRemote(cwd, remoteName, remoteRepository));
      const isForeignRemote = remoteName !== null && remoteName !== "origin" && !isOnlyRemote;

      const isCrossRepository =
        (remoteRepository.repositoryNameWithOwner !== null &&
        originRepository.repositoryNameWithOwner !== null
          ? remoteRepository.repositoryNameWithOwner.toLowerCase() !==
            originRepository.repositoryNameWithOwner.toLowerCase()
          : isForeignRemote && remoteRepository.repositoryNameWithOwner !== null) ||
        // A fork as origin, with the host targeting another remote such as upstream.
        (remoteName !== null &&
          !isOnlyRemote &&
          remoteRepository.repositoryNameWithOwner !== null &&
          !(yield* targetsRemote(cwd, remoteName, remoteRepository)));

      const ownerHeadSelector =
        remoteRepository.ownerLogin && headBranch.length > 0
          ? `${remoteRepository.ownerLogin}:${headBranch}`
          : null;
      const remoteAliasHeadSelector =
        remoteName && headBranch.length > 0 ? `${remoteName}:${headBranch}` : null;
      const shouldProbeRemoteOwnedSelectors = isCrossRepository || isForeignRemote;

      const headSelectors: string[] = [];
      if (isCrossRepository && shouldProbeRemoteOwnedSelectors) {
        appendUnique(headSelectors, ownerHeadSelector);
        appendUnique(
          headSelectors,
          remoteAliasHeadSelector !== ownerHeadSelector ? remoteAliasHeadSelector : null,
        );
      }
      if (shouldProbeLocalBranchSelector) {
        appendUnique(headSelectors, details.branch);
      }
      appendUnique(headSelectors, headBranch !== details.branch ? headBranch : null);
      if (!isCrossRepository && shouldProbeRemoteOwnedSelectors) {
        appendUnique(headSelectors, ownerHeadSelector);
        appendUnique(
          headSelectors,
          remoteAliasHeadSelector !== ownerHeadSelector ? remoteAliasHeadSelector : null,
        );
      }

      return {
        localBranch: details.branch,
        headBranch,
        headSelectors,
        preferredHeadSelector:
          ownerHeadSelector && isCrossRepository ? ownerHeadSelector : headBranch,
        remoteName,
        headRemoteUrlKey:
          remoteRepository.remoteUrlKey ??
          (remoteName === null ? originRepository.remoteUrlKey : null),
        targetRemoteUrlKey: originRepository.remoteUrlKey,
        headRepositoryNameWithOwner: remoteRepository.repositoryNameWithOwner,
        headRepositoryOwnerLogin: remoteRepository.ownerLogin,
        isCrossRepository,
      } satisfies BranchHeadContext;
    });

    // Remote names can contain slashes; match refs literally.
    const findRemoteTrackingRemote = Effect.fn("findRemoteTrackingRemote")(function* (
      cwd: string,
      branch: string,
      preferredRemoteName: string | null,
    ) {
      if (branch.length === 0) return null;
      return yield* Effect.gen(function* () {
        const remoteNames = yield* readLookupRemotes(
          cwd,
          "GitManager.findRemoteTrackingRemote.remotes",
        );
        if (remoteNames.length === 0) return null;
        const refs = new Set(
          (yield* gitCore.execute({
            operation: "GitManager.findRemoteTrackingRemote.refs",
            cwd,
            args: [
              "for-each-ref",
              "--format=%(refname)",
              ...remoteNames.map((name) => `refs/remotes/${name}/${branch}`),
            ],
            timeoutMs: 5_000,
          })).stdout
            .split("\n")
            .map((ref) => ref.trim())
            .filter((ref) => ref.length > 0),
        );
        const matching = remoteNames.filter((name) => refs.has(`refs/remotes/${name}/${branch}`));
        if (preferredRemoteName !== null && matching.includes(preferredRemoteName)) {
          return preferredRemoteName;
        }
        if (matching.includes("origin")) return "origin";
        return matching[0] ?? null;
      });
    });

    const findPublishedBranchRemote = Effect.fn("findPublishedBranchRemote")(function* (
      cwd: string,
      branch: string,
    ) {
      const localRef = `refs/heads/${branch}`;
      const remoteNames = yield* readLookupRemotes(
        cwd,
        "GitManager.findPublishedBranchRemote.remotes",
      );
      if (remoteNames.length === 0) return null;

      const refs = yield* gitCore.execute({
        operation: "GitManager.findPublishedBranchRemote",
        cwd,
        args: [
          "for-each-ref",
          "--format=%(refname)%00%(objectname)",
          localRef,
          ...remoteNames.map((name) => `refs/remotes/${name}/${branch}`),
        ],
        timeoutMs: 5_000,
      });
      const oidByRef = new Map(
        refs.stdout
          .split("\n")
          .map((line) => line.trim().split("\u0000"))
          .filter((entry): entry is [string, string] => entry.length === 2),
      );
      const localOid = oidByRef.get(localRef);
      if (!localOid) return null;

      const remoteRefs = remoteNames.flatMap((name) => {
        const oid = oidByRef.get(`refs/remotes/${name}/${branch}`);
        return oid ? [{ name, oid }] : [];
      });
      const exactRemotes = remoteRefs.filter((remote) => remote.oid === localOid);
      if (exactRemotes.length > 1) return null;
      let remoteName = exactRemotes[0]?.name;
      if (remoteName === undefined) {
        const ancestorRemotes = yield* Effect.forEach(
          remoteRefs,
          (remote) =>
            gitCore
              .execute({
                operation: "GitManager.findPublishedBranchRemote.ancestor",
                cwd,
                args: ["merge-base", "--is-ancestor", remote.oid, localOid],
                allowNonZeroExit: true,
                timeoutMs: 5_000,
              })
              .pipe(
                Effect.flatMap((result) => {
                  // Exit 1 means non-ancestor; other failures must reject inference rather than pick another fork.
                  if (result.exitCode === 0) return Effect.succeed(remote.name);
                  if (result.exitCode === 1) return Effect.succeed(null);
                  return new GitCommandError({
                    operation: "GitManager.findPublishedBranchRemote.ancestor",
                    command: "git merge-base --is-ancestor",
                    cwd,
                    exitCode: result.exitCode,
                    detail: "Ancestry probe failed; rejecting ancestry inference.",
                  });
                }),
              ),
          { concurrency: "unbounded" },
        );
        const matches = ancestorRemotes.filter((name) => name !== null);
        if (matches.length !== 1) return null;
        remoteName = matches[0];
      }
      if (remoteName === undefined) return null;
      const remoteUrl = yield* readRemoteUrlNullable(cwd, remoteName);
      return remoteUrl === null ? null : remoteName;
    });

    // worktree add can set the branch's base as upstream; that is not its published PR head.
    const resolveLookupHeadContext = Effect.fn("resolveLookupHeadContext")(function* (
      cwd: string,
      details: {
        branch: string;
        upstreamRef: string | null;
        defaultBranch: string | null;
        remoteName?: string;
      },
    ) {
      const headContext = yield* resolveBranchHeadContext(cwd, details);
      if (details.upstreamRef === null) {
        const remoteName = yield* findPublishedBranchRemote(cwd, details.branch).pipe(
          Effect.orElseSucceed(() => null),
        );
        if (remoteName !== null && remoteName !== headContext.remoteName) {
          return {
            headContext: yield* resolveBranchHeadContext(cwd, { ...details, remoteName }),
            lookup: true,
          };
        }
      }
      // A fork's default branch can be a PR head. When that fork is origin it is also where new
      // branches start, so only a branch made for a pull request takes it as its head.
      const tracksForkHead =
        headContext.isCrossRepository &&
        (headContext.remoteName !== "origin" || isPullRequestWorktreeLocalBranchName(details.branch));
      if (headContext.headBranch === details.branch || tracksForkHead) {
        return { headContext, lookup: true };
      }
      const upstreamHeadIsBase =
        headContext.headBranch === details.defaultBranch ||
        (details.defaultBranch === null &&
          (headContext.headBranch === "main" || headContext.headBranch === "master")) ||
        headContext.headBranch ===
          (yield* gitCore.readBranchBase(cwd, details.branch).pipe(Effect.orElseSucceed(() => null)));
      if (!upstreamHeadIsBase) {
        return { headContext, lookup: true };
      }
      const remoteName = yield* findRemoteTrackingRemote(
        cwd,
        details.branch,
        headContext.remoteName,
      ).pipe(Effect.orElseSucceed(() => null));
      if (remoteName === null) {
        return { headContext, lookup: false };
      }
      const ownNameContext = yield* resolveBranchHeadContext(cwd, {
        branch: details.branch,
        upstreamRef: null,
        remoteName,
      });
      return { headContext: ownNameContext, lookup: true };
    });

    const isUnpublishedBranch = Effect.fn("isUnpublishedBranch")(function* (
      cwd: string,
      headContext: Pick<BranchHeadContext, "headBranch" | "localBranch">,
    ) {
      if (headContext.headBranch.length === 0) {
        return false;
      }
      const matchesRef = (pattern: string) =>
        gitCore
          .execute({
            operation: "GitManager.isUnpublishedBranch",
            cwd,
            args: ["for-each-ref", "--count=1", "--format=%(refname)", pattern],
            timeoutMs: 5_000,
          })
          .pipe(Effect.map((result) => result.stdout.trim().length > 0));

      return yield* Effect.gen(function* () {
        const [configuredRemote, configuredMerge] = yield* Effect.all(
          [
            readLookupConfigValue(cwd, `branch.${headContext.localBranch}.remote`),
            gitCore.readConfigValue(cwd, `branch.${headContext.localBranch}.merge`),
          ],
          { concurrency: "unbounded" },
        );
        if (configuredRemote !== null && configuredRemote !== "." && configuredMerge !== null) {
          return false;
        }

        const [tracksAnyRemote, trackedRemote] = yield* Effect.all(
          [matchesRef("refs/remotes"), findRemoteTrackingRemote(cwd, headContext.headBranch, null)],
          { concurrency: "unbounded" },
        );
        return tracksAnyRemote && trackedRemote === null;
      }).pipe(Effect.orElseSucceed(() => false));
    });

    const findOpenPr = Effect.fn("findOpenPr")(function* (
      cwd: string,
      headContext: Pick<
        BranchHeadContext,
        | "headBranch"
        | "headSelectors"
        | "headRepositoryNameWithOwner"
        | "headRepositoryOwnerLogin"
        | "isCrossRepository"
      >,
      ownerHeadSelector?: string,
    ) {
      const provider = yield* sourceControlProvider(cwd);
      const probe = headBranchProbe(provider, headContext.headSelectors, "open", ownerHeadSelector);
      for (const headSelector of probe.headSelectors) {
        const pullRequests = yield* provider.listChangeRequests({
          cwd,
          headSelector,
          state: "open",
          limit: probe.limit,
        });
        const normalizedPullRequests = pullRequests.map(toPullRequestInfo);

        const firstPullRequest = normalizedPullRequests.find((pullRequest) =>
          matchesBranchHeadContext(pullRequest, headContext),
        );
        if (firstPullRequest) {
          return {
            ...firstPullRequest,
            state: "open",
            updatedAt: Option.none(),
          } satisfies PullRequestInfo;
        }
      }

      return null;
    });

    // A host that targets another repository (gh's upstream) misses a pull request merged
    // inside the branch's own repository. Kept out of status so it cannot hide Create PR upstream.
    const findMergedPrInHeadRepository = Effect.fn("findMergedPrInHeadRepository")(function* (
      cwd: string,
      headContext: BranchHeadContext,
    ) {
      if (!headContext.isCrossRepository || headContext.headRepositoryNameWithOwner === null) {
        return null;
      }
      const provider = yield* sourceControlProvider(cwd);
      if (provider.createsChangeRequestsIn === undefined) return null;
      const sameRepository = { ...headContext, isCrossRepository: false };
      const pullRequests = yield* provider.listChangeRequests({
        cwd,
        headSelector: headContext.headBranch,
        state: "all",
        limit: 20,
        repository: headContext.headRepositoryNameWithOwner,
      });
      const merged = pullRequests
        .map(toPullRequestInfo)
        .filter((pr) => pr.state === "merged" && matchesBranchHeadContext(pr, sameRepository));
      return Arr.sort(merged, pullRequestUpdatedAtDescOrder)[0] ?? null;
    });

    const findLatestPrForHeadContext = Effect.fn("findLatestPrForHeadContext")(function* (
      cwd: string,
      headContext: BranchHeadContext,
      defaultBranch: string | null,
    ) {
      const parsedByNumber = new Map<number, PullRequestInfo>();

      const provider = yield* sourceControlProvider(cwd);
      const probe = headBranchProbe(
        provider,
        headContext.headSelectors,
        "all",
        headContext.headBranch === defaultBranch && headContext.headRepositoryOwnerLogin
          ? `${headContext.headRepositoryOwnerLogin}:${defaultBranch}`
          : undefined,
      );
      let pageWasFull = false;
      for (const headSelector of probe.headSelectors) {
        const pullRequests = yield* provider.listChangeRequests({
          cwd,
          headSelector,
          state: "all",
          limit: probe.limit,
        });
        pageWasFull ||= pullRequests.length >= probe.limit;

        for (const pr of pullRequests.map(toPullRequestInfo)) {
          if (!matchesBranchHeadContext(pr, headContext)) {
            continue;
          }
          parsedByNumber.set(pr.number, pr);
        }
      }
      const parsed = Arr.sort(parsedByNumber.values(), pullRequestUpdatedAtDescOrder);

      const latestOpenPr = parsed.find((pr) => pr.state === "open");
      if (latestOpenPr) {
        return latestOpenPr;
      }
      // Forks reusing the head name can fill the page before the branch's own open PR.
      if (pageWasFull) {
        const openPr = yield* findOpenPr(
          cwd,
          headContext,
          headContext.headRepositoryOwnerLogin
            ? `${headContext.headRepositoryOwnerLogin}:${headContext.headBranch}`
            : undefined,
        );
        if (openPr) return openPr;
      }
      return parsed[0] ?? null;
    });

  return {
    readLookupRemotes,
    readLookupConfigValue,
    readLookupRemoteUrl,
    readConfigValueNullable,
    readRemoteUrlNullable,
    targetsRemote,
    resolveHostingProvider,
    resolveHostingProviderForLocalStatus,
    resolveRemoteRepositoryContext,
    resolveBranchHeadContext,
    findRemoteTrackingRemote,
    findPublishedBranchRemote,
    resolveLookupHeadContext,
    isUnpublishedBranch,
    findOpenPr,
    findMergedPrInHeadRepository,
    findLatestPrForHeadContext,
  };
};

export type GitManagerRemote = ReturnType<typeof makeGitManagerRemote>;
