import { removeAgentCredits } from "@exodus/source-control-core/server/mergeMessage";
import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import type {
  PullRequestAction,
  PullRequestMergeMethod,
  PullRequestReactionContent,
  PullRequestReviewCommentDraft,
  PullRequestReviewVerdict,
} from "@exodus/contracts/workspace";
import type { ProviderChangeRequestSummary } from "@exodus/source-control-core/server/PullRequestProvider";

import type * as GitLabCli from "../cli/GitLabCli.ts";
import type { GlabTransport } from "../cli/gitLabTransport.ts";
import { decodeCommitsJson } from "./gitLabMergeRequestConversationJson.ts";
import {
  GitLabBranchDeletionRefusedError,
  GitLabMutationRefusedError,
  GitLabRevertUnavailableError,
  GitLabUnknownLabelError,
  isVcsProcessExitError,
  MAX_PAGE_SIZE,
  readError,
  REQUEST_CHANGES_MUTATION,
  SET_SELF_AS_REVIEWER_MUTATION,
  type GitLabPullRequestCliError,
} from "./gitLabMergeRequestErrors.ts";
import {
  actionArgs,
  gitLabDiffHeader,
  gitLabLineRange,
  gitLabReviewPositionLines,
  projectPath,
  query,
} from "./gitLabMergeRequestFilters.ts";
import {
  decodeMergeMessagesJson,
  decodeMutationErrorsJson,
  decodeSourceBranchJson,
  MERGE_MESSAGES_GRAPHQL_QUERY,
  SOURCE_BRANCH_GRAPHQL_QUERY,
} from "./gitLabMergeRequestGraphQl.ts";
import {
  decodeBranchJson,
  decodeLabelNameJson,
  decodeMergeRequestDetailJson,
  decodeOwnAwardIdJson,
  decodeRevertTargetJson,
  gitLabAwardName,
  type GitLabDiffRefs,
  type GitLabMergeRequestDetail,
} from "./gitLabMergeRequestJson.ts";
import { patchCovering } from "./gitLabMergeRequestDiffs.ts";

export interface GitLabWriteDeps {
  readonly gitlab: GitLabCli.GitLabCli["Service"];
  readonly transport: GlabTransport<GitLabPullRequestCliError>;
  readonly getDiffRefs: (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  }) => Effect.Effect<GitLabDiffRefs, GitLabPullRequestCliError>;
  readonly mergeRequestDetail: (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  }) => Effect.Effect<GitLabMergeRequestDetail, GitLabPullRequestCliError>;
  readonly viewerUsername: (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
  }) => Effect.Effect<string, GitLabPullRequestCliError>;
}

const graphqlMutation = (
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly operation: string;
    readonly query: string;
    readonly variables: Record<string, unknown>;
  },
) =>
  transport
    .graphql({
      ...input,
      decode: decodeMutationErrorsJson,
      allowTruncated: true,
    })
    .pipe(
      Effect.flatMap((reasons) =>
        reasons.length === 0
          ? Effect.void
          : Effect.fail(
              new GitLabMutationRefusedError({
                command: "glab",
                cwd: input.cwd,
                operation: input.operation,
                reasons,
              }),
            ),
      ),
    );

/** GitLab reverts a fast-forward merge without squash only when it landed as one commit. */
const soleCommitSha = (
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  },
) =>
  transport
    .readDecoded({
      cwd: input.cwd,
      host: input.host,
      path: `projects/${projectPath(input.repository)}/merge_requests/${input.number}/commits?per_page=2`,
      operation: "runMergeRequestAction",
      allowTruncated: true,
      decode: (raw) => decodeCommitsJson(raw),
    })
    .pipe(
      Effect.map((commits) => {
        const [only, ...rest] = commits;
        return only !== undefined && rest.length === 0 ? only.oid : null;
      }),
    );

/** What GitLab's own Revert button does: revert onto a new branch and open a merge request. */
const revertMergeRequest = Effect.fn("GitLabPullRequestCli.revertMergeRequest")(function* (
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  },
) {
  const project = `projects/${projectPath(input.repository)}`;
  const post = (path: string, body: object) =>
    transport.write({
      cwd: input.cwd,
      host: input.host,
      path: `${project}/${path}`,
      method: "POST",
      body,
      operation: "runMergeRequestAction",
    });
  const target = yield* transport.readDecoded({
    cwd: input.cwd,
    host: input.host,
    path: `${project}/merge_requests/${input.number}`,
    operation: "runMergeRequestAction",
    allowTruncated: true,
    decode: (raw) => decodeRevertTargetJson(raw),
  });
  if (!target.merged) {
    return yield* new GitLabRevertUnavailableError({
      command: "glab",
      cwd: input.cwd,
      number: input.number,
      reason: "not-merged",
    });
  }
  const commitSha = target.commitSha ?? (yield* soleCommitSha(transport, input));
  if (commitSha === null) {
    return yield* new GitLabRevertUnavailableError({
      command: "glab",
      cwd: input.cwd,
      number: input.number,
      reason: "several-commits",
    });
  }
  const branch = `revert-${commitSha.slice(0, 8)}`;
  yield* post("repository/branches", { branch, ref: target.targetBranch });
  yield* Effect.andThen(
    post(`repository/commits/${commitSha}/revert`, { branch }),
    post("merge_requests", {
      source_branch: branch,
      target_branch: target.targetBranch,
      title: `Revert "${target.title}"`,
      description: `This reverts merge request !${input.number}`,
      remove_source_branch: true,
    }),
  ).pipe(
    // Leaving the branch behind would make every retry fail on creating it again. Runs on
    // interruption too, which a cancelled request or a dropped socket causes.
    Effect.onError(() =>
      transport
        .write({
          cwd: input.cwd,
          host: input.host,
          path: `${project}/repository/branches/${encodeURIComponent(branch)}`,
          method: "DELETE",
          operation: "runMergeRequestAction",
        })
        .pipe(Effect.ignore),
    ),
  );
});

export const sourceBranch = (
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  },
) =>
  transport.graphql({
    cwd: input.cwd,
    host: input.host,
    operation: "getSourceBranch",
    query: SOURCE_BRANCH_GRAPHQL_QUERY,
    variables: { fullPath: input.repository, iid: String(input.number) },
    decode: decodeSourceBranchJson,
    allowTruncated: true,
  });

const deleteSourceBranch = Effect.fn("GitLabPullRequestCli.deleteSourceBranch")(function* (
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  },
) {
  const refuse = (reason: GitLabBranchDeletionRefusedError["reason"]) =>
    new GitLabBranchDeletionRefusedError({
      command: "glab",
      cwd: input.cwd,
      number: input.number,
      reason,
    });
  const source = yield* sourceBranch(transport, input);
  if (source === null) {
    return yield* readError(
      input.cwd,
      "getSourceBranch",
      new Error("GitLab reported no merge request."),
    );
  }
  if (source.open) return yield* refuse("open");
  if (!source.canDelete) return yield* refuse("not-allowed");
  if (source.sourceProject === null || source.headSha === null) {
    return yield* refuse("source-unavailable");
  }
  const path = `projects/${projectPath(source.sourceProject)}/repository/branches/${encodeURIComponent(source.branch)}`;
  const branch = yield* transport.readDecoded({
    cwd: input.cwd,
    host: input.host,
    path,
    operation: "getSourceBranch",
    allowTruncated: true,
    decode: (raw) => decodeBranchJson(raw),
  });
  if (branch.isDefault) return yield* refuse("default-branch");
  if (branch.headSha !== source.headSha) return yield* refuse("head-changed");
  // GitLab's branch delete takes no expected SHA. It answers 412 when the head's authored
  // date is newer than If-Unmodified-Since, which catches a commit pushed after this read but
  // not a force-push of an older-dated commit (a rebase keeps author dates).
  const authoredAt =
    branch.headAuthoredDate === null ? Option.none() : DateTime.make(branch.headAuthoredDate);
  yield* transport.write({
    cwd: input.cwd,
    host: input.host,
    path,
    method: "DELETE",
    operation: "deleteSourceBranch",
    ...(Option.isNone(authoredAt)
      ? {}
      : {
          headers: [`If-Unmodified-Since: ${DateTime.toDateUtc(authoredAt.value).toUTCString()}`],
        }),
  });
});

function awardSubjectPath(input: {
  readonly repository: string;
  readonly number: number;
  readonly noteId?: string | undefined;
}) {
  const mergeRequest = `projects/${projectPath(input.repository)}/merge_requests/${input.number}`;
  return input.noteId === undefined
    ? `${mergeRequest}/award_emoji`
    : `${mergeRequest}/notes/${encodeURIComponent(input.noteId)}/award_emoji`;
}

export const setReactionHandler = (deps: GitLabWriteDeps) =>
  Effect.fn("GitLabPullRequestCli.setReaction")(function* (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
    readonly noteId?: string | undefined;
    readonly content: PullRequestReactionContent;
    readonly reacted: boolean;
  }) {
    const subject = awardSubjectPath(input);
    if (input.reacted) {
      yield* deps.transport.write({
        cwd: input.cwd,
        host: input.host,
        path: `${subject}?${query([["name", gitLabAwardName(input.content)]])}`,
        method: "POST",
        operation: "setReaction",
      });
      return;
    }
    // GitLab deletes an award by its id and takes no emoji name there, so the reader's own
    // award of that name is looked up first.
    const viewer = yield* deps.viewerUsername(input);
    const found = yield* forgeHttp.paginatePageNumber({
      maxPages: 1000,
      fetchPage: (page) =>
        deps.transport.readDecoded({
          cwd: input.cwd,
          host: input.host,
          path: `${subject}?${query([
            ["per_page", String(MAX_PAGE_SIZE)],
            ["page", String(page)],
          ])}`,
          operation: "setReaction",
          allowTruncated: true,
          decode: (raw) => decodeOwnAwardIdJson(raw, { content: input.content, viewer }),
        }),
      extract: (own, page) => ({
        items: own.id === null ? [] : [own.id],
        // An empty raw page establishes exhaustion even when the host caps page size.
        nextPage: own.id !== null || own.empty ? null : page + 1,
      }),
    });
    const awardId = found.items[0];
    if (awardId !== undefined) {
      yield* deps.transport.write({
        cwd: input.cwd,
        host: input.host,
        path: `${subject}/${awardId}`,
        method: "DELETE",
        operation: "setReaction",
      });
    }
  });

export const setLabelsHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.setLabels")(function* (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
    readonly labels: ReadonlyArray<string>;
    readonly applied: boolean;
  }) {
    if (input.applied) {
      // GitLab creates any label it is asked to add that the project does not have yet.
      const found = yield* Effect.forEach(
        input.labels,
        (label) =>
          transport
            .readDecoded({
              cwd: input.cwd,
              host: input.host,
              path: `projects/${projectPath(input.repository)}/labels/${encodeURIComponent(label)}?${query(
                [["include_ancestor_groups", "true"]],
              )}`,
              operation: "setLabels",
              allowTruncated: true,
              // The lookup also matches a numeric id, so the returned name must be the one asked for.
              decode: (raw) =>
                Result.map(decodeLabelNameJson(raw), (resolvedName) => resolvedName === label),
            })
            .pipe(
              Effect.catchTags({
                GitLabCliCommandError: (error) =>
                  isVcsProcessExitError(error.cause) && error.cause.failureKind === "not-found"
                    ? Effect.succeed(false)
                    : Effect.fail(error),
              }),
            ),
        { concurrency: 4 },
      );
      const unknown = input.labels.filter((_, index) => !found[index]);
      if (unknown.length > 0) {
        return yield* new GitLabUnknownLabelError({
          command: "glab",
          cwd: input.cwd,
          labels: unknown,
        });
      }
    }
    yield* transport.write({
      cwd: input.cwd,
      host: input.host,
      path: `projects/${projectPath(input.repository)}/merge_requests/${input.number}`,
      method: "PUT",
      // GitLab label names cannot contain a comma.
      body: { [input.applied ? "add_labels" : "remove_labels"]: input.labels.join(",") },
      operation: "setLabels",
    });
  });

export const setReviewerRequestHandler = (deps: GitLabWriteDeps) =>
  Effect.fn("GitLabPullRequestCli.setReviewerRequest")(function (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
    readonly reviewers: ReadonlyArray<{ readonly id: string }>;
    readonly requested: boolean;
  }) {
    return deps.mergeRequestDetail(input).pipe(
      Effect.flatMap((mergeRequest) => {
        // GitLab replaces reviewer_ids wholesale.
        const ids = new Set(mergeRequest.reviewerIds);
        for (const reviewer of input.reviewers) {
          const id = Number(reviewer.id);
          if (!Number.isSafeInteger(id) || id <= 0) continue;
          if (input.requested) ids.add(id);
          else ids.delete(id);
        }
        return deps.transport.write({
          cwd: input.cwd,
          host: input.host,
          path: `projects/${projectPath(input.repository)}/merge_requests/${input.number}`,
          method: "PUT",
          body: { reviewer_ids: [...ids] },
          operation: "setReviewerRequest",
        });
      }),
    );
  });

const applyMergeCreditsFlags = Effect.fn("GitLabPullRequestCli.applyMergeCreditsFlags")(function* (
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
    readonly mergeMethod?: PullRequestMergeMethod;
  },
  flags: Array<string>,
) {
  const messages = yield* transport.graphql({
    cwd: input.cwd,
    host: input.host,
    operation: "getMergeMessages",
    query: MERGE_MESSAGES_GRAPHQL_QUERY,
    variables: { fullPath: input.repository, iid: String(input.number) },
    decode: decodeMergeMessagesJson,
    allowTruncated: true,
  });
  // glab drops an empty message, which would bring the credits back.
  const clean = (message: string) => {
    const cleaned = removeAgentCredits(message);
    return cleaned.trim() === "" ? (messages.title ?? message) : cleaned;
  };
  const merge = messages.merge === null ? null : clean(messages.merge);
  if (merge !== null && merge !== messages.merge) flags.push("--message", merge);
  const squashes = input.mergeMethod === "squash" || messages.squashOnMerge;
  const squash = messages.squash === null || !squashes ? null : clean(messages.squash);
  if (squash !== null && squash !== messages.squash) {
    // glab takes a squash message only alongside --squash, which changes nothing here.
    if (!flags.includes("--squash")) flags.push("--squash");
    flags.push("--squash-message", squash);
  }
});

export const runMergeRequestActionHandler = (deps: GitLabWriteDeps) =>
  Effect.fn("GitLabPullRequestCli.runMergeRequestAction")(function* (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
    readonly action: PullRequestAction;
    readonly mergeMethod?: PullRequestMergeMethod;
    readonly removeAgentCreditsOnMerge?: boolean;
    readonly expectedHeadSha?: string;
  }): Effect.fn.Return<ProviderChangeRequestSummary | void, GitLabPullRequestCliError> {
    // `glab mr merge` arms auto-merge and never disarms it, so the one direction the CLI has
    // no flag for is asked of GitLab directly through the same `api` passthrough the rest of
    // this module writes with.
    if (input.action === "delete-branch") return yield* deleteSourceBranch(deps.transport, input);
    if (input.action === "disable-auto-merge") {
      const result = yield* deps.transport.requestText(
        {
          cwd: input.cwd,
          host: input.host,
          path: `projects/${projectPath(input.repository)}/merge_requests/${input.number}/cancel_merge_when_pipeline_succeeds`,
          method: "POST",
        },
        "runMergeRequestAction",
      );
      // The other actions run `glab mr`, which prints prose rather than the merge request.
      const decoded = decodeMergeRequestDetailJson(result.bodyText.trim());
      if (Result.isFailure(decoded)) return;
      // The decoder fills absent counts with zeros, which would be guesses here.
      const {
        additions: _additions,
        deletions: _deletions,
        changedFiles: _changedFiles,
        ...summary
      } = decoded.success;
      return summary;
    }
    if (input.action === "revert") return yield* revertMergeRequest(deps.transport, input);
    const executeMr = (subcommand: string, ...flags: ReadonlyArray<string>) =>
      deps.gitlab.execute({
        cwd: input.cwd,
        host: input.host,
        args: ["mr", subcommand, String(input.number), "--repo", input.repository, ...flags],
      });
    const [subcommand, ...flags] = actionArgs(input.action, input.mergeMethod);
    if (input.action === "merge" || input.action === "enable-auto-merge") {
      if (input.mergeMethod === "rebase") {
        // GitLab's rebase takes no SHA, so the reviewed head is checked just before it.
        if (input.expectedHeadSha !== undefined) {
          const current = yield* deps.getDiffRefs(input);
          if (current.headSha !== input.expectedHeadSha) {
            return yield* new GitLabMutationRefusedError({
              command: "glab",
              cwd: input.cwd,
              operation: "runMergeRequestAction",
              reasons: [`the head is now ${current.headSha}, not ${input.expectedHeadSha}`],
            });
          }
        }
        // A rebase changes the source SHA, so wait for it before reading the merge guard.
        yield* executeMr("rebase");
      }
      const refs = yield* deps.getDiffRefs(input);
      // After a rebase, the head checked above is replaced by its rebased commits.
      flags.push(
        "--sha",
        input.mergeMethod === "rebase" ? refs.headSha : (input.expectedHeadSha ?? refs.headSha),
      );
      if (input.removeAgentCreditsOnMerge === true) {
        // Read after the SHA guard, so a push since then fails the merge instead of
        // merging commits whose credits these messages don't cover.
        yield* applyMergeCreditsFlags(deps.transport, input, flags);
      }
    }
    yield* executeMr(subcommand!, ...flags);
  });

export const submitReviewHandler = (deps: GitLabWriteDeps) =>
  Effect.fn("GitLabPullRequestCli.submitReview")(function* (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
    readonly verdict: PullRequestReviewVerdict;
    readonly body: string;
    readonly comments: ReadonlyArray<PullRequestReviewCommentDraft>;
  }) {
    const mergeRequest = `projects/${projectPath(input.repository)}/merge_requests/${input.number}`;
    // GitLab has no pending review, so a review is replayed as separate requests and a failure
    // leaves earlier ones posted. Requesting changes (GitLab 18.9+) goes first so an older
    // server fails before any comment lands; approval goes last so a half-sent review never
    // approves.
    if (input.verdict === "request-changes") {
      // GitLab keeps the verdict on the reviewer, so the viewer joins the reviewers first.
      const viewer = yield* deps.viewerUsername(input);
      const target = { projectPath: input.repository, iid: String(input.number) };
      yield* graphqlMutation(deps.transport, {
        cwd: input.cwd,
        host: input.host,
        operation: "submitReview",
        query: SET_SELF_AS_REVIEWER_MUTATION,
        variables: { ...target, reviewers: [viewer] },
      });
      yield* graphqlMutation(deps.transport, {
        cwd: input.cwd,
        host: input.host,
        operation: "submitReview",
        query: REQUEST_CHANGES_MUTATION,
        variables: target,
      });
    }
    if (input.comments.length > 0) {
      const refs = yield* deps.getDiffRefs(input);
      const rangedFileHeaders = input.comments.flatMap((comment) =>
        comment.startPosition !== undefined &&
        (comment.startPosition.kind !== "context" || comment.position.kind !== "context")
          ? [gitLabDiffHeader(comment.oldPath ?? comment.path, comment.path)]
          : [],
      );
      // Line codes only steer GitLab's highlight of a range, so an unreadable diff falls back
      // to codes without the other side's counter rather than blocking the review.
      const patch = yield* patchCovering(deps.transport, input, rangedFileHeaders).pipe(
        Effect.orElseSucceed(() => ""),
      );
      yield* Effect.forEach(
        input.comments,
        (comment) =>
          gitLabLineRange(patch, comment).pipe(
            Effect.flatMap((lineRange) =>
              deps.transport.write({
                cwd: input.cwd,
                host: input.host,
                path: `${mergeRequest}/discussions`,
                method: "POST",
                body: {
                  body: comment.body,
                  position: {
                    base_sha: refs.baseSha,
                    head_sha: refs.headSha,
                    start_sha: refs.startSha,
                    position_type: "text",
                    // Both paths are sent because GitLab resolves a position against both
                    // sides of the diff. They differ only for a renamed file, which is why the
                    // draft carries the name the file had before the change.
                    old_path: comment.oldPath ?? comment.path,
                    new_path: comment.path,
                    ...gitLabReviewPositionLines(comment.position),
                    ...lineRange,
                  },
                },
                operation: "submitReview",
              }),
            ),
          ),
        { discard: true },
      );
    }
    if (input.body.trim().length > 0) {
      yield* deps.transport.write({
        cwd: input.cwd,
        host: input.host,
        path: `${mergeRequest}/notes`,
        method: "POST",
        // body object keeps numeric/boolean bodies valid JSON instead of glab string coercion.
        body: { body: input.body },
        operation: "submitReview",
      });
    }
    if (input.verdict === "approve") {
      yield* deps.transport.write({
        cwd: input.cwd,
        host: input.host,
        path: `${mergeRequest}/approve`,
        method: "POST",
        operation: "submitReview",
      });
    }
  });

export const updateMergeRequestHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.updateMergeRequest")(
    (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly title?: string | undefined;
      readonly description?: string | undefined;
      readonly allowCollaboration?: boolean | undefined;
    }) =>
      transport.write({
        cwd: input.cwd,
        host: input.host,
        path: `projects/${projectPath(input.repository)}/merge_requests/${input.number}`,
        method: "PUT",
        // Omitted fields remain unchanged; empty values clear them.
        body: {
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.allowCollaboration === undefined
            ? {}
            : { allow_collaboration: input.allowCollaboration }),
        },
        operation: "updateMergeRequest",
      }),
  );

export const commentOnMergeRequestHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.commentOnMergeRequest")(
    (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly body: string;
    }) =>
      transport.write({
        cwd: input.cwd,
        host: input.host,
        path: `projects/${projectPath(input.repository)}/merge_requests/${input.number}/notes`,
        method: "POST",
        body: { body: input.body },
        operation: "commentOnMergeRequest",
      }),
  );

export const updateNoteHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.updateNote")(
    (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly noteId: string;
      readonly body: string;
    }) =>
      transport.write({
        cwd: input.cwd,
        host: input.host,
        path: `projects/${projectPath(input.repository)}/merge_requests/${input.number}/notes/${encodeURIComponent(
          input.noteId,
        )}`,
        method: "PUT",
        body: { body: input.body },
        operation: "updateNote",
      }),
  );

export const replyToDiscussionHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.replyToDiscussion")(
    (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly discussionId: string;
      readonly body: string;
    }) =>
      transport.write({
        cwd: input.cwd,
        host: input.host,
        path: `projects/${projectPath(input.repository)}/merge_requests/${input.number}/discussions/${encodeURIComponent(
          input.discussionId,
        )}/notes`,
        method: "POST",
        body: { body: input.body },
        operation: "replyToDiscussion",
      }),
  );

export const setDiscussionResolutionHandler = (
  transport: GlabTransport<GitLabPullRequestCliError>,
) =>
  Effect.fn("GitLabPullRequestCli.setDiscussionResolution")(
    (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
      readonly discussionId: string;
      readonly resolved: boolean;
    }) =>
      transport.write({
        cwd: input.cwd,
        host: input.host,
        path: `projects/${projectPath(input.repository)}/merge_requests/${input.number}/discussions/${encodeURIComponent(
          input.discussionId,
        )}`,
        method: "PUT",
        body: { resolved: input.resolved },
        operation: "setDiscussionResolution",
      }),
  );
