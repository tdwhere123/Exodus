import type {
  PullRequestSummary,
  ThreadPullRequestLink,
  ThreadPullRequestSnapshot,
  ThreadPullRequestStack,
} from "@exodus/contracts/workspace";

import { normalizeThreadPullRequestKey } from "../../sourceControl/threadPullRequests.ts";

export type SnapshotFields = Omit<ThreadPullRequestSnapshot, "syncedAt">;

// GitHub briefly returns unknown after base pushes; other hosts may mean a lasting condition.
export function withKnownMergeability(
  previous: ThreadPullRequestSnapshot | null,
  fields: SnapshotFields,
  provider: PullRequestSummary["provider"],
): SnapshotFields {
  if (
    provider !== "github" ||
    fields.state !== "open" ||
    fields.mergeability !== "unknown" ||
    previous?.updatedAt !== fields.updatedAt
  ) {
    return fields;
  }
  const known = previous?.state === "open" ? previous.mergeability : undefined;
  return known === undefined || known === "unknown" ? fields : { ...fields, mergeability: known };
}

// Rotating ghe.com avatar tokens should not make otherwise identical snapshots differ.
function avatarIdentity(avatarUrl: string | null | undefined): string | null {
  if (avatarUrl === null || avatarUrl === undefined) return null;
  const url = URL.parse(avatarUrl);
  if (url === null || (url.hostname !== "ghe.com" && !url.hostname.endsWith(".ghe.com"))) {
    return avatarUrl;
  }
  url.searchParams.delete("token");
  return url.href;
}

export function snapshotFieldsEqual(left: SnapshotFields, right: SnapshotFields): boolean {
  return (
    left.state === right.state &&
    left.title === right.title &&
    left.headBranch === right.headBranch &&
    left.baseBranch === right.baseBranch &&
    left.isDraft === right.isDraft &&
    left.updatedAt === right.updatedAt &&
    (left.closedAt ?? null) === (right.closedAt ?? null) &&
    (left.mergedAt ?? null) === (right.mergedAt ?? null) &&
    (left.author?.login ?? null) === (right.author?.login ?? null) &&
    avatarIdentity(left.author?.avatarUrl) === avatarIdentity(right.author?.avatarUrl) &&
    left.additions === right.additions &&
    left.deletions === right.deletions &&
    left.changedFiles === right.changedFiles &&
    (left.reviewDecision ?? null) === (right.reviewDecision ?? null) &&
    (left.checksState ?? null) === (right.checksState ?? null) &&
    left.mergeability === right.mergeability &&
    left.rebaseRequired === right.rebaseRequired
  );
}

export function stacksEqual(
  left: ThreadPullRequestStack | null,
  right: ThreadPullRequestStack | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.kind === right.kind &&
    left.id === right.id &&
    left.number === right.number &&
    left.url === right.url &&
    left.base === right.base &&
    left.layers.length === right.layers.length &&
    left.layers.every((layer, index) => {
      const other = right.layers[index]!;
      return (
        layer.number === other.number &&
        layer.headBranch === other.headBranch &&
        layer.state === other.state
      );
    })
  );
}

/** Stack ids are unique only within a repository, e.g. GitHub's fallback to the stack number. */
function nativeStackKeyOf(link: ThreadPullRequestLink, stack: ThreadPullRequestStack): string {
  const key = normalizeThreadPullRequestKey(link);
  return `${key.host}/${key.repository}#stack:${stack.id}`;
}

function sameLayerNumbers(left: ThreadPullRequestStack, right: ThreadPullRequestStack): boolean {
  return (
    left.layers.length === right.layers.length &&
    left.layers.every((layer, index) => layer.number === right.layers[index]!.number)
  );
}

/**
 * Only flag siblings in the same project: different credentials can yield lists that never agree.
 */
export function findStaleSiblingStackKeys<
  Entry extends {
    readonly link: ThreadPullRequestLink;
    readonly thread: { readonly projectId: string };
  },
>(
  key: string,
  first: Entry,
  fetched: ThreadPullRequestStack | null,
  groups: ReadonlyMap<string, ReadonlyArray<Entry>>,
  stacksReadThisSweep: ReadonlyMap<string, ThreadPullRequestStack | null>,
): ReadonlyArray<string> {
  if (fetched === null) return [];
  const fetchedKey = nativeStackKeyOf(first.link, fetched);
  const staleKeys: Array<string> = [];
  for (const [siblingKey, siblingEntries] of groups) {
    if (siblingKey === key) continue;
    if (siblingEntries[0]!.thread.projectId !== first.thread.projectId) continue;
    const readThisSweep = stacksReadThisSweep.get(siblingKey);
    const stale = siblingEntries.some(({ link }) => {
      const stack = readThisSweep === undefined ? link.stack : readThisSweep;
      return (
        stack !== null &&
        nativeStackKeyOf(link, stack) === fetchedKey &&
        !sameLayerNumbers(stack, fetched)
      );
    });
    if (stale) staleKeys.push(siblingKey);
  }
  return staleKeys;
}
