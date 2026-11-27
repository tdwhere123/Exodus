// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchronous SHA-256 digests keep dedupe keys deterministic and bounded.
import * as NodeCrypto from "node:crypto";
import type {
  PullRequestMergeability,
  PullRequestReviewDecision,
  PullRequestState,
} from "@exodus/contracts/workspace";
import { ObservationInstant } from "@exodus/contracts/observation";
import type {
  NormalizedObservationFactInput,
  ObservationCorrelationHint,
} from "@exodus/observation-core/collector";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import type * as Schema from "effect/Schema";

import { type PullRequestObservedRemark, truncateUtf16Safe } from "./remarks.ts";
import type { PullRequestObservedSnapshot } from "./snapshot.ts";

export type PullRequestTransitionKind =
  | "pull_request_merged"
  | "pull_request_closed"
  | "pull_request_reopened"
  | "draft_changed"
  | "head_updated"
  | "checks_failed"
  | "checks_awaiting_approval"
  | "checks_passed"
  | "review_decision_changed"
  | "remarks_added"
  | "mergeability_changed"
  | "rebase_required"
  | "merge_queue_removed";

export type PullRequestObservedTransition =
  | {
      readonly kind: "pull_request_merged";
      readonly previousState: PullRequestState;
      readonly mergedAt: string | null;
      readonly mergeCommitSha: string | null;
      readonly mergedByLogin: string | null;
      readonly baseBranch: string;
    }
  | {
      readonly kind: "pull_request_closed";
      readonly previousState: PullRequestState;
      readonly closedAt: string | null;
    }
  | { readonly kind: "pull_request_reopened"; readonly previousState: PullRequestState }
  | { readonly kind: "draft_changed"; readonly isDraft: boolean }
  | { readonly kind: "head_updated"; readonly previousHeadSha: string; readonly headSha: string }
  | {
      readonly kind: "checks_failed";
      readonly headSha: string | null;
      readonly failedChecks: ReadonlyArray<string>;
    }
  | {
      readonly kind: "checks_awaiting_approval";
      readonly headSha: string | null;
      readonly checks: ReadonlyArray<string>;
    }
  | {
      readonly kind: "checks_passed";
      readonly headSha: string | null;
      readonly passedCount: number;
      readonly totalCount: number;
    }
  | {
      readonly kind: "review_decision_changed";
      readonly previousDecision: PullRequestReviewDecision | null;
      readonly reviewDecision: PullRequestReviewDecision | null;
    }
  | {
      readonly kind: "remarks_added";
      readonly remarks: ReadonlyArray<PullRequestObservedRemark>;
      readonly addedCount: number;
      readonly remarksDigest: string;
    }
  | {
      readonly kind: "mergeability_changed";
      readonly previousMergeability: PullRequestMergeability;
      readonly mergeability: "conflicting" | "mergeable";
      readonly baseBranch: string;
      readonly headSha: string | null;
    }
  | {
      readonly kind: "rebase_required";
      readonly baseBranch: string;
      readonly headSha: string | null;
    }
  | {
      readonly kind: "merge_queue_removed";
      readonly removalId: string;
      readonly removedAt: string;
      readonly reason: string | null;
    };

interface TransitionFactSpec {
  readonly token: string;
  readonly occurredAt: ObservationInstant;
  readonly summary: string;
  readonly extraUntrustedFields?: ReadonlyArray<string>;
  readonly extraExternalContent?: Record<string, Schema.Json>;
  readonly details: Record<string, Schema.Json>;
}

const MAX_SUMMARY_LENGTH = 256;
const MAX_DEDUPE_KEY_LENGTH = 512;

function toObservationInstant(
  value: string | null | undefined,
  fallback: ObservationInstant,
): ObservationInstant {
  if (value === null || value === undefined) return fallback;
  return Option.match(DateTime.make(value), {
    onNone: () => fallback,
    onSome: (dt) => ObservationInstant.make(DateTime.formatIso(DateTime.toUtc(dt))),
  });
}

function buildDedupeKey(
  entityKey: string,
  kind: PullRequestTransitionKind,
  previousDigestPrefix: string,
  token: string,
): string {
  const candidate = `${entityKey}:${kind}:${previousDigestPrefix}:${token}`;
  if (candidate.length <= MAX_DEDUPE_KEY_LENGTH) return candidate;
  return `${entityKey}:${kind}:${NodeCrypto.createHash("sha256").update(candidate).digest("hex")}`;
}

function describeHeadAndChecks(
  transition: PullRequestObservedTransition,
  label: string,
  updatedInstant: ObservationInstant,
): TransitionFactSpec | null {
  switch (transition.kind) {
    case "head_updated":
      return {
        token: `${transition.previousHeadSha}->${transition.headSha}`,
        occurredAt: updatedInstant,
        summary: `${label} head updated to ${transition.headSha.slice(0, 7)}`,
        details: { previousHeadSha: transition.previousHeadSha, headSha: transition.headSha },
      };
    case "checks_failed":
      return {
        token: `${transition.headSha ?? "no-head"}:${transition.failedChecks.join(",") || "rollup"}`,
        occurredAt: updatedInstant,
        summary:
          transition.failedChecks.length > 0
            ? `${label} checks failed: ${transition.failedChecks.slice(0, 3).join(", ")}`
            : `${label} checks failing`,
        extraUntrustedFields: ["failedChecks"],
        extraExternalContent: { failedChecks: [...transition.failedChecks] },
        details: { headSha: transition.headSha, failedCount: transition.failedChecks.length },
      };
    case "checks_awaiting_approval":
      return {
        token: `${transition.headSha ?? "no-head"}:${transition.checks.join(",")}`,
        occurredAt: updatedInstant,
        summary: `${label} checks awaiting approval (${transition.checks.length})`,
        extraUntrustedFields: ["checks"],
        extraExternalContent: { checks: [...transition.checks] },
        details: { headSha: transition.headSha, count: transition.checks.length },
      };
    case "checks_passed":
      return {
        token: `${transition.headSha ?? "no-head"}:${transition.passedCount}/${transition.totalCount}`,
        occurredAt: updatedInstant,
        summary: `${label} checks passed (${transition.passedCount})`,
        details: {
          headSha: transition.headSha,
          passedCount: transition.passedCount,
          totalCount: transition.totalCount,
        },
      };
    default:
      return null;
  }
}

function describeLifecycleAndChecks(
  transition: PullRequestObservedTransition,
  curr: PullRequestObservedSnapshot,
  observedAt: ObservationInstant,
): TransitionFactSpec {
  const label = `PR #${curr.number}`;
  const updatedInstant = toObservationInstant(curr.updatedAt, observedAt);
  switch (transition.kind) {
    case "pull_request_merged":
      return {
        token: `${transition.previousState}->merged:${transition.mergeCommitSha ?? curr.updatedAt ?? "done"}`,
        occurredAt: toObservationInstant(transition.mergedAt ?? curr.updatedAt, observedAt),
        summary: `${label} merged into ${transition.baseBranch}`,
        details: {
          previousState: transition.previousState,
          state: "merged",
          baseBranch: transition.baseBranch,
          mergeCommitSha: transition.mergeCommitSha,
          mergedByLogin: transition.mergedByLogin,
        },
      };
    case "pull_request_closed":
      return {
        token: `${transition.previousState}->closed:${transition.closedAt ?? curr.updatedAt ?? "done"}`,
        occurredAt: toObservationInstant(transition.closedAt ?? curr.updatedAt, observedAt),
        summary: `${label} closed without merging`,
        details: { previousState: transition.previousState, state: "closed" },
      };
    case "pull_request_reopened":
      return {
        token: `${transition.previousState}->open:${curr.updatedAt ?? "reopen"}`,
        occurredAt: updatedInstant,
        summary: `${label} reopened`,
        details: { previousState: transition.previousState, state: "open" },
      };
    case "draft_changed":
      return {
        token: String(transition.isDraft),
        occurredAt: updatedInstant,
        summary: transition.isDraft
          ? `${label} converted to draft`
          : `${label} marked ready for review`,
        details: { isDraft: transition.isDraft },
      };
    default:
      return (
        describeHeadAndChecks(transition, label, updatedInstant) ??
        describeRemarksAndMergeability(transition, curr, observedAt, updatedInstant)
      );
  }
}

function describeRemarksAndMergeability(
  transition: PullRequestObservedTransition,
  curr: PullRequestObservedSnapshot,
  observedAt: ObservationInstant,
  updatedInstant: ObservationInstant,
): TransitionFactSpec {
  const label = `PR #${curr.number}`;
  switch (transition.kind) {
    case "review_decision_changed":
      return {
        token: `${transition.previousDecision ?? "none"}->${transition.reviewDecision ?? "none"}`,
        occurredAt: updatedInstant,
        summary: `${label} review decision: ${transition.reviewDecision ?? "cleared"}`,
        details: {
          previousDecision: transition.previousDecision,
          reviewDecision: transition.reviewDecision,
        },
      };
    case "remarks_added": {
      const latest = transition.remarks.at(-1);
      const latestAt = latest ? (latest.editedAt ?? latest.createdAt) : curr.remarks.remarksThrough;
      return {
        token:
          transition.remarks.length > 0
            ? transition.remarks.map((remark) => remark.id).join(",")
            : transition.remarksDigest,
        occurredAt: toObservationInstant(latestAt ?? curr.updatedAt, observedAt),
        summary: `${label} received ${transition.addedCount} new ${transition.addedCount === 1 ? "comment" : "comments"}`,
        extraUntrustedFields: ["remarks"],
        extraExternalContent: { remarks: transition.remarks.map((r) => ({ ...r })) },
        details: {
          addedCount: transition.addedCount,
          remarksDigest: transition.remarksDigest,
          complete: curr.remarks.complete,
        },
      };
    }
    case "mergeability_changed":
      return {
        token: `${transition.headSha ?? "no-head"}:${transition.previousMergeability}->${transition.mergeability}`,
        occurredAt: updatedInstant,
        summary:
          transition.mergeability === "conflicting"
            ? `${label} conflicts with ${transition.baseBranch}`
            : `${label} merge conflict resolved`,
        details: {
          previousMergeability: transition.previousMergeability,
          mergeability: transition.mergeability,
          baseBranch: transition.baseBranch,
          headSha: transition.headSha,
        },
      };
    case "rebase_required":
      return {
        token: `${transition.headSha ?? "no-head"}:rebase`,
        occurredAt: updatedInstant,
        summary: `${label} requires rebase onto ${transition.baseBranch}`,
        details: { baseBranch: transition.baseBranch, headSha: transition.headSha },
      };
    case "merge_queue_removed":
      return {
        token: transition.removalId,
        occurredAt: toObservationInstant(transition.removedAt, observedAt),
        summary: `${label} removed from merge queue`,
        extraUntrustedFields: ["reason"],
        extraExternalContent: { reason: transition.reason },
        details: { removalId: transition.removalId, removedAt: transition.removedAt },
      };
    default:
      throw new Error(`Unexpected transition kind: ${transition.kind}`);
  }
}

export function toNormalizedPullRequestFactInput(input: {
  readonly entityKey: string;
  readonly previousDigestPrefix: string;
  readonly currentDigest: string;
  readonly snapshot: PullRequestObservedSnapshot;
  readonly transition: PullRequestObservedTransition;
  readonly observedAt: ObservationInstant;
  readonly correlationHints: ReadonlyArray<ObservationCorrelationHint>;
}): NormalizedObservationFactInput {
  const { entityKey, previousDigestPrefix, currentDigest, snapshot, transition, observedAt } =
    input;
  const spec = describeLifecycleAndChecks(transition, snapshot, observedAt);
  const summaryText = spec.summary
    .replaceAll(/[\u0000-\u001f\u007f]/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();

  return {
    dedupeKey: buildDedupeKey(entityKey, transition.kind, previousDigestPrefix, spec.token),
    occurredAt: spec.occurredAt,
    receivedAt: observedAt,
    relayReceivedAt: null,
    summary: truncateUtf16Safe(summaryText, MAX_SUMMARY_LENGTH),
    payload: {
      eventType: transition.kind,
      target: {
        host: snapshot.host,
        repository: snapshot.repository,
        number: snapshot.number,
        url: snapshot.url,
      },
      provenance: {
        trustTier: "external_untrusted",
        authorizing: false,
        sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.pullRequest,
        snapshotDigest: currentDigest,
        untrustedExternalTextFields: ["title", ...(spec.extraUntrustedFields ?? [])],
      },
      externalContent: { title: snapshot.title, ...spec.extraExternalContent },
      details: spec.details,
    },
    entityKey,
    stateSnapshot: snapshot as unknown as Schema.Json,
    correlationHints: input.correlationHints,
  };
}
