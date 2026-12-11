/**
 * Mutation helpers for Bitbucket pull requests (reviewers, merge/decline, edits, comments, reviews).
 */
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import type {
  PullRequestAction,
  PullRequestMergeMethod,
  PullRequestReviewCommentDraft,
  PullRequestReviewVerdict,
} from "@exodus/contracts/workspace";

import type * as BitbucketApi from "./BitbucketApi.ts";
import { type BitbucketPullRequest, decodePullRequestJson } from "./bitbucketPullRequestJson.ts";
import { bitbucketReviewPosition, mergeStrategy } from "./bitbucketRepository.ts";

export interface BitbucketPullRequestWriteDeps<E> {
  readonly request: (
    input: Parameters<BitbucketApi.BitbucketApi["Service"]["request"]>[0],
  ) => Effect.Effect<{ readonly body: string }, E>;
  readonly withRepository: <A>(
    repository: string,
    use: (path: string, workspace: string, slug: string) => Effect.Effect<A, E>,
  ) => Effect.Effect<A, E>;
  readonly readPullRequest: (input: {
    readonly path: string;
    readonly number: number;
  }) => Effect.Effect<BitbucketPullRequest, E>;
}

function sendBitbucketJson<E>(
  deps: Pick<BitbucketPullRequestWriteDeps<E>, "request">,
  method: "POST" | "PUT" | "DELETE",
  url: string,
  body?: Record<string, unknown>,
) {
  return deps.request({
    method,
    url,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function submitBitbucketReview<E>(
  deps: BitbucketPullRequestWriteDeps<E>,
  input: {
    readonly repository: string;
    readonly number: number;
    readonly verdict: PullRequestReviewVerdict;
    readonly body: string;
    readonly comments: ReadonlyArray<PullRequestReviewCommentDraft>;
  },
) {
  return deps.withRepository(input.repository, (path) =>
    Effect.gen(function* () {
      const pullRequest = `${path}/pullrequests/${input.number}`;
      // A partially failed review must not leave an approval.
      yield* Effect.forEach(
        input.comments,
        (comment) =>
          sendBitbucketJson(deps, "POST", `${pullRequest}/comments`, {
            content: { raw: comment.body },
            inline: {
              path: comment.path,
              ...bitbucketReviewPosition(comment.position),
            },
          }),
        { discard: true },
      );
      if (input.body.trim().length > 0) {
        yield* sendBitbucketJson(deps, "POST", `${pullRequest}/comments`, {
          content: { raw: input.body },
        });
      }
      if (input.verdict === "approve") {
        yield* sendBitbucketJson(deps, "POST", `${pullRequest}/approve`);
      }
      if (input.verdict === "request-changes") {
        yield* sendBitbucketJson(deps, "POST", `${pullRequest}/request-changes`);
      }
    }),
  );
}

export function makeBitbucketPullRequestWrites<E>(deps: BitbucketPullRequestWriteDeps<E>) {
  const sendJson = (
    method: "POST" | "PUT" | "DELETE",
    url: string,
    body?: Record<string, unknown>,
  ) => sendBitbucketJson(deps, method, url, body);

  return {
    setReviewerRequest: Effect.fn("BitbucketPullRequestApi.setReviewerRequest")(function (input: {
      readonly repository: string;
      readonly number: number;
      readonly reviewers: ReadonlyArray<{ readonly id: string }>;
      readonly requested: boolean;
    }) {
      return deps.withRepository(input.repository, (path) => {
        const pullRequest = `${path}/pullrequests/${input.number}`;
        return deps.readPullRequest({ path, number: input.number }).pipe(
          Effect.flatMap((current) => {
            // Bitbucket replaces the entire reviewer list.
            const uuids = new Set(current.reviewerIds);
            for (const reviewer of input.reviewers) {
              if (input.requested) uuids.add(reviewer.id);
              else uuids.delete(reviewer.id);
            }
            return sendJson("PUT", pullRequest, {
              reviewers: [...uuids].map((uuid) => ({ uuid })),
            });
          }),
          Effect.asVoid,
        );
      });
    }),

    runAction: Effect.fn("BitbucketPullRequestApi.runAction")(function (input: {
      readonly repository: string;
      readonly number: number;
      readonly action: PullRequestAction;
      readonly mergeMethod?: PullRequestMergeMethod | undefined;
    }) {
      return deps.withRepository(input.repository, (path) => {
        const pullRequest = `${path}/pullrequests/${input.number}`;
        // Both reply with the pull request; a merge that runs long replies with a task instead.
        const reply = Effect.map((response: { readonly body: string }) => {
          const decoded = decodePullRequestJson(response.body);
          return Result.isSuccess(decoded) ? decoded.success : undefined;
        });
        return input.action === "merge"
          ? sendJson("POST", `${pullRequest}/merge`, {
              merge_strategy: mergeStrategy(input.mergeMethod),
            }).pipe(reply)
          : sendJson("POST", `${pullRequest}/decline`).pipe(reply);
      });
    }),

    updateChangeRequest: Effect.fn("BitbucketPullRequestApi.updateChangeRequest")(function (input: {
      readonly repository: string;
      readonly number: number;
      readonly title?: string | undefined;
      readonly body?: string | undefined;
    }) {
      return deps.withRepository(input.repository, (path) =>
        // Partial PUTs preserve concurrent edits to unchanged fields.
        sendJson("PUT", `${path}/pullrequests/${input.number}`, {
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.body === undefined ? {} : { description: input.body }),
        }).pipe(Effect.asVoid),
      );
    }),

    comment: Effect.fn("BitbucketPullRequestApi.comment")(function (input: {
      readonly repository: string;
      readonly number: number;
      readonly body: string;
    }) {
      return deps.withRepository(input.repository, (path) =>
        sendJson("POST", `${path}/pullrequests/${input.number}/comments`, {
          content: { raw: input.body },
        }).pipe(Effect.asVoid),
      );
    }),

    updateComment: Effect.fn("BitbucketPullRequestApi.updateComment")(function (input: {
      readonly repository: string;
      readonly number: number;
      readonly commentId: string;
      readonly body: string;
    }) {
      return deps.withRepository(input.repository, (path) =>
        sendJson(
          "PUT",
          `${path}/pullrequests/${input.number}/comments/${encodeURIComponent(input.commentId)}`,
          { content: { raw: input.body } },
        ).pipe(Effect.asVoid),
      );
    }),

    submitReview: Effect.fn("BitbucketPullRequestApi.submitReview")(function (input: {
      readonly repository: string;
      readonly number: number;
      readonly verdict: PullRequestReviewVerdict;
      readonly body: string;
      readonly comments: ReadonlyArray<PullRequestReviewCommentDraft>;
    }) {
      return submitBitbucketReview(deps, input);
    }),

    replyToComment: Effect.fn("BitbucketPullRequestApi.replyToComment")(function (input: {
      readonly repository: string;
      readonly number: number;
      readonly commentId: string;
      readonly body: string;
    }) {
      return deps.withRepository(input.repository, (path) =>
        sendJson("POST", `${path}/pullrequests/${input.number}/comments`, {
          content: { raw: input.body },
          parent: { id: Number(input.commentId) },
        }).pipe(Effect.asVoid),
      );
    }),

    setCommentResolution: Effect.fn("BitbucketPullRequestApi.setCommentResolution")(
      function (input: {
        readonly repository: string;
        readonly number: number;
        readonly commentId: string;
        readonly resolved: boolean;
      }) {
        return deps.withRepository(input.repository, (path) =>
          sendJson(
            input.resolved ? "POST" : "DELETE",
            `${path}/pullrequests/${input.number}/comments/${encodeURIComponent(input.commentId)}/resolve`,
          ).pipe(Effect.asVoid),
        );
      },
    ),
  };
}
