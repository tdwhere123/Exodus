import type {
  PullRequestDetail,
  PullRequestReaction,
  PullRequestReactionContent,
} from "@exodus/contracts/workspace";
import { describe, expect, it } from "vite-plus/test";

import {
  applyPendingPullRequestReactions,
  canReactPullRequestComment,
} from "../../../../../src/workspace/source-control/pull-request/core/pullRequestReactions.ts";

function reaction(overrides: Partial<PullRequestReaction> = {}): PullRequestReaction {
  return {
    content: "heart",
    count: 1,
    actors: ["octocat"],
    viewerHasReacted: false,
    ...overrides,
  };
}

describe("comment reaction permissions", () => {
  it("allows comment reactions when the host reports the capability", () => {
    const detail = {
      capabilities: {
        diff: true,
        comment: true,
        actions: [],
        mergeMethods: [],
        search: true,
        reactions: true,
        review: { inlineComment: true, reply: true, resolve: true, verdicts: [] },
        reviewers: { request: true, listCandidates: true },
      },
    } satisfies Pick<PullRequestDetail, "capabilities">;

    expect(canReactPullRequestComment(detail)).toBe(true);
    expect(
      canReactPullRequestComment({
        ...detail,
        capabilities: { ...detail.capabilities, reactions: false },
      }),
    ).toBe(false);
  });
});

describe("pending reactions", () => {
  const pending = (entries: ReadonlyArray<readonly [PullRequestReactionContent, boolean]>) =>
    new Map(entries.map(([content, reacted]) => [content, { reacted }] as const));

  it("adds a reaction nobody had yet, in picker order", () => {
    const applied = applyPendingPullRequestReactions(
      [reaction({ content: "rocket", count: 2, actors: ["a", "b"] })],
      pending([["thumbs-up", true]]),
    );
    expect(applied).toEqual([
      { content: "thumbs-up", count: 1, actors: [], viewerHasReacted: true },
      { content: "rocket", count: 2, actors: ["a", "b"], viewerHasReacted: false },
    ]);
  });

  it("joins and leaves an existing reaction, and drops the pill nobody is left on", () => {
    expect(
      applyPendingPullRequestReactions(
        [reaction({ count: 2, actors: ["a", "b"] })],
        pending([["heart", true]]),
      ),
    ).toEqual([{ content: "heart", count: 3, actors: ["a", "b"], viewerHasReacted: true }]);
    expect(
      applyPendingPullRequestReactions(
        [reaction({ count: 2, actors: ["a", "b"], viewerHasReacted: true })],
        pending([["heart", false]]),
      ),
    ).toEqual([{ content: "heart", count: 1, actors: ["a", "b"], viewerHasReacted: false }]);
    expect(
      applyPendingPullRequestReactions(
        [reaction({ count: 1, viewerHasReacted: true })],
        pending([["heart", false]]),
      ),
    ).toEqual([]);
  });

  it("ignores a pending state the host has already caught up with", () => {
    const reactions = [reaction({ count: 3, viewerHasReacted: true })];
    expect(applyPendingPullRequestReactions(reactions, pending([["heart", true]]))).toEqual(
      reactions,
    );
    expect(applyPendingPullRequestReactions([], pending([["heart", false]]))).toEqual([]);
  });
});
