import type { OrchestrationV2AppThread } from "@exodus/contracts/execution";
import { ThreadLinkedPullRequest, type ThreadPullRequestLink } from "@exodus/contracts/workspace";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import {
  legacyThreadPullRequestKey,
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
} from "../../../../workspace/source-control/forge/threadPullRequests.ts";

export const threadPullRequestLinksEqual = Schema.toEquivalence(
  Schema.NullOr(ThreadLinkedPullRequest),
);

export function legacyPullRequestLink(
  thread: OrchestrationV2AppThread,
  linked: ThreadLinkedPullRequest,
  now: DateTime.Utc,
): ThreadPullRequestLink {
  const key = legacyThreadPullRequestKey(linked);
  const existing = threadPullRequestsOf(thread).find((link) =>
    threadPullRequestKeysEqual(link, key),
  );
  return {
    ...key,
    url: linked.url,
    source: "manual",
    linkedAt: DateTime.formatIso(now),
    snapshot: null,
    stack: null,
    ...(existing?.repositoryWebUrl !== undefined && {
      repositoryWebUrl: existing.repositoryWebUrl,
    }),
  };
}

export function withLegacyLinkedPullRequest(
  thread: OrchestrationV2AppThread,
  linkedPullRequest: ThreadLinkedPullRequest | null,
  now: DateTime.Utc,
): Pick<OrchestrationV2AppThread, "linkedPullRequest" | "pullRequests"> {
  const matchesPrevious = (link: ThreadPullRequestLink) =>
    Boolean(
      thread.linkedPullRequest &&
      threadPullRequestKeysEqual(link, legacyThreadPullRequestKey(thread.linkedPullRequest)),
    );
  const matchesNext = (link: ThreadPullRequestLink) =>
    Boolean(
      linkedPullRequest &&
      threadPullRequestKeysEqual(link, legacyThreadPullRequestKey(linkedPullRequest)),
    );
  return {
    linkedPullRequest,
    pullRequests: [
      ...threadPullRequestsOf(thread).filter(
        (link) => !matchesPrevious(link) && !matchesNext(link),
      ),
      ...(linkedPullRequest ? [legacyPullRequestLink(thread, linkedPullRequest, now)] : []),
    ],
  };
}
