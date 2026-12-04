import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import {
  PullRequestOperationError,
  type PullRequestActionInput,
  type PullRequestDetail,
  type PullRequestMergeMethod,
  type PullRequestRef,
  type PullRequestSubmitReviewInput,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";

import type { createPullRequestRouter } from "./pullRequestRouting.ts";

export function pullRequestReference(input: PullRequestRef): PullRequestRef {
  const { projectId, host, repository, number, expectedAccountId } = input;
  return {
    projectId,
    ...(host === undefined ? {} : { host }),
    repository,
    number,
    ...(expectedAccountId === undefined ? {} : { expectedAccountId }),
  };
}

export function preparePullRequestMutations(
  routedRequest: ReturnType<typeof createPullRequestRouter>,
) {
  const runAction = Effect.fn("PullRequests.runAction")(function* (
    input: PullRequestActionInput & {
      readonly resolveMergeMethod?: (detail: PullRequestDetail) => PullRequestMergeMethod;
    },
  ) {
    const { resolveMergeMethod, ...actionInput } = input;
    let preparedInput = actionInput;
    if (actionInput.action === "merge" && resolveMergeMethod !== undefined) {
      const reference = { ...pullRequestReference(actionInput), allowStale: false };
      const detail = yield* routedRequest(WS_METHODS.pullRequestsDetail, reference);
      if (
        detail.state !== "open" ||
        detail.isDraft ||
        !detail.capabilities.actions.includes("merge") ||
        !detail.viewerPermissions.actions.includes("merge")
      ) {
        return yield* new PullRequestOperationError({
          operation: "runAction",
          detail: "This pull request cannot be merged.",
        });
      }
      if (detail.capabilities.stackActions) {
        const stack = yield* routedRequest(WS_METHODS.pullRequestsStack, reference);
        if (stack !== null) {
          return yield* new PullRequestOperationError({
            operation: "runAction",
            detail: "Open this pull request to merge its stack.",
          });
        }
      }
      const mergeMethod = yield* Effect.try({
        try: () => resolveMergeMethod(detail),
        catch: (cause) =>
          new PullRequestOperationError({
            operation: "runAction",
            detail: cause instanceof Error ? cause.message : "Could not choose a merge method.",
          }),
      });
      preparedInput = { ...actionInput, mergeMethod };
    }
    return yield* routedRequest(WS_METHODS.pullRequestsRunAction, {
      ...preparedInput,
      replyWithSummary: true,
    });
  });
  const submitReview = Effect.fn("PullRequests.submitReview")(function* ({
    expectedHeadSha,
    ...input
  }: PullRequestSubmitReviewInput & { readonly expectedHeadSha?: string }) {
    if (expectedHeadSha !== undefined) {
      const detail = yield* routedRequest(WS_METHODS.pullRequestsDetail, {
        ...pullRequestReference(input),
        allowStale: false,
      });
      if (detail.headSha !== expectedHeadSha) {
        return yield* new PullRequestOperationError({
          operation: "submitReview",
          detail: "The pull request has new commits. Review the updated diff before submitting.",
        });
      }
    }
    return yield* routedRequest(WS_METHODS.pullRequestsSubmitReview, input);
  });
  return { runAction, submitReview };
}
