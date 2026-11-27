import type { ObservationInstant } from "@exodus/contracts/observation";
import type {
  NormalizedObservationFactInput,
  ObservationCorrelationHint,
} from "@exodus/observation-core/collector";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { truncateUtf16Safe } from "./remarks.ts";
import {
  arePullRequestSnapshotsEqual,
  canonicalizePullRequestSnapshot,
  computePullRequestSnapshotDigest,
  type PullRequestObservedSnapshot,
  pullRequestEntityKey,
} from "./snapshot.ts";
import {
  type PullRequestObservedTransition,
  type PullRequestTransitionKind,
  toNormalizedPullRequestFactInput,
} from "./transitionFacts.ts";

export type { PullRequestObservedTransition, PullRequestTransitionKind };

export interface PullRequestFactPlanOptions {
  readonly ignoreAuthorLogin?: string | null | undefined;
}

export interface PullRequestObservationPlan {
  readonly isInitialBaseline: boolean;
  readonly facts: ReadonlyArray<NormalizedObservationFactInput>;
  readonly transitions: ReadonlyArray<PullRequestObservedTransition>;
  readonly nextBaseline: PullRequestObservedSnapshot;
  readonly baselineDigest: string;
}

function epochMsOf(value: string | null | undefined): number {
  if (value === null || value === undefined) return Number.NEGATIVE_INFINITY;
  return Option.match(DateTime.make(value), {
    onNone: () => Number.NEGATIVE_INFINITY,
    onSome: DateTime.toEpochMillis,
  });
}

function detectLifecycleAndDraftTransitions(
  prev: PullRequestObservedSnapshot,
  curr: PullRequestObservedSnapshot,
): ReadonlyArray<PullRequestObservedTransition> {
  const out: PullRequestObservedTransition[] = [];
  if (prev.state !== curr.state) {
    if (curr.state === "merged") {
      out.push({
        kind: "pull_request_merged",
        previousState: prev.state,
        mergedAt: curr.mergedAt,
        mergeCommitSha: curr.mergeCommitSha ?? null,
        mergedByLogin: curr.mergedByLogin ?? null,
        baseBranch: curr.baseBranch,
      });
    } else if (curr.state === "closed") {
      out.push({ kind: "pull_request_closed", previousState: prev.state, closedAt: curr.closedAt });
    } else {
      out.push({ kind: "pull_request_reopened", previousState: prev.state });
    }
  }
  if (curr.state === "open" && prev.isDraft !== curr.isDraft) {
    out.push({ kind: "draft_changed", isDraft: curr.isDraft });
  }
  return out;
}

function detectChecksTransitions(
  prev: PullRequestObservedSnapshot,
  curr: PullRequestObservedSnapshot,
  headMoved: boolean,
): ReadonlyArray<PullRequestObservedTransition> {
  const out: PullRequestObservedTransition[] = [];
  const prevFailed = headMoved ? [] : prev.checks.failedChecks;
  const newlyFailed = curr.checks.failedChecks.filter((name) => !prevFailed.includes(name));
  const failedByRollup =
    curr.checks.overallState === "failing" &&
    curr.checks.failedChecks.length === 0 &&
    (headMoved || prev.checks.overallState !== "failing");
  if (newlyFailed.length > 0 || failedByRollup) {
    out.push({ kind: "checks_failed", headSha: curr.headSha, failedChecks: newlyFailed });
  }
  const prevAwaiting = headMoved ? [] : prev.checks.awaitingApprovalChecks;
  const newlyAwaiting = curr.checks.awaitingApprovalChecks.filter(
    (name) => !prevAwaiting.includes(name),
  );
  if (newlyAwaiting.length > 0) {
    out.push({ kind: "checks_awaiting_approval", headSha: curr.headSha, checks: newlyAwaiting });
  }
  const passedNow = curr.checks.overallState === "passing" && !curr.checks.hasUnreadPlaceholders;
  const passedBefore =
    !headMoved && prev.checks.overallState === "passing" && !prev.checks.hasUnreadPlaceholders;
  if (passedNow && !passedBefore) {
    out.push({
      kind: "checks_passed",
      headSha: curr.headSha,
      passedCount: curr.checks.passedCount,
      totalCount: curr.checks.totalCount,
    });
  }
  return out;
}

function detectRemarkTransition(
  prev: PullRequestObservedSnapshot,
  curr: PullRequestObservedSnapshot,
  ignoreAuthorLogin: string | null,
): PullRequestObservedTransition | null {
  if (
    prev.remarks.digest === curr.remarks.digest &&
    prev.remarks.totalCount === curr.remarks.totalCount &&
    prev.remarks.remarksThrough === curr.remarks.remarksThrough
  ) {
    return null;
  }
  const latest = curr.remarks.latestRemarks ?? [];
  const prevThroughMs = epochMsOf(prev.remarks.remarksThrough);
  const unfilteredFresh = latest.filter((remark) => {
    const activeMs = epochMsOf(remark.editedAt ?? remark.createdAt);
    return (
      activeMs > prevThroughMs ||
      (activeMs === prevThroughMs && !prev.remarks.boundaryRemarkIds.includes(remark.id))
    );
  });
  const freshRemarks =
    ignoreAuthorLogin === null
      ? unfilteredFresh
      : unfilteredFresh.filter((remark) => remark.authorLogin?.toLowerCase() !== ignoreAuthorLogin);
  if (freshRemarks.length > 0) {
    return {
      kind: "remarks_added",
      remarks: freshRemarks,
      addedCount: Math.max(freshRemarks.length, curr.remarks.totalCount - prev.remarks.totalCount),
      remarksDigest: curr.remarks.digest,
    };
  }
  const deltaCount = curr.remarks.totalCount - prev.remarks.totalCount;
  if (
    (latest.length === 0 &&
      (deltaCount > 0 || curr.remarks.remarksThrough !== prev.remarks.remarksThrough)) ||
    deltaCount > unfilteredFresh.length
  ) {
    return {
      kind: "remarks_added",
      remarks: [],
      addedCount: Math.max(1, deltaCount),
      remarksDigest: curr.remarks.digest,
    };
  }
  return null;
}

function detectMergeabilityAndQueueTransitions(
  prev: PullRequestObservedSnapshot,
  curr: PullRequestObservedSnapshot,
  headMoved: boolean,
): ReadonlyArray<PullRequestObservedTransition> {
  const out: PullRequestObservedTransition[] = [];
  if (curr.mergeability === "conflicting" && (prev.mergeability !== "conflicting" || headMoved)) {
    out.push({
      kind: "mergeability_changed",
      previousMergeability: prev.mergeability,
      mergeability: "conflicting",
      baseBranch: curr.baseBranch,
      headSha: curr.headSha,
    });
  } else if (prev.mergeability === "conflicting" && curr.mergeability === "mergeable") {
    out.push({
      kind: "mergeability_changed",
      previousMergeability: prev.mergeability,
      mergeability: "mergeable",
      baseBranch: curr.baseBranch,
      headSha: curr.headSha,
    });
  }
  if (curr.rebaseRequired && (!prev.rebaseRequired || headMoved)) {
    out.push({ kind: "rebase_required", baseBranch: curr.baseBranch, headSha: curr.headSha });
  }
  const removal = curr.mergeQueueRemoval;
  if (
    removal != null &&
    removal.reason !== "merged" &&
    removal.id !== (prev.mergeQueueRemoval?.id ?? undefined)
  ) {
    out.push({
      kind: "merge_queue_removed",
      removalId: removal.id,
      removedAt: removal.removedAt,
      reason: removal.reason,
    });
  }
  return out;
}

function buildDeduplicatedTransitionFacts(input: {
  readonly curr: PullRequestObservedSnapshot;
  readonly prev: PullRequestObservedSnapshot;
  readonly currentDigest: string;
  readonly transitions: ReadonlyArray<PullRequestObservedTransition>;
  readonly observedAt: ObservationInstant;
}): ReadonlyArray<NormalizedObservationFactInput> {
  const { curr, prev, currentDigest, transitions, observedAt } = input;
  const entityKey = pullRequestEntityKey(curr);
  const correlationHints: ReadonlyArray<ObservationCorrelationHint> = [
    {
      targetKind: "pull_request",
      targetId: truncateUtf16Safe(`${curr.host}/${curr.repository}#${curr.number}`, 256),
      authorizing: false,
      hintReason: "Pull request subject reference",
    },
  ];
  const previousDigestPrefix = computePullRequestSnapshotDigest(prev).slice(0, 12);
  const seenDedupeKeys = new Set<string>();
  const facts: NormalizedObservationFactInput[] = [];

  for (const transition of transitions) {
    const fact = toNormalizedPullRequestFactInput({
      entityKey,
      previousDigestPrefix,
      currentDigest,
      snapshot: curr,
      transition,
      observedAt,
      correlationHints,
    });
    if (!seenDedupeKeys.has(fact.dedupeKey)) {
      seenDedupeKeys.add(fact.dedupeKey);
      facts.push(fact);
    }
  }
  return facts;
}

export function planPullRequestObservationFacts(
  previousBaseline: PullRequestObservedSnapshot | null,
  currentSnapshot: PullRequestObservedSnapshot,
  observedAt: ObservationInstant,
  options?: PullRequestFactPlanOptions,
): PullRequestObservationPlan {
  const curr = canonicalizePullRequestSnapshot(currentSnapshot);
  const currentDigest = computePullRequestSnapshotDigest(curr);
  if (previousBaseline === null) {
    return {
      isInitialBaseline: true,
      facts: [],
      transitions: [],
      nextBaseline: curr,
      baselineDigest: currentDigest,
    };
  }

  const prev = canonicalizePullRequestSnapshot(previousBaseline);
  if (arePullRequestSnapshotsEqual(prev, curr)) {
    return {
      isInitialBaseline: false,
      facts: [],
      transitions: [],
      nextBaseline: curr,
      baselineDigest: currentDigest,
    };
  }

  const headMoved = prev.headSha !== null && curr.headSha !== null && prev.headSha !== curr.headSha;
  const ignoreAuthorLogin = options?.ignoreAuthorLogin?.trim().toLowerCase() || null;
  const remarkTransition = detectRemarkTransition(prev, curr, ignoreAuthorLogin);
  const transitions: PullRequestObservedTransition[] = [
    ...detectLifecycleAndDraftTransitions(prev, curr),
    ...(headMoved
      ? [{ kind: "head_updated", previousHeadSha: prev.headSha!, headSha: curr.headSha! } as const]
      : []),
    ...detectChecksTransitions(prev, curr, headMoved),
    ...(prev.reviewDecision !== curr.reviewDecision
      ? [
          {
            kind: "review_decision_changed",
            previousDecision: prev.reviewDecision,
            reviewDecision: curr.reviewDecision,
          } as const,
        ]
      : []),
    ...(remarkTransition === null ? [] : [remarkTransition]),
    ...detectMergeabilityAndQueueTransitions(prev, curr, headMoved),
  ];

  return {
    isInitialBaseline: false,
    facts: buildDeduplicatedTransitionFacts({
      curr,
      prev,
      currentDigest,
      transitions,
      observedAt,
    }),
    transitions,
    nextBaseline: curr,
    baselineDigest: currentDigest,
  };
}
