import {
  PullRequestOperationError,
  PullRequestStack,
  type PullRequestActivity,
  type PullRequestDetail,
  type PullRequestRef,
  type PullRequestSummary,
  type PullRequestThreadCommentsInput,
  type PullRequestThreadCommentsResult,
} from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type {
  ProviderChangeRequestDetail,
  ProviderChangeRequestSummary,
} from "@exodus/source-control-core/server/PullRequestProvider";
import { observeRead, previewFields } from "./PullRequestServiceShared.ts";
import type { PullRequestError, SupportedProject } from "../pullRequestTypes.ts";
import type { PullRequestProviderError } from "@exodus/source-control-core/server/PullRequestProvider";

export const toSummary = (
  project: SupportedProject,
  changeRequest: ProviderChangeRequestSummary | ProviderChangeRequestDetail,
  observedAt: number,
  reply = false,
): PullRequestSummary => ({
  provider: project.api.kind,
  projectId: project.project.id,
  repository: project.repository,
  number: changeRequest.number,
  title: changeRequest.title,
  url: changeRequest.url,
  state: changeRequest.state,
  headBranch: changeRequest.headBranch,
  baseBranch: changeRequest.baseBranch,
  ...(changeRequest.closedAt === undefined && reply
    ? {}
    : { closedAt: changeRequest.closedAt ?? null }),
  ...(changeRequest.mergedAt === undefined && reply
    ? {}
    : { mergedAt: changeRequest.mergedAt ?? null }),
  updatedAt: changeRequest.updatedAt,
  observedAt,
  ...(changeRequest.isDraft === undefined ? {} : { isDraft: changeRequest.isDraft }),
  ...(changeRequest.author === undefined ? {} : { author: changeRequest.author }),
  ...(changeRequest.additions === undefined ? {} : { additions: changeRequest.additions }),
  ...(changeRequest.deletions === undefined ? {} : { deletions: changeRequest.deletions }),
  ...(changeRequest.changedFiles === undefined ? {} : { changedFiles: changeRequest.changedFiles }),
  ...(changeRequest.reviewDecision === undefined
    ? {}
    : { reviewDecision: changeRequest.reviewDecision }),
  ...(changeRequest.checksState === undefined ? {} : { checksState: changeRequest.checksState }),
  ...(changeRequest.mergeability === undefined ? {} : { mergeability: changeRequest.mergeability }),
  ...(changeRequest.rebaseRequired === undefined
    ? {}
    : { rebaseRequired: changeRequest.rebaseRequired }),
  ...(changeRequest.stack === undefined ? {} : { stack: changeRequest.stack }),
  ...(changeRequest.headSha?.trim() ? { headSha: changeRequest.headSha.trim() } : {}),
  ...(changeRequest.autoMergeEnabled === undefined
    ? {}
    : { autoMergeEnabled: changeRequest.autoMergeEnabled }),
  ...(changeRequest.autoMergeMethod === undefined
    ? {}
    : { autoMergeMethod: changeRequest.autoMergeMethod }),
});

export type PullRequestReadsInput = {
  readonly requireProject: (
    ref: PullRequestRef,
  ) => Effect.Effect<SupportedProject, PullRequestError>;
  readonly viewerOf: (project: SupportedProject) => Effect.Effect<string | null>;
  readonly toPullRequestError: (
    operation: string,
  ) => (error: PullRequestProviderError) => PullRequestError;
};

export const pullRequestReadsInput = Context.Reference<PullRequestReadsInput>(
  "@exodus/server/workspace/source-control/pull-request/core/service/PullRequestReads/input",
  {
    defaultValue: () => {
      throw new Error("PullRequestReads input missing");
    },
  },
);

export const makeUncachedReads = Effect.gen(function* () {
  const { requireProject, viewerOf, toPullRequestError } = yield* pullRequestReadsInput;
  const summaryUncached = (ref: PullRequestRef) =>
    requireProject(ref).pipe(
      Effect.flatMap((project) => {
        const providerInput = {
          cwd: project.project.workspaceRoot,
          repository: project.repository,
          host: project.host,
          number: ref.number,
        };
        const read: Effect.Effect<
          ProviderChangeRequestSummary | ProviderChangeRequestDetail,
          PullRequestProviderError
        > =
          project.api.getChangeRequestSummary === undefined
            ? project.api.getChangeRequest(providerInput)
            : project.api.getChangeRequestSummary(providerInput);
        return read.pipe(
          Effect.mapError(toPullRequestError("summary")),
          observeRead,
          Effect.map(({ value, observedAt }) => toSummary(project, value, observedAt)),
        );
      }),
    );

  const stackUncached = (ref: PullRequestRef, options?: { readonly includeDetails?: boolean }) =>
    requireProject(ref).pipe(
      Effect.flatMap((project) => {
        const read = project.api.getChangeRequestStack;
        if (read === undefined) return Effect.succeed(null);
        return read({
          cwd: project.project.workspaceRoot,
          repository: project.repository,
          host: project.host,
          number: ref.number,
          includeDetails: options?.includeDetails !== false,
        }).pipe(
          Effect.mapError(toPullRequestError("stack")),
          Effect.map((stack): PullRequestStack | null =>
            stack === null
              ? null
              : {
                  id: stack.id,
                  number: stack.number,
                  url: stack.url,
                  base: stack.base,
                  layers: stack.layers.map((layer) => ({
                    ...layer,
                    number: layer.number,
                    headBranch: layer.headBranch,
                    state: layer.state,
                  })),
                },
          ),
        );
      }),
    );

  const detailUncached = (ref: PullRequestRef) =>
    requireProject(ref).pipe(
      Effect.flatMap((project) =>
        Effect.all(
          [
            project.api
              .getChangeRequest({
                cwd: project.project.workspaceRoot,
                repository: project.repository,
                host: project.host,
                number: ref.number,
              })
              .pipe(Effect.mapError(toPullRequestError("detail")), observeRead),
            viewerOf(project),
          ],
          { concurrency: 2 },
        ).pipe(
          Effect.map(([{ value, observedAt }, viewer]) =>
            toDetail(project, value, observedAt, viewer),
          ),
        ),
      ),
    );

  const previewUncached = (ref: PullRequestRef) =>
    requireProject(ref).pipe(
      Effect.flatMap((project) =>
        (project.api.getChangeRequestPreview ?? project.api.getChangeRequest)({
          cwd: project.project.workspaceRoot,
          repository: project.repository,
          host: project.host,
          number: ref.number,
        }).pipe(
          Effect.mapError(toPullRequestError("preview")),
          Effect.map((value) =>
            previewFields({
              ...value,
              projectId: project.project.id,
              repository: project.repository,
            }),
          ),
        ),
      ),
    );

  const activityUncached = (ref: PullRequestRef) =>
    requireProject(ref).pipe(
      Effect.flatMap((project) =>
        project.api
          .getChangeRequestActivity({
            cwd: project.project.workspaceRoot,
            repository: project.repository,
            host: project.host,
            number: ref.number,
          })
          .pipe(
            Effect.mapError(toPullRequestError("activity")),
            Effect.map((activity): PullRequestActivity => ({
              ...(activity.author === undefined ? {} : { author: activity.author }),
              ...(activity.reviewers === undefined ? {} : { reviewers: activity.reviewers }),
              comments: activity.comments,
              commentCount: activity.commentCount,
              commentsTruncated: activity.commentsTruncated,
              ...(activity.reviewThreadsTruncated === undefined
                ? {}
                : { reviewThreadsTruncated: activity.reviewThreadsTruncated }),
              reviewThreads: activity.reviewThreads,
              ...(activity.overviewThreads === undefined
                ? {}
                : { overviewThreads: activity.overviewThreads }),
              commits: activity.commits,
              ...(activity.reactions === undefined ? {} : { reactions: activity.reactions }),
            })),
          ),
      ),
    );

  const threadComments = (input: PullRequestThreadCommentsInput) =>
    requireProject(input).pipe(
      Effect.flatMap(
        (project): Effect.Effect<PullRequestThreadCommentsResult, PullRequestError> => {
          const read = project.api.getReviewThreadComments;
          if (read === undefined) {
            return Effect.fail(
              new PullRequestOperationError({
                operation: "threadComments",
                detail: "This host does not page review thread comments.",
              }),
            );
          }
          return read({
            cwd: project.project.workspaceRoot,
            repository: project.repository,
            host: project.host,
            number: input.number,
            threadId: input.threadId,
            cursor: input.cursor,
          }).pipe(Effect.mapError(toPullRequestError("threadComments")));
        },
      ),
    );

  return {
    summaryUncached,
    stackUncached,
    detailUncached,
    previewUncached,
    activityUncached,
    threadComments,
    toSummary,
  };
});

const toDetail = (
  project: SupportedProject,
  changeRequest: ProviderChangeRequestDetail,
  observedAt: number,
  viewer: string | null,
): PullRequestDetail => ({
  provider: project.api.kind,
  capabilities: project.api.capabilities,
  projectId: project.project.id,
  projectTitle: project.project.title,
  workspaceRoot: project.project.workspaceRoot,
  repository: project.repository,
  number: changeRequest.number,
  title: changeRequest.title,
  body: changeRequest.body,
  url: changeRequest.url,
  author: changeRequest.author,
  state: changeRequest.state,
  isDraft: changeRequest.isDraft,
  mergeability: changeRequest.mergeability,
  ...(changeRequest.rebaseRequired === undefined
    ? {}
    : { rebaseRequired: changeRequest.rebaseRequired }),
  additions: changeRequest.additions,
  deletions: changeRequest.deletions,
  changedFiles: changeRequest.changedFiles,
  headBranch: changeRequest.headBranch,
  ...(changeRequest.headRepositoryNameWithOwner === undefined
    ? {}
    : { headRepositoryNameWithOwner: changeRequest.headRepositoryNameWithOwner }),
  ...(changeRequest.headSha ? { headSha: changeRequest.headSha } : {}),
  baseBranch: changeRequest.baseBranch,
  createdAt: changeRequest.createdAt,
  updatedAt: changeRequest.updatedAt,
  observedAt,
  mergedAt: changeRequest.mergedAt,
  ...(changeRequest.mergeCommitSha ? { mergeCommitSha: changeRequest.mergeCommitSha } : {}),
  ...(changeRequest.mergedBy ? { mergedBy: changeRequest.mergedBy } : {}),
  closedAt: changeRequest.closedAt,
  reviewers: changeRequest.reviewers,
  labels: changeRequest.labels,
  checks: changeRequest.checks,
  mergeCapabilities: changeRequest.mergeCapabilities,
  viewerPermissions: changeRequest.viewerPermissions,
  ...(viewer === null || viewer.trim().length === 0 ? {} : { viewer }),
  ...(changeRequest.baseComparison === undefined
    ? {}
    : { baseComparison: changeRequest.baseComparison }),
  ...(changeRequest.behindBy === undefined ? {} : { behindBy: changeRequest.behindBy }),
  ...(changeRequest.autoMergeEnabled === undefined
    ? {}
    : { autoMergeEnabled: changeRequest.autoMergeEnabled }),
  ...(changeRequest.autoMergeMethod === undefined
    ? {}
    : { autoMergeMethod: changeRequest.autoMergeMethod }),
  ...(changeRequest.maintainerCanModify === undefined
    ? {}
    : { maintainerCanModify: changeRequest.maintainerCanModify }),
  ...(changeRequest.workflowApprovalsRequired === undefined
    ? {}
    : { workflowApprovalsRequired: changeRequest.workflowApprovalsRequired }),
  ...(changeRequest.mergeQueueRemoval === undefined
    ? {}
    : { mergeQueueRemoval: changeRequest.mergeQueueRemoval }),
  ...(changeRequest.visibility === undefined ? {} : { visibility: changeRequest.visibility }),
});
