import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import { WorkflowRequestError } from "@exodus/contracts/workflow";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { RpcGroup } from "effect/rpc";

import {
  ScheduledTaskError,
  type ScheduledTaskDeleteInput,
  type ScheduledTaskDeleteResult,
  type ScheduledTaskGetWebhookDeliveryInput,
  type ScheduledTaskGetWebhookDeliveryResult,
  type ScheduledTaskListInput,
  type ScheduledTaskListResult,
  type ScheduledTaskListWebhookDeliveriesInput,
  type ScheduledTaskListWebhookDeliveriesResult,
  type ScheduledTaskMutationResult,
  type ScheduledTaskRotateWebhookTokenInput,
  type ScheduledTaskRunNowInput,
  type ScheduledTaskRunNowResult,
  type ScheduledTaskSetEnabledInput,
  type ScheduledTaskUpsertInput,
} from "@exodus/contracts/legacy-ade";
import type * as EnvironmentAuth from "../../../access/session/EnvironmentAuth.ts";
import * as IssueService from "../../../workspace/source-control/issue/IssueService.ts";
import * as IssueTrackerConnections from "../../../workspace/source-control/issue/IssueTrackerConnections.ts";
import * as ThreadIssueService from "../../../execution/engine/threads/ThreadIssueService.ts";
import * as PeerClientPairing from "../../../host/connection/peer/PeerClientPairing.ts";
import * as PeerLinkRequests from "../../../host/connection/peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../../host/connection/peer/PeerLinks.ts";
import * as PeerThreadRelay from "../../../host/connection/peer/PeerThreadRelay.ts";
import * as RepositoryIdentityResolver from "../../../workspace/project/store/RepositoryIdentityResolver.ts";
import * as PullRequestMutationCoordinator from "../../../workspace/source-control/pull-request/core/PullRequestMutationCoordinator.ts";
import * as SourceControlRepositoryService from "../../../workspace/source-control/forge/SourceControlRepositoryService.ts";
import * as SourceControlSignIn from "../../../workspace/source-control/forge/SourceControlSignIn.ts";
import * as WorkflowRuntime from "../../../workflow/run/WorkflowRuntime.ts";
import * as Workflows from "../../../workflow/run/Workflows.ts";
import type { ServerCollaborationRpcGroup } from "../session/rpcSessionSetup.ts";

export interface LegacyCollaborationRpcHandlers {
  readonly [WS_METHODS.scheduledTasksSubscribe]: (
    input: ScheduledTaskListInput,
  ) => Stream.Stream<ScheduledTaskListResult, ScheduledTaskError>;
  readonly [WS_METHODS.scheduledTasksUpsert]: (
    input: ScheduledTaskUpsertInput,
  ) => Effect.Effect<ScheduledTaskMutationResult, ScheduledTaskError>;
  readonly [WS_METHODS.scheduledTasksSetEnabled]: (
    input: ScheduledTaskSetEnabledInput,
  ) => Effect.Effect<ScheduledTaskMutationResult, ScheduledTaskError>;
  readonly [WS_METHODS.scheduledTasksDelete]: (
    input: ScheduledTaskDeleteInput,
  ) => Effect.Effect<ScheduledTaskDeleteResult, ScheduledTaskError>;
  readonly [WS_METHODS.scheduledTasksRunNow]: (
    input: ScheduledTaskRunNowInput,
  ) => Effect.Effect<ScheduledTaskRunNowResult, ScheduledTaskError>;
  readonly [WS_METHODS.scheduledTasksRotateWebhookToken]: (
    input: ScheduledTaskRotateWebhookTokenInput,
  ) => Effect.Effect<ScheduledTaskMutationResult, ScheduledTaskError>;
  readonly [WS_METHODS.scheduledTasksListWebhookDeliveries]: (
    input: ScheduledTaskListWebhookDeliveriesInput,
  ) => Effect.Effect<ScheduledTaskListWebhookDeliveriesResult, ScheduledTaskError>;
  readonly [WS_METHODS.scheduledTasksGetWebhookDelivery]: (
    input: ScheduledTaskGetWebhookDeliveryInput,
  ) => Effect.Effect<ScheduledTaskGetWebhookDeliveryResult, ScheduledTaskError>;
}

const scheduledTaskRpcUnavailable = Effect.fail(
  new ScheduledTaskError({ message: "Scheduled tasks are not registered in this runtime." }),
);

export const LegacyCollaborationRpcExtension = Context.Reference<
  (deps: {
    readonly currentSession: EnvironmentAuth.AuthenticatedSession;
  }) => Effect.Effect<LegacyCollaborationRpcHandlers>
>(
  "@exodus/server/transport/ws/handlers/collaborationHandlers/LegacyCollaborationRpcExtension",
  {
    defaultValue: () => () =>
      Effect.succeed({
        [WS_METHODS.scheduledTasksSubscribe]: () => Stream.fromEffect(scheduledTaskRpcUnavailable),
        [WS_METHODS.scheduledTasksUpsert]: () => scheduledTaskRpcUnavailable,
        [WS_METHODS.scheduledTasksSetEnabled]: () => scheduledTaskRpcUnavailable,
        [WS_METHODS.scheduledTasksDelete]: () => scheduledTaskRpcUnavailable,
        [WS_METHODS.scheduledTasksRunNow]: () => scheduledTaskRpcUnavailable,
        [WS_METHODS.scheduledTasksRotateWebhookToken]: () => scheduledTaskRpcUnavailable,
        [WS_METHODS.scheduledTasksListWebhookDeliveries]: () => scheduledTaskRpcUnavailable,
        [WS_METHODS.scheduledTasksGetWebhookDelivery]: () => scheduledTaskRpcUnavailable,
      }),
  },
);

export const makeCollaborationHandlers = Effect.fn("ws.handlers.collaboration")(function* (deps: {
  readonly currentSession: EnvironmentAuth.AuthenticatedSession;
  readonly refreshGitStatus: (cwd: string) => Effect.Effect<void>;
}) {
  const legacyHandlers = yield* (yield* LegacyCollaborationRpcExtension)({
    currentSession: deps.currentSession,
  });
  const workflows = yield* Workflows.Workflows;
  const workflowDefinitions = yield* WorkflowRuntime.WorkflowDefinitions;
  // The service's messages are built from its own attributes, so they are safe to send.
  const toWorkflowRequestError = (error: Workflows.WorkflowError) =>
    new WorkflowRequestError({ message: error.message });
  const pullRequestCoordinator =
    yield* PullRequestMutationCoordinator.PullRequestMutationCoordinator;
  const issues = yield* IssueService.IssueService;
  const threadIssues = yield* ThreadIssueService.ThreadIssueService;
  const issueTrackers = yield* IssueTrackerConnections.IssueTrackerConnections;
  const peerLinks = yield* PeerLinks.PeerLinks;
  const peerLinkRequests = yield* PeerLinkRequests.PeerLinkRequests;
  const peerThreadRelay = yield* PeerThreadRelay.PeerThreadRelay;
  const peerClientPairing = yield* PeerClientPairing.PeerClientPairing;
  const repositoryIdentityResolver = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const sourceControlRepositories =
    yield* SourceControlRepositoryService.SourceControlRepositoryService;
  const sourceControlSignIn = yield* SourceControlSignIn.SourceControlSignIn;

  const handlers = {
    [WS_METHODS.issuesList]: (input) => issues.list(input),
    [WS_METHODS.issuesDetail]: (input) => issues.detail(input),
    [WS_METHODS.issuesComments]: (input) => issues.comments(input),
    [WS_METHODS.issuesTemplates]: (input) => issues.templates(input),
    [WS_METHODS.issuesCandidates]: (input) => issues.candidates(input),
    [WS_METHODS.issuesLinkedThreads]: (input) => threadIssues.linkedThreads(input),
    [WS_METHODS.issuesCreate]: (input) => issues.create(input),
    [WS_METHODS.issuesComment]: (input) => issues.comment(input),
    [WS_METHODS.issuesUpdate]: (input) => issues.update(input),
    [WS_METHODS.issuesSetState]: (input) => issues.setState(input),
    [WS_METHODS.issuesReact]: (input) => issues.react(input),
    [WS_METHODS.issueTrackersList]: () => issueTrackers.list,
    [WS_METHODS.issueTrackersConnect]: (input) => issueTrackers.connect(input),
    [WS_METHODS.issueTrackersBindProject]: (input) => issueTrackers.bindProject(input),
    [WS_METHODS.workflowsSubscribe]: (_input) => workflows.watch,
    [WS_METHODS.workflowsCounts]: (_input) => workflows.counts,
    [WS_METHODS.workflowsGet]: (input) =>
      workflows.get(input.runId).pipe(Effect.mapError(toWorkflowRequestError)),
    [WS_METHODS.workflowsAnswer]: (input) =>
      workflows
        .answer(input.runId, input.name, {
          choice: input.choice,
          ...(input.reason === undefined ? {} : { reason: input.reason }),
        })
        .pipe(Effect.mapError(toWorkflowRequestError)),
    [WS_METHODS.workflowsResume]: (input) =>
      workflows.resume(input.runId).pipe(Effect.mapError(toWorkflowRequestError)),
    [WS_METHODS.workflowsCancel]: (input) =>
      workflows.cancel(input.runId, input.reason).pipe(Effect.mapError(toWorkflowRequestError)),
    [WS_METHODS.workflowsGetDefinition]: (_input) => workflowDefinitions.read,
    [WS_METHODS.workflowsSaveDefinition]: (input) =>
      workflowDefinitions.save(input.name, input.source),
    [WS_METHODS.workflowsDeleteDefinition]: (input) => workflowDefinitions.remove(input.name),
    ...legacyHandlers,
    [WS_METHODS.peerLinksList]: (_input) => peerLinks.list.pipe(Effect.map((links) => ({ links }))),
    [WS_METHODS.peerLinksNames]: (_input) =>
      peerLinks.names.pipe(Effect.map((links) => ({ links }))),
    [WS_METHODS.peerLinksLink]: (input) => peerLinks.link(input),
    [WS_METHODS.peerLinksUnlink]: ({ environmentId }) => peerLinks.unlink(environmentId),
    [WS_METHODS.peerLinksSubscribeThread]: (input) => peerThreadRelay.subscribe(input),
    [WS_METHODS.peerLinksThreadHistoryPage]: (input) =>
      Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
        Effect.andThen(peerThreadRelay.historyPage(input)),
      ),
    [WS_METHODS.peerLinksThreadItem]: (input) =>
      Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
        Effect.andThen(peerThreadRelay.item(input)),
      ),
    [WS_METHODS.peerLinksPairClient]: (input) =>
      peerClientPairing.request(input, deps.currentSession),
    [WS_METHODS.peerLinksPairLink]: (input) =>
      peerClientPairing.requestForLink(input, deps.currentSession),
    [WS_METHODS.peerLinksAnswerRequest]: (input) =>
      Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
        Effect.andThen(peerLinkRequests.answer(input)),
      ),
    [WS_METHODS.pullRequestsList]: (input) => pullRequestCoordinator.list(input),
    [WS_METHODS.pullRequestsListStats]: (input) => pullRequestCoordinator.listStats(input),
    [WS_METHODS.pullRequestsFilterOptions]: (input) => pullRequestCoordinator.filterOptions(input),
    [WS_METHODS.pullRequestsRoutingIdentity]: (input) =>
      pullRequestCoordinator.routingIdentity(input),
    [WS_METHODS.pullRequestsRouting]: (input) => pullRequestCoordinator.routing(input),
    [WS_METHODS.pullRequestsSummary]: (input) => pullRequestCoordinator.summary(input),
    [WS_METHODS.pullRequestsStack]: (input) => pullRequestCoordinator.stack(input),
    [WS_METHODS.pullRequestsLinkedThreads]: (input) => pullRequestCoordinator.linkedThreads(input),
    [WS_METHODS.pullRequestsDetail]: (input) => pullRequestCoordinator.detail(input),
    [WS_METHODS.pullRequestsPreview]: (input) => pullRequestCoordinator.preview(input),
    [WS_METHODS.pullRequestsChecks]: (input) => pullRequestCoordinator.checks(input),
    [WS_METHODS.pullRequestsActivity]: (input) => pullRequestCoordinator.activity(input),
    [WS_METHODS.pullRequestsReviewGuide]: (input) => pullRequestCoordinator.reviewGuide(input),
    [WS_METHODS.pullRequestsGenerateReviewGuide]: (input) =>
      pullRequestCoordinator.generateReviewGuide(input),
    [WS_METHODS.pullRequestsThreadComments]: (input) =>
      pullRequestCoordinator.threadComments(input),
    [WS_METHODS.pullRequestsDiffFileContents]: (input) =>
      pullRequestCoordinator.diffFileContents(input),
    [WS_METHODS.pullRequestsFilesViewed]: (input) => pullRequestCoordinator.filesViewed(input),
    [WS_METHODS.pullRequestsChangeBreakdown]: (input) =>
      pullRequestCoordinator.changeBreakdown(input),
    [WS_METHODS.pullRequestsSetFilesViewed]: (input) =>
      pullRequestCoordinator.setFilesViewed(input),
    [WS_METHODS.pullRequestsRunAction]: (input) => pullRequestCoordinator.runAction(input),
    [WS_METHODS.pullRequestsUpdate]: (input) => pullRequestCoordinator.update(input),
    [WS_METHODS.pullRequestsComment]: (input) => pullRequestCoordinator.comment(input),
    [WS_METHODS.pullRequestsUpdateComment]: (input) => pullRequestCoordinator.updateComment(input),
    [WS_METHODS.pullRequestsSubmitReview]: (input) => pullRequestCoordinator.submitReview(input),
    [WS_METHODS.pullRequestsReplyToThread]: (input) => pullRequestCoordinator.replyToThread(input),
    [WS_METHODS.pullRequestsSetThreadResolution]: (input) =>
      pullRequestCoordinator.setThreadResolution(input),
    [WS_METHODS.pullRequestsSetReaction]: (input) => pullRequestCoordinator.setReaction(input),
    [WS_METHODS.pullRequestsReportState]: (input) => pullRequestCoordinator.reportState(input),
    [WS_METHODS.pullRequestsInvalidate]: (input) => pullRequestCoordinator.invalidate(input),
    [WS_METHODS.pullRequestsSubscribeRefreshes]: () => pullRequestCoordinator.subscribeRefreshes,
    [WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes]: () =>
      pullRequestCoordinator.subscribeLinkedThreadRefreshes,
    [WS_METHODS.pullRequestsReviewerCandidates]: (input) =>
      pullRequestCoordinator.reviewerCandidates(input),
    [WS_METHODS.pullRequestsRequestReviewers]: (input) =>
      pullRequestCoordinator.requestReviewers(input),
    [WS_METHODS.pullRequestsLabelCandidates]: (input) =>
      pullRequestCoordinator.labelCandidates(input),
    [WS_METHODS.pullRequestsSetLabels]: (input) => pullRequestCoordinator.setLabels(input),
    [WS_METHODS.sourceControlLookupRepository]: (input) =>
      sourceControlRepositories.lookupRepository(input),
    [WS_METHODS.sourceControlSignInStart]: (input) => sourceControlSignIn.start(input),
    [WS_METHODS.sourceControlSignInWait]: (input) => sourceControlSignIn.wait(input),
    [WS_METHODS.sourceControlSignInCancel]: (input) => sourceControlSignIn.cancel(input),
    [WS_METHODS.sourceControlAppAccess]: (input) => sourceControlSignIn.access(input),
    [WS_METHODS.sourceControlStarred]: (input) => sourceControlSignIn.starred(input),
    [WS_METHODS.sourceControlStar]: (input) => sourceControlSignIn.star(input),
    [WS_METHODS.sourceControlPublishRepository]: (input) =>
      sourceControlRepositories.publishRepository(input).pipe(
        // A failed push still leaves the new remote added.
        Effect.ensuring(
          repositoryIdentityResolver
            .resolve(input.cwd, { refresh: true })
            .pipe(Effect.andThen(deps.refreshGitStatus(input.cwd))),
        ),
      ),
  } satisfies RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ServerCollaborationRpcGroup>>;

  return handlers;
});
