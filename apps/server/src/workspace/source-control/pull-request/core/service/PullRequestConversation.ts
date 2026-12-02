import {
  PullRequestOperationError,
  type PullRequestCommentInput,
  type PullRequestCommentUpdateInput,
  type PullRequestLabelChangeInput,
  type PullRequestReactionInput,
  type PullRequestRef,
  type PullRequestReviewerCandidatesInput,
  type PullRequestReviewerRequestInput,
  type PullRequestReviewVerdict,
  type PullRequestSubmitReviewInput,
  type PullRequestThreadReplyInput,
  type PullRequestThreadResolutionInput,
  type PullRequestUpdateInput,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import type { MergeDeps } from "./PullRequestMerge.ts";

const VERDICT_LABELS: Record<PullRequestReviewVerdict, string> = {
  comment: "review",
  approve: "approve",
  "request-changes": "request changes on",
};

const REVIEWER_REQUEST_REFUSAL = "You need write access on this repository to ask for a review.";
const LABEL_CHANGE_REFUSAL = "You need triage access on this repository to change its labels.";

export const makeComment = (deps: MergeDeps) => (input: PullRequestCommentInput) =>
  (input.body.trim().length === 0
    ? Effect.fail(
        new PullRequestOperationError({
          operation: "comment",
          detail: "A comment cannot be empty.",
        }),
      )
    : deps.requireProject(input)
  ).pipe(
    Effect.flatMap((project) => {
      if (!project.api.capabilities.comment) {
        return Effect.fail(
          new PullRequestOperationError({
            operation: "comment",
            detail: "This host cannot post a comment on a change request.",
          }),
        );
      }
      return deps.viewerPermissionsOf(project, input, "comment").pipe(
        Effect.flatMap((viewer) => {
          if (!viewer.comment) {
            return Effect.fail(
              new PullRequestOperationError({
                operation: "comment",
                detail: "You need write access on this repository to comment on a change request.",
              }),
            );
          }
          return project.api
            .comment({
              cwd: project.project.workspaceRoot,
              repository: project.repository,
              host: project.host,
              number: input.number,
              body: input.body,
            })
            .pipe(Effect.mapError(deps.toPullRequestError("comment")));
        }),
      );
    }),
  );

export const makeUpdate = (deps: MergeDeps) => (input: PullRequestUpdateInput) =>
  deps.requireProject(input).pipe(
    Effect.flatMap((project) => {
      const rewrite = project.api.updateChangeRequest;
      if (project.api.capabilities.edit?.changeRequest !== true || rewrite === undefined) {
        return Effect.fail(
          new PullRequestOperationError({
            operation: "update",
            detail: "This host cannot rewrite a change request.",
          }),
        );
      }
      if (
        input.maintainerCanModify !== undefined &&
        project.api.capabilities.edit?.maintainerEdits !== true
      ) {
        return Effect.fail(
          new PullRequestOperationError({
            operation: "update",
            detail: "This host does not support maintainer edits.",
          }),
        );
      }
      if (
        input.title === undefined &&
        input.body === undefined &&
        input.maintainerCanModify === undefined
      ) {
        return Effect.fail(
          new PullRequestOperationError({
            operation: "update",
            detail: "Nothing was changed.",
          }),
        );
      }
      return rewrite({
        cwd: project.project.workspaceRoot,
        repository: project.repository,
        host: project.host,
        number: input.number,
        ...(input.maintainerCanModify === undefined
          ? {}
          : { maintainerCanModify: input.maintainerCanModify }),
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.body === undefined ? {} : { body: input.body }),
      }).pipe(Effect.mapError(deps.toPullRequestError("update")));
    }),
  );

export const makeUpdateComment = (deps: MergeDeps) => (input: PullRequestCommentUpdateInput) =>
  (input.body.trim().length === 0
    ? Effect.fail(
        new PullRequestOperationError({
          operation: "updateComment",
          detail: "A comment cannot be empty.",
        }),
      )
    : deps.requireProject(input)
  ).pipe(
    Effect.flatMap((project) => {
      const rewrite = project.api.updateComment;
      if (project.api.capabilities.edit?.comment !== true || rewrite === undefined) {
        return Effect.fail(
          new PullRequestOperationError({
            operation: "updateComment",
            detail: "This host cannot rewrite a comment.",
          }),
        );
      }
      return rewrite({
        cwd: project.project.workspaceRoot,
        repository: project.repository,
        host: project.host,
        number: input.number,
        commentId: input.commentId,
        kind: input.kind,
        body: input.body,
      }).pipe(Effect.mapError(deps.toPullRequestError("updateComment")));
    }),
  );

export const makeSubmitReview = (deps: MergeDeps) => (input: PullRequestSubmitReviewInput) =>
  deps.requireProject(input).pipe(
    Effect.flatMap((project) => {
      const review = project.api.capabilities.review;
      const refuse = (detail: string) =>
        Effect.fail(new PullRequestOperationError({ operation: "submitReview", detail }));
      if (!review.verdicts.includes(input.verdict)) {
        return refuse(`This host cannot ${VERDICT_LABELS[input.verdict]} a change request.`);
      }
      if (input.comments.length > 0 && !review.inlineComment) {
        return refuse("This host cannot comment on a line of a change request.");
      }
      if (
        input.verdict !== "approve" &&
        input.body.trim().length === 0 &&
        input.comments.length === 0
      ) {
        return refuse("A review needs a summary or at least one comment.");
      }
      return deps.viewerPermissionsOf(project, input, "submitReview").pipe(
        Effect.flatMap((viewer) => {
          if (!viewer.verdicts.includes(input.verdict)) {
            return refuse(
              `You need write access on this repository to ${VERDICT_LABELS[input.verdict]} a change request.`,
            );
          }
          if (input.comments.length > 0 && !viewer.comment) {
            return refuse(
              "You need write access on this repository to comment on a line of a change request.",
            );
          }
          return project.api
            .submitReview({
              cwd: project.project.workspaceRoot,
              repository: project.repository,
              host: project.host,
              number: input.number,
              verdict: input.verdict,
              body: input.body,
              comments: input.comments,
            })
            .pipe(Effect.mapError(deps.toPullRequestError("submitReview")));
        }),
      );
    }),
  );

export const makeReplyToThread = (deps: MergeDeps) => (input: PullRequestThreadReplyInput) =>
  (input.body.trim().length === 0
    ? Effect.fail(
        new PullRequestOperationError({
          operation: "replyToThread",
          detail: "A reply cannot be empty.",
        }),
      )
    : deps.requireProject(input)
  ).pipe(
    Effect.flatMap((project) => {
      if (!project.api.capabilities.review.reply) {
        return Effect.fail(
          new PullRequestOperationError({
            operation: "replyToThread",
            detail: "This host cannot reply to a review conversation.",
          }),
        );
      }
      return deps.viewerPermissionsOf(project, input, "replyToThread").pipe(
        Effect.flatMap((viewer) => {
          if (!viewer.comment) {
            return Effect.fail(
              new PullRequestOperationError({
                operation: "replyToThread",
                detail:
                  "You need write access on this repository to reply to a review conversation.",
              }),
            );
          }
          return project.api
            .replyToThread({
              cwd: project.project.workspaceRoot,
              repository: project.repository,
              host: project.host,
              number: input.number,
              threadId: input.threadId,
              body: input.body,
            })
            .pipe(Effect.mapError(deps.toPullRequestError("replyToThread")));
        }),
      );
    }),
  );

export const makeSetThreadResolution =
  (deps: MergeDeps) => (input: PullRequestThreadResolutionInput) =>
    deps.requireProject(input).pipe(
      Effect.flatMap((project) => {
        if (!project.api.capabilities.review.resolve) {
          return Effect.fail(
            new PullRequestOperationError({
              operation: "setThreadResolution",
              detail: "This host cannot resolve a review conversation.",
            }),
          );
        }
        return deps.viewerPermissionsOf(project, input, "setThreadResolution").pipe(
          Effect.flatMap((viewer) => {
            if (!viewer.resolve) {
              return Effect.fail(
                new PullRequestOperationError({
                  operation: "setThreadResolution",
                  detail:
                    "You need write access on this repository, or to have opened this change request, to resolve a review conversation.",
                }),
              );
            }
            return project.api
              .setThreadResolution({
                cwd: project.project.workspaceRoot,
                repository: project.repository,
                host: project.host,
                number: input.number,
                threadId: input.threadId,
                resolved: input.resolved,
              })
              .pipe(Effect.mapError(deps.toPullRequestError("setThreadResolution")));
          }),
        );
      }),
    );

export const makeSetReaction = (deps: MergeDeps) => (input: PullRequestReactionInput) =>
  deps.requireProject(input).pipe(
    Effect.flatMap((project) => {
      if (project.api.capabilities.reactions !== true) {
        return Effect.fail(
          new PullRequestOperationError({
            operation: "setReaction",
            detail: "This host has no reactions.",
          }),
        );
      }
      return project.api
        .setReaction({
          cwd: project.project.workspaceRoot,
          repository: project.repository,
          host: project.host,
          number: input.number,
          ...(input.subjectId === undefined ? {} : { subjectId: input.subjectId }),
          content: input.content,
          reacted: input.reacted,
        })
        .pipe(Effect.mapError(deps.toPullRequestError("setReaction")));
    }),
  );

export const makeReviewerCandidates =
  (deps: MergeDeps) => (input: PullRequestReviewerCandidatesInput) =>
    deps.requireProject(input).pipe(
      Effect.flatMap((project) => {
        if (!project.api.capabilities.reviewers.listCandidates) {
          return Effect.fail(
            new PullRequestOperationError({
              operation: "reviewerCandidates",
              detail: "This host cannot say who may review a change request.",
            }),
          );
        }
        return deps.viewerPermissionsOf(project, input, "reviewerCandidates").pipe(
          Effect.flatMap((viewer) =>
            viewer.requestReviewers
              ? project.api
                  .listReviewerCandidates({
                    cwd: project.project.workspaceRoot,
                    repository: project.repository,
                    host: project.host,
                    number: input.number,
                    query: input.query,
                  })
                  .pipe(Effect.mapError(deps.toPullRequestError("reviewerCandidates")))
              : Effect.fail(
                  new PullRequestOperationError({
                    operation: "reviewerCandidates",
                    detail: REVIEWER_REQUEST_REFUSAL,
                  }),
                ),
          ),
        );
      }),
    );

export const makeRequestReviewers = (deps: MergeDeps) => (input: PullRequestReviewerRequestInput) =>
  deps.requireProject(input).pipe(
    Effect.flatMap((project) => {
      if (!project.api.capabilities.reviewers.request) {
        return Effect.fail(
          new PullRequestOperationError({
            operation: "requestReviewers",
            detail: "This host cannot ask somebody for a review.",
          }),
        );
      }
      return deps.viewerPermissionsOf(project, input, "requestReviewers").pipe(
        Effect.flatMap((viewer) => {
          if (!viewer.requestReviewers) {
            return Effect.fail(
              new PullRequestOperationError({
                operation: "requestReviewers",
                detail: REVIEWER_REQUEST_REFUSAL,
              }),
            );
          }
          return project.api
            .setReviewerRequest({
              cwd: project.project.workspaceRoot,
              repository: project.repository,
              host: project.host,
              number: input.number,
              reviewers: input.reviewers,
              requested: input.requested,
            })
            .pipe(Effect.mapError(deps.toPullRequestError("requestReviewers")));
        }),
      );
    }),
  );

export const makeLabelCandidates = (deps: MergeDeps) => (input: PullRequestRef) =>
  deps.requireProject(input).pipe(
    Effect.flatMap((project) => {
      const list = project.api.listLabelCandidates;
      if (project.api.capabilities.labels !== true || list === undefined) {
        return Effect.fail(
          new PullRequestOperationError({
            operation: "labelCandidates",
            detail: "This host cannot change the labels on a change request.",
          }),
        );
      }
      return deps.viewerPermissionsOf(project, input, "labelCandidates").pipe(
        Effect.flatMap((viewer) =>
          viewer.labels === false
            ? Effect.fail(
                new PullRequestOperationError({
                  operation: "labelCandidates",
                  detail: LABEL_CHANGE_REFUSAL,
                }),
              )
            : list({
                cwd: project.project.workspaceRoot,
                repository: project.repository,
                host: project.host,
                number: input.number,
              }).pipe(Effect.mapError(deps.toPullRequestError("labelCandidates"))),
        ),
      );
    }),
  );

export const makeSetLabels = (deps: MergeDeps) => (input: PullRequestLabelChangeInput) =>
  deps.requireProject(input).pipe(
    Effect.flatMap((project) => {
      const change = project.api.setLabels;
      if (project.api.capabilities.labels !== true || change === undefined) {
        return Effect.fail(
          new PullRequestOperationError({
            operation: "setLabels",
            detail: "This host cannot change the labels on a change request.",
          }),
        );
      }
      return deps.viewerPermissionsOf(project, input, "setLabels").pipe(
        Effect.flatMap((viewer) =>
          viewer.labels === false
            ? Effect.fail(
                new PullRequestOperationError({
                  operation: "setLabels",
                  detail: LABEL_CHANGE_REFUSAL,
                }),
              )
            : change({
                cwd: project.project.workspaceRoot,
                repository: project.repository,
                host: project.host,
                number: input.number,
                labels: input.labels,
                applied: input.applied,
              }).pipe(Effect.mapError(deps.toPullRequestError("setLabels"))),
        ),
      );
    }),
  );

export const makePullRequestConversation = (deps: MergeDeps) => ({
  comment: makeComment(deps),
  update: makeUpdate(deps),
  updateComment: makeUpdateComment(deps),
  submitReview: makeSubmitReview(deps),
  replyToThread: makeReplyToThread(deps),
  setThreadResolution: makeSetThreadResolution(deps),
  setReaction: makeSetReaction(deps),
  reviewerCandidates: makeReviewerCandidates(deps),
  requestReviewers: makeRequestReviewers(deps),
  labelCandidates: makeLabelCandidates(deps),
  setLabels: makeSetLabels(deps),
});
