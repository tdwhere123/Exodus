import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import {
  PullRequestOperationError,
  type PullRequestAction,
  type PullRequestActionInput,
  type PullRequestCommentInput,
  type PullRequestCommentUpdateInput,
  type PullRequestLabelChangeInput,
  type PullRequestReactionInput,
  type PullRequestRef,
  type PullRequestReviewerCandidatesInput,
  type PullRequestReviewerRequestInput,
  type PullRequestReviewVerdict,
  type PullRequestSubmitReviewInput,
  type PullRequestSummary,
  type PullRequestThreadReplyInput,
  type PullRequestThreadResolutionInput,
  type PullRequestUpdateInput,
  type PullRequestViewerPermissions,
} from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ServerSettings from "../../../../../host/settings/serverSettings.ts";
import type {
  ProviderChangeRequestDetail,
  ProviderChangeRequestSummary,
  PullRequestProviderError,
} from "@exodus/source-control-core/server/PullRequestProvider";
import type { PullRequestReadCache } from "../PullRequestReadCache.ts";
import { isHeadSha, observeRead } from "./PullRequestServiceShared.ts";
import {
  type PullRequestError,
  type PullRequestMergeEvent,
  type SupportedProject,
} from "../pullRequestTypes.ts";

const VERDICT_LABELS: Record<PullRequestReviewVerdict, string> = {
  comment: "review",
  approve: "approve",
  "request-changes": "request changes on",
};

const ACTION_ACCESS_REFUSALS: Record<PullRequestAction, string> = {
  merge: "You need write access on this repository to merge.",
  ready:
    "You need write access on this repository, or to have opened this change request, to mark it ready for review.",
  draft:
    "You need write access on this repository, or to have opened this change request, to return it to a draft.",
  close:
    "You need write access on this repository, or to have opened this change request, to close it.",
  "update-branch":
    "You need write access on this repository, or to have opened this change request, to update its branch.",
  reopen:
    "You need write access on this repository, or to have opened this change request, to reopen it.",
  "enable-auto-merge":
    "Auto-merge needs write access on this repository, and the repository has to allow it.",
  "disable-auto-merge":
    "You need write access on this repository to stop it being merged for you once it is ready.",
  revert: "You need write access on this repository to open a revert pull request.",
  "delete-branch": "You need write access on the source repository to delete its branch.",
  "approve-workflows":
    "You need write access on this repository to approve workflows from a fork pull request.",
};

const REVIEWER_REQUEST_REFUSAL = "You need write access on this repository to ask for a review.";
const LABEL_CHANGE_REFUSAL = "You need triage access on this repository to change its labels.";

type ActionOutcome = {
  readonly repository: string;
  readonly summary: PullRequestSummary | undefined;
};

const runActionError = (detail: string) =>
  new PullRequestOperationError({ operation: "runAction", detail });

const refuseUnsupportedAction = (
  project: SupportedProject,
  input: PullRequestActionInput,
): Effect.Effect<void, PullRequestError> => {
  if (input.action === "delete-branch" && project.api.capabilities.deleteBranch !== true) {
    return Effect.fail(runActionError("This host cannot delete a change request's source branch."));
  }
  if (
    input.stackNumber !== undefined &&
    (project.api.capabilities.stackActions !== true ||
      !["merge", "update-branch"].includes(input.action) ||
      input.expectedStackHeads === undefined ||
      (input.action === "update-branch" && input.updateMethod !== "rebase"))
  ) {
    return Effect.fail(
      runActionError("This stack action is not supported or has no expected head revision."),
    );
  }
  if (!project.api.capabilities.actions.includes(input.action)) {
    return Effect.fail(runActionError(`This host cannot ${input.action} a change request.`));
  }
  if (
    input.mergeMethod !== undefined &&
    !project.api.capabilities.mergeMethods.includes(input.mergeMethod)
  ) {
    return Effect.fail(
      runActionError(`This host cannot merge with the ${input.mergeMethod} strategy.`),
    );
  }
  if (
    input.updateMethod !== undefined &&
    !(project.api.capabilities.updateMethods ?? []).includes(input.updateMethod)
  ) {
    return Effect.fail(runActionError(`This host cannot update a branch by ${input.updateMethod}.`));
  }
  return Effect.void;
};

const pinExpectedHead = (
  project: SupportedProject,
  input: PullRequestActionInput,
  toPullRequestError: (operation: string) => (error: PullRequestProviderError) => PullRequestError,
): Effect.Effect<string | undefined, PullRequestError> => {
  const expected = input.expectedHeadSha;
  if (expected === undefined) return Effect.undefined;
  return project.api
    .getChangeRequest({
      cwd: project.project.workspaceRoot,
      repository: project.repository,
      host: project.host,
      number: input.number,
    })
    .pipe(
      Effect.mapError(toPullRequestError("runAction")),
      Effect.flatMap((current) =>
        typeof current.headSha === "string" && isHeadSha(current.headSha, expected)
          ? Effect.succeed(current.headSha)
          : Effect.fail(
              runActionError(
                `The head is now ${current.headSha ?? "unknown"}, not ${expected}. Review the new commits first.`,
              ),
            ),
      ),
    );
};

type MergeDeps = {
  readonly requireProject: (ref: PullRequestRef) => Effect.Effect<SupportedProject, PullRequestError>;
  readonly viewerPermissionsOf: (
    project: SupportedProject,
    ref: PullRequestRef,
    operation: string,
    includeUpdateBranch?: boolean,
  ) => Effect.Effect<PullRequestViewerPermissions, PullRequestError>;
  readonly toPullRequestError: (
    operation: string,
  ) => (error: PullRequestProviderError) => PullRequestError;
  readonly toSummary: (
    project: SupportedProject,
    changeRequest: ProviderChangeRequestSummary | ProviderChangeRequestDetail,
    observedAt: number,
    reply?: boolean,
  ) => PullRequestSummary;
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
  readonly refreshAfterTurn: (
    projectId: import("@exodus/contracts/protocol/identity").ProjectId,
    options?: { readonly pushed?: boolean },
  ) => Effect.Effect<void>;
  readonly canonicalRef: <I extends PullRequestRef>(input: I) => Effect.Effect<I, PullRequestError>;
  readonly readCache: PullRequestReadCache["Service"];
  readonly refScope: (ref: PullRequestRef) => string;
  readonly bumpRefEpoch: (ref: PullRequestRef) => void;
  readonly bumpListingsEpoch: () => number;
  readonly pullRequestRefreshes: SubscriptionRef.SubscriptionRef<number>;
  readonly mergedPullRequests: PubSub.PubSub<PullRequestMergeEvent>;
  readonly summaryUncached: (input: PullRequestRef) => Effect.Effect<PullRequestSummary, PullRequestError>;
};

const executeProviderAction = (
  deps: MergeDeps,
  project: SupportedProject,
  input: PullRequestActionInput,
  expectedHeadSha: string | undefined,
  removeAgentCreditsOnMerge: boolean,
): Effect.Effect<ActionOutcome, PullRequestError> =>
  project.api
    .runAction({
      cwd: project.project.workspaceRoot,
      repository: project.repository,
      host: project.host,
      number: input.number,
      action: input.action,
      ...(removeAgentCreditsOnMerge ? { removeAgentCreditsOnMerge: true } : {}),
      ...(input.stackNumber === undefined ? {} : { stackNumber: input.stackNumber }),
      ...(input.expectedStackHeads === undefined
        ? {}
        : { expectedStackHeads: input.expectedStackHeads }),
      ...(expectedHeadSha === undefined ? {} : { expectedHeadSha }),
      ...(input.mergeMethod === undefined ? {} : { mergeMethod: input.mergeMethod }),
      ...(input.updateMethod === undefined ? {} : { updateMethod: input.updateMethod }),
    })
    .pipe(
      Effect.ensuring(
        input.stackNumber === undefined ? Effect.void : deps.refreshAfterTurn(project.project.id),
      ),
      Effect.mapError(deps.toPullRequestError("runAction")),
      observeRead,
      Effect.map(({ value, observedAt }) => ({
        repository:
          project.repositoryKey !== null ? input.repository.trim() : project.repository,
        summary:
          value === undefined || input.stackNumber !== undefined
            ? undefined
            : deps.toSummary(project, value, observedAt, true),
      })),
    );

const authorizedAction = (
  deps: MergeDeps,
  project: SupportedProject,
  input: PullRequestActionInput,
): Effect.Effect<ActionOutcome, PullRequestError> =>
  deps.viewerPermissionsOf(project, input, "runAction", input.action === "update-branch").pipe(
    Effect.flatMap((viewer) => {
      const stackRebase = input.stackNumber !== undefined && input.action === "update-branch";
      if (stackRebase ? viewer.stackRebase !== true : !viewer.actions.includes(input.action)) {
        return Effect.fail(runActionError(ACTION_ACCESS_REFUSALS[input.action]));
      }
      if (
        !stackRebase &&
        input.updateMethod !== undefined &&
        !(viewer.updateMethods ?? []).includes(input.updateMethod)
      ) {
        return Effect.fail(runActionError(ACTION_ACCESS_REFUSALS["update-branch"]));
      }
      const mergeSettings =
        project.api.mergeMessageRewrite !== undefined &&
        input.stackNumber === undefined &&
        (input.action === "merge" || input.action === "enable-auto-merge")
          ? deps.serverSettings.getSettings.pipe(
              Effect.map(
                (settings) =>
                  resolveProjectSettings(settings, project.project.id).settings
                    .removeAgentCreditsOnMerge,
              ),
              Effect.mapError(() => runActionError("Could not read merge settings.")),
            )
          : Effect.succeed(false);
      return pinExpectedHead(project, input, deps.toPullRequestError).pipe(
        Effect.flatMap((expectedHeadSha) =>
          Effect.map(mergeSettings, (removeAgentCreditsOnMerge) => ({
            expectedHeadSha,
            removeAgentCreditsOnMerge,
          })),
        ),
        Effect.flatMap(({ expectedHeadSha, removeAgentCreditsOnMerge }) =>
          executeProviderAction(deps, project, input, expectedHeadSha, removeAgentCreditsOnMerge),
        ),
      );
    }),
  );

const runActionOnProject = (
  deps: MergeDeps,
  project: SupportedProject,
  input: PullRequestActionInput,
): Effect.Effect<ActionOutcome, PullRequestError> => {
  const operation = authorizedAction(deps, project, input);
  return input.action === "delete-branch" && project.api.withVerifiedCredential !== undefined
    ? project.api
        .withVerifiedCredential(
          {
            cwd: project.project.workspaceRoot,
            host: project.host,
            repository: project.repository,
          },
          () => operation.pipe(Effect.result),
        )
        .pipe(Effect.mapError(deps.toPullRequestError("runAction")), Effect.flatMap(Effect.fromResult))
    : operation;
};

export const pullRequestMergeInput = Context.Reference<MergeDeps>(
  "@exodus/server/workspace/source-control/pull-request/core/service/PullRequestMerge/input",
  { defaultValue: () => { throw new Error("PullRequestMerge input missing"); } },
);

export const makePullRequestMerge = Effect.gen(function* () {
    const deps = yield* pullRequestMergeInput;
    const runAction = (input: PullRequestActionInput) =>
      deps.requireProject(input).pipe(
        Effect.flatMap((project) =>
          refuseUnsupportedAction(project, input).pipe(
            Effect.andThen(runActionOnProject(deps, project, input)),
          ),
        ),
      );

    const runActionAndInvalidate = Effect.fn("PullRequestService.runActionAndInvalidate")(
      function* (input: PullRequestActionInput) {
        const ref = yield* deps.canonicalRef(input);
        yield* deps.readCache.invalidate(deps.refScope(ref));
        const { repository, summary } = yield* runAction(input).pipe(
          Effect.ensuring(deps.readCache.invalidate(deps.refScope(ref))),
        );
        deps.bumpRefEpoch({ ...ref, repository });
        const listingsEpoch = deps.bumpListingsEpoch();
        yield* SubscriptionRef.set(deps.pullRequestRefreshes, listingsEpoch);
        if (input.action === "merge") {
          yield* confirmMerge(deps, input, repository, summary);
        }
        return input.replyWithSummary === true ? summary : undefined;
      },
    );

    return {
      runAction: runActionAndInvalidate,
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
    };
  });

const confirmMerge = Effect.fn("PullRequestService.confirmMerge")(function* (
  deps: MergeDeps,
  input: PullRequestActionInput,
  repository: string,
  summary: PullRequestSummary | undefined,
) {
  const merged = summary?.state === "merged" ? summary : null;
  const confirmed =
    merged?.mergedAt != null
      ? merged
      : yield* deps.summaryUncached({ ...input, repository }).pipe(
          Effect.map((reread) => (reread.state === "merged" ? reread : merged)),
          Effect.catch((error) =>
            Effect.logWarning("failed to confirm pull request merge", { error }).pipe(
              Effect.as(merged),
            ),
          ),
        );
  if (confirmed?.state === "merged") {
    yield* PubSub.publish(deps.mergedPullRequests, {
      projectId: input.projectId,
      repository,
      number: input.number,
      mergedAt: confirmed.mergedAt ?? DateTime.formatIso(yield* DateTime.now),
    });
  }
});

const makeComment = (deps: MergeDeps) => (input: PullRequestCommentInput) =>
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

const makeUpdate = (deps: MergeDeps) => (input: PullRequestUpdateInput) =>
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

const makeUpdateComment = (deps: MergeDeps) => (input: PullRequestCommentUpdateInput) =>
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

const makeSubmitReview = (deps: MergeDeps) => (input: PullRequestSubmitReviewInput) =>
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

const makeReplyToThread = (deps: MergeDeps) => (input: PullRequestThreadReplyInput) =>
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

const makeSetThreadResolution = (deps: MergeDeps) => (input: PullRequestThreadResolutionInput) =>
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

const makeSetReaction = (deps: MergeDeps) => (input: PullRequestReactionInput) =>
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

const makeReviewerCandidates = (deps: MergeDeps) => (input: PullRequestReviewerCandidatesInput) =>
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

const makeRequestReviewers = (deps: MergeDeps) => (input: PullRequestReviewerRequestInput) =>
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

const makeLabelCandidates = (deps: MergeDeps) => (input: PullRequestRef) =>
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

const makeSetLabels = (deps: MergeDeps) => (input: PullRequestLabelChangeInput) =>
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
