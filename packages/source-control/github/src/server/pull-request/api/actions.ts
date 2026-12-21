import { removeAgentCredits } from "@exodus/source-control-core/server/mergeMessage";
import { runGitHubStackAction } from "../../stack/githubStackActions.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient } from "effect/http";
import type { PullRequestAction, PullRequestMergeMethod } from "@exodus/contracts/workspace";
import * as GitHubAppAccess from "../../api/GitHubAppAccess.ts";
import * as GitHubRest from "../../api/GitHubRest.ts";
import * as GitHubRequestPolicy from "../../api/GitHubRequestPolicy.ts";
import {
  ClosePullRequest,
  ConvertPullRequestToDraft,
  DeletePullRequestBranch,
  DisablePullRequestAutoMerge,
  EnablePullRequestAutoMerge,
  MarkPullRequestReadyForReview,
  MergePullRequest,
  ReopenPullRequest,
  RevertPullRequest,
  UpdatePullRequestBranch,
  type PullRequestActionSummary,
} from "../gitHubPullRequestSchemas.ts";
import {
  PullRequestActionState,
  PullRequestBranchToDelete,
  PullRequestMergeMessage,
  PullRequestSourceBranch,
} from "../gitHubPullRequestReviewQueries.ts";
import * as SourceControlHost from "@exodus/source-control-core/server/SourceControlHost";
import { toPullRequestActionSummary, IMMEDIATELY_MERGEABLE } from "../gitHubPullRequestJson.ts";
import {
  GitHubWorkflowApprovalHeadUnavailableError,
  GitHubWorkflowApprovalHeadChangedError,
  GitHubBranchDeletionRefusedError,
  type PullRequestService,
} from "./contracts.ts";
import {
  isDecodeError,
  tolerateMissingPullRef,
  parseRepositorySelector,
  graphql,
  found,
  type Transport,
} from "./transport.ts";

const GRAPHQL_MERGE_METHODS: Partial<
  Record<PullRequestMergeMethod, "MERGE" | "SQUASH" | "REBASE">
> = { merge: "MERGE", squash: "SQUASH", rebase: "REBASE" };

/** The mutation already landed, so a reply that does not decode only loses the summary. */
const actionSummary = <E, R>(
  effect: Effect.Effect<PullRequestActionSummary | null | undefined, E, R>,
) =>
  effect.pipe(
    Effect.map(toPullRequestActionSummary),
    Effect.catchIf(isDecodeError, () => Effect.void),
  );

type ActionInput = Parameters<PullRequestService["runPullRequestAction"]>[0];

type ActionContext = Transport &
  Pick<PullRequestService, "getPullRequestDetail" | "listWorkflowRunsRequiringApproval">;
const deleteBranch = Effect.fn("GitHubPullRequestApi.deleteBranch")(function* (
  { client }: Transport,
  input: ActionInput,
) {
  if (input.stackNumber !== undefined) {
    return yield* new GitHubBranchDeletionRefusedError({
      number: input.number,
      reason: "stack",
    });
  }
  const { owner, name } = parseRepositorySelector(input.repository);
  const target = { ...input, operation: "deletePullRequestBranch" };
  const branch = yield* client
    .execute(PullRequestBranchToDelete, { owner, name, number: input.number })
    .pipe(
      graphql({ ...target, allowReserve: true }),
      Effect.map((result) => result.repository?.pullRequest ?? null),
      Effect.flatMap(found(target)),
    );
  if (branch.state === "OPEN") {
    return yield* new GitHubBranchDeletionRefusedError({
      number: input.number,
      reason: "open-pr",
    });
  }
  const repositoryId = branch.headRepository?.id;
  if (!repositoryId || !branch.headRefName || !branch.headRefOid) {
    return yield* new GitHubBranchDeletionRefusedError({
      number: input.number,
      reason: "source-unavailable",
    });
  }
  if (branch.headRefName === branch.baseRefName) {
    return yield* new GitHubBranchDeletionRefusedError({
      number: input.number,
      reason: "unsafe-branch",
    });
  }
  const ref = `refs/heads/${branch.headRefName}`;
  const source = yield* client
    .execute(PullRequestSourceBranch, { repositoryId, ref })
    .pipe(graphql({ ...target, allowReserve: true }));
  const repository = source.node?.__typename === "Repository" ? source.node : null;
  if (repository === null) {
    return yield* new GitHubBranchDeletionRefusedError({
      number: input.number,
      reason: "source-unavailable",
    });
  }
  if (repository.ref === null) return;
  if (
    repository.defaultBranchRef === null ||
    branch.headRefName === repository.defaultBranchRef.name
  ) {
    return yield* new GitHubBranchDeletionRefusedError({
      number: input.number,
      reason: "unsafe-branch",
    });
  }
  if (repository.ref.target?.oid !== branch.headRefOid) {
    return yield* new GitHubBranchDeletionRefusedError({
      number: input.number,
      reason: "head-changed",
    });
  }
  yield* client
    .execute(DeletePullRequestBranch, {
      input: {
        repositoryId,
        refUpdates: [
          {
            name: ref,
            beforeOid: branch.headRefOid,
            afterOid: "0000000000000000000000000000000000000000",
          },
        ],
      },
    })
    .pipe(graphql(target));
});

function approveWorkflows(
  { api, getPullRequestDetail, listWorkflowRunsRequiringApproval }: ActionContext,
  input: ActionInput,
) {
  const { owner, name } = parseRepositorySelector(input.repository);
  return getPullRequestDetail(input).pipe(
    Effect.flatMap((detail) => {
      if (detail.isCrossRepository !== true) return Effect.void;
      if (detail.headSha == null || detail.headRepositoryOwner == null) {
        return Effect.fail(
          new GitHubWorkflowApprovalHeadUnavailableError({
            cwd: input.cwd,
            number: input.number,
          }),
        );
      }
      const expectedHeadSha = detail.headSha;
      const expectedHeadBranch = detail.headBranch;
      const expectedHeadRepositoryOwner = detail.headRepositoryOwner;
      return listWorkflowRunsRequiringApproval({
        ...input,
        headSha: expectedHeadSha,
        headBranch: expectedHeadBranch,
        headRepositoryOwner: expectedHeadRepositoryOwner,
        isCrossRepository: true,
      }).pipe(
        Effect.flatMap((runs) =>
          Effect.forEach(
            runs,
            (run) =>
              getPullRequestDetail(input).pipe(
                Effect.flatMap((current) => {
                  if (current.headSha == null || current.headRepositoryOwner == null) {
                    return Effect.fail(
                      new GitHubWorkflowApprovalHeadUnavailableError({
                        cwd: input.cwd,
                        number: input.number,
                      }),
                    );
                  }
                  if (
                    current.isCrossRepository !== true ||
                    current.headSha !== expectedHeadSha ||
                    current.headBranch !== expectedHeadBranch ||
                    current.headRepositoryOwner.toLowerCase() !==
                      expectedHeadRepositoryOwner.toLowerCase()
                  ) {
                    return Effect.fail(
                      new GitHubWorkflowApprovalHeadChangedError({
                        cwd: input.cwd,
                        number: input.number,
                      }),
                    );
                  }
                  return listWorkflowRunsRequiringApproval({
                    ...input,
                    headSha: current.headSha,
                    headBranch: current.headBranch,
                    headRepositoryOwner: current.headRepositoryOwner,
                    isCrossRepository: true,
                  });
                }),
                Effect.flatMap((currentRuns) =>
                  currentRuns.some((current) => current.id === run.id)
                    ? api
                        .rest({
                          host: input.host,
                          operation: "approveWorkflowRun",
                          method: "POST",
                          path: `repos/${owner}/${name}/actions/runs/${run.id}/approve`,
                        })
                        .pipe(Effect.asVoid)
                    : Effect.void,
                ),
              ),
            { concurrency: 1, discard: true },
          ),
        ),
      );
    }),
  );
}

const mergeOrUpdate = Effect.fn("GitHubPullRequestApi.mergeOrUpdate")(function* (
  { client }: Transport,
  input: ActionInput,
) {
  const action = input.action;
  const { owner, name } = parseRepositorySelector(input.repository);
  // Fresh head and merge-queue state determine the mutation's revision and route.
  const target = { ...input, operation: "runPullRequestAction" };
  const state = yield* client
    .execute(
      PullRequestActionState,
      {
        owner,
        name,
        number: input.number,
        headRef: `refs/pull/${input.number}/head`,
      },
      { tolerateErrors: tolerateMissingPullRef },
    )
    .pipe(
      graphql({ ...target, allowReserve: true }),
      Effect.map((result) => result.repository?.pullRequest ?? null),
      Effect.flatMap(found(target)),
    );
  if (action === "update-branch") {
    if (state.baseRef?.compare?.behindBy === 0) return;
    return yield* client
      .execute(UpdatePullRequestBranch, {
        pullRequestId: state.id,
        expectedHeadOid: state.headRefOid,
        updateMethod: input.updateMethod === "rebase" ? "REBASE" : "MERGE",
      })
      .pipe(
        Effect.map((result) => result.updatePullRequestBranch?.pullRequest),
        actionSummary,
        graphql(target),
      );
  }
  let body: string | undefined;
  let expectedHead: string | undefined;
  if (input.removeAgentCreditsOnMerge === true && input.mergeMethod !== "rebase") {
    const message = yield* client
      .execute(PullRequestMergeMessage, {
        owner,
        name,
        number: input.number,
        method: input.mergeMethod === "squash" ? "SQUASH" : "MERGE",
      })
      .pipe(
        graphql({ ...target, allowReserve: true }),
        Effect.map((result) => result.repository?.pullRequest ?? null),
        Effect.flatMap(found(target)),
      );
    // GitHub's merge queue chooses its own message and ignores custom text.
    if (!message.isMergeQueueEnabled) {
      const cleaned = removeAgentCredits(message.viewerMergeBodyText);
      if (cleaned !== message.viewerMergeBodyText) {
        body = cleaned;
        expectedHead = message.headRefOid;
      }
    }
  }
  // Merge queues always use auto-merge. A PR that became ready since detail loaded
  // merges directly, matching `gh pr merge --auto`.
  const auto =
    state.isMergeQueueEnabled === true ||
    (action === "enable-auto-merge" &&
      !IMMEDIATELY_MERGEABLE.has(state.mergeStateStatus?.toUpperCase() ?? ""));
  const merge = {
    pullRequestId: state.id,
    mergeMethod: GRAPHQL_MERGE_METHODS[input.mergeMethod ?? "merge"] ?? "MERGE",
    ...((input.expectedHeadSha ?? expectedHead) === undefined
      ? {}
      : { expectedHeadOid: input.expectedHeadSha ?? expectedHead }),
    ...(body === undefined ? {} : { commitBody: body }),
  };
  return yield* actionSummary(
    auto
      ? client
          .execute(EnablePullRequestAutoMerge, { input: merge })
          .pipe(Effect.map((result) => result.enablePullRequestAutoMerge?.pullRequest))
      : client
          .execute(MergePullRequest, { input: merge })
          .pipe(Effect.map((result) => result.mergePullRequest?.pullRequest)),
  ).pipe(graphql(target));
});

export function makeActions(context: ActionContext) {
  const {
    api,
    appAccess,
    policy,
    httpClient,
    sourceControlHost,
    fileSystem,
    client,
    pullRequestNodeId,
  } = context;
  const simpleActionMutations = {
    "disable-auto-merge": (pullRequestId: string) =>
      client
        .execute(DisablePullRequestAutoMerge, { pullRequestId })
        .pipe(Effect.map((result) => result.disablePullRequestAutoMerge?.pullRequest)),
    ready: (pullRequestId: string) =>
      client
        .execute(MarkPullRequestReadyForReview, { pullRequestId })
        .pipe(Effect.map((result) => result.markPullRequestReadyForReview?.pullRequest)),
    draft: (pullRequestId: string) =>
      client
        .execute(ConvertPullRequestToDraft, { pullRequestId })
        .pipe(Effect.map((result) => result.convertPullRequestToDraft?.pullRequest)),
    close: (pullRequestId: string) =>
      client
        .execute(ClosePullRequest, { pullRequestId })
        .pipe(Effect.map((result) => result.closePullRequest?.pullRequest)),
    reopen: (pullRequestId: string) =>
      client
        .execute(ReopenPullRequest, { pullRequestId })
        .pipe(Effect.map((result) => result.reopenPullRequest?.pullRequest)),
  } satisfies Partial<Record<PullRequestAction, unknown>>;

  return {
    runPullRequestAction: Effect.fn("GitHubPullRequestApi.runPullRequestAction")(function (input) {
      if (input.action === "delete-branch") {
        return deleteBranch(context, input);
      }
      if (input.stackNumber !== undefined)
        return runGitHubStackAction({ ...input, stackNumber: input.stackNumber }).pipe(
          Effect.provideService(GitHubRest.GitHubRest, api),
          Effect.provideService(GitHubAppAccess.GitHubAppAccess, appAccess),
          Effect.provideService(GitHubRequestPolicy.GitHubRequestPolicy, policy),
          Effect.provideService(HttpClient.HttpClient, httpClient),
          Effect.provideService(SourceControlHost.SourceControlHost, sourceControlHost),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
        );
      if (input.action === "revert") {
        return pullRequestNodeId({ ...input, operation: "revertPullRequest" }).pipe(
          Effect.flatMap((pullRequestId) =>
            client
              .execute(RevertPullRequest, { pullRequestId })
              .pipe(graphql({ ...input, operation: "revertPullRequest" })),
          ),
          Effect.asVoid,
        );
      }
      if (input.action === "approve-workflows") {
        return approveWorkflows(context, input);
      }
      const action = input.action;
      if (action in simpleActionMutations) {
        const mutate = simpleActionMutations[action as keyof typeof simpleActionMutations];
        return pullRequestNodeId({ ...input, operation: "runPullRequestAction" }).pipe(
          Effect.flatMap((pullRequestId) =>
            actionSummary(mutate(pullRequestId)).pipe(
              graphql({ ...input, operation: "runPullRequestAction" }),
            ),
          ),
        );
      }
      return mergeOrUpdate(context, input);
    }),
  } satisfies Partial<PullRequestService>;
}
