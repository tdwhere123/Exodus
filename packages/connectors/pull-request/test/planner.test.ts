import { assert, it } from "@effect/vitest";
import { SourceControlProviderKind } from "@exodus/contracts/workspace";
import { ObservationInstant } from "@exodus/contracts/observation";
import { NormalizedObservationFactInput } from "@exodus/observation-core/collector";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as Schema from "effect/Schema";

import { planPullRequestObservationFacts } from "../src/planner.ts";
import {
  PullRequestObservedSnapshot,
  summarizePullRequestChecks,
  summarizePullRequestRemarks,
} from "../src/snapshot.ts";

const T0 = ObservationInstant.make("2026-11-26T00:00:00.000Z");
const T1 = ObservationInstant.make("2026-11-26T00:05:00.000Z");
const T2 = ObservationInstant.make("2026-11-26T00:10:00.000Z");

const decodeFact = Schema.decodeUnknownSync(NormalizedObservationFactInput, {
  onExcessProperty: "error",
});

function makeSnapshot(
  overrides: Partial<PullRequestObservedSnapshot> = {},
): PullRequestObservedSnapshot {
  return {
    provider: SourceControlProviderKind.make("github"),
    host: "github.com",
    repository: "acme/exodus",
    number: 42,
    url: "https://github.com/acme/exodus/pull/42",
    title: "Harden observation connector",
    state: "open",
    isDraft: false,
    headBranch: "feat/pr-connector",
    baseBranch: "main",
    headSha: "1111111111111111111111111111111111111111",
    authorLogin: "alice",
    checks: summarizePullRequestChecks([
      { name: "unit", status: "pending", description: null, url: null, required: true },
    ]),
    reviewDecision: "review-required",
    mergeability: "mergeable",
    rebaseRequired: false,
    remarks: summarizePullRequestRemarks({ complete: true, remarks: [] }),
    updatedAt: T0,
    mergedAt: null,
    closedAt: null,
    ...overrides,
  };
}

it("captures initial baseline without emitting a spurious diff flood", () => {
  const initial = makeSnapshot({
    mergeability: "conflicting",
    checks: summarizePullRequestChecks([
      { name: "unit", status: "failure", description: "old fail", url: null },
    ]),
    remarks: summarizePullRequestRemarks({
      complete: true,
      remarks: [
        {
          id: "old-1",
          kind: "issue-comment",
          author: { login: "bob", name: null, avatarUrl: null },
          body: "Pre-existing comment",
          createdAt: T0,
          url: null,
          path: null,
          reviewState: null,
        },
      ],
    }),
  });

  const plan = planPullRequestObservationFacts(null, initial, T0);
  assert.isTrue(plan.isInitialBaseline);
  assert.strictEqual(plan.facts.length, 0);
  assert.strictEqual(plan.transitions.length, 0);
  assert.strictEqual(plan.nextBaseline.number, 42);
});

it("emits zero facts when polls observe an unchanged snapshot or timestamp-only touch", () => {
  const baseline = makeSnapshot();
  const unchanged = planPullRequestObservationFacts(baseline, baseline, T1);
  assert.isFalse(unchanged.isInitialBaseline);
  assert.strictEqual(unchanged.facts.length, 0);

  const timestampOnly = makeSnapshot({ updatedAt: T1 });
  const touchPlan = planPullRequestObservationFacts(baseline, timestampOnly, T1);
  assert.strictEqual(touchPlan.facts.length, 0);
});

it("plans check failure, check pass, unread placeholder suppression, and head SHA updates", () => {
  const base = makeSnapshot();
  const failed = makeSnapshot({
    updatedAt: T1,
    checks: summarizePullRequestChecks([
      {
        name: "unit",
        status: "failure",
        description: "2 assertions failed",
        url: null,
        required: true,
      },
    ]),
  });

  const failPlan = planPullRequestObservationFacts(base, failed, T1);
  assert.deepEqual(
    failPlan.transitions.map((t) => t.kind),
    ["checks_failed"],
  );
  const parsedFail = decodeFact(failPlan.facts[0]!);
  assert.strictEqual(parsedFail.correlationHints?.[0]?.authorizing, false);

  const unreadPlaceholder = makeSnapshot({
    updatedAt: T1,
    checks: summarizePullRequestChecks([
      { name: "unit", status: "success", description: null, url: null, required: true },
      { name: "gated", status: "pending", description: null, url: null, placeholder: true },
    ]),
  });
  const placeholderPlan = planPullRequestObservationFacts(failed, unreadPlaceholder, T1);
  assert.isFalse(placeholderPlan.transitions.some((t) => t.kind === "checks_passed"));

  const pushedAndPassed = makeSnapshot({
    updatedAt: T2,
    headSha: "2222222222222222222222222222222222222222",
    checks: summarizePullRequestChecks([
      { name: "unit", status: "success", description: null, url: null, required: true },
    ]),
  });
  const passPlan = planPullRequestObservationFacts(unreadPlaceholder, pushedAndPassed, T2);
  assert.deepEqual(
    passPlan.transitions.map((t) => t.kind),
    ["head_updated", "checks_passed"],
  );
  for (const fact of passPlan.facts) {
    const validated = decodeFact(fact);
    const payload = validated.payload as Record<string, unknown>;
    const provenance = payload["provenance"] as Record<string, unknown>;
    assert.strictEqual(provenance["trustTier"], "external_untrusted");
    assert.strictEqual(provenance["authorizing"], false);
    assert.strictEqual(provenance["sourceKind"], BUILTIN_OBSERVATION_SOURCE_KINDS.pullRequest);
  }
});

it("plans review decision, remark arrivals with boundary tie-breaking, and self-comment filtering", () => {
  const base = makeSnapshot({
    remarks: summarizePullRequestRemarks({
      complete: true,
      remarks: [
        {
          id: "c1",
          kind: "issue-comment",
          author: { login: "bob", name: null, avatarUrl: null },
          body: "Initial note",
          createdAt: T0,
          url: null,
          path: null,
          reviewState: null,
        },
      ],
    }),
  });

  const selfReply = makeSnapshot({
    updatedAt: T1,
    remarks: summarizePullRequestRemarks({
      complete: true,
      remarks: [
        {
          id: "c1",
          kind: "issue-comment",
          author: { login: "bob", name: null, avatarUrl: null },
          body: "Initial note",
          createdAt: T0,
          url: null,
          path: null,
          reviewState: null,
        },
        {
          id: "c2",
          kind: "issue-comment",
          author: { login: "ExodusBot", name: null, avatarUrl: null },
          body: "Ack",
          createdAt: T0,
          url: null,
          path: null,
          reviewState: null,
        },
      ],
    }),
  });
  const selfPlan = planPullRequestObservationFacts(base, selfReply, T1, {
    ignoreAuthorLogin: "exodusbot",
  });
  assert.strictEqual(selfPlan.facts.length, 0);

  const peerReview = makeSnapshot({
    updatedAt: T2,
    reviewDecision: "changes-requested",
    remarks: summarizePullRequestRemarks({
      complete: true,
      remarks: [
        {
          id: "c1",
          kind: "issue-comment",
          author: { login: "bob", name: null, avatarUrl: null },
          body: "Initial note",
          createdAt: T0,
          url: null,
          path: null,
          reviewState: null,
        },
        {
          id: "c3",
          kind: "review",
          author: { login: "reviewer", name: null, avatarUrl: null },
          body: "<b>Fix</b> edge case",
          createdAt: T0,
          url: "https://github.com/acme/exodus/pull/42#pullrequestreview-3",
          path: null,
          reviewState: "CHANGES_REQUESTED",
        },
      ],
    }),
  });

  const reviewPlan = planPullRequestObservationFacts(selfPlan.nextBaseline, peerReview, T2, {
    ignoreAuthorLogin: "exodusbot",
  });
  assert.deepEqual(
    reviewPlan.transitions.map((t) => t.kind),
    ["review_decision_changed", "remarks_added"],
  );
  const remarkFact = decodeFact(reviewPlan.facts[1]!);
  const externalContent = (remarkFact.payload as Record<string, unknown>)[
    "externalContent"
  ] as Record<string, unknown>;
  const remarks = externalContent["remarks"] as Array<Record<string, unknown>>;
  assert.strictEqual(remarks.length, 1);
  assert.strictEqual(remarks[0]?.["snippet"], "Fix edge case");
});

it("plans conflict transitions, merge/close, rebase, queue removal, and replay-stable dedupeKeys", () => {
  const base = makeSnapshot();
  const conflicting = makeSnapshot({
    updatedAt: T1,
    mergeability: "conflicting",
    rebaseRequired: true,
    mergeQueueRemoval: { id: "mq-1", removedAt: T1, reason: "CI failed" },
  });

  const conflictPlanA = planPullRequestObservationFacts(base, conflicting, T1);
  const conflictPlanB = planPullRequestObservationFacts(base, conflicting, T2);
  assert.deepEqual(
    conflictPlanA.transitions.map((t) => t.kind),
    ["mergeability_changed", "rebase_required", "merge_queue_removed"],
  );
  assert.deepEqual(
    conflictPlanA.facts.map((f) => f.dedupeKey),
    conflictPlanB.facts.map((f) => f.dedupeKey),
  );

  const unknownTransient = makeSnapshot({
    updatedAt: T1,
    mergeability: "unknown",
    rebaseRequired: true,
  });
  assert.isFalse(
    planPullRequestObservationFacts(conflicting, unknownTransient, T1).transitions.some(
      (t) => t.kind === "mergeability_changed",
    ),
  );

  const resolved = makeSnapshot({
    updatedAt: T2,
    mergeability: "mergeable",
    rebaseRequired: false,
    mergeQueueRemoval: { id: "mq-1", removedAt: T1, reason: "CI failed" },
  });
  assert.deepEqual(
    planPullRequestObservationFacts(conflicting, resolved, T2).transitions.map((t) => t.kind),
    ["mergeability_changed"],
  );

  const merged = makeSnapshot({
    state: "merged",
    mergedAt: T2,
    updatedAt: T2,
    mergeCommitSha: "9999999",
    mergedByLogin: "maintainer",
  });
  const mergedPlan = planPullRequestObservationFacts(resolved, merged, T2);
  assert.deepEqual(
    mergedPlan.transitions.map((t) => t.kind),
    ["pull_request_merged"],
  );

  const closed = makeSnapshot({ state: "closed", closedAt: T2, updatedAt: T2 });
  const closedPlan = planPullRequestObservationFacts(resolved, closed, T2);
  assert.deepEqual(
    closedPlan.transitions.map((t) => t.kind),
    ["pull_request_closed"],
  );
});
