import type {
  OrchestrationProjectShell,
  PullRequestActivity,
  PullRequestCheck,
  PullRequestReviewThread,
  PullRequestState,
  ThreadPullRequestLink,
  ThreadPullRequestLinkSource,
} from "@exodus/contracts/workspace";
import type { OrchestrationV2ThreadShell } from "@exodus/contracts/execution";

import { ownPullRequestRepositories, pullRequestSyncKey } from "../core/pullRequestSyncKey.ts";
import {
  normalizeThreadPullRequestKey,
  resolveThreadPullRequestChains,
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "../../forge/threadPullRequests.ts";

export type ThreadPullRequestEntry = {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly url: string;
  readonly source: ThreadPullRequestLinkSource;
  readonly watching: boolean;
  readonly state: PullRequestState | null;
  readonly title: string | null;
  readonly headBranch: string | null;
  readonly baseBranch: string | null;
  readonly isDraft: boolean | null;
  readonly stack: {
    readonly kind: "native" | "derived";
    readonly position: number;
    readonly size: number;
  } | null;
};

export type ListThreadPullRequestsResult = {
  readonly pullRequests: ReadonlyArray<ThreadPullRequestEntry>;
  readonly chains: ReadonlyArray<{
    readonly kind: "native" | "derived";
    readonly numbers: ReadonlyArray<number>;
  }>;
  readonly nextCursor: string | null;
};

/** Keeps one conversation page near the size of a capped CI log. */
const CONVERSATION_PAGE_CHARS = 32_000;
export const THREAD_COMMENT_PAGES = 4;
/** Diff pages searched for review comment lines; a PR past this is too big to review by line. */
export const REVIEW_DIFF_PAGES = 10;

const PULL_REQUEST_LIST_PAGE_SIZE = 50;

export function conversationPage(
  activity: PullRequestActivity,
  start: { readonly threads: number | null; readonly comments: number | null },
  includeResolved: boolean,
) {
  // Offsets index the unfiltered lists, whose order resolving a thread does not change.
  const { reviewThreads, comments } = activity;
  const pageThreads: Array<PullRequestReviewThread> = [];
  const pageComments: Array<PullRequestActivity["comments"][number]> = [];
  let size = 0;
  let thread = start.threads === null ? null : Math.min(start.threads, reviewThreads.length);
  let comment = start.comments === null ? null : Math.min(start.comments, comments.length);
  const fits = (item: unknown) => {
    const next = size + JSON.stringify(item).length;
    if (next > CONVERSATION_PAGE_CHARS && pageThreads.length + pageComments.length > 0) {
      return false;
    }
    size = next;
    return true;
  };
  // Review threads come first: they hold the feedback an agent acts on.
  while (thread !== null && thread < reviewThreads.length) {
    const next = reviewThreads[thread]!;
    if (includeResolved || !next.isResolved) {
      if (!fits(next)) break;
      pageThreads.push(next);
    }
    thread += 1;
  }
  const threadsDone = thread === null || thread === reviewThreads.length;
  if (threadsDone) {
    while (comment !== null && comment < comments.length && fits(comments[comment])) {
      pageComments.push(comments[comment++]!);
    }
  }
  const done = threadsDone && (comment === null || comment === comments.length);
  return {
    threads: pageThreads,
    comments: pageComments,
    next: done ? null : { threads: thread, comments: comment, includeResolved },
  };
}

export function checksSummary(checks: ReadonlyArray<PullRequestCheck>) {
  let passed = 0;
  let pending = 0;
  let incomplete = false;
  const failed: Array<string> = [];
  for (const check of checks) {
    if (check.placeholder === true) incomplete = true;
    else if (check.status === "failure" || check.status === "cancelled") failed.push(check.name);
    else if (check.status === "pending" || check.status === "action-required") pending += 1;
    else passed += 1;
  }
  return { passed, pending, failed, ...(incomplete ? { incomplete: true as const } : {}) };
}

function entryOf(
  link: ThreadPullRequestLink,
  chains: ReturnType<typeof resolveThreadPullRequestChains>,
): ThreadPullRequestEntry {
  const key = threadPullRequestKeyOf(link);
  let stack: ThreadPullRequestEntry["stack"] = null;
  for (const chain of chains) {
    if (chain.layers.length < 2) continue;
    const index = chain.layers.findIndex((layer) => threadPullRequestKeyOf(layer) === key);
    if (index !== -1) {
      stack = { kind: chain.kind, position: chain.depths[index]! + 1, size: chain.layers.length };
      break;
    }
  }
  return {
    host: normalizeThreadPullRequestKey(link).host,
    repository: link.repository,
    number: link.number,
    url: link.url,
    source: link.source,
    watching: false,
    state: link.snapshot?.state ?? null,
    title: link.snapshot?.title ?? null,
    headBranch: link.snapshot?.headBranch ?? null,
    baseBranch: link.snapshot?.baseBranch ?? null,
    isDraft: link.snapshot?.isDraft ?? null,
    stack,
  };
}

// A total order that survives unlinking: the cursor names a position, not an index, so removing
// PRs already returned cannot skip later ones. PRs linked in one call share `linkedAt`.
function pullRequestListPosition(link: ThreadPullRequestLink): string {
  return [link.linkedAt, link.host, link.repository, String(link.number).padStart(10, "0")].join(
    " ",
  );
}

export function listThreadPullRequests(
  thread: Pick<OrchestrationV2ThreadShell, "pullRequests">,
  cursor?: string,
  states?: ReadonlyArray<PullRequestState>,
): ListThreadPullRequestsResult {
  const chains = resolveThreadPullRequestChains(thread.pullRequests ?? []);
  const after = visibleThreadPullRequests(thread.pullRequests ?? [])
    .filter((link) => states === undefined || states.includes(link.snapshot?.state ?? "open"))
    .map((link) => ({ link, position: pullRequestListPosition(link) }))
    .filter(({ position }) => cursor === undefined || position > cursor)
    .toSorted((left, right) => (left.position < right.position ? -1 : 1));
  const page = after.slice(0, PULL_REQUEST_LIST_PAGE_SIZE);
  const pageKeys = new Set(page.map(({ link }) => threadPullRequestKeyOf(link)));
  return {
    pullRequests: page.map(({ link }) => entryOf(link, chains)),
    // Stacks with a pull request on this page, whole.
    chains: chains
      .filter((chain) => chain.layers.some((layer) => pageKeys.has(threadPullRequestKeyOf(layer))))
      .map((chain) => ({
        kind: chain.kind,
        numbers: chain.layers.map((layer) => layer.number),
      })),
    nextCursor: after.length > page.length ? page.at(-1)!.position : null,
  };
}

export function projectForPullRequest(
  projects: ReadonlyArray<OrchestrationProjectShell>,
  target: { readonly host: string; readonly repository: string },
  preferred: OrchestrationProjectShell | undefined,
): OrchestrationProjectShell | undefined {
  // Match the guide service's host-level repository key, including Azure DevOps org/project/_git/repo.
  const matches = (project: OrchestrationProjectShell) => {
    const own = pullRequestSyncKey(
      { projectId: project.id, host: target.host, repository: target.repository, number: 1 },
      project.repositoryIdentity ?? undefined,
    );
    return (
      own !== null &&
      ownPullRequestRepositories(project.repositoryIdentity).some(
        ({ key }) => own.host === key.host && own.repository === key.repository,
      )
    );
  };
  if (preferred !== undefined && matches(preferred)) return preferred;
  return projects.find(matches);
}
