import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import { WorkflowRequestError } from "@exodus/contracts/workflow";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { Rpc, RpcGroup } from "effect/rpc";
import * as Stream from "effect/Stream";

import type * as EnvironmentAuth from "../../../access/session/EnvironmentAuth.ts";
import { startHumanWorkflow as startWorkflow } from "../../../workflow/run/humanWorkflowStart.ts";
import * as IssueService from "../../../workspace/source-control/issue/IssueService.ts";
import * as IssueTrackerConnections from "../../../workspace/source-control/issue/IssueTrackerConnections.ts";
import * as ThreadIssueService from "../../../execution/engine/threads/ThreadIssueService.ts";
import * as BotHostGrants from "../../../access/project-grants/BotHostGrants.ts";
import * as ExecutionHostRegistry from "../../../host/connection/peer/ExecutionHostRegistry.ts";
import * as SshManagedPeer from "../../../host/connection/peer/SshManagedPeer.ts";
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

type LegacyScheduledTaskRpcMethod =
  | typeof WS_METHODS.scheduledTasksSubscribe
  | typeof WS_METHODS.scheduledTasksUpsert
  | typeof WS_METHODS.scheduledTasksSetEnabled
  | typeof WS_METHODS.scheduledTasksDelete
  | typeof WS_METHODS.scheduledTasksRunNow
  | typeof WS_METHODS.scheduledTasksRotateWebhookToken
  | typeof WS_METHODS.scheduledTasksListWebhookDeliveries
  | typeof WS_METHODS.scheduledTasksGetWebhookDelivery;

type ServerCollaborationRpcs = RpcGroup.Rpcs<typeof ServerCollaborationRpcGroup>;

type LegacyScheduledTaskRpc<Tag extends LegacyScheduledTaskRpcMethod> = Extract<
  ServerCollaborationRpcs,
  { readonly _tag: Tag }
>;

type LegacyCollaborationRpcHandlers = {
  readonly [Tag in LegacyScheduledTaskRpcMethod]: Rpc.Success<
    LegacyScheduledTaskRpc<Tag>
  > extends Stream.Stream<infer Chunk, infer _StreamError, infer _StreamReq>
    ? (
        payload: Rpc.Payload<LegacyScheduledTaskRpc<Tag>>,
      ) => Stream.Stream<Chunk, Rpc.Error<LegacyScheduledTaskRpc<Tag>>>
    : (
        payload: Rpc.Payload<LegacyScheduledTaskRpc<Tag>>,
      ) => Effect.Effect<
        Rpc.Success<LegacyScheduledTaskRpc<Tag>>,
        Rpc.Error<LegacyScheduledTaskRpc<Tag>>
      >;
};

const retiredScheduledTasksDefault = () =>
  Effect.die("Native scheduled tasks have been retired. Use Exodus Automation instead.");

type ServiceShape<S> = S extends { use(f: (service: infer Shape) => unknown): unknown }
  ? Shape
  : never;

const executionHostHandlersFor = (
  ssh: ServiceShape<typeof SshManagedPeer.SshManagedPeer>,
  hosts: ServiceShape<typeof ExecutionHostRegistry.ExecutionHostRegistry>,
  grants: ServiceShape<typeof BotHostGrants.BotHostGrants>,
) => ({
  [WS_METHODS.sshHostsDiscover]: () => ssh.discover(),
  [WS_METHODS.sshHostsTest]: (input: Parameters<typeof ssh.test>[0]) => ssh.test(input),
  [WS_METHODS.sshHostsConnect]: (input: Parameters<typeof ssh.connect>[0]) => ssh.connect(input),
  [WS_METHODS.sshHostsDisconnect]: (input: Parameters<typeof ssh.disconnect>[0]) =>
    ssh.disconnect(input),
  [WS_METHODS.executionHostsList]: () => hosts.list(),
  [WS_METHODS.executionHostsResources]: (input: { readonly environmentId: string }) =>
    hosts.resources(input.environmentId),
  [WS_METHODS.botHostGrantsList]: (input: Parameters<typeof grants.list>[0]) => grants.list(input),
  [WS_METHODS.botHostGrantsGrant]: (input: Parameters<typeof grants.grant>[0]) =>
    grants.grant(input),
  [WS_METHODS.botHostGrantsRevoke]: (input: Parameters<typeof grants.revoke>[0]) =>
    grants.revoke(input),
});

const executionHostHandlers = Effect.fn("ws.handlers.executionHosts")(function* () {
  return executionHostHandlersFor(
    yield* SshManagedPeer.SshManagedPeer,
    yield* ExecutionHostRegistry.ExecutionHostRegistry,
    yield* BotHostGrants.BotHostGrants,
  );
});

export const LegacyCollaborationRpcExtension = Context.Reference<
  (deps: {
    readonly currentSession: EnvironmentAuth.AuthenticatedSession;
  }) => Effect.Effect<LegacyCollaborationRpcHandlers>
>("@exodus/server/transport/ws/handlers/collaborationHandlers/LegacyCollaborationRpcExtension", {
  defaultValue: () => () =>
    Effect.succeed({
      [WS_METHODS.scheduledTasksSubscribe]: () => Stream.succeed({ tasks: [] }),
      [WS_METHODS.scheduledTasksUpsert]: retiredScheduledTasksDefault,
      [WS_METHODS.scheduledTasksSetEnabled]: retiredScheduledTasksDefault,
      [WS_METHODS.scheduledTasksDelete]: retiredScheduledTasksDefault,
      [WS_METHODS.scheduledTasksRunNow]: retiredScheduledTasksDefault,
      [WS_METHODS.scheduledTasksRotateWebhookToken]: retiredScheduledTasksDefault,
      [WS_METHODS.scheduledTasksListWebhookDeliveries]: retiredScheduledTasksDefault,
      [WS_METHODS.scheduledTasksGetWebhookDelivery]: retiredScheduledTasksDefault,
    }),
});

// The service's messages are built from its own attributes, so they are safe to send.
const toWorkflowRequestError = (error: Workflows.WorkflowError) =>
  new WorkflowRequestError({ message: error.message });

export const makeCollaborationHandlers = Effect.fn("ws.handlers.collaboration")(function* (deps: {
  readonly currentSession: EnvironmentAuth.AuthenticatedSession;
  readonly refreshGitStatus: (cwd: string) => Effect.Effect<void>;
}) {
  const legacyCollaboration = yield* LegacyCollaborationRpcExtension;
  const legacyHandlers = yield* legacyCollaboration({ currentSession: deps.currentSession });
  const workflows = yield* Workflows.Workflows;
  const workflowDefinitions = yield* WorkflowRuntime.WorkflowDefinitions;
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
    [WS_METHODS.workflowsStart]: (input) => startWorkflow(workflows, deps.currentSession, input),
    [WS_METHODS.workflowsGetDefinition]: (_input) => workflowDefinitions.read,
    [WS_METHODS.workflowsSaveDefinition]: (input) =>
      workflowDefinitions.save(input.name, input.source),
    [WS_METHODS.workflowsDeleteDefinition]: (input) => workflowDefinitions.remove(input.name),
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
    ...legacyHandlers,
    ...(yield* executionHostHandlers()),
  } satisfies RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ServerCollaborationRpcGroup>>;

  return handlers;
});
