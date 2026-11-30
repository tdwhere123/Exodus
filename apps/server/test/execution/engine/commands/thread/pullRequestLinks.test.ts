import { assert, describe, it } from "@effect/vitest";
import {
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@exodus/contracts/protocol/identity";
import type { ThreadLinkedPullRequest, ThreadPullRequestLink } from "@exodus/contracts/workspace";
import * as DateTime from "effect/DateTime";

import {
  legacyPullRequestLink,
  threadPullRequestLinksEqual,
  withLegacyLinkedPullRequest,
} from "../../../../../src/execution/engine/commands/thread/pullRequestLinks.ts";

const threadId = ThreadId.make("thread:pr-links-test");
const now = DateTime.makeUnsafe("2026-08-01T12:00:00.000Z");

function makeLink(number: number): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "owner/repo",
    number,
    url: `https://github.com/owner/repo/pull/${number}`,
    source: "manual",
    linkedAt: "2026-08-01T09:00:00.000Z",
    snapshot: null,
    stack: null,
  };
}

describe("commands/pullRequestLinks", () => {
  it("compares legacy linked pull requests by value", () => {
    const first: ThreadLinkedPullRequest = {
      projectId: ProjectId.make("project-1"),
      url: TrimmedNonEmptyString.make("https://github.com/owner/repo/pull/1"),
      number: PositiveInt.make(1),
      repository: TrimmedNonEmptyString.make("owner/repo"),
    };
    assert.isTrue(threadPullRequestLinksEqual(first, { ...first }));
    assert.isFalse(threadPullRequestLinksEqual(first, null));
  });

  it("replaces legacy linked PR while keeping unrelated pull requests", () => {
    const oldLinked = {
      url: "https://github.com/owner/repo/pull/1",
      number: 1,
      repository: "owner/repo",
    };
    const newLinked = {
      url: "https://github.com/owner/repo/pull/2",
      number: 2,
      repository: "owner/repo",
    };
    const thread = {
      id: threadId,
      linkedPullRequest: oldLinked,
      pullRequests: [makeLink(1), makeLink(2), makeLink(3)],
    } as never;

    const legacy = legacyPullRequestLink(thread, newLinked as never, now);
    assert.equal(legacy.number, 2);
    assert.equal(legacy.url, newLinked.url);

    const updated = withLegacyLinkedPullRequest(thread, newLinked as never, now);
    assert.deepEqual(updated.linkedPullRequest, newLinked);
    assert.deepEqual(
      updated.pullRequests?.map((link) => link.number),
      [3, 2],
    );
  });
});
