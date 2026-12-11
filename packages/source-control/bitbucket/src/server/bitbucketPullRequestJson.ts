import {
  trimOptionalString as trimmed,
  toIsoUtc,
} from "@exodus/source-control-core/server/pullRequestUtils";
import * as Cause from "effect/Cause";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";
import type {
  PullRequestActor,
  PullRequestCheck,
  PullRequestCheckStatus,
  PullRequestComment,
  PullRequestCommit,
  PullRequestMergeability,
  PullRequestReviewThread,
  PullRequestReviewerCandidate,
  PullRequestState,
} from "@exodus/contracts/workspace";
import { TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import { decodeJsonResult } from "@exodus/shared/schemaJson";

import { dedupeChecks } from "@exodus/source-control-core/server/pullRequestChecks";

/** Unknown enum values must not fail the whole payload. */
const RawUserSchema = Schema.Struct({
  /** Reviewer writes require UUIDs, not displayed handles. */
  uuid: Schema.optional(Schema.NullOr(Schema.String)),
  /** App accounts omit this; use `display_name`. */
  nickname: Schema.optional(Schema.NullOr(Schema.String)),
  display_name: Schema.optional(Schema.NullOr(Schema.String)),
  links: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        avatar: Schema.optional(
          Schema.NullOr(Schema.Struct({ href: Schema.optional(Schema.String) })),
        ),
      }),
    ),
  ),
});

const RawBranchSchema = Schema.Struct({
  branch: Schema.Struct({ name: TrimmedNonEmptyString }),
  commit: Schema.optional(
    Schema.NullOr(Schema.Struct({ hash: Schema.optional(Schema.NullOr(Schema.String)) })),
  ),
  repository: Schema.optional(Schema.NullOr(Schema.Struct({ full_name: TrimmedNonEmptyString }))),
});

const RawLinkSchema = Schema.Struct({ href: Schema.optional(Schema.String) });

const RawPullRequestSchema = Schema.Struct({
  id: Schema.Int,
  title: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.optional(Schema.NullOr(Schema.String)),
  draft: Schema.optional(Schema.Boolean),
  author: Schema.optional(Schema.NullOr(RawUserSchema)),
  source: RawBranchSchema,
  destination: RawBranchSchema,
  created_on: Schema.String,
  updated_on: Schema.String,
  /** Only sent when asked for with `fields=+closed_on`; null while the request is open. */
  closed_on: Schema.optional(Schema.NullOr(Schema.String)),
  reviewers: Schema.optional(Schema.NullOr(Schema.Array(RawUserSchema))),
  participants: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          user: Schema.optional(Schema.NullOr(RawUserSchema)),
          role: Schema.optional(Schema.NullOr(Schema.String)),
          approved: Schema.optional(Schema.Boolean),
          state: Schema.optional(Schema.NullOr(Schema.String)),
          participated_on: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
    ),
  ),
  links: Schema.Struct({ html: Schema.Struct({ href: TrimmedNonEmptyString }) }),
});

const RawPageSchema = Schema.Struct({
  values: Schema.Array(Schema.Unknown),
  size: Schema.optional(Schema.NullOr(Schema.Int)),
  next: Schema.optional(Schema.NullOr(Schema.String)),
});

const RawCommentSchema = Schema.Struct({
  id: Schema.Int,
  content: Schema.optional(Schema.NullOr(Schema.Struct({ raw: Schema.optional(Schema.String) }))),
  user: Schema.optional(Schema.NullOr(RawUserSchema)),
  created_on: Schema.String,
  deleted: Schema.optional(Schema.Boolean),
  pending: Schema.optional(Schema.Boolean),
  parent: Schema.optional(Schema.NullOr(Schema.Struct({ id: Schema.Int }))),
  inline: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        path: Schema.optional(Schema.NullOr(Schema.String)),
        from: Schema.optional(Schema.NullOr(Schema.Int)),
        to: Schema.optional(Schema.NullOr(Schema.Int)),
        outdated: Schema.optional(Schema.NullOr(Schema.Boolean)),
      }),
    ),
  ),
  resolution: Schema.optional(Schema.NullOr(Schema.Unknown)),
  links: Schema.optional(
    Schema.NullOr(Schema.Struct({ html: Schema.optional(Schema.NullOr(RawLinkSchema)) })),
  ),
});

const RawCommitSchema = Schema.Struct({
  hash: TrimmedNonEmptyString,
  message: Schema.optional(Schema.NullOr(Schema.String)),
  date: Schema.optional(Schema.NullOr(Schema.String)),
  author: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        raw: Schema.optional(Schema.NullOr(Schema.String)),
        user: Schema.optional(Schema.NullOr(RawUserSchema)),
      }),
    ),
  ),
});

const RawStatusSchema = Schema.Struct({
  key: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
});

const RawDiffstatSchema = Schema.Struct({
  lines_added: Schema.optional(Schema.NullOr(Schema.Int)),
  lines_removed: Schema.optional(Schema.NullOr(Schema.Int)),
});

const RawMemberSchema = Schema.Struct({
  user: Schema.optional(Schema.NullOr(RawUserSchema)),
});

const RawViewerSchema = Schema.Struct({
  nickname: Schema.optional(Schema.NullOr(Schema.String)),
  display_name: Schema.optional(Schema.NullOr(Schema.String)),
});

const RawRepositoryPermissionsSchema = Schema.Struct({
  values: Schema.optional(
    Schema.NullOr(
      Schema.Array(Schema.Struct({ permission: Schema.optional(Schema.NullOr(Schema.String)) })),
    ),
  ),
});

export interface BitbucketPullRequest {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly author: PullRequestActor | null;
  readonly headBranch: string;
  readonly headSha: string | null;
  readonly headRepositoryNameWithOwner: string | null;
  readonly baseBranch: string;
  readonly state: PullRequestState;
  readonly isDraft: boolean;
  /** Listings omit conflict state; detail reads use the conflicts endpoint. */
  readonly mergeability: PullRequestMergeability;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Merge/decline time; later comments move `updatedAt`. */
  readonly closedAt: string | null;
  readonly body: string;
  readonly reviewRequestLogins: ReadonlyArray<string>;
  readonly reviewers: ReadonlyArray<PullRequestActor>;
  readonly reviewerIds: ReadonlyArray<string>;
  readonly reviews: ReadonlyArray<PullRequestComment>;
}

function toActor(raw: Schema.Schema.Type<typeof RawUserSchema> | null | undefined) {
  const login = trimmed(raw?.nickname) ?? trimmed(raw?.display_name);
  return login === null
    ? null
    : {
        login,
        name: trimmed(raw?.display_name),
        avatarUrl: trimmed(raw?.links?.avatar?.href),
      };
}

function toState(raw: Schema.Schema.Type<typeof RawPullRequestSchema>): PullRequestState {
  switch (raw.state?.trim().toUpperCase()) {
    case "MERGED":
      return "merged";
    case "DECLINED":
    case "SUPERSEDED":
      return "closed";
    default:
      return "open";
  }
}

function toBuildStatus(value: string | null | undefined): PullRequestCheckStatus {
  switch (value?.trim().toUpperCase()) {
    case "SUCCESSFUL":
      return "success";
    case "FAILED":
      return "failure";
    case "STOPPED":
      return "cancelled";
    case "INPROGRESS":
      return "pending";
    default:
      return "neutral";
  }
}

function toReviews(
  raw: Schema.Schema.Type<typeof RawPullRequestSchema>,
): ReadonlyArray<PullRequestComment> {
  return (raw.participants ?? []).flatMap((participant): ReadonlyArray<PullRequestComment> => {
    const author = toActor(participant.user);
    const votedAt = trimmed(participant.participated_on);
    const reviewState =
      trimmed(participant.state) ?? (participant.approved === true ? "approved" : null);
    if (author === null || votedAt === null || reviewState === null) return [];
    return [
      {
        id: `${raw.id}:${author.login}`,
        kind: "review",
        author,
        body: "",
        createdAt: toIsoUtc(votedAt),
        url: null,
        path: null,
        reviewState,
      },
    ];
  });
}

function toPullRequest(raw: Schema.Schema.Type<typeof RawPullRequestSchema>): BitbucketPullRequest {
  const reviewers = (raw.reviewers ?? []).flatMap((reviewer) => {
    const actor = toActor(reviewer);
    return actor === null ? [] : [actor];
  });
  return {
    number: raw.id,
    title: raw.title,
    url: raw.links.html.href,
    author: toActor(raw.author),
    headBranch: raw.source.branch.name,
    headSha: trimmed(raw.source.commit?.hash),
    headRepositoryNameWithOwner: raw.source.repository?.full_name ?? null,
    baseBranch: raw.destination.branch.name,
    state: toState(raw),
    isDraft: raw.draft ?? false,
    mergeability: "unknown",
    createdAt: toIsoUtc(raw.created_on),
    updatedAt: toIsoUtc(raw.updated_on),
    closedAt: raw.closed_on == null ? null : toIsoUtc(raw.closed_on),
    body: raw.description ?? "",
    reviewRequestLogins: reviewers.map((reviewer) => reviewer.login),
    reviewers,
    reviewerIds: (raw.reviewers ?? []).flatMap((reviewer) => trimmed(reviewer.uuid) ?? []),
    reviews: toReviews(raw),
  };
}

const decodePage = decodeJsonResult(RawPageSchema);
const decodePullRequest = decodeJsonResult(RawPullRequestSchema);
const decodeViewer = decodeJsonResult(RawViewerSchema);
const decodeRepositoryPermissions = decodeJsonResult(RawRepositoryPermissionsSchema);

type DecodeFailure = Cause.Cause<Schema.SchemaError>;

export interface BitbucketPage<A> {
  readonly items: ReadonlyArray<A>;
  readonly next: string | null;
}

function decodeBitbucketPage<S extends Schema.Codec<any, any, never, never>, A>(
  raw: string,
  itemSchema: S,
  mapItems: (entries: ReadonlyArray<Schema.Schema.Type<S>>) => A,
): Result.Result<{ readonly data: A; readonly next: string | null }, DecodeFailure> {
  const decoded = decodePage(raw);
  if (!Result.isSuccess(decoded)) {
    return Result.fail(decoded.failure);
  }
  const items = forgeHttp.collectValidItems(itemSchema, decoded.success.values);
  return Result.succeed({
    data: mapItems(items),
    next: trimmed(decoded.success.next),
  });
}

export function decodePullRequestPageJson(
  raw: string,
): Result.Result<BitbucketPage<BitbucketPullRequest>, DecodeFailure> {
  return decodeBitbucketPage(raw, RawPullRequestSchema, (items) => items.map(toPullRequest)).pipe(
    Result.map(({ data: items, next }) => ({ items, next })),
  );
}

export function decodePullRequestJson(
  raw: string,
): Result.Result<BitbucketPullRequest, DecodeFailure> {
  const decoded = decodePullRequest(raw);
  return Result.isSuccess(decoded)
    ? Result.succeed(toPullRequest(decoded.success))
    : Result.fail(decoded.failure);
}

export function decodeViewerJson(raw: string): Result.Result<string | null, DecodeFailure> {
  const decoded = decodeViewer(raw);
  return Result.isSuccess(decoded)
    ? Result.succeed(trimmed(decoded.success.nickname) ?? trimmed(decoded.success.display_name))
    : Result.fail(decoded.failure);
}

export function decodeRepositoryPermissionJson(raw: string): Result.Result<boolean, DecodeFailure> {
  const decoded = decodeRepositoryPermissions(raw);
  if (!Result.isSuccess(decoded)) {
    return Result.fail(decoded.failure);
  }
  const permission = trimmed(decoded.success.values?.[0]?.permission)?.toLowerCase() ?? null;
  return Result.succeed(permission === null || permission === "admin" || permission === "write");
}

/** Repository membership requires admin access; reviews can target any workspace member. */
export function decodeWorkspaceMembersJson(
  raw: string,
): Result.Result<BitbucketPage<PullRequestReviewerCandidate>, DecodeFailure> {
  return decodeBitbucketPage(raw, RawMemberSchema, (members) =>
    members.flatMap((member) => {
      const uuid = trimmed(member.user?.uuid);
      const actor = toActor(member.user);
      return uuid === null || actor === null
        ? []
        : [{ ...actor, id: uuid, kind: "user" as const, isRequested: false }];
    }),
  ).pipe(Result.map(({ data: items, next }) => ({ items, next })));
}

export type BitbucketRawComment = Schema.Schema.Type<typeof RawCommentSchema>;

export interface BitbucketComments {
  readonly comments: ReadonlyArray<PullRequestComment>;
  /** Raw entries for thread assembly across page boundaries. */
  readonly entries: ReadonlyArray<BitbucketRawComment>;
  readonly next: string | null;
}

export function buildReviewThreads(
  comments: ReadonlyArray<BitbucketRawComment>,
): ReadonlyArray<PullRequestReviewThread> {
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const rootOf = (comment: Schema.Schema.Type<typeof RawCommentSchema>) => {
    let current = comment;
    for (let step = 0; step < byId.size; step += 1) {
      const parent = current.parent === null ? undefined : byId.get(current.parent?.id ?? -1);
      if (parent === undefined) return current;
      current = parent;
    }
    return current;
  };

  const threads = new Map<number, PullRequestReviewThread>();
  const replies = new Map<number, Array<Schema.Schema.Type<typeof RawCommentSchema>>>();
  for (const comment of comments) {
    const root = rootOf(comment);
    const inline = root.inline;
    const path = trimmed(inline?.path);
    if (path === null) continue;
    if (root.id === comment.id) {
      const side = inline?.to === null || inline?.to === undefined ? "left" : "right";
      const line = side === "left" ? inline?.from : inline?.to;
      threads.set(root.id, {
        id: String(root.id),
        path,
        line: typeof line === "number" && line > 0 ? line : null,
        side,
        isResolved: root.resolution !== null && root.resolution !== undefined,
        isOutdated: inline?.outdated === true,
        comments: [],
      });
    }
    const bucket = replies.get(root.id);
    if (bucket === undefined) replies.set(root.id, [comment]);
    else bucket.push(comment);
  }

  return [...threads.values()].flatMap((thread) => {
    const entries = (replies.get(Number(thread.id)) ?? [])
      .toSorted((left, right) => left.created_on.localeCompare(right.created_on))
      .map((comment) => ({
        id: String(comment.id),
        author: toActor(comment.user),
        body: comment.content?.raw ?? "",
        createdAt: toIsoUtc(comment.created_on),
        url: trimmed(comment.links?.html?.href),
      }));
    return entries.length === 0 ? [] : [{ ...thread, comments: entries }];
  });
}

export function decodeCommentsJson(raw: string): Result.Result<BitbucketComments, DecodeFailure> {
  return decodeBitbucketPage(raw, RawCommentSchema, (rawComments) => {
    const comments: PullRequestComment[] = [];
    const entries: Array<BitbucketRawComment> = [];
    for (const comment of rawComments) {
      if (comment.deleted === true || comment.pending === true) continue;
      const body = comment.content?.raw ?? "";
      if (body.trim().length === 0) continue;
      entries.push(comment);
      const path = trimmed(comment.inline?.path);
      comments.push({
        id: String(comment.id),
        kind: path === null ? "issue-comment" : "review-comment",
        author: toActor(comment.user),
        body,
        createdAt: toIsoUtc(comment.created_on),
        url: trimmed(comment.links?.html?.href),
        path,
        reviewState: null,
      });
    }
    return { comments, entries };
  }).pipe(
    Result.map(({ data, next }) => ({ comments: data.comments, entries: data.entries, next })),
  );
}

export function decodeCommitsJson(
  raw: string,
): Result.Result<BitbucketPage<PullRequestCommit>, DecodeFailure> {
  return decodeBitbucketPage(raw, RawCommitSchema, (rawCommits) =>
    // Bitbucket lists a pull request's commits newest first; the timeline reads oldest first.
    rawCommits
      .flatMap((commit): ReadonlyArray<PullRequestCommit> => {
        const committedDate = trimmed(commit.date);
        if (committedDate === null) return [];
        const linkedAuthor = toActor(commit.author?.user);
        const rawAuthor = trimmed(commit.author?.raw);
        return [
          {
            oid: commit.hash,
            messageHeadline: (commit.message ?? "").split("\n")[0] ?? "",
            committedDate: toIsoUtc(committedDate),
            authors:
              linkedAuthor !== null
                ? [linkedAuthor]
                : rawAuthor === null
                  ? []
                  : [{ login: rawAuthor, name: rawAuthor, avatarUrl: null }],
          },
        ];
      })
      .toReversed(),
  ).pipe(Result.map(({ data: items, next }) => ({ items, next })));
}

export function decodeStatusesJson(
  raw: string,
): Result.Result<BitbucketPage<PullRequestCheck>, DecodeFailure> {
  return decodeBitbucketPage(raw, RawStatusSchema, (rawStatuses) =>
    // Reruns reuse keys; later entries win. Keys distinguish same-named pipelines.
    dedupeChecks(
      rawStatuses.flatMap((status) => {
        const name = trimmed(status.name) ?? trimmed(status.key);
        if (name === null) return [];
        return [
          {
            check: {
              name,
              status: toBuildStatus(status.state),
              description: trimmed(status.description),
              url: trimmed(status.url),
            },
            workflowName: trimmed(status.key),
            at: null,
          },
        ];
      }),
    ),
  ).pipe(Result.map(({ data: items, next }) => ({ items, next })));
}

export interface BitbucketDiffStat {
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
}

export interface BitbucketDiffStatPage extends BitbucketDiffStat {
  readonly next: string | null;
}

export function decodeDiffstatJson(
  raw: string,
): Result.Result<BitbucketDiffStatPage, DecodeFailure> {
  return decodeBitbucketPage(raw, RawDiffstatSchema, (stats) =>
    stats.reduce(
      (acc, stat) => ({
        additions: acc.additions + (stat.lines_added ?? 0),
        deletions: acc.deletions + (stat.lines_removed ?? 0),
        changedFiles: acc.changedFiles + 1,
      }),
      { additions: 0, deletions: 0, changedFiles: 0 },
    ),
  ).pipe(Result.map(({ data, next }) => ({ ...data, next })));
}

export function decodeConflictsJson(
  raw: string,
): Result.Result<PullRequestMergeability, DecodeFailure> {
  const decoded = decodePage(raw);
  return Result.isSuccess(decoded)
    ? Result.succeed(decoded.success.values.length === 0 ? "mergeable" : "conflicting")
    : Result.fail(decoded.failure);
}
