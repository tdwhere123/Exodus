// @effect-diagnostics-next-line nodeBuiltinImport:off -- Canonical snapshot and comment digests hash synchronously.
import * as NodeCrypto from "node:crypto";
import { IssueStateCategory, type IssueComment } from "@exodus/contracts/workspace";
import { NonNegativeInt, TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import { copySorted } from "@exodus/shared/Array";
import { truncate } from "@exodus/shared/String";
import type {
  TrackerIssueDetail,
  TrackerIssueSummary,
} from "@exodus/source-control-core/server/IssueTracker";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const strictStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

export const IssueObservedSnapshot = strictStruct({
  issueKey: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  displayKey: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  url: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  state: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  stateCategory: IssueStateCategory,
  closeReason: Schema.optionalKey(
    Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  ),
  labels: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  assignees: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  commentCount: NonNegativeInt,
  latestCommentId: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  latestCommentFingerprint: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  updatedAt: ObservationInstant,
});
export type IssueObservedSnapshot = typeof IssueObservedSnapshot.Type;

const decodeInstantOption = Schema.decodeUnknownOption(ObservationInstant);

export const decodeIssueObservedSnapshotOption = Schema.decodeUnknownOption(IssueObservedSnapshot, {
  onExcessProperty: "error",
});

export const decodeIssueObservedSnapshot = Schema.decodeUnknownSync(IssueObservedSnapshot, {
  onExcessProperty: "error",
});

export function normalizeObservationInstant(iso: string): ObservationInstant | null {
  const parsed = DateTime.make(iso);
  if (Option.isNone(parsed)) return null;
  const formatted = DateTime.formatIso(DateTime.toUtc(parsed.value));
  return Option.getOrNull(decodeInstantOption(formatted));
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeStringSet(values: ReadonlyArray<string>): ReadonlyArray<string> {
  const unique = new Set<string>();
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed !== "") unique.add(trimmed);
  }
  return copySorted([...unique], compareStrings);
}

function stringArraysEqual(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function boundedText(value: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) return trimmed;
  const candidate = truncate(trimmed, Math.max(1, maxLength - 3));
  return candidate.length <= maxLength ? candidate : candidate.slice(0, maxLength);
}

export function computeIssueCommentFingerprint(
  comment: Pick<IssueComment, "id" | "author" | "body" | "createdAt">,
): string {
  const createdAt = normalizeObservationInstant(comment.createdAt) ?? comment.createdAt.trim();
  const payload = {
    id: comment.id.trim(),
    authorLogin: comment.author?.login.trim() ?? null,
    createdAt,
    body: comment.body,
  };
  const digest = NodeCrypto.createHash("sha256")
    .update(JSON.stringify(payload), "utf8")
    .digest("hex");
  return `sha256:${digest}`;
}

export function canonicalizeIssueSnapshot(snapshot: IssueObservedSnapshot): IssueObservedSnapshot {
  const labels = normalizeStringSet(snapshot.labels);
  const assignees = normalizeStringSet(snapshot.assignees);
  const closeReason = snapshot.closeReason?.trim() ?? null;
  return {
    issueKey: snapshot.issueKey.trim(),
    ...(snapshot.displayKey === undefined ? {} : { displayKey: snapshot.displayKey.trim() }),
    ...(snapshot.url === undefined ? {} : { url: snapshot.url.trim() }),
    title: boundedText(snapshot.title, 512),
    state: boundedText(snapshot.state, 128),
    stateCategory: snapshot.stateCategory,
    ...(closeReason === null ? {} : { closeReason: boundedText(closeReason, 128) }),
    labels,
    assignees,
    commentCount: snapshot.commentCount,
    latestCommentId: snapshot.latestCommentId === null ? null : snapshot.latestCommentId.trim(),
    latestCommentFingerprint:
      snapshot.latestCommentFingerprint === null ? null : snapshot.latestCommentFingerprint.trim(),
    updatedAt: snapshot.updatedAt,
  };
}

function canonicalSnapshotTuple(snapshot: IssueObservedSnapshot) {
  const canonical = canonicalizeIssueSnapshot(snapshot);
  return {
    issueKey: canonical.issueKey,
    displayKey: canonical.displayKey ?? null,
    url: canonical.url ?? null,
    title: canonical.title,
    state: canonical.state,
    stateCategory: canonical.stateCategory,
    closeReason: canonical.closeReason ?? null,
    labels: canonical.labels,
    assignees: canonical.assignees,
    commentCount: canonical.commentCount,
    latestCommentId: canonical.latestCommentId,
    latestCommentFingerprint: canonical.latestCommentFingerprint,
    updatedAt: canonical.updatedAt,
  };
}

export function areIssueSnapshotsEqual(
  left: IssueObservedSnapshot,
  right: IssueObservedSnapshot,
): boolean {
  const a = canonicalSnapshotTuple(left);
  const b = canonicalSnapshotTuple(right);
  return (
    a.issueKey === b.issueKey &&
    a.displayKey === b.displayKey &&
    a.url === b.url &&
    a.title === b.title &&
    a.state === b.state &&
    a.stateCategory === b.stateCategory &&
    a.closeReason === b.closeReason &&
    a.commentCount === b.commentCount &&
    a.latestCommentId === b.latestCommentId &&
    a.latestCommentFingerprint === b.latestCommentFingerprint &&
    a.updatedAt === b.updatedAt &&
    stringArraysEqual(a.labels, b.labels) &&
    stringArraysEqual(a.assignees, b.assignees)
  );
}

export function computeIssueSnapshotDigest(snapshot: IssueObservedSnapshot): string {
  const canonical = canonicalSnapshotTuple(snapshot);
  const digest = NodeCrypto.createHash("sha256")
    .update(JSON.stringify(canonical), "utf8")
    .digest("hex");
  return `issue-snapshot:v1:${digest}`;
}

function selectLatestComment(
  issue: TrackerIssueSummary | TrackerIssueDetail,
  explicitLatest: IssueComment | null | undefined,
): IssueComment | null {
  if (explicitLatest !== undefined) return explicitLatest;
  if (!("comments" in issue) || issue.comments.length === 0) return null;
  let latest = issue.comments[0]!;
  let latestInstant = normalizeObservationInstant(latest.createdAt) ?? latest.createdAt;
  for (let index = 1; index < issue.comments.length; index += 1) {
    const candidate = issue.comments[index]!;
    const candidateInstant =
      normalizeObservationInstant(candidate.createdAt) ?? candidate.createdAt;
    if (candidateInstant >= latestInstant) {
      latest = candidate;
      latestInstant = candidateInstant;
    }
  }
  return latest;
}

export function snapshotFromTrackerIssue(
  issue: TrackerIssueSummary | TrackerIssueDetail,
  options?: { readonly latestComment?: IssueComment | null },
): IssueObservedSnapshot | null {
  const updatedAt = normalizeObservationInstant(issue.updatedAt);
  if (updatedAt === null) return null;
  const latestComment = selectLatestComment(issue, options?.latestComment);
  const candidate = {
    issueKey: issue.key.trim(),
    displayKey: issue.displayKey.trim(),
    url: issue.url.trim(),
    title: boundedText(issue.title, 512),
    state: boundedText(issue.state.name, 128),
    stateCategory: issue.state.category,
    ...(issue.state.closeReason === undefined
      ? {}
      : { closeReason: boundedText(issue.state.closeReason, 128) }),
    labels: normalizeStringSet(issue.labels.map((label) => label.name)),
    assignees: normalizeStringSet(issue.assignees.map((assignee) => assignee.login)),
    commentCount: issue.commentCount,
    latestCommentId: latestComment === null ? null : boundedText(latestComment.id, 256),
    latestCommentFingerprint:
      latestComment === null ? null : computeIssueCommentFingerprint(latestComment),
    updatedAt,
  };
  return Option.getOrNull(decodeIssueObservedSnapshotOption(candidate));
}
