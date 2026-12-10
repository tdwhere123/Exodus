import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  VcsProcessExitError,
  type PullRequestConversationThread,
  type PullRequestOmittedFileStat,
} from "@exodus/contracts/workspace";

import type * as GitLabCli from "../cli/GitLabCli.ts";
import type { GitLabDiffRefs, GitLabMergeRequestListItem } from "./gitLabMergeRequestJson.ts";
import type { GitLabMergeRequestListState } from "./gitLabMergeRequestListGraphQl.ts";

export class GitLabMergeRequestReadError extends Schema.TaggedError<GitLabMergeRequestReadError>()(
  "GitLabMergeRequestReadError",
  {
    command: Schema.Literal("glab"),
    cwd: Schema.String,
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  get detail(): string {
    return `GitLab CLI returned an unreadable ${this.operation} response.`;
  }

  override get message(): string {
    return `GitLab CLI failed in ${this.operation}: ${this.detail}`;
  }
}

export class GitLabViewerUnavailableError extends Schema.TaggedError<GitLabViewerUnavailableError>()(
  "GitLabViewerUnavailableError",
  {
    command: Schema.Literal("glab"),
    cwd: Schema.String,
  },
) {
  get detail(): string {
    return "GitLab CLI returned no username for the authenticated account.";
  }

  override get message(): string {
    return `GitLab CLI failed in getViewerUsername: ${this.detail}`;
  }
}

export class GitLabDiffRefsUnavailableError extends Schema.TaggedError<GitLabDiffRefsUnavailableError>()(
  "GitLabDiffRefsUnavailableError",
  {
    command: Schema.Literal("glab"),
    cwd: Schema.String,
    number: Schema.Int,
  },
) {
  get detail(): string {
    return "The merge request reported no diff revisions.";
  }

  override get message(): string {
    return `GitLab CLI failed in getDiffRefs: ${this.detail}`;
  }
}

export class GitLabRevertUnavailableError extends Schema.TaggedError<GitLabRevertUnavailableError>()(
  "GitLabRevertUnavailableError",
  {
    command: Schema.Literal("glab"),
    cwd: Schema.String,
    number: Schema.Int,
    reason: Schema.Literals(["not-merged", "several-commits"]),
  },
) {
  get detail(): string {
    return this.reason === "not-merged"
      ? "Only a merged merge request can be reverted."
      : "This merge request landed as several commits, so there is no single commit to revert.";
  }

  override get message(): string {
    return `GitLab CLI failed in runMergeRequestAction: ${this.detail}`;
  }
}

export class GitLabDiffCursorError extends Schema.TaggedError<GitLabDiffCursorError>()(
  "GitLabDiffCursorError",
  {
    command: Schema.Literal("glab"),
    cwd: Schema.String,
  },
) {
  get detail(): string {
    return "The diff cursor was not one this merge request handed out.";
  }

  override get message(): string {
    return `GitLab CLI failed in getMergeRequestDiff: ${this.detail}`;
  }
}

export class GitLabDiffCommitError extends Schema.TaggedError<GitLabDiffCommitError>()(
  "GitLabDiffCommitError",
  {
    command: Schema.Literal("glab"),
    cwd: Schema.String,
  },
) {
  get detail(): string {
    return "The named commit was not a commit sha.";
  }

  override get message(): string {
    return `GitLab CLI failed in getMergeRequestDiff: ${this.detail}`;
  }
}

export class GitLabDiffCommitParentUnavailableError extends Schema.TaggedError<GitLabDiffCommitParentUnavailableError>()(
  "GitLabDiffCommitParentUnavailableError",
  {
    command: Schema.Literal("glab"),
    cwd: Schema.String,
    commit: Schema.String,
  },
) {
  get detail(): string {
    return `Commit ${this.commit} reported no parent revision.`;
  }

  override get message(): string {
    return `GitLab CLI failed in getMergeRequestDiffFileContents: ${this.detail}`;
  }
}

export class GitLabDiffFileContentsUnavailableError extends Schema.TaggedError<GitLabDiffFileContentsUnavailableError>()(
  "GitLabDiffFileContentsUnavailableError",
  {
    command: Schema.Literal("glab"),
    cwd: Schema.String,
    path: Schema.String,
    reason: Schema.Literals(["oversized", "binary"]),
  },
) {
  get detail(): string {
    return this.reason === "oversized"
      ? `The diff file '${this.path}' exceeds the 1 MB expansion limit.`
      : `The diff file '${this.path}' is binary.`;
  }

  override get message(): string {
    return `GitLab CLI failed in getMergeRequestDiffFileContents: ${this.detail}`;
  }
}

export class GitLabMutationRefusedError extends Schema.TaggedError<GitLabMutationRefusedError>()(
  "GitLabMutationRefusedError",
  {
    command: Schema.Literal("glab"),
    cwd: Schema.String,
    operation: Schema.String,
    reasons: Schema.Array(Schema.String),
  },
) {
  get detail(): string {
    return `GitLab refused it: ${this.reasons.join("; ")}`;
  }

  override get message(): string {
    return `GitLab CLI failed in ${this.operation}: ${this.detail}`;
  }
}

export class GitLabBranchDeletionRefusedError extends Schema.TaggedError<GitLabBranchDeletionRefusedError>()(
  "GitLabBranchDeletionRefusedError",
  {
    command: Schema.Literal("glab"),
    cwd: Schema.String,
    number: Schema.Int,
    reason: Schema.Literals([
      "open",
      "not-allowed",
      "source-unavailable",
      "default-branch",
      "head-changed",
    ]),
  },
) {
  get detail(): string {
    switch (this.reason) {
      case "open":
        return `Close or merge merge request !${this.number} before deleting its source branch.`;
      case "not-allowed":
        return "GitLab does not let you delete this source branch. It may be protected, or you may not be able to push to it.";
      case "source-unavailable":
        return `GitLab did not report a source project for merge request !${this.number}.`;
      case "default-branch":
        return "The source branch is its project's default branch and cannot be deleted here.";
      case "head-changed":
        return "The source branch has new commits and was not deleted.";
    }
  }

  override get message(): string {
    return `GitLab CLI failed in deleteSourceBranch: ${this.detail}`;
  }
}

export class GitLabUnknownLabelError extends Schema.TaggedError<GitLabUnknownLabelError>()(
  "GitLabUnknownLabelError",
  {
    command: Schema.Literal("glab"),
    cwd: Schema.String,
    labels: Schema.Array(Schema.String),
  },
) {
  get detail(): string {
    return `The project has no label named ${this.labels.map((label) => `"${label}"`).join(", ")}.`;
  }

  override get message(): string {
    return `GitLab CLI failed in setLabels: ${this.detail}`;
  }
}

export type GitLabPullRequestCliError =
  | GitLabCli.GitLabCliError
  | GitLabBranchDeletionRefusedError
  | GitLabMergeRequestReadError
  | GitLabUnknownLabelError
  | GitLabDiffCursorError
  | GitLabDiffCommitError
  | GitLabDiffCommitParentUnavailableError
  | GitLabDiffFileContentsUnavailableError
  | GitLabDiffRefsUnavailableError
  | GitLabRevertUnavailableError
  | GitLabViewerUnavailableError
  | GitLabMutationRefusedError;

export interface GitLabDiscussionThreads {
  readonly threads: ReadonlyArray<PullRequestConversationThread>;
  readonly diffRefsByThreadId: ReadonlyMap<string, GitLabDiffRefs>;
  readonly overviewFindingIds: ReadonlyArray<string>;
  readonly truncated: boolean;
}

export interface GitLabMergeRequestListBatch {
  readonly items: ReadonlyArray<GitLabMergeRequestListItem>;
  readonly truncated: boolean;
  readonly cursorAdvance: number;
  /** GitLab's GraphQL cursor past the last row, when the page was read through GraphQL. */
  readonly resumeAfter?: string;
  /** Present when the read already carried each row's approval and pipeline state. */
  readonly listStates?: ReadonlyMap<number, GitLabMergeRequestListState>;
}

export interface GitLabMergeRequestDiffSlice {
  readonly patch: string;
  readonly truncated: boolean;
  readonly nextCursor: string | null;
  readonly omittedFileStats?: ReadonlyArray<PullRequestOmittedFileStat>;
  readonly withheldFilesReadable?: boolean;
}

/** GitLab's `per_page` limit. */
export const MAX_PAGE_SIZE = 100;
export const COMMIT_PAGE_SIZE = 100;
/**
 * GitLab 15.7 through 17.10 answer the merge request `/diffs` endpoint with a 500 for any
 * `per_page` above 30 (fixed in 17.11), so those pages stay at a size every version accepts.
 * A commit's own diff endpoint never had that bug and keeps the full page.
 */
const MERGE_REQUEST_DIFF_PAGE_SIZE = 30;
export const diffPageSize = (commit: string | undefined) =>
  commit === undefined ? MERGE_REQUEST_DIFF_PAGE_SIZE : MAX_PAGE_SIZE;
export const CONVERSATION_PAGES = 10;
export const DIFF_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
export const DIFF_TIMEOUT_MS = 60_000;
export const WITHHELD_FILE_DIFF_MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
// Withheld files are often generated or minified, where one line can be megabytes.
export const WITHHELD_FILE_MAX_LINE_LENGTH = 1_000;
export const DIFF_FILE_MAX_OUTPUT_BYTES = 1024 * 1024;
// REST list rows carry full descriptions, so a page can pass the 1 MB default output cap.
export const MERGE_REQUEST_LIST_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
export const isVcsProcessExitError = Schema.is(VcsProcessExitError);

export function readError(
  cwd: string,
  operation: string,
  cause: unknown,
): GitLabMergeRequestReadError {
  return new GitLabMergeRequestReadError({
    command: "glab",
    cwd,
    operation,
    cause,
  });
}

// A read GitLab could not answer (an older host, a field it rejects) is not worth failing the
// surrounding operation for. An unusable CLI or account still reaches the caller.
export const isOptionalReadFailure = (cause: GitLabPullRequestCliError) =>
  cause._tag !== "GitLabCliUnavailableError" &&
  cause._tag !== "GitLabCliAuthenticationError" &&
  cause._tag !== "GitLabCliRateLimitError";

export const orWhenUnanswered = <A>(
  read: Effect.Effect<A, GitLabPullRequestCliError>,
  fallback: A,
): Effect.Effect<A, GitLabPullRequestCliError> =>
  read.pipe(Effect.catchIf(isOptionalReadFailure, () => Effect.succeed(fallback)));

export const SET_SELF_AS_REVIEWER_MUTATION = `mutation($projectPath: ID!, $iid: String!, $reviewers: [String!]!) {
  mergeRequestSetReviewers(
    input: { projectPath: $projectPath, iid: $iid, reviewerUsernames: $reviewers, operationMode: APPEND }
  ) { errors }
}`;

export const REQUEST_CHANGES_MUTATION = `mutation($projectPath: ID!, $iid: String!) {
  mergeRequestRequestChanges(input: { projectPath: $projectPath, iid: $iid }) { errors }
}`;
