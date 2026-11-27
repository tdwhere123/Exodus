import { assert, describe, it } from "@effect/vitest";
import type { IssueComment } from "@exodus/contracts/workspace";
import { ObservationInstant } from "@exodus/contracts/observation";
import type {
  TrackerIssueDetail,
  TrackerIssueSummary,
} from "@exodus/source-control-core/server/IssueTracker";

import {
  areIssueSnapshotsEqual,
  canonicalizeIssueSnapshot,
  computeIssueCommentFingerprint,
  computeIssueSnapshotDigest,
  decodeIssueObservedSnapshot,
  normalizeObservationInstant,
  snapshotFromTrackerIssue,
} from "../src/snapshot.ts";

const T0 = ObservationInstant.make("2026-11-26T00:00:00.000Z");
const T1 = ObservationInstant.make("2026-11-26T00:05:00.000Z");

const baseComment: IssueComment = {
  id: "comment-1",
  author: {
    login: "alice",
    name: "Alice",
    avatarUrl: null,
  },
  body: "Initial triage note",
  createdAt: "2026-11-26T00:02:00Z",
  url: "https://github.com/acme/exodus/issues/42#issuecomment-1",
};

const sampleDetail: TrackerIssueDetail = {
  key: "42",
  displayKey: "#42",
  title: "Fix snapshot canonicalization",
  url: "https://github.com/acme/exodus/issues/42",
  author: { login: "bob", name: "Bob", avatarUrl: null },
  state: { category: "open", name: "In Progress" },
  createdAt: "2026-11-25T23:00:00Z",
  updatedAt: "2026-11-26T00:05:00Z",
  closedAt: null,
  assignees: [
    { login: "zoe", name: "Zoe", avatarUrl: null },
    { login: "alice", name: "Alice", avatarUrl: null },
  ],
  labels: [
    { name: "triage", color: "ededed" },
    { name: "bug", color: "d73a4a" },
  ],
  commentCount: 2,
  body: "Detailed description",
  viewer: "alice",
  viewerPermissions: {
    setState: true,
    comment: true,
    edit: true,
    labels: true,
    assignees: true,
  },
  states: [
    { category: "open", name: "Todo" },
    { category: "open", name: "In Progress" },
    { category: "closed", name: "Done" },
  ],
  comments: [
    baseComment,
    {
      ...baseComment,
      id: "comment-2",
      body: "Latest comment",
      createdAt: "2026-11-26T00:04:00Z",
    },
  ],
  commentsCursor: null,
  events: [],
  linkedPullRequests: [],
};

describe("IssueObservedSnapshot normalization and equality", () => {
  it("normalizes UTC and offset timestamps into canonical ObservationInstant values", () => {
    assert.strictEqual(normalizeObservationInstant("2026-11-26T00:00:00Z"), T0);
    assert.strictEqual(normalizeObservationInstant("2026-11-26T08:05:00+08:00"), T1);
    assert.isNull(normalizeObservationInstant("not-a-timestamp"));
  });

  it("derives canonical snapshots from TrackerIssueSummary and TrackerIssueDetail", () => {
    const fromDetail = snapshotFromTrackerIssue(sampleDetail);
    assert.isNotNull(fromDetail);
    assert.strictEqual(fromDetail!.issueKey, "42");
    assert.strictEqual(fromDetail!.displayKey, "#42");
    assert.strictEqual(fromDetail!.state, "In Progress");
    assert.strictEqual(fromDetail!.stateCategory, "open");
    assert.deepEqual(fromDetail!.labels, ["bug", "triage"]);
    assert.deepEqual(fromDetail!.assignees, ["alice", "zoe"]);
    assert.strictEqual(fromDetail!.commentCount, 2);
    assert.strictEqual(fromDetail!.latestCommentId, "comment-2");
    assert.strictEqual(fromDetail!.updatedAt, T1);
    assert.match(fromDetail!.latestCommentFingerprint!, /^sha256:[0-9a-f]{64}$/);

    const summaryOnly: TrackerIssueSummary = {
      key: "42",
      displayKey: "#42",
      title: "Fix snapshot canonicalization",
      url: "https://github.com/acme/exodus/issues/42",
      author: { login: "bob", name: "Bob", avatarUrl: null },
      state: { category: "open", name: "In Progress" },
      createdAt: "2026-11-25T23:00:00Z",
      updatedAt: "2026-11-26T00:05:00Z",
      closedAt: null,
      assignees: sampleDetail.assignees,
      labels: sampleDetail.labels,
      commentCount: 2,
    };
    const fromSummary = snapshotFromTrackerIssue(summaryOnly, {
      latestComment: sampleDetail.comments[1]!,
    });
    assert.isNotNull(fromSummary);
    assert.isTrue(areIssueSnapshotsEqual(fromDetail!, fromSummary!));
    assert.strictEqual(
      computeIssueSnapshotDigest(fromDetail!),
      computeIssueSnapshotDigest(fromSummary!),
    );
  });

  it("treats label/assignee ordering as identical and detects every semantic mutation", () => {
    const first = decodeIssueObservedSnapshot({
      issueKey: "42",
      title: "Canonical snapshot",
      state: "Open",
      stateCategory: "open",
      labels: ["urgent", "bug", "bug"],
      assignees: ["zoe", "alice"],
      commentCount: 1,
      latestCommentId: "c1",
      latestCommentFingerprint: computeIssueCommentFingerprint(baseComment),
      updatedAt: T0,
    });
    const reordered = canonicalizeIssueSnapshot({
      ...first,
      labels: ["bug", "urgent"],
      assignees: ["alice", "zoe"],
    });

    assert.isTrue(areIssueSnapshotsEqual(first, reordered));
    assert.strictEqual(computeIssueSnapshotDigest(first), computeIssueSnapshotDigest(reordered));

    const mutations = [
      { ...first, title: "Updated title" },
      { ...first, state: "In Review" },
      { ...first, stateCategory: "closed" as const },
      { ...first, stateCategory: "closed" as const, closeReason: "completed" },
      { ...first, labels: ["bug"] },
      { ...first, assignees: ["alice"] },
      { ...first, commentCount: 2 },
      { ...first, latestCommentId: "c2" },
      {
        ...first,
        latestCommentFingerprint: computeIssueCommentFingerprint({
          ...baseComment,
          body: "Edited comment body",
        }),
      },
      { ...first, updatedAt: T1 },
    ];
    const baseDigest = computeIssueSnapshotDigest(first);
    for (const mutated of mutations) {
      assert.isFalse(areIssueSnapshotsEqual(first, mutated));
      assert.notStrictEqual(computeIssueSnapshotDigest(mutated), baseDigest);
    }
  });

  it("rejects excess properties and invalid instant formats on decode", () => {
    assert.throws(() =>
      decodeIssueObservedSnapshot({
        issueKey: "42",
        title: "Bad snapshot",
        state: "open",
        stateCategory: "open",
        labels: [],
        assignees: [],
        commentCount: 0,
        latestCommentId: null,
        latestCommentFingerprint: null,
        updatedAt: "2026-11-26T00:00:00Z",
      }),
    );
    assert.throws(() =>
      decodeIssueObservedSnapshot({
        issueKey: "42",
        title: "Extra field",
        state: "open",
        stateCategory: "open",
        labels: [],
        assignees: [],
        commentCount: 0,
        latestCommentId: null,
        latestCommentFingerprint: null,
        updatedAt: T0,
        bearerToken: "leaked",
      }),
    );
  });
});
