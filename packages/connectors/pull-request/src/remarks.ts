// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchronous SHA-256 digests keep remark fingerprints deterministic.
import * as NodeCrypto from "node:crypto";
import {
  IsoDateTime,
  NonNegativeInt,
  TrimmedNonEmptyString,
} from "@exodus/contracts/protocol/identity";
import type { PullRequestActivity, PullRequestComment } from "@exodus/contracts/workspace";
import { copySorted } from "@exodus/shared/Array";
import { toIsoUtc } from "@exodus/source-control-core/server/pullRequestUtils";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const MAX_REMARK_SNIPPET_LENGTH = 200;
export const MAX_LATEST_REMARKS = 25;

const strictStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

export const PullRequestObservedRemark = strictStruct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  kind: Schema.Literals(["issue-comment", "review-comment", "review"]),
  authorLogin: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  createdAt: IsoDateTime,
  editedAt: Schema.NullOr(IsoDateTime),
  path: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  reviewState: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  url: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))),
  snippet: Schema.String.check(Schema.isMaxLength(256)),
});
export type PullRequestObservedRemark = typeof PullRequestObservedRemark.Type;

export const PullRequestObservedRemarksFingerprint = strictStruct({
  complete: Schema.Boolean,
  remarksThrough: Schema.NullOr(IsoDateTime),
  boundaryRemarkIds: Schema.Array(TrimmedNonEmptyString),
  totalCount: NonNegativeInt,
  digest: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  latestRemarks: Schema.optionalKey(
    Schema.Array(PullRequestObservedRemark).check(Schema.isMaxLength(MAX_LATEST_REMARKS)),
  ),
});
export type PullRequestObservedRemarksFingerprint =
  typeof PullRequestObservedRemarksFingerprint.Type;

const PROSE_TAG_PATTERN =
  /<\/?(?:a|abbr|b|blockquote|br|caption|cite|code|dd|del|details|div|dl|dt|em|h[1-6]|hr|i|img|ins|kbd|li|mark|ol|p|picture|pre|q|s|samp|small|source|span|strike|strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|tr|tt|ul|var)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/giu;

export function truncateUtf16Safe(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  if (maxLength <= 3) return text.slice(0, maxLength);
  const cutoff = maxLength - 3;
  const last = text.charCodeAt(cutoff - 1);
  // Avoid slicing between a UTF-16 surrogate pair so JSON encoders never fail.
  const end = last >= 0xd800 && last <= 0xdbff ? cutoff - 1 : cutoff;
  return `${text.slice(0, end)}...`;
}

export function sanitizeExternalRemarkSnippet(
  body: string,
  maxLength = MAX_REMARK_SNIPPET_LENGTH,
): string {
  const cleaned = body
    .replaceAll(/<!--[\s\S]*?-->/gu, " ")
    .replaceAll(PROSE_TAG_PATTERN, " ")
    .replaceAll(/[\u0000-\u001f\u007f]/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  return truncateUtf16Safe(cleaned, maxLength);
}

export function normalizeIsoTimestamp(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length === 0 ? null : toIsoUtc(trimmed);
}

function parseTimestampEpochMs(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return Option.match(DateTime.make(value), {
    onNone: () => null,
    onSome: DateTime.toEpochMillis,
  });
}

export function compareTimestampAndId(
  leftAt: string,
  leftId: string,
  rightAt: string,
  rightId: string,
): number {
  const leftMs = parseTimestampEpochMs(leftAt);
  const rightMs = parseTimestampEpochMs(rightAt);
  if (leftMs !== null && rightMs !== null && leftMs !== rightMs) return leftMs - rightMs;
  const cmp = leftAt.localeCompare(rightAt);
  return cmp !== 0 ? cmp : leftId.localeCompare(rightId);
}

export function sortedUniqueStrings(values: ReadonlyArray<string>): ReadonlyArray<string> {
  const unique = new Set(values.map((v) => v.trim()).filter((v) => v.length > 0));
  return copySorted([...unique], (left, right) => left.localeCompare(right));
}

export function flattenActivityRemarks(
  activity: PullRequestActivity,
): ReadonlyArray<PullRequestComment> {
  const byId = new Map<string, PullRequestComment>();
  for (const comment of activity.comments) byId.set(comment.id, comment);
  for (const thread of [...activity.reviewThreads, ...(activity.overviewThreads ?? [])]) {
    for (const comment of thread.comments) {
      if (byId.has(comment.id)) continue;
      byId.set(comment.id, {
        id: comment.id,
        kind: "review-comment",
        author: comment.author,
        body: comment.body,
        createdAt: comment.createdAt,
        editedAt: comment.editedAt,
        url: comment.url,
        path: thread.path,
        reviewState: null,
      });
    }
  }
  return [...byId.values()];
}

export function summarizePullRequestRemarks(input: {
  readonly remarks: ReadonlyArray<PullRequestComment>;
  readonly complete: boolean;
  readonly totalCount?: number | undefined;
}): PullRequestObservedRemarksFingerprint {
  const entries = copySorted(
    input.remarks.map((remark) => {
      const createdAt = normalizeIsoTimestamp(remark.createdAt) ?? remark.createdAt;
      const editedAt = normalizeIsoTimestamp(remark.editedAt);
      const activeAt = editedAt ?? createdAt;
      return {
        activeAt,
        bodyHash: NodeCrypto.createHash("sha256").update(remark.body).digest("hex"),
        remark: {
          id: remark.id.trim(),
          kind: remark.kind,
          authorLogin: remark.author?.login.trim() || null,
          createdAt,
          editedAt,
          path: remark.path?.trim() || null,
          reviewState: remark.reviewState?.trim() || null,
          url: remark.url?.trim() || null,
          snippet: sanitizeExternalRemarkSnippet(remark.body),
        } satisfies PullRequestObservedRemark,
      };
    }),
    (left, right) =>
      compareTimestampAndId(left.activeAt, left.remark.id, right.activeAt, right.remark.id),
  );

  let remarksThrough: string | null = null;
  let remarksThroughMs: number | null = null;
  const boundaryIds: string[] = [];
  for (const entry of entries) {
    const entryMs = parseTimestampEpochMs(entry.activeAt);
    const cmp =
      remarksThrough === null
        ? 1
        : entryMs !== null && remarksThroughMs !== null
          ? entryMs - remarksThroughMs
          : entry.activeAt.localeCompare(remarksThrough);
    if (cmp > 0) {
      remarksThrough = entry.activeAt;
      remarksThroughMs = entryMs;
      boundaryIds.length = 0;
      boundaryIds.push(entry.remark.id);
    } else if (cmp === 0) {
      boundaryIds.push(entry.remark.id);
    }
  }

  const digestInput = entries.map((e) => ({
    id: e.remark.id,
    kind: e.remark.kind,
    authorLogin: e.remark.authorLogin,
    activeAt: e.activeAt,
    path: e.remark.path,
    reviewState: e.remark.reviewState,
    bodyHash: e.bodyHash,
  }));

  return {
    complete: input.complete,
    remarksThrough,
    boundaryRemarkIds: sortedUniqueStrings(boundaryIds),
    totalCount: NonNegativeInt.make(Math.max(entries.length, input.totalCount ?? 0)),
    digest: NodeCrypto.createHash("sha256").update(JSON.stringify(digestInput)).digest("hex"),
    latestRemarks: entries.slice(-MAX_LATEST_REMARKS).map((entry) => entry.remark),
  };
}
