import { assert, it } from "@effect/vitest";
import { ProjectId } from "@exodus/contracts/protocol/identity";
import { SourceControlProviderKind, type PullRequestDetail } from "@exodus/contracts/workspace";
import * as Schema from "effect/Schema";

import {
  PullRequestObservedSnapshot,
  arePullRequestSnapshotsEqual,
  buildPullRequestObservedSnapshot,
  comparePullRequestSnapshots,
  computePullRequestSnapshotDigest,
  sanitizeExternalRemarkSnippet,
  stabilizePullRequestMergeability,
  summarizePullRequestChecks,
  summarizePullRequestRemarks,
} from "../src/snapshot.ts";

const T0 = "2026-11-26T00:00:00.000Z";
const T1 = "2026-11-26T00:05:00.000Z";

const decodeSnapshot = Schema.decodeUnknownSync(PullRequestObservedSnapshot, {
  onExcessProperty: "error",
});

function makeDetail(overrides: Partial<PullRequestDetail> = {}): PullRequestDetail {
  return {
    provider: SourceControlProviderKind.make("github"),
    capabilities: {
      diff: true,
      comment: true,
      actions: ["merge", "close"],
      mergeMethods: ["merge", "squash"],
      search: true,
      review: { inlineComment: true, reply: true, resolve: true, verdicts: ["comment"] },
      reviewers: { request: true, listCandidates: true },
    },
    viewerPermissions: {
      actions: ["merge"],
      comment: true,
      resolve: true,
      verdicts: ["comment"],
      requestReviewers: true,
    },
    projectId: ProjectId.make("proj-1"),
    projectTitle: "Exodus",
    workspaceRoot: "/tmp/exodus",
    repository: "Acme/Exodus",
    number: 42,
    title: "Add observation connector",
    body: "Details",
    url: "https://github.com/acme/exodus/pull/42",
    author: { login: "alice", name: "Alice", avatarUrl: null },
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    rebaseRequired: false,
    additions: 10,
    deletions: 2,
    changedFiles: 3,
    headBranch: "feat/connector",
    headSha: "1111111222222333333444444555555666666777",
    baseBranch: "main",
    createdAt: T0,
    updatedAt: T1,
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    labels: [],
    checks: [
      { name: "unit", status: "success", description: null, url: null, required: true },
      { name: "lint", status: "success", description: null, url: null, required: false },
    ],
    mergeCapabilities: { merge: true, squash: true, rebase: true },
    viewer: "exodus-bot",
    ...overrides,
  };
}

it("computes deterministic digests and equality regardless of ordering or presentation remarks", () => {
  const snapA = buildPullRequestObservedSnapshot({
    host: "GitHub.com",
    detail: makeDetail({
      updatedAt: "2026-11-26T02:05:00+02:00",
      checks: [
        { name: "unit", status: "success", description: null, url: null, required: true },
        { name: "lint", status: "failure", description: null, url: null },
      ],
    }),
    reviewDecision: "review-required",
    remarks: [
      {
        id: "c2",
        kind: "issue-comment",
        author: { login: "bob", name: null, avatarUrl: null },
        body: "Looks good!",
        createdAt: T1,
        url: "https://github.com/acme/exodus/pull/42#issuecomment-2",
        path: null,
        reviewState: null,
      },
      {
        id: "c1",
        kind: "issue-comment",
        author: { login: "carol", name: null, avatarUrl: null },
        body: "Please check lint",
        createdAt: T1,
        url: "https://github.com/acme/exodus/pull/42#issuecomment-1",
        path: null,
        reviewState: null,
      },
    ],
  });

  const snapB = decodeSnapshot({
    ...snapA,
    host: "github.com",
    repository: "acme/exodus.git",
    checks: {
      ...snapA.checks,
      failedChecks: ["lint"],
    },
    remarks: {
      complete: snapA.remarks.complete,
      remarksThrough: snapA.remarks.remarksThrough,
      boundaryRemarkIds: ["c2", "c1"],
      totalCount: snapA.remarks.totalCount,
      digest: snapA.remarks.digest,
    },
  });

  assert.strictEqual(
    computePullRequestSnapshotDigest(snapA),
    computePullRequestSnapshotDigest(snapB),
  );
  assert.isTrue(arePullRequestSnapshotsEqual(snapA, snapB));
  assert.deepEqual(comparePullRequestSnapshots(snapA, snapB).changedFields, []);
});

it("detects specific changed fields when snapshots differ", () => {
  const base = buildPullRequestObservedSnapshot({
    host: "github.com",
    detail: makeDetail(),
    reviewDecision: "review-required",
  });
  const modified = buildPullRequestObservedSnapshot({
    host: "github.com",
    detail: makeDetail({
      headSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      mergeability: "conflicting",
      checks: [
        { name: "unit", status: "failure", description: "failed", url: null, required: true },
      ],
    }),
    reviewDecision: "changes-requested",
  });

  const comparison = comparePullRequestSnapshots(base, modified);
  assert.isFalse(comparison.equal);
  assert.notStrictEqual(comparison.previousDigest, comparison.currentDigest);
  assert.deepEqual(comparison.changedFields, [
    "headSha",
    "checks",
    "reviewDecision",
    "mergeability",
  ]);
});

it("handles placeholder checks, required gates, truncated remarks, and snippet sanitization", () => {
  const gatedSummary = summarizePullRequestChecks([
    { name: "unit", status: "success", description: null, url: null, required: true },
    { name: "gated", status: "pending", description: null, url: null, placeholder: true },
  ]);
  assert.isTrue(gatedSummary.hasUnreadPlaceholders);
  assert.strictEqual(gatedSummary.overallState, "pending");
  assert.isNull(gatedSummary.requiredPassed);

  const sanitized = sanitizeExternalRemarkSnippet(
    "<!-- hidden --><b>Please</b> check `Promise<T>` and\n```ts\nconst x = 1;\n```",
  );
  assert.strictEqual(sanitized, "Please check `Promise<T>` and ```ts const x = 1; ```");

  const truncatedSnap = buildPullRequestObservedSnapshot({
    host: "github.com",
    detail: makeDetail(),
    activity: {
      comments: [],
      commentCount: 5,
      commentsTruncated: true,
      reviewThreadsTruncated: true,
      reviewThreads: [],
      commits: [],
    },
  });
  assert.isFalse(truncatedSnap.remarks.complete);

  const commentsOnlyTruncatedSnap = buildPullRequestObservedSnapshot({
    host: "github.com",
    detail: makeDetail(),
    activity: {
      comments: [],
      commentCount: 5,
      commentsTruncated: true,
      reviewThreadsTruncated: false,
      reviewThreads: [],
      commits: [],
    },
  });
  assert.isFalse(commentsOnlyTruncatedSnap.remarks.complete);

  const remarks = summarizePullRequestRemarks({
    complete: true,
    remarks: [
      {
        id: "r1",
        kind: "issue-comment",
        author: { login: "bob", name: null, avatarUrl: null },
        body: "First",
        createdAt: T1,
        url: null,
        path: null,
        reviewState: null,
      },
      {
        id: "r2",
        kind: "review",
        author: { login: "carol", name: null, avatarUrl: null },
        body: "Second",
        createdAt: T1,
        url: null,
        path: null,
        reviewState: "APPROVED",
      },
    ],
  });
  assert.strictEqual(remarks.remarksThrough, T1);
  assert.deepEqual(remarks.boundaryRemarkIds, ["r1", "r2"]);
});

it("preserves GitHub mergeability during transient unknown reads at identical updatedAt and headSha", () => {
  const prev = buildPullRequestObservedSnapshot({
    host: "github.com",
    detail: makeDetail({ mergeability: "conflicting", updatedAt: T0 }),
  });
  const transientUnknown = buildPullRequestObservedSnapshot({
    host: "github.com",
    detail: makeDetail({ mergeability: "unknown", updatedAt: T0 }),
  });
  const stabilized = stabilizePullRequestMergeability(prev, transientUnknown);
  assert.strictEqual(stabilized.mergeability, "conflicting");

  const afterPush = buildPullRequestObservedSnapshot({
    host: "github.com",
    detail: makeDetail({
      mergeability: "unknown",
      updatedAt: T1,
      headSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    }),
  });
  assert.strictEqual(stabilizePullRequestMergeability(prev, afterPush).mergeability, "unknown");
});
