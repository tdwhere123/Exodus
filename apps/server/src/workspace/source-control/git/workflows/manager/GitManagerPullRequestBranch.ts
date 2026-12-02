import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import {
  GitManagerError,
  GitPullRequestMaterializationError,
  type ChangeRequest,
  type GitManagerServiceError,
} from "@exodus/contracts/workspace";
import { sanitizeBranchFragment } from "@exodus/shared/git";
import { isSshRemoteUrl } from "@exodus/shared/sourceControl";
import { sourceControlDefinitions } from "../../../forge/sourceControlDefinitions.ts";
import * as GitVcsDriver from "../../driver/GitVcsDriver.ts";
import * as SourceControlProvider from "@exodus/source-control-core/server/SourceControlProvider";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import type { GitManager } from "../GitManagerContract.ts";

export interface OpenPrInfo {
  number: number;
  title: string;
  url: string;
  baseRefName: string;
  headRefName: string;
}

export interface PullRequestInfo extends OpenPrInfo, PullRequestHeadRemoteInfo {
  state: "open" | "closed" | "merged";
  isDraft?: boolean;
  closedAt?: string | null;
  mergedAt?: string | null;
  updatedAt: Option.Option<DateTime.Utc>;
  headSha?: string | undefined;
}

export const pullRequestUpdatedAtDescOrder: Order.Order<PullRequestInfo> = Order.mapInput(
  Order.flip(Option.makeOrder(DateTime.Order)),
  (pullRequest) => pullRequest.updatedAt,
);

export interface ResolvedPullRequest {
  number: number;
  title: string;
  url: string;
  baseBranch: string;
  headBranch: string;
  state: "open" | "closed" | "merged";
}

export interface PullRequestHeadRemoteInfo {
  isCrossRepository?: boolean | undefined;
  headRepositoryNameWithOwner?: string | null | undefined;
  headRepositoryOwnerLogin?: string | null | undefined;
}

export interface BranchHeadContext {
  localBranch: string;
  headBranch: string;
  headSelectors: ReadonlyArray<string>;
  preferredHeadSelector: string;
  remoteName: string | null;
  headRemoteUrlKey: string | null;
  targetRemoteUrlKey: string | null;
  headRepositoryNameWithOwner: string | null;
  headRepositoryOwnerLogin: string | null;
  isCrossRepository: boolean;
}

export function pullRequestRepositoryKey(value: string): string | null {
  const repositoryUrl = sourceControlDefinitions.parseChangeRequestUrl(value)?.link.repositoryUrl;
  return repositoryUrl === undefined
    ? null
    : sourceControlDefinitions.repositoryKeyFromRemote(repositoryUrl);
}

/** Null when the host did not name the repository the head lives in. */
export function resolveHeadRepositoryNameWithOwner(pullRequest: PullRequestHeadRemoteInfo): string | null {
  return normalizeOptionalString(pullRequest.headRepositoryNameWithOwner);
}

// Both names `resolvePullRequestWorktreeLocalBranchName` gives a fork pull request's branch.
export function isPullRequestWorktreeLocalBranchName(branch: string): boolean {
  return /^t3code[/-]pr-\d+[/-]/u.test(branch);
}

export function resolvePullRequestWorktreeLocalBranchName(
  pullRequest: ResolvedPullRequest & PullRequestHeadRemoteInfo,
  localBranches: ReadonlySet<string>,
): string {
  if (!pullRequest.isCrossRepository) {
    return pullRequest.headBranch;
  }

  const sanitizedHeadBranch = sanitizeBranchFragment(pullRequest.headBranch).trim();
  const suffix = sanitizedHeadBranch.length > 0 ? sanitizedHeadBranch : "head";
  // Git cannot create a ref whose path is a parent or child of an existing one (`t3code` blocks `t3code/...`).
  const isCreatable = (name: string) =>
    !name
      .split("/")
      .slice(0, -1)
      .some((_, index, segments) => localBranches.has(segments.slice(0, index + 1).join("/"))) &&
    ![...localBranches].some((branch) => branch.startsWith(`${name}/`));
  const preferred = `t3code/pr-${pullRequest.number}/${suffix}`;
  if (isCreatable(preferred)) {
    return preferred;
  }
  const flat = `t3code-pr-${pullRequest.number}-${suffix.replaceAll("/", "-")}`;
  for (let attempt = 1; ; attempt++) {
    const candidate = attempt === 1 ? flat : `${flat}-${attempt}`;
    if (isCreatable(candidate)) {
      return candidate;
    }
  }
}

export function parseRepositoryNameWithOwnerFromRemoteUrl(
  url: string | null,
  provider?: Pick<
    SourceControlProvider.SourceControlProvider["Service"],
    "repositoryNameFromRemoteUrl"
  >,
): string | null {
  const trimmed = url?.trim() ?? "";
  if (trimmed.length === 0) return null;
  return (
    provider?.repositoryNameFromRemoteUrl?.(trimmed) ??
    SourceControlProvider.repositoryPathFromRemoteUrl(trimmed)
  );
}

export function parseRepositoryOwnerLogin(nameWithOwner: string | null): string | null {
  const trimmed = nameWithOwner?.trim() ?? "";
  if (trimmed.length === 0) {
    return null;
  }
  // The first segment only: a nested path's owner is its top-level group. The full path
  // distinguishes subgroups.
  const [ownerLogin] = trimmed.split("/");
  const normalizedOwnerLogin = ownerLogin?.trim() ?? "";
  return normalizedOwnerLogin.length > 0 ? normalizedOwnerLogin : null;
}

function normalizeOptionalString(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeOptionalRepositoryNameWithOwner(value: string | null | undefined): string | null {
  const normalized = normalizeOptionalString(value);
  return normalized ? normalized.toLowerCase() : null;
}

function normalizeOptionalOwnerLogin(value: string | null | undefined): string | null {
  const normalized = normalizeOptionalString(value);
  return normalized ? normalized.toLowerCase() : null;
}

export interface PullRequestHeadIdentity {
  readonly repositoryNameWithOwner: string | null;
  readonly ownerLogin: string | null;
}

function resolveExpectedHeadIdentity(
  headContext: Pick<BranchHeadContext, "headRepositoryNameWithOwner" | "headRepositoryOwnerLogin">,
): PullRequestHeadIdentity {
  const repositoryNameWithOwner = normalizeOptionalRepositoryNameWithOwner(
    headContext.headRepositoryNameWithOwner,
  );
  return {
    repositoryNameWithOwner,
    ownerLogin:
      normalizeOptionalOwnerLogin(headContext.headRepositoryOwnerLogin) ??
      parseRepositoryOwnerLogin(repositoryNameWithOwner),
  };
}

function resolvePullRequestHeadIdentity(pr: PullRequestInfo): PullRequestHeadIdentity {
  const repositoryNameWithOwner = normalizeOptionalRepositoryNameWithOwner(
    resolveHeadRepositoryNameWithOwner(pr),
  );
  return {
    repositoryNameWithOwner,
    ownerLogin:
      normalizeOptionalOwnerLogin(pr.headRepositoryOwnerLogin) ??
      parseRepositoryOwnerLogin(repositoryNameWithOwner),
  };
}

export function matchesBranchHeadContext(
  pr: PullRequestInfo,
  headContext: Pick<
    BranchHeadContext,
    "headBranch" | "headRepositoryNameWithOwner" | "headRepositoryOwnerLogin" | "isCrossRepository"
  >,
): boolean {
  if (pr.headRefName !== headContext.headBranch) {
    return false;
  }

  const expectedHead = resolveExpectedHeadIdentity(headContext);
  const pullRequestHead = resolvePullRequestHeadIdentity(pr);

  if (expectedHead.repositoryNameWithOwner) {
    if (pullRequestHead.repositoryNameWithOwner) {
      if (expectedHead.repositoryNameWithOwner !== pullRequestHead.repositoryNameWithOwner) {
        return false;
      }
    }
    if (expectedHead.ownerLogin && pullRequestHead.ownerLogin) {
      if (expectedHead.ownerLogin !== pullRequestHead.ownerLogin) {
        return false;
      }
    }
  }

  if (expectedHead.ownerLogin && pullRequestHead.ownerLogin) {
    if (expectedHead.ownerLogin !== pullRequestHead.ownerLogin) {
      return false;
    }
  }

  if (headContext.isCrossRepository) {
    if (pr.isCrossRepository === false) {
      return false;
    }
    if (
      (expectedHead.repositoryNameWithOwner || expectedHead.ownerLogin) &&
      !pullRequestHead.repositoryNameWithOwner &&
      !pullRequestHead.ownerLogin
    ) {
      return false;
    }
    return true;
  }

  if (pr.isCrossRepository === true) {
    if (
      (!expectedHead.repositoryNameWithOwner && !expectedHead.ownerLogin) ||
      (!pullRequestHead.repositoryNameWithOwner && !pullRequestHead.ownerLogin)
    ) {
      return false;
    }
  }

  return true;
}

export function toPullRequestInfo(summary: ChangeRequest): PullRequestInfo {
  return {
    number: summary.number,
    title: summary.title,
    url: summary.url,
    baseRefName: summary.baseRefName,
    headRefName: summary.headRefName,
    ...(summary.headSha !== undefined ? { headSha: summary.headSha } : {}),
    state: summary.state ?? "open",
    ...(summary.isDraft === true ? { isDraft: true } : {}),
    closedAt: summary.closedAt ?? null,
    mergedAt: summary.mergedAt ?? null,
    updatedAt: summary.updatedAt,
    ...(summary.isCrossRepository !== undefined
      ? { isCrossRepository: summary.isCrossRepository }
      : {}),
    ...(summary.headRepositoryNameWithOwner !== undefined
      ? { headRepositoryNameWithOwner: summary.headRepositoryNameWithOwner }
      : {}),
    ...(summary.headRepositoryOwnerLogin !== undefined
      ? { headRepositoryOwnerLogin: summary.headRepositoryOwnerLogin }
      : {}),
  };
}

export function toStatusPr(pr: PullRequestInfo): {
  number: number;
  title: string;
  url: string;
  baseRef: string;
  headRef: string;
  state: "open" | "closed" | "merged";
  isDraft?: boolean;
  updatedAt: string | null;
} {
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    baseRef: pr.baseRefName,
    headRef: pr.headRefName,
    state: pr.state,
    ...(pr.isDraft === true ? { isDraft: true } : {}),
    updatedAt: Option.match(pr.updatedAt, {
      onNone: () => null,
      onSome: (updatedAt) => DateTime.formatIso(updatedAt),
    }),
  };
}

export function normalizePullRequestReference(reference: string): string {
  const trimmed = reference.trim();
  const hashNumber = /^#(\d+)$/.exec(trimmed);
  return hashNumber?.[1] ?? trimmed;
}

export function toResolvedPullRequest(pr: {
  number: number;
  title: string;
  url: string;
  baseRefName: string;
  headRefName: string;
  state?: "open" | "closed" | "merged";
}): ResolvedPullRequest {
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    baseBranch: pr.baseRefName,
    headBranch: pr.headRefName,
    state: pr.state ?? "open",
  };
}

export function shouldPreferSshRemote(url: string | null): boolean {
  if (!url) return false;
  return isSshRemoteUrl(url);
}

export function toPullRequestHeadRemoteInfo(pr: {
  isCrossRepository?: boolean | undefined;
  headRepositoryNameWithOwner?: string | null | undefined;
  headRepositoryOwnerLogin?: string | null | undefined;
}): PullRequestHeadRemoteInfo {
  return {
    ...(pr.isCrossRepository !== undefined ? { isCrossRepository: pr.isCrossRepository } : {}),
    ...(pr.headRepositoryNameWithOwner !== undefined
      ? { headRepositoryNameWithOwner: pr.headRepositoryNameWithOwner }
      : {}),
    ...(pr.headRepositoryOwnerLogin !== undefined
      ? { headRepositoryOwnerLogin: pr.headRepositoryOwnerLogin }
      : {}),
  };
}

export interface GitManagerPullRequestBranchDeps {
  readonly gitCore: GitVcsDriver.GitVcsDriver["Service"];
  readonly sourceControlProvider: (
    cwd: string,
  ) => Effect.Effect<
    SourceControlProvider.SourceControlProvider["Service"],
    GitManagerServiceError
  >;
  readonly readRemoteUrl: (
    cwd: string,
    remoteName: string,
  ) => Effect.Effect<string | null, GitManagerServiceError>;
  readonly isProjectlessCwd: (cwd: string) => Effect.Effect<boolean, never>;
}

export const makeGitManagerPullRequestBranch = (deps: GitManagerPullRequestBranchDeps) => {
  const { gitCore, sourceControlProvider, readRemoteUrl, isProjectlessCwd } = deps;
  const asUserAction = Effect.provideService(SourceControlRateLimit.Interactive, true);

    const pullRequestHostOptions = (url: string) => {
      const host = URL.parse(url)?.host;
      return host ? { host } : {};
    };

    const configurePullRequestHeadUpstreamBase = Effect.fn("configurePullRequestHeadUpstream")(
      function* (
        cwd: string,
        pullRequest: ResolvedPullRequest & PullRequestHeadRemoteInfo,
        localBranch = pullRequest.headBranch,
      ) {
        const repositoryNameWithOwner = resolveHeadRepositoryNameWithOwner(pullRequest) ?? "";
        if (repositoryNameWithOwner.length === 0 && pullRequest.isCrossRepository !== true) {
          const remoteName = yield* gitCore.resolvePrimaryRemoteName(cwd);
          yield* gitCore.fetchRemoteTrackingBranch({
            cwd,
            remoteName,
            remoteBranch: pullRequest.headBranch,
          });
          yield* gitCore.setBranchUpstream({
            cwd,
            branch: localBranch,
            remoteName,
            remoteBranch: pullRequest.headBranch,
          });
          return;
        }

        if (repositoryNameWithOwner.length === 0) {
          return;
        }

        const cloneUrls = yield* (yield* sourceControlProvider(cwd)).getRepositoryCloneUrls({
          cwd,
          repository: repositoryNameWithOwner,
          ...pullRequestHostOptions(pullRequest.url),
        });
        const originRemoteUrl = yield* readRemoteUrl(cwd, "origin");
        const remoteUrl = shouldPreferSshRemote(originRemoteUrl) ? cloneUrls.sshUrl : cloneUrls.url;
        const preferredRemoteName =
          pullRequest.headRepositoryOwnerLogin?.trim() ||
          repositoryNameWithOwner.split("/")[0]?.trim() ||
          "fork";
        const remoteName = yield* gitCore.ensureRemote({
          cwd,
          preferredName: preferredRemoteName,
          url: remoteUrl,
        });

        yield* gitCore.fetchRemoteTrackingBranch({
          cwd,
          remoteName,
          remoteBranch: pullRequest.headBranch,
        });
        yield* gitCore.setBranchUpstream({
          cwd,
          branch: localBranch,
          remoteName,
          remoteBranch: pullRequest.headBranch,
        });
      },
    );

    const configurePullRequestHeadUpstream = (
      cwd: string,
      pullRequest: ResolvedPullRequest & PullRequestHeadRemoteInfo,
      localBranch = pullRequest.headBranch,
    ) =>
      configurePullRequestHeadUpstreamBase(cwd, pullRequest, localBranch).pipe(
        Effect.catch((error) =>
          Effect.logWarning("GitManager.configurePullRequestHeadUpstream failed", {
            cwd,
            localBranch,
            headBranch: pullRequest.headBranch,
            cause: error,
          }).pipe(Effect.asVoid),
        ),
      );

    // The kind comes from the provider, not the remote alone: an unrecognised remote can resolve
    // to a known host.
    const changeRequestHeadRef = Effect.fn("GitManager.changeRequestHeadRef")(function* (
      cwd: string,
      number: number,
    ) {
      const provider = yield* sourceControlProvider(cwd);
      const ref = sourceControlDefinitions.get(provider.kind).changeRequestHeadRef?.(number);
      if (ref === undefined) {
        return yield* new GitManagerError({
          operation: "changeRequestHeadRef",
          cwd,
          detail: "This host publishes no ref for a change request's head.",
        });
      }
      return ref;
    });

    const fetchChangeRequestHeadIntoBranch = Effect.fn("GitManager.fetchChangeRequestHeadIntoBranch")(
      function* (cwd: string, number: number, branch: string) {
        const ref = yield* changeRequestHeadRef(cwd, number);
        yield* gitCore.fetchRefIntoBranch({ cwd, ref, branch });
      },
    );

    const materializePullRequestHeadBranchBase = Effect.fn("materializePullRequestHeadBranch")(
      function* (
        cwd: string,
        pullRequest: ResolvedPullRequest & PullRequestHeadRemoteInfo,
        localBranch = pullRequest.headBranch,
      ) {
        const repositoryNameWithOwner = resolveHeadRepositoryNameWithOwner(pullRequest) ?? "";

        if (repositoryNameWithOwner.length === 0) {
          yield* fetchChangeRequestHeadIntoBranch(cwd, pullRequest.number, localBranch).pipe(
            // Fall back to a branch fetch only for an open PR in the primary remote's repository.
            // A host can resolve a PR number from another repository, so verify the repository first.
            // Closed PR branches may have moved past the head recorded at closure.
            Effect.catch((cause) =>
              pullRequest.isCrossRepository === true || pullRequest.state !== "open"
                ? Effect.fail(cause)
                : Effect.gen(function* () {
                    const remoteName = yield* gitCore.resolvePrimaryRemoteName(cwd);
                    const remoteUrl = yield* readRemoteUrl(cwd, remoteName);
                    const pullRequestKey = pullRequestRepositoryKey(pullRequest.url);
                    if (
                      remoteUrl === null ||
                      pullRequestKey === null ||
                      sourceControlDefinitions.canonicalRepositoryKey(pullRequestKey) !==
                        sourceControlDefinitions.canonicalRepositoryKey(
                          sourceControlDefinitions.repositoryKeyFromRemote(remoteUrl),
                        )
                    ) {
                      return yield* cause;
                    }
                    yield* gitCore.fetchRemoteBranch({
                      cwd,
                      remoteName,
                      remoteBranch: pullRequest.headBranch,
                      localBranch,
                    });
                  }),
            ),
          );
          return;
        }

        const cloneUrls = yield* (yield* sourceControlProvider(cwd)).getRepositoryCloneUrls({
          cwd,
          repository: repositoryNameWithOwner,
          ...pullRequestHostOptions(pullRequest.url),
        });
        const originRemoteUrl = yield* readRemoteUrl(cwd, "origin");
        const remoteUrl = shouldPreferSshRemote(originRemoteUrl) ? cloneUrls.sshUrl : cloneUrls.url;
        const preferredRemoteName =
          pullRequest.headRepositoryOwnerLogin?.trim() ||
          repositoryNameWithOwner.split("/")[0]?.trim() ||
          "fork";
        const remoteName = yield* gitCore.ensureRemote({
          cwd,
          preferredName: preferredRemoteName,
          url: remoteUrl,
        });

        yield* gitCore.fetchRemoteBranch({
          cwd,
          remoteName,
          remoteBranch: pullRequest.headBranch,
          localBranch,
        });
        yield* gitCore.setBranchUpstream({
          cwd,
          branch: localBranch,
          remoteName,
          remoteBranch: pullRequest.headBranch,
        });
      },
    );

    const materializePullRequestHeadBranch = (
      cwd: string,
      pullRequest: ResolvedPullRequest & PullRequestHeadRemoteInfo,
      localBranch = pullRequest.headBranch,
    ) =>
      materializePullRequestHeadBranchBase(cwd, pullRequest, localBranch).pipe(
        Effect.catch((primaryCause) =>
          fetchChangeRequestHeadIntoBranch(cwd, pullRequest.number, localBranch).pipe(
            Effect.mapError(
              (fallbackCause) =>
                new GitPullRequestMaterializationError({
                  cwd,
                  pullRequestNumber: pullRequest.number,
                  headRepository: resolveHeadRepositoryNameWithOwner(pullRequest),
                  headBranch: pullRequest.headBranch,
                  localBranch,
                  cause: new AggregateError(
                    [primaryCause, fallbackCause],
                    `Repository-head and pull-request-ref fetches both failed for pull request #${pullRequest.number}.`,
                    { cause: primaryCause },
                  ),
                }),
            ),
          ),
        ),
      );

    const checkedOutPullRequestKey = (branch: string) => `branch.${branch}.t3-pull-request`;

    const checkedOutPullRequest: GitManager["Service"]["checkedOutPullRequest"] = Effect.fn(
      "checkedOutPullRequest",
    )(function* ({ cwd, branch, url }) {
      if (yield* isProjectlessCwd(cwd)) return false;
      const checkedOutUrl = yield* gitCore
        .readConfigValue(cwd, checkedOutPullRequestKey(branch))
        .pipe(Effect.orElseSucceed(() => null));
      return checkedOutUrl === url;
    });

    const resolvePullRequest: GitManager["Service"]["resolvePullRequest"] = Effect.fn(
      "resolvePullRequest",
    )(function* (input) {
      const pullRequest = yield* (yield* sourceControlProvider(input.cwd))
        .getChangeRequest({
          cwd: input.cwd,
          reference: normalizePullRequestReference(input.reference),
        })
        .pipe(Effect.map((resolved) => toResolvedPullRequest(resolved)));

      return { pullRequest };
    }, asUserAction);

    const ensureNoTrackedChanges = Effect.fn("ensureNoTrackedChanges")(function* (
      cwd: string,
      pullRequestNumber: number,
    ) {
      const trackedChanges = yield* gitCore.execute({
        operation: "GitManager.preparePullRequestThread.trackedChanges",
        cwd,
        args: ["status", "--porcelain", "--untracked-files=no"],
      });
      if (trackedChanges.stdout.trim().length > 0) {
        return yield* new GitManagerError({
          operation: "preparePullRequestThread",
          cwd,
          detail: `This repository has uncommitted changes. Commit or stash them before checking out pull request #${pullRequestNumber} here, or check it out in its own folder.`,
        });
      }
    });

    // Some hosts only switch branches on checkout; use the existing lossless refresh to advance them.
    const moveToPullRequestHead = (cwd: string, headSha: string | undefined) =>
      headSha === undefined || !/^[0-9a-f]{7,64}$/i.test(headSha)
        ? Effect.succeed(false)
        : gitCore.resolveCommit({ cwd, revision: headSha }).pipe(
            Effect.flatMap(({ commitSha }) =>
              gitCore.refreshCheckedOutBranch({ cwd, targetCommit: commitSha }),
            ),
            Effect.map((refreshed) => refreshed.onTarget),
            Effect.orElseSucceed(() => false),
          );

  return {
    configurePullRequestHeadUpstream,
    changeRequestHeadRef,
    materializePullRequestHeadBranch,
    checkedOutPullRequestKey,
    checkedOutPullRequest,
    resolvePullRequest,
    ensureNoTrackedChanges,
    moveToPullRequestHead,
  };
};

export type GitManagerPullRequestBranch = ReturnType<typeof makeGitManagerPullRequestBranch>;
