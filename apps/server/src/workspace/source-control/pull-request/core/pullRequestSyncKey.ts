import { ProjectId } from "@exodus/contracts/protocol/identity";
import type {
  PullRequestRef,
  PullRequestState,
  ThreadPullRequestKey,
} from "@exodus/contracts/workspace";
import type { RepositoryIdentity } from "@exodus/contracts/host";
import { canonicalRepositoryPath } from "@exodus/shared/git";
import { sourceControlDefinitions } from "../../../../composition/drivers/sourceControlDefinitions.ts";
import {
  normalizeThreadPullRequestKey,
  threadPullRequestKeyOf,
} from "../../forge/threadPullRequests.ts";

export interface PullRequestReadScopeInput {
  readonly projectId?: ProjectId | null | undefined;
  readonly credentialFingerprint?: string | null | undefined;
  readonly expectedAccountId?: string | null | undefined;
  readonly credentialOrProjectScope?: string | null | undefined;
  readonly fallbackIsolationId?: string | undefined;
}

export interface PullRequestReadFilterInput {
  readonly operation: "summary" | "stack" | "detail" | "activity" | "watch-fingerprint";
  readonly includeDetails?: boolean | undefined;
  readonly state?: PullRequestState | undefined;
  readonly labels?: ReadonlyArray<string> | undefined;
  readonly extra?: Readonly<Record<string, string | number | boolean | null>> | undefined;
}

export interface PullRequestSharedReadKey {
  readonly key: string;
  readonly target: ThreadPullRequestKey;
  readonly targetKey: string;
  readonly scopeKey: string;
  readonly filterKey: string;
}

/**
 * Normalizes an authorization/credential or project scope so distinct credentials,
 * account bindings, and project scopes never merge or share cached PR reads.
 */
export function pullRequestReadScopeKey(input: PullRequestReadScopeInput): string {
  const fingerprint = input.credentialFingerprint?.trim() || null;
  const customScope = input.credentialOrProjectScope?.trim() || null;
  const accountId = input.expectedAccountId?.trim() || null;
  const projectId = typeof input.projectId === "string" ? input.projectId.trim() || null : null;
  if (fingerprint !== null || customScope !== null) {
    return `cred:${JSON.stringify([fingerprint, customScope, projectId, accountId])}`;
  }
  if (projectId !== null) {
    return `project:${JSON.stringify([projectId, accountId])}`;
  }
  const fallback = input.fallbackIsolationId?.trim() || "anonymous";
  return `isolated:${JSON.stringify([fallback, accountId])}`;
}

/**
 * Normalizes PR read filter parameters so identical query shapes coalesce while
 * distinct operations or filter predicates stay isolated.
 */
export function pullRequestReadFilterKey(filter: PullRequestReadFilterInput): string {
  const includeDetails =
    filter.operation === "stack"
      ? (filter.includeDetails ?? true)
      : (filter.includeDetails ?? null);
  const labels =
    filter.labels === undefined
      ? null
      : [...new Set(filter.labels.map((label) => label.trim().toLowerCase()))].sort();
  const extra =
    filter.extra === undefined
      ? null
      : Object.entries(filter.extra).toSorted(([left], [right]) => left.localeCompare(right));
  return JSON.stringify([filter.operation, includeDetails, filter.state ?? null, labels, extra]);
}

/** Canonical `(target, credentialOrProjectScope, filter)` key for shared host PR reads. */
export function pullRequestSharedReadKey(input: {
  readonly target: ThreadPullRequestKey & { readonly url?: string | undefined };
  readonly scope: PullRequestReadScopeInput;
  readonly filter: PullRequestReadFilterInput;
}): PullRequestSharedReadKey {
  const trimmedRepo = input.target.repository.trim().replace(/\.git$/iu, "");
  const repository = canonicalRepositoryPath(trimmedRepo) || trimmedRepo;
  const targetSource =
    input.target.url === undefined
      ? {
          host: input.target.host,
          repository,
          number: input.target.number,
        }
      : {
          host: input.target.host,
          repository,
          number: input.target.number,
          url: input.target.url,
        };
  const target = normalizeThreadPullRequestKey(targetSource);
  const targetKey = threadPullRequestKeyOf(target);
  const scopeKey = pullRequestReadScopeKey(input.scope);
  const filterKey = pullRequestReadFilterKey(input.filter);
  return {
    key: JSON.stringify([targetKey, scopeKey, filterKey]),
    target,
    targetKey,
    scopeKey,
    filterKey,
  };
}

export function pullRequestSyncKey(
  reference: PullRequestRef,
  identity?: RepositoryIdentity | null,
): ThreadPullRequestKey | null {
  const host = identity
    ? sourceControlDefinitions.changeRequestHost(identity, identity.provider)
    : undefined;
  // A host whose tools select a repository by something other than its path (Azure DevOps takes
  // the bare name) can only key such a reference through the project's own repository.
  const definition = identity?.provider
    ? sourceControlDefinitions.find(identity.provider)
    : undefined;
  if (identity && definition?.repositorySelector && !reference.repository.includes("/")) {
    if (
      reference.repository.toLowerCase() !==
        definition.repositorySelector(identity)?.toLowerCase() ||
      (reference.host !== undefined && reference.host.toLowerCase() !== host)
    )
      return null;
    const [projectHost, ...repository] = identity.canonicalKey.split("/");
    if (!projectHost || repository.length === 0) return null;
    return normalizeThreadPullRequestKey({
      host: projectHost,
      repository: repository.join("/"),
      number: reference.number,
    });
  }
  const resolvedHost = reference.host ?? host;
  return resolvedHost === undefined
    ? null
    : normalizeThreadPullRequestKey({
        host: resolvedHost,
        repository: reference.repository,
        number: reference.number,
      });
}

/**
 * The repositories whose pull requests are the project's own, each with the remote to fetch it
 * from: its primary one, then the fork its `origin` remote names when that is on the same host.
 */
export function ownPullRequestRepositories(
  identity: RepositoryIdentity | null | undefined,
): ReadonlyArray<{
  readonly key: Pick<ThreadPullRequestKey, "host" | "repository">;
  readonly locator: RepositoryIdentity["locator"];
}> {
  if (!identity) return [];
  const candidates: Array<RepositoryIdentity> = [identity];
  const origin = identity.origin;
  const [host, ...path] = origin?.canonicalKey.split("/") ?? [];
  if (
    origin?.remoteUrl !== undefined &&
    path.length > 0 &&
    host === identity.canonicalKey.split("/")[0]
  ) {
    const { owner: _owner, name: _name, ...primary } = identity;
    candidates.push({
      ...primary,
      canonicalKey: origin.canonicalKey,
      displayName: origin.displayName ?? path.join("/"),
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: origin.remoteUrl },
    });
  }
  return candidates.flatMap((candidate) => {
    const key = pullRequestSyncKey(
      {
        projectId: ProjectId.make("own"),
        repository: sourceControlDefinitions.repositorySelector(candidate) ?? "",
        number: 1,
      },
      candidate,
    );
    return key === null
      ? []
      : [{ key: { host: key.host, repository: key.repository }, locator: candidate.locator }];
  });
}
