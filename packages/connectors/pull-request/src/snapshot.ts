// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchronous SHA-256 digests ensure deterministic snapshot fingerprints.
import * as NodeCrypto from "node:crypto";
import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
} from "@exodus/contracts/protocol/identity";
import {
  PullRequestChecksState,
  PullRequestMergeQueueRemoval,
  PullRequestMergeability,
  PullRequestReviewDecision,
  PullRequestState,
  SourceControlProviderKind,
  type PullRequestActivity,
  type PullRequestCheck,
  type PullRequestComment,
  type PullRequestDetail,
} from "@exodus/contracts/workspace";
import { copySorted } from "@exodus/shared/Array";
import {
  rollupCheckStatuses,
  sortChecks,
} from "@exodus/source-control-core/server/pullRequestChecks";
import * as Schema from "effect/Schema";

import { normalizePullRequestHost, normalizePullRequestRepository } from "./definition.ts";
import {
  MAX_LATEST_REMARKS,
  PullRequestObservedRemark,
  PullRequestObservedRemarksFingerprint,
  compareTimestampAndId,
  flattenActivityRemarks,
  normalizeIsoTimestamp,
  sanitizeExternalRemarkSnippet,
  sortedUniqueStrings,
  summarizePullRequestRemarks,
  truncateUtf16Safe,
} from "./remarks.ts";

export {
  PullRequestObservedRemark,
  PullRequestObservedRemarksFingerprint,
  sanitizeExternalRemarkSnippet,
  summarizePullRequestRemarks,
  truncateUtf16Safe,
};

const strictStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

export const PullRequestObservedCheckSummary = strictStruct({
  overallState: Schema.NullOr(PullRequestChecksState),
  totalCount: NonNegativeInt,
  passedCount: NonNegativeInt,
  failedCount: NonNegativeInt,
  pendingCount: NonNegativeInt,
  awaitingApprovalCount: NonNegativeInt,
  failedChecks: Schema.Array(TrimmedNonEmptyString),
  pendingChecks: Schema.Array(TrimmedNonEmptyString),
  awaitingApprovalChecks: Schema.Array(TrimmedNonEmptyString),
  requiredPassed: Schema.NullOr(Schema.Boolean),
  hasUnreadPlaceholders: Schema.Boolean,
});
export type PullRequestObservedCheckSummary = typeof PullRequestObservedCheckSummary.Type;

export const PullRequestObservedSnapshot = strictStruct({
  provider: Schema.optionalKey(SourceControlProviderKind),
  host: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  repository: TrimmedNonEmptyString.check(Schema.isMaxLength(240)),
  number: PositiveInt,
  url: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
  state: PullRequestState,
  isDraft: Schema.Boolean,
  headBranch: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  baseBranch: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  headSha: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  authorLogin: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  checks: PullRequestObservedCheckSummary,
  reviewDecision: Schema.NullOr(PullRequestReviewDecision),
  mergeability: PullRequestMergeability,
  rebaseRequired: Schema.Boolean,
  remarks: PullRequestObservedRemarksFingerprint,
  mergeQueueRemoval: Schema.optionalKey(Schema.NullOr(PullRequestMergeQueueRemoval)),
  updatedAt: Schema.NullOr(IsoDateTime),
  mergedAt: Schema.NullOr(IsoDateTime),
  closedAt: Schema.NullOr(IsoDateTime),
  mergeCommitSha: Schema.optionalKey(
    Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  ),
  mergedByLogin: Schema.optionalKey(
    Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  ),
});
export type PullRequestObservedSnapshot = typeof PullRequestObservedSnapshot.Type;

export type PullRequestSnapshotChangedField =
  | "state"
  | "isDraft"
  | "headSha"
  | "baseBranch"
  | "headBranch"
  | "title"
  | "checks"
  | "reviewDecision"
  | "mergeability"
  | "rebaseRequired"
  | "remarks"
  | "mergeQueueRemoval"
  | "updatedAt";

export interface PullRequestSnapshotComparison {
  readonly equal: boolean;
  readonly previousDigest: string;
  readonly currentDigest: string;
  readonly changedFields: ReadonlyArray<PullRequestSnapshotChangedField>;
}

export function pullRequestEntityKey(target: {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
}): string {
  return `pr:${normalizePullRequestHost(target.host)}/${normalizePullRequestRepository(target.repository)}#${target.number}`;
}

export function summarizePullRequestChecks(
  checks: ReadonlyArray<PullRequestCheck>,
  fallbackState: PullRequestChecksState | null = null,
): PullRequestObservedCheckSummary {
  const hasUnreadPlaceholders = checks.some((check) => check.placeholder === true);
  const readable = sortChecks(checks.filter((check) => check.placeholder !== true));
  const failedChecks: string[] = [];
  const pendingChecks: string[] = [];
  const awaitingApprovalChecks: string[] = [];
  let passedCount = 0;

  for (const check of readable) {
    if (check.status === "failure" || check.status === "cancelled") failedChecks.push(check.name);
    else if (check.status === "pending") pendingChecks.push(check.name);
    else if (check.status === "action-required") awaitingApprovalChecks.push(check.name);
    else if (check.status === "success") passedCount += 1;
  }

  const required = readable.filter((check) => check.required === true);
  const requiredPassed =
    required.length === 0 || hasUnreadPlaceholders
      ? null
      : required.every(
          (c) =>
            c.status !== "pending" &&
            c.status !== "action-required" &&
            c.status !== "failure" &&
            c.status !== "cancelled",
        );

  const rolledUp = rollupCheckStatuses(readable.map((check) => check.status));
  const overallState =
    readable.length === 0
      ? fallbackState
      : hasUnreadPlaceholders && rolledUp === "passing"
        ? "pending"
        : rolledUp;

  return {
    overallState,
    totalCount: NonNegativeInt.make(readable.length),
    passedCount: NonNegativeInt.make(passedCount),
    failedCount: NonNegativeInt.make(failedChecks.length),
    pendingCount: NonNegativeInt.make(pendingChecks.length),
    awaitingApprovalCount: NonNegativeInt.make(awaitingApprovalChecks.length),
    failedChecks: sortedUniqueStrings(failedChecks),
    pendingChecks: sortedUniqueStrings(pendingChecks),
    awaitingApprovalChecks: sortedUniqueStrings(awaitingApprovalChecks),
    requiredPassed,
    hasUnreadPlaceholders,
  };
}

export function buildPullRequestObservedSnapshot(input: {
  readonly host: string;
  readonly detail: PullRequestDetail;
  readonly activity?: PullRequestActivity | null | undefined;
  readonly reviewDecision?: PullRequestReviewDecision | null | undefined;
  readonly checksState?: PullRequestChecksState | null | undefined;
  readonly remarks?: ReadonlyArray<PullRequestComment> | undefined;
  readonly remarksComplete?: boolean | undefined;
}): PullRequestObservedSnapshot {
  const { detail, activity } = input;
  const activityTruncated =
    activity != null &&
    (activity.commentsTruncated ||
      activity.reviewThreadsTruncated === true ||
      activity.reviewThreads.some((thread) => thread.nextCommentsCursor != null));
  const rawRemarks = input.remarks ?? (activity != null ? flattenActivityRemarks(activity) : []);

  return canonicalizePullRequestSnapshot({
    provider: detail.provider,
    host: normalizePullRequestHost(input.host),
    repository: normalizePullRequestRepository(detail.repository),
    number: detail.number,
    url: detail.url.trim(),
    title: truncateUtf16Safe(detail.title.trim(), 1024),
    state: detail.state,
    isDraft: detail.isDraft,
    headBranch: detail.headBranch.trim(),
    baseBranch: detail.baseBranch.trim(),
    headSha: detail.headSha?.trim() || null,
    authorLogin: detail.author?.login.trim() || null,
    checks: summarizePullRequestChecks(detail.checks, input.checksState ?? null),
    reviewDecision: input.reviewDecision ?? null,
    mergeability: detail.mergeability,
    rebaseRequired: detail.rebaseRequired ?? false,
    remarks: summarizePullRequestRemarks({
      remarks: rawRemarks,
      complete: input.remarksComplete ?? (activity ? !activityTruncated : true),
      totalCount: activity?.commentCount,
    }),
    ...(detail.mergeQueueRemoval !== undefined
      ? { mergeQueueRemoval: detail.mergeQueueRemoval }
      : {}),
    updatedAt: normalizeIsoTimestamp(detail.updatedAt),
    mergedAt: normalizeIsoTimestamp(detail.mergedAt),
    closedAt: normalizeIsoTimestamp(detail.closedAt),
    ...(detail.mergeCommitSha !== undefined
      ? { mergeCommitSha: detail.mergeCommitSha?.trim() || null }
      : {}),
    ...(detail.mergedBy !== undefined
      ? { mergedByLogin: detail.mergedBy?.login.trim() || null }
      : {}),
  });
}

export function canonicalizePullRequestSnapshot(
  snapshot: PullRequestObservedSnapshot,
): PullRequestObservedSnapshot {
  const latestRemarks = snapshot.remarks.latestRemarks;
  return {
    ...(snapshot.provider !== undefined ? { provider: snapshot.provider } : {}),
    host: normalizePullRequestHost(snapshot.host),
    repository: normalizePullRequestRepository(snapshot.repository),
    number: snapshot.number,
    url: snapshot.url.trim(),
    title: snapshot.title.trim(),
    state: snapshot.state,
    isDraft: snapshot.isDraft,
    headBranch: snapshot.headBranch.trim(),
    baseBranch: snapshot.baseBranch.trim(),
    headSha: snapshot.headSha?.trim() || null,
    authorLogin: snapshot.authorLogin?.trim() || null,
    checks: {
      ...snapshot.checks,
      failedChecks: sortedUniqueStrings(snapshot.checks.failedChecks),
      pendingChecks: sortedUniqueStrings(snapshot.checks.pendingChecks),
      awaitingApprovalChecks: sortedUniqueStrings(snapshot.checks.awaitingApprovalChecks),
    },
    reviewDecision: snapshot.reviewDecision,
    mergeability: snapshot.mergeability,
    rebaseRequired: snapshot.rebaseRequired,
    remarks: {
      complete: snapshot.remarks.complete,
      remarksThrough: normalizeIsoTimestamp(snapshot.remarks.remarksThrough),
      boundaryRemarkIds: sortedUniqueStrings(snapshot.remarks.boundaryRemarkIds),
      totalCount: snapshot.remarks.totalCount,
      digest: snapshot.remarks.digest.trim(),
      ...(latestRemarks !== undefined
        ? {
            latestRemarks: copySorted(latestRemarks.slice(0, MAX_LATEST_REMARKS), (left, right) =>
              compareTimestampAndId(
                left.editedAt ?? left.createdAt,
                left.id,
                right.editedAt ?? right.createdAt,
                right.id,
              ),
            ),
          }
        : {}),
    },
    ...(snapshot.mergeQueueRemoval !== undefined
      ? { mergeQueueRemoval: snapshot.mergeQueueRemoval }
      : {}),
    updatedAt: normalizeIsoTimestamp(snapshot.updatedAt),
    mergedAt: normalizeIsoTimestamp(snapshot.mergedAt),
    closedAt: normalizeIsoTimestamp(snapshot.closedAt),
    ...(snapshot.mergeCommitSha !== undefined
      ? { mergeCommitSha: snapshot.mergeCommitSha?.trim() || null }
      : {}),
    ...(snapshot.mergedByLogin !== undefined
      ? { mergedByLogin: snapshot.mergedByLogin?.trim() || null }
      : {}),
  };
}

export function computePullRequestSnapshotDigest(snapshot: PullRequestObservedSnapshot): string {
  const c = canonicalizePullRequestSnapshot(snapshot);
  // Exclude presentation-only latestRemarks; remarks.digest already covers all remark state.
  const { latestRemarks: _ignoredRemarks, ...remarksCore } = c.remarks;
  return NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify({
        provider: c.provider ?? null,
        host: c.host,
        repository: c.repository,
        number: c.number,
        url: c.url,
        title: c.title,
        state: c.state,
        isDraft: c.isDraft,
        headBranch: c.headBranch,
        baseBranch: c.baseBranch,
        headSha: c.headSha,
        authorLogin: c.authorLogin,
        checks: c.checks,
        reviewDecision: c.reviewDecision,
        mergeability: c.mergeability,
        rebaseRequired: c.rebaseRequired,
        remarks: remarksCore,
        mergeQueueRemoval: c.mergeQueueRemoval ?? null,
        updatedAt: c.updatedAt,
        mergedAt: c.mergedAt,
        closedAt: c.closedAt,
        mergeCommitSha: c.mergeCommitSha ?? null,
        mergedByLogin: c.mergedByLogin ?? null,
      }),
    )
    .digest("hex");
}

const arraysEqual = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

function checkSummariesEqual(
  l: PullRequestObservedCheckSummary,
  r: PullRequestObservedCheckSummary,
): boolean {
  return (
    l.overallState === r.overallState &&
    l.totalCount === r.totalCount &&
    l.passedCount === r.passedCount &&
    l.failedCount === r.failedCount &&
    l.pendingCount === r.pendingCount &&
    l.awaitingApprovalCount === r.awaitingApprovalCount &&
    l.requiredPassed === r.requiredPassed &&
    l.hasUnreadPlaceholders === r.hasUnreadPlaceholders &&
    arraysEqual(l.failedChecks, r.failedChecks) &&
    arraysEqual(l.pendingChecks, r.pendingChecks) &&
    arraysEqual(l.awaitingApprovalChecks, r.awaitingApprovalChecks)
  );
}

export function comparePullRequestSnapshots(
  previous: PullRequestObservedSnapshot,
  current: PullRequestObservedSnapshot,
): PullRequestSnapshotComparison {
  const l = canonicalizePullRequestSnapshot(previous);
  const r = canonicalizePullRequestSnapshot(current);
  const changed: PullRequestSnapshotChangedField[] = [];
  if (
    l.state !== r.state ||
    l.mergedAt !== r.mergedAt ||
    l.closedAt !== r.closedAt ||
    (l.mergeCommitSha ?? null) !== (r.mergeCommitSha ?? null) ||
    (l.mergedByLogin ?? null) !== (r.mergedByLogin ?? null)
  )
    changed.push("state");
  if (l.isDraft !== r.isDraft) changed.push("isDraft");
  if (l.headSha !== r.headSha) changed.push("headSha");
  if (l.baseBranch !== r.baseBranch) changed.push("baseBranch");
  if (l.headBranch !== r.headBranch) changed.push("headBranch");
  if (l.title !== r.title) changed.push("title");
  if (!checkSummariesEqual(l.checks, r.checks)) changed.push("checks");
  if (l.reviewDecision !== r.reviewDecision) changed.push("reviewDecision");
  if (l.mergeability !== r.mergeability) changed.push("mergeability");
  if (l.rebaseRequired !== r.rebaseRequired) changed.push("rebaseRequired");
  if (
    l.remarks.complete !== r.remarks.complete ||
    l.remarks.remarksThrough !== r.remarks.remarksThrough ||
    l.remarks.totalCount !== r.remarks.totalCount ||
    l.remarks.digest !== r.remarks.digest ||
    !arraysEqual(l.remarks.boundaryRemarkIds, r.remarks.boundaryRemarkIds)
  )
    changed.push("remarks");
  const lm = l.mergeQueueRemoval ?? null;
  const rm = r.mergeQueueRemoval ?? null;
  if (lm?.id !== rm?.id || lm?.removedAt !== rm?.removedAt || lm?.reason !== rm?.reason) {
    changed.push("mergeQueueRemoval");
  }
  if (l.updatedAt !== r.updatedAt) changed.push("updatedAt");

  const previousDigest = computePullRequestSnapshotDigest(l);
  const currentDigest = computePullRequestSnapshotDigest(r);
  return {
    equal: changed.length === 0 && previousDigest === currentDigest,
    previousDigest,
    currentDigest,
    changedFields: changed,
  };
}

export function arePullRequestSnapshotsEqual(
  left: PullRequestObservedSnapshot,
  right: PullRequestObservedSnapshot,
): boolean {
  return comparePullRequestSnapshots(left, right).equal;
}

// GitHub briefly returns unknown mergeability after base pushes when updatedAt has not moved.
export function stabilizePullRequestMergeability(
  previous: PullRequestObservedSnapshot | null,
  current: PullRequestObservedSnapshot,
): PullRequestObservedSnapshot {
  if (
    previous === null ||
    current.provider !== "github" ||
    current.state !== "open" ||
    previous.state !== "open" ||
    current.mergeability !== "unknown" ||
    previous.mergeability === "unknown" ||
    previous.updatedAt !== current.updatedAt ||
    (previous.headSha !== null && current.headSha !== null && previous.headSha !== current.headSha)
  ) {
    return current;
  }
  return { ...current, mergeability: previous.mergeability };
}
