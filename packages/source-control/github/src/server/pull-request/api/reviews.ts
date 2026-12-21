import * as Effect from "effect/Effect";
import {
  AddComment,
  AddReaction,
  AddReviewThreadReply,
  RemoveReaction,
  ResolveReviewThread,
  UnresolveReviewThread,
  UpdateIssueComment,
  UpdatePullRequest,
  UpdateReviewComment,
} from "../gitHubPullRequestSchemas.ts";
import {
  ReviewDismissals,
  ReviewThreadComments,
  ReviewThreadPages,
  ReviewThreads,
} from "../gitHubPullRequestReviewQueries.ts";
import {
  buildReviewSubmission,
  toReviewDismissalsPage,
  toReviewThreadCommentsPage,
  toLaterReviewThreadPage,
  toReviewThreadPage,
  gitHubReactionContent,
  reviewThreadConversation,
  type GitHubReviewThreadEntry,
  type GitHubReviewThreadPage,
} from "../gitHubPullRequestJson.ts";
import { GitHubSubjectScopeError, type PullRequestService } from "./contracts.ts";
import {
  REVIEW_THREAD_PAGES,
  parseRepositorySelector,
  graphql,
  found,
  type Transport,
} from "./transport.ts";

export function makeThreadPage({ client }: Transport) {
  return {
    getReviewThreadComments: Effect.fn("GitHubPullRequestApi.getReviewThreadComments")(
      function (input) {
        const { owner, name } = parseRepositorySelector(input.repository);
        return client
          .execute(ReviewThreadComments, {
            owner,
            name,
            number: input.number,
            threadId: input.threadId,
            after: input.cursor,
          })
          .pipe(
            graphql({ ...input, operation: "getReviewThreadComments" }),
            Effect.map(toReviewThreadCommentsPage),
            Effect.flatMap(({ belongsToPullRequest, ...page }) =>
              belongsToPullRequest
                ? Effect.succeed(page)
                : Effect.fail(
                    new GitHubSubjectScopeError({
                      cwd: input.cwd,
                      operation: "getReviewThreadComments",
                    }),
                  ),
            ),
          );
      },
    ),
  } satisfies Partial<PullRequestService>;
}

export function makeThreads({ client, readRequestedReviewers }: Transport) {
  return {
    listReviewThreadComments: Effect.fn("GitHubPullRequestApi.listReviewThreadComments")(
      function* (input) {
        const { owner, name } = parseRepositorySelector(input.repository);
        const target = { ...input, operation: "listReviewThreadComments" };
        const first: GitHubReviewThreadPage = yield* readRequestedReviewers(
          input,
          50,
          (requestedReviewers) =>
            client.execute(ReviewThreads, {
              owner,
              name,
              number: input.number,
              requestedReviewers,
            }),
        ).pipe(graphql(target), Effect.map(toReviewThreadPage), Effect.flatMap(found(target)));
        const entries: GitHubReviewThreadEntry[] = [...first.threads];
        const avatarsByLogin = new Map(first.avatarsByLogin);
        const botLogins = new Set(first.botLogins);
        const { reviewers, reactions, reactionsById, editedAtById, commits, viewer } = first;
        const dismissalsByReviewId = new Map(first.dismissalsByReviewId);
        const dismissalCursor = first.nextDismissalCursor;
        let cursor = first.nextCursor;
        let page = 1;
        // Later pages carry the threads alone; the PR-wide fields above come from the first.
        while (cursor !== null && page < REVIEW_THREAD_PAGES) {
          const later: Pick<
            GitHubReviewThreadPage,
            "threads" | "nextCursor" | "avatarsByLogin" | "botLogins"
          > = yield* client
            .execute(ReviewThreadPages, { owner, name, number: input.number, after: cursor })
            .pipe(
              graphql(target),
              Effect.map(toLaterReviewThreadPage),
              Effect.flatMap(found(target)),
            );
          entries.push(...later.threads);
          for (const login of later.botLogins) botLogins.add(login);
          for (const [login, avatarUrl] of later.avatarsByLogin)
            avatarsByLogin.set(login, avatarUrl);
          cursor = later.nextCursor;
          page += 1;
        }

        if (dismissalCursor !== null) {
          let after: string | null = dismissalCursor;
          const pages: Array<{
            readonly dismissalsByReviewId: ReadonlyMap<string, string>;
          }> = [];
          const seen = new Set<string>();
          // Carries on from the thread read's own cursor, which `GraphQLClient.pages` cannot.
          while (after !== null && pages.length < REVIEW_THREAD_PAGES && !seen.has(after)) {
            seen.add(after);
            const read: {
              readonly dismissalsByReviewId: ReadonlyMap<string, string>;
              readonly nextCursor: string | null;
            } = yield* client
              .execute(ReviewDismissals, { owner, name, number: input.number, after })
              .pipe(
                graphql(target),
                Effect.map(toReviewDismissalsPage),
                Effect.flatMap(found(target)),
              );
            pages.push(read);
            after = read.nextCursor;
          }
          for (const read of pages)
            for (const [id, message] of read.dismissalsByReviewId)
              dismissalsByReviewId.set(id, message);
        }

        const reviewThreads = entries.map((entry) => ({
          ...entry.thread,
          commentCount: entry.commentCount,
          ...(entry.nextCommentCursor === null
            ? {}
            : { nextCommentsCursor: entry.nextCommentCursor }),
        }));
        return {
          comments: reviewThreadConversation(reviewThreads),
          dismissalsByReviewId,
          reviewThreads,
          commentCount: entries.reduce((total, entry) => total + entry.commentCount, 0),
          truncated: cursor !== null || entries.some((entry) => entry.nextCommentCursor !== null),
          reviewThreadsTruncated: cursor !== null,
          reactions,
          reactionsById,
          editedAtById,
          reviewers,
          avatarsByLogin,
          botLogins,
          commits,
          viewer,
        };
      },
    ),
  } satisfies Partial<PullRequestService>;
}

export function makeReviewSubmission({
  api,
  client,
  pullRequestNodeId,
  subjectBelongsToPullRequest,
}: Transport) {
  return {
    commentOnPullRequest: Effect.fn("GitHubPullRequestApi.commentOnPullRequest")(function (input) {
      return pullRequestNodeId({ ...input, operation: "commentOnPullRequest" }).pipe(
        Effect.flatMap((subjectId) =>
          client
            .execute(AddComment, { subjectId, body: input.body })
            .pipe(graphql({ ...input, operation: "commentOnPullRequest" })),
        ),
        Effect.asVoid,
      );
    }),

    submitReview: Effect.fn("GitHubPullRequestApi.submitReview")(function (input) {
      const { owner, name } = parseRepositorySelector(input.repository);
      return api
        .rest({
          host: input.host,
          operation: "submitReview",
          method: "POST",
          path: `repos/${owner}/${name}/pulls/${input.number}/reviews`,
          body: buildReviewSubmission({
            verdict: input.verdict,
            body: input.body,
            comments: input.comments,
          }),
        })
        .pipe(Effect.asVoid);
    }),

    replyToReviewThread: Effect.fn("GitHubPullRequestApi.replyToReviewThread")(function (input) {
      return client
        .execute(AddReviewThreadReply, { threadId: input.threadId, body: input.body })
        .pipe(graphql({ ...input, operation: "replyToReviewThread" }), Effect.asVoid);
    }),

    setReviewThreadResolution: Effect.fn("GitHubPullRequestApi.setReviewThreadResolution")(
      function (input) {
        return (
          input.resolved
            ? client.execute(ResolveReviewThread, { threadId: input.threadId }).pipe(Effect.asVoid)
            : client
                .execute(UnresolveReviewThread, { threadId: input.threadId })
                .pipe(Effect.asVoid)
        ).pipe(graphql({ ...input, operation: "setReviewThreadResolution" }));
      },
    ),

    setReaction: Effect.fn("GitHubPullRequestApi.setReaction")(function (input) {
      const givenSubjectId = input.subjectId;
      const subjectId =
        givenSubjectId === undefined
          ? pullRequestNodeId({ ...input, operation: "setReaction" })
          : subjectBelongsToPullRequest({
              ...input,
              subjectId: givenSubjectId,
              operation: "setReaction",
            }).pipe(
              Effect.flatMap((belongs) =>
                belongs
                  ? Effect.succeed(givenSubjectId)
                  : Effect.fail(
                      new GitHubSubjectScopeError({
                        cwd: input.cwd,
                        operation: "setReaction",
                      }),
                    ),
              ),
            );
      return subjectId.pipe(
        Effect.flatMap((subjectId) => {
          const variables = { subjectId, content: gitHubReactionContent(input.content) };
          return (
            input.reacted
              ? client.execute(AddReaction, variables).pipe(Effect.asVoid)
              : client.execute(RemoveReaction, variables).pipe(Effect.asVoid)
          ).pipe(graphql({ ...input, operation: "setReaction" }));
        }),
      );
    }),
  } satisfies Partial<PullRequestService>;
}

export function makeEdits({ client, pullRequestNodeId, subjectBelongsToPullRequest }: Transport) {
  return {
    updatePullRequest: Effect.fn("GitHubPullRequestApi.updatePullRequest")(function (input) {
      return pullRequestNodeId({ ...input, operation: "updatePullRequest" }).pipe(
        Effect.flatMap((pullRequestId) =>
          client
            .execute(UpdatePullRequest, {
              pullRequestId,
              ...(input.maintainerCanModify === undefined
                ? {}
                : { maintainerCanModify: input.maintainerCanModify }),
              ...(input.title === undefined ? {} : { title: input.title }),
              ...(input.body === undefined ? {} : { body: input.body }),
            })
            .pipe(graphql({ ...input, operation: "updatePullRequest" })),
        ),
        Effect.asVoid,
      );
    }),

    updateComment: Effect.fn("GitHubPullRequestApi.updateComment")(function (input) {
      return subjectBelongsToPullRequest({
        cwd: input.cwd,
        repository: input.repository,
        host: input.host,
        number: input.number,
        subjectId: input.commentId,
        operation: "updateComment",
      }).pipe(
        Effect.flatMap((belongs) =>
          belongs
            ? Effect.succeed(input.commentId)
            : Effect.fail(
                new GitHubSubjectScopeError({
                  cwd: input.cwd,
                  operation: "updateComment",
                }),
              ),
        ),
        Effect.flatMap((commentId) => {
          const variables = { commentId, body: input.body };
          return (
            input.kind === "issue-comment"
              ? client.execute(UpdateIssueComment, variables).pipe(Effect.asVoid)
              : client.execute(UpdateReviewComment, variables).pipe(Effect.asVoid)
          ).pipe(graphql({ ...input, operation: "updateComment" }));
        }),
      );
    }),
  } satisfies Partial<PullRequestService>;
}
