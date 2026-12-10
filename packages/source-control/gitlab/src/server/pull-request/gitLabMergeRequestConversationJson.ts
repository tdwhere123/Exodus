import { trimOptionalString as trimmed } from "@exodus/source-control-core/server/pullRequestUtils";
import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type {
  PullRequestComment,
  PullRequestCommit,
  PullRequestConversationThread,
} from "@exodus/contracts/workspace";
import { TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import { quoteGitPatchPath } from "@exodus/shared/gitPatchPath";
import { decodeJsonResult } from "@exodus/shared/schemaJson";

import {
  decodeUnknownList,
  OptionalString,
  RawUserSchema,
  toActor,
  type DecodeFailure,
  type GitLabDiffRefs,
} from "./gitLabMergeRequestJson.ts";

const RawNoteSchema = Schema.Struct({
  id: Schema.Int,
  body: OptionalString,
  author: Schema.optional(Schema.NullOr(RawUserSchema)),
  created_at: Schema.String,
  system: Schema.optional(Schema.Boolean),
  type: OptionalString,
  position: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        new_path: OptionalString,
        old_path: OptionalString,
      }),
    ),
  ),
});

const RawDiscussionNoteSchema = Schema.Struct({
  id: Schema.Int,
  body: OptionalString,
  author: Schema.optional(Schema.NullOr(RawUserSchema)),
  created_at: Schema.String,
  system: Schema.optional(Schema.Boolean),
  resolvable: Schema.optional(Schema.Boolean),
  resolved: Schema.optional(Schema.NullOr(Schema.Boolean)),
  position: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        position_type: OptionalString,
        new_path: OptionalString,
        old_path: OptionalString,
        new_line: Schema.optional(Schema.NullOr(Schema.Int)),
        old_line: Schema.optional(Schema.NullOr(Schema.Int)),
        base_sha: OptionalString,
        start_sha: OptionalString,
        head_sha: OptionalString,
      }),
    ),
  ),
});

const RawDiscussionSchema = Schema.Struct({
  id: Schema.String,
  notes: Schema.optional(Schema.NullOr(Schema.Array(RawDiscussionNoteSchema))),
});

const RawCommitSchema = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: OptionalString,
  committed_date: OptionalString,
  created_at: OptionalString,
  parent_ids: Schema.optional(Schema.Array(Schema.String)),
  author_name: OptionalString,
  author_email: OptionalString,
  stats: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        additions: Schema.optional(Schema.Int),
        deletions: Schema.optional(Schema.Int),
      }),
    ),
  ),
});

const RawDiffSchema = Schema.Struct({
  old_path: Schema.String,
  new_path: Schema.String,
  a_mode: OptionalString,
  b_mode: OptionalString,
  new_file: Schema.optional(Schema.Boolean),
  renamed_file: Schema.optional(Schema.Boolean),
  deleted_file: Schema.optional(Schema.Boolean),
  diff: OptionalString,
  too_large: Schema.optional(Schema.NullOr(Schema.Boolean)),
  collapsed: Schema.optional(Schema.NullOr(Schema.Boolean)),
});

const decodeCommit = decodeJsonResult(RawCommitSchema);
const decodeMergeRequestChanges = decodeJsonResult(
  Schema.Struct({
    changes: Schema.Array(Schema.Unknown),
    overflow: Schema.optional(Schema.Boolean),
    changes_count: OptionalString,
  }),
);

export interface GitLabDiscussions {
  readonly threads: ReadonlyArray<PullRequestConversationThread>;
  /** GitLab moves a thread onto each new diff that still has its line; this is the last one. */
  readonly diffRefsByThreadId: ReadonlyMap<string, GitLabDiffRefs>;
  /** First notes of unresolved discussions on the MR itself rather than a diff line. */
  readonly overviewFindingIds: ReadonlyArray<string>;
  readonly rawCount: number;
}

export function decodeDiscussionsJson(
  raw: string,
): Result.Result<GitLabDiscussions, DecodeFailure> {
  const decoded = decodeUnknownList(raw);
  if (!Result.isSuccess(decoded)) {
    return Result.fail(decoded.failure);
  }
  const threads: PullRequestConversationThread[] = [];
  const diffRefsByThreadId = new Map<string, GitLabDiffRefs>();
  const overviewFindingIds: string[] = [];
  for (const discussion of forgeHttp.collectValidItems(RawDiscussionSchema, decoded.success)) {
    const notes = (discussion.notes ?? []).filter((note) => note.system !== true);
    const root = notes[0];
    if (root === undefined) continue;
    const comments = notes.map((note) => ({
      id: String(note.id),
      author: toActor(note.author),
      body: note.body ?? "",
      createdAt: note.created_at,
      url: null,
    }));
    const position = root.position;
    if (!position) {
      // A thread started on the overview: resolvable, unlike a single comment.
      if (root.resolvable !== true) continue;
      if (root.resolved !== true) overviewFindingIds.push(String(root.id));
      threads.push({
        id: discussion.id,
        path: null,
        line: null,
        side: "right",
        isResolved: root.resolved === true,
        isOutdated: false,
        comments,
      });
      continue;
    }
    let side: "left" | "right";
    let path: string | null;
    let line: number | null | undefined;
    if (position.position_type === "text") {
      side = position.new_line === null || position.new_line === undefined ? "left" : "right";
      path = trimmed(side === "left" ? position.old_path : position.new_path);
      line = side === "left" ? position.old_line : position.new_line;
    } else if (position.position_type === "file" || position.position_type === "image") {
      side = "right";
      path = trimmed(position.new_path) ?? trimmed(position.old_path);
      line = null;
    } else {
      continue;
    }
    if (path === null) continue;
    if (position.base_sha && position.start_sha && position.head_sha) {
      diffRefsByThreadId.set(discussion.id, {
        baseSha: position.base_sha,
        startSha: position.start_sha,
        headSha: position.head_sha,
      });
    }
    threads.push({
      id: discussion.id,
      path,
      line: typeof line === "number" && line > 0 ? line : null,
      side,
      isResolved: root.resolved === true,
      isOutdated: false,
      comments,
    });
  }
  return Result.succeed({
    threads,
    diffRefsByThreadId,
    overviewFindingIds,
    rawCount: decoded.success.length,
  });
}

export function decodeNotesJson(
  raw: string,
): Result.Result<
  { readonly comments: ReadonlyArray<PullRequestComment>; readonly rawCount: number },
  DecodeFailure
> {
  const decoded = decodeUnknownList(raw);
  if (!Result.isSuccess(decoded)) {
    return Result.fail(decoded.failure);
  }
  const comments: PullRequestComment[] = [];
  for (const value of forgeHttp.collectValidItems(RawNoteSchema, decoded.success)) {
    if (value.system === true) continue;
    const body = value.body ?? "";
    if (body.trim().length === 0) continue;
    const isDiffNote = value.type?.trim() === "DiffNote";
    comments.push({
      id: String(value.id),
      kind: isDiffNote ? "review-comment" : "issue-comment",
      author: toActor(value.author),
      body,
      createdAt: value.created_at,
      url: null,
      path: trimmed(value.position?.new_path) ?? trimmed(value.position?.old_path),
      reviewState: null,
    });
  }
  return Result.succeed({ comments, rawCount: decoded.success.length });
}

export function decodeCommitsJson(
  raw: string,
): Result.Result<ReadonlyArray<PullRequestCommit>, DecodeFailure> {
  const decoded = decodeUnknownList(raw);
  if (!Result.isSuccess(decoded)) {
    return Result.fail(decoded.failure);
  }
  const commits: PullRequestCommit[] = [];
  for (const commit of forgeHttp.collectValidItems(RawCommitSchema, decoded.success)) {
    const committedDate = trimmed(commit.committed_date) ?? trimmed(commit.created_at);
    if (committedDate === null) continue;
    const login = trimmed(commit.author_name) ?? trimmed(commit.author_email);
    commits.push({
      oid: commit.id,
      messageHeadline: commit.title ?? "",
      committedDate,
      ...(commit.stats === null || commit.stats === undefined
        ? {}
        : {
            additions: Math.max(0, commit.stats.additions ?? 0),
            deletions: Math.max(0, commit.stats.deletions ?? 0),
          }),
      authors:
        login === null ? [] : [{ login, name: trimmed(commit.author_name), avatarUrl: null }],
    });
  }
  return Result.succeed(commits.toReversed());
}

export function decodeCommitDiffRefsJson(
  raw: string,
): Result.Result<GitLabDiffRefs | null, DecodeFailure> {
  return Result.map(decodeCommit(raw), (commit) => {
    const baseSha = trimmed(commit.parent_ids?.[0]);
    const headSha = trimmed(commit.id);
    return baseSha === null || headSha === null ? null : { baseSha, headSha, startSha: baseSha };
  });
}

function diffHeaderPaths(raw: Schema.Schema.Type<typeof RawDiffSchema>): {
  readonly from: string;
  readonly to: string;
} {
  return {
    from: raw.new_file === true ? "/dev/null" : quoteGitPatchPath(`a/${raw.old_path}`),
    to: raw.deleted_file === true ? "/dev/null" : quoteGitPatchPath(`b/${raw.new_path}`),
  };
}

export interface GitLabMergeRequestPatch {
  readonly patch: string;
  readonly truncated: boolean;
  readonly rawCount: number;
  /** Files GitLab sent without their diff because they are too large or collapsed. */
  readonly withheldPaths: ReadonlyArray<string>;
}

export function decodeMergeRequestDiffsJson(
  raw: string,
): Result.Result<GitLabMergeRequestPatch, DecodeFailure> {
  return Result.map(decodeUnknownList(raw), mergeRequestPatch);
}

/** Older GitLab instances return all files in a non-paginated merge request wrapper. */
export function decodeMergeRequestChangesJson(
  raw: string,
): Result.Result<GitLabMergeRequestPatch, DecodeFailure> {
  return Result.map(decodeMergeRequestChanges(raw), (decoded) => {
    const patch = mergeRequestPatch(decoded.changes);
    return {
      ...patch,
      truncated:
        patch.truncated ||
        decoded.overflow === true ||
        decoded.changes_count?.endsWith("+") === true,
    };
  });
}

function mergeRequestPatch(entries: ReadonlyArray<unknown>): GitLabMergeRequestPatch {
  const valid = forgeHttp.collectValidItems(RawDiffSchema, entries);
  const sections: string[] = [];
  const withheldPaths: string[] = [];
  let truncated = valid.length < entries.length;
  for (const value of valid) {
    const hunks = value.diff ?? "";
    if (hunks.length === 0 && (value.too_large === true || value.collapsed === true)) {
      truncated = true;
      withheldPaths.push(value.new_path);
    }
    const { from, to } = diffHeaderPaths(value);
    const header = [
      `diff --git ${quoteGitPatchPath(`a/${value.old_path}`)} ${quoteGitPatchPath(`b/${value.new_path}`)}`,
      ...(value.new_file === true ? [`new file mode ${value.b_mode ?? "100644"}`] : []),
      ...(value.deleted_file === true ? [`deleted file mode ${value.a_mode ?? "100644"}`] : []),
      ...(value.renamed_file === true
        ? [
            // GitLab has no similarity score; Pierre needs this header to keep the rename.
            `similarity index ${hunks.length > 0 || value.too_large === true || value.collapsed === true ? 0 : 100}%`,
            `rename from ${quoteGitPatchPath(value.old_path)}`,
            `rename to ${quoteGitPatchPath(value.new_path)}`,
          ]
        : []),
      `--- ${from}`,
      `+++ ${to}`,
    ].join("\n");
    sections.push(hunks.length === 0 ? header : `${header}\n${hunks.replace(/\n?$/, "\n")}`);
  }
  return {
    patch: sections.join("\n"),
    truncated,
    rawCount: entries.length,
    withheldPaths,
  };
}
