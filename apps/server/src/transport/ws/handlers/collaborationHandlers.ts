import { AutomationDraftRequestError } from "@exodus/contracts/automation";
import {
  readAutomationDraft,
  decideAutomationDraft,
} from "../../../automation/rule/automationDraftProposal.ts";
import { AuthFilesystemReadScope } from "@exodus/contracts/access";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import { WorkflowRequestError, type WorkflowRunDetail } from "@exodus/contracts/workflow";
import * as Effect from "effect/Effect";
import type { RpcGroup } from "effect/rpc";

import type * as EnvironmentAuth from "../../../access/session/EnvironmentAuth.ts";
import {
  verifyHumanReadPrincipal,
  verifyHumanOperatePrincipal,
} from "../../../access/session/HumanPrincipal.ts";
import { makeWorkflowProposalOperations } from "../../../workflow/run/workflowPlanProposal.ts";
import { startHumanWorkflow as startWorkflow } from "../../../workflow/run/humanWorkflowStart.ts";
import * as IssueService from "../../../workspace/source-control/issue/IssueService.ts";
import * as IssueTrackerConnections from "../../../workspace/source-control/issue/IssueTrackerConnections.ts";
import * as ThreadIssueService from "../../../workspace/source-control/issue/ThreadIssueService.ts";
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

// Source parameters and input require the same read scope as the definition.
const visibleRun = (session: EnvironmentAuth.AuthenticatedSession) => (detail: WorkflowRunDetail) =>
  session.scopes.includes(AuthFilesystemReadScope)
    ? detail
    : {
        run: detail.run,
        steps: detail.steps,
        references: detail.references,
        ...(detail.observedAt === undefined ? {} : { observedAt: detail.observedAt }),
      };

// The service’s messages are built from its own attributes and are safe to send.
const toWorkflowRequestError = (error: Workflows.WorkflowError) =>
  new WorkflowRequestError({ message: error.message });

type CollaborationHandlers = RpcGroup.HandlersFrom<
  RpcGroup.Rpcs<typeof ServerCollaborationRpcGroup>
>;

const issueHandlersFor = (
  issues: ServiceShape<typeof IssueService.IssueService>,
  threadIssues: ServiceShape<typeof ThreadIssueService.ThreadIssueService>,
  issueTrackers: ServiceShape<typeof IssueTrackerConnections.IssueTrackerConnections>,
) =>
  ({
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
  }) satisfies Pick<
    CollaborationHandlers,
    | typeof WS_METHODS.issuesList
    | typeof WS_METHODS.issuesDetail
    | typeof WS_METHODS.issuesComments
    | typeof WS_METHODS.issuesTemplates
    | typeof WS_METHODS.issuesCandidates
    | typeof WS_METHODS.issuesLinkedThreads
    | typeof WS_METHODS.issuesCreate
    | typeof WS_METHODS.issuesComment
    | typeof WS_METHODS.issuesUpdate
    | typeof WS_METHODS.issuesSetState
    | typeof WS_METHODS.issuesReact
    | typeof WS_METHODS.issueTrackersList
    | typeof WS_METHODS.issueTrackersConnect
    | typeof WS_METHODS.issueTrackersBindProject
  >;

const workflowHandlersFor = (
  workflows: ServiceShape<typeof Workflows.Workflows>,
  workflowDefinitions: ServiceShape<typeof WorkflowRuntime.WorkflowDefinitions>,
  currentSession: EnvironmentAuth.AuthenticatedSession,
) =>
  ({
    [WS_METHODS.workflowsSubscribe]: (_input) => workflows.watch,
    [WS_METHODS.workflowsCounts]: (_input) => workflows.counts,
    [WS_METHODS.workflowsGet]: (input) =>
      workflows
        .get(input.runId)
        .pipe(Effect.map(visibleRun(currentSession)), Effect.mapError(toWorkflowRequestError)),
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
    [WS_METHODS.workflowsStart]: (input) => startWorkflow(workflows, currentSession, input),
    [WS_METHODS.workflowsGetDefinition]: (_input) => workflowDefinitions.read,
    [WS_METHODS.workflowsSaveDefinition]: (input) =>
      workflowDefinitions.save(input.name, input.source),
    [WS_METHODS.workflowsDeleteDefinition]: (input) => workflowDefinitions.remove(input.name),
  }) satisfies Pick<
    CollaborationHandlers,
    | typeof WS_METHODS.workflowsSubscribe
    | typeof WS_METHODS.workflowsCounts
    | typeof WS_METHODS.workflowsGet
    | typeof WS_METHODS.workflowsAnswer
    | typeof WS_METHODS.workflowsResume
    | typeof WS_METHODS.workflowsCancel
    | typeof WS_METHODS.workflowsStart
    | typeof WS_METHODS.workflowsGetDefinition
    | typeof WS_METHODS.workflowsSaveDefinition
    | typeof WS_METHODS.workflowsDeleteDefinition
  >;

const peerLinkHandlersFor = (
  peerLinks: ServiceShape<typeof PeerLinks.PeerLinks>,
  peerLinkRequests: ServiceShape<typeof PeerLinkRequests.PeerLinkRequests>,
  peerThreadRelay: ServiceShape<typeof PeerThreadRelay.PeerThreadRelay>,
  peerClientPairing: ServiceShape<typeof PeerClientPairing.PeerClientPairing>,
  currentSession: EnvironmentAuth.AuthenticatedSession,
) =>
  ({
    [WS_METHODS.peerLinksList]: (_input) => peerLinks.list.pipe(Effect.map((links) => ({ links }))),
    [WS_METHODS.peerLinksNames]: (_input) =>
      peerLinks.names.pipe(Effect.map((links) => ({ links }))),
    [WS_METHODS.peerLinksLink]: (input) => peerLinks.link(input),
    [WS_METHODS.peerLinksUnlink]: ({ environmentId }) => peerLinks.unlink(environmentId),
    [WS_METHODS.peerLinksSubscribeThread]: (input) => peerThreadRelay.subscribe(input),
    [WS_METHODS.peerLinksThreadHistoryPage]: (input) =>
      Effect.annotateCurrentSpan({ "execution.thread_id": input.threadId }).pipe(
        Effect.andThen(peerThreadRelay.historyPage(input)),
      ),
    [WS_METHODS.peerLinksThreadItem]: (input) =>
      Effect.annotateCurrentSpan({ "execution.thread_id": input.threadId }).pipe(
        Effect.andThen(peerThreadRelay.item(input)),
      ),
    [WS_METHODS.peerLinksPairClient]: (input) => peerClientPairing.request(input, currentSession),
    [WS_METHODS.peerLinksPairLink]: (input) =>
      peerClientPairing.requestForLink(input, currentSession),
    [WS_METHODS.peerLinksAnswerRequest]: (input) =>
      Effect.annotateCurrentSpan({ "execution.thread_id": input.threadId }).pipe(
        Effect.andThen(peerLinkRequests.answer(input)),
      ),
  }) satisfies Pick<
    CollaborationHandlers,
    | typeof WS_METHODS.peerLinksList
    | typeof WS_METHODS.peerLinksNames
    | typeof WS_METHODS.peerLinksLink
    | typeof WS_METHODS.peerLinksUnlink
    | typeof WS_METHODS.peerLinksSubscribeThread
    | typeof WS_METHODS.peerLinksThreadHistoryPage
    | typeof WS_METHODS.peerLinksThreadItem
    | typeof WS_METHODS.peerLinksPairClient
    | typeof WS_METHODS.peerLinksPairLink
    | typeof WS_METHODS.peerLinksAnswerRequest
  >;

const pullRequestHandlersFor = (
  pullRequestCoordinator: ServiceShape<
    typeof PullRequestMutationCoordinator.PullRequestMutationCoordinator
  >,
) =>
  ({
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
  }) satisfies Pick<
    CollaborationHandlers,
    | typeof WS_METHODS.pullRequestsList
    | typeof WS_METHODS.pullRequestsListStats
    | typeof WS_METHODS.pullRequestsFilterOptions
    | typeof WS_METHODS.pullRequestsRoutingIdentity
    | typeof WS_METHODS.pullRequestsRouting
    | typeof WS_METHODS.pullRequestsSummary
    | typeof WS_METHODS.pullRequestsStack
    | typeof WS_METHODS.pullRequestsLinkedThreads
    | typeof WS_METHODS.pullRequestsDetail
    | typeof WS_METHODS.pullRequestsPreview
    | typeof WS_METHODS.pullRequestsChecks
    | typeof WS_METHODS.pullRequestsActivity
    | typeof WS_METHODS.pullRequestsReviewGuide
    | typeof WS_METHODS.pullRequestsGenerateReviewGuide
    | typeof WS_METHODS.pullRequestsThreadComments
    | typeof WS_METHODS.pullRequestsDiffFileContents
    | typeof WS_METHODS.pullRequestsFilesViewed
    | typeof WS_METHODS.pullRequestsChangeBreakdown
    | typeof WS_METHODS.pullRequestsSetFilesViewed
    | typeof WS_METHODS.pullRequestsRunAction
    | typeof WS_METHODS.pullRequestsUpdate
    | typeof WS_METHODS.pullRequestsComment
    | typeof WS_METHODS.pullRequestsUpdateComment
    | typeof WS_METHODS.pullRequestsSubmitReview
    | typeof WS_METHODS.pullRequestsReplyToThread
    | typeof WS_METHODS.pullRequestsSetThreadResolution
    | typeof WS_METHODS.pullRequestsSetReaction
    | typeof WS_METHODS.pullRequestsReportState
    | typeof WS_METHODS.pullRequestsInvalidate
    | typeof WS_METHODS.pullRequestsSubscribeRefreshes
    | typeof WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes
    | typeof WS_METHODS.pullRequestsReviewerCandidates
    | typeof WS_METHODS.pullRequestsRequestReviewers
    | typeof WS_METHODS.pullRequestsLabelCandidates
    | typeof WS_METHODS.pullRequestsSetLabels
  >;

const sourceControlHandlersFor = (
  sourceControlRepositories: ServiceShape<
    typeof SourceControlRepositoryService.SourceControlRepositoryService
  >,
  sourceControlSignIn: ServiceShape<typeof SourceControlSignIn.SourceControlSignIn>,
  repositoryIdentityResolver: ServiceShape<
    typeof RepositoryIdentityResolver.RepositoryIdentityResolver
  >,
  refreshGitStatus: (cwd: string) => Effect.Effect<void>,
) =>
  ({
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
            .pipe(Effect.andThen(refreshGitStatus(input.cwd))),
        ),
      ),
  }) satisfies Pick<
    CollaborationHandlers,
    | typeof WS_METHODS.sourceControlLookupRepository
    | typeof WS_METHODS.sourceControlSignInStart
    | typeof WS_METHODS.sourceControlSignInWait
    | typeof WS_METHODS.sourceControlSignInCancel
    | typeof WS_METHODS.sourceControlAppAccess
    | typeof WS_METHODS.sourceControlStarred
    | typeof WS_METHODS.sourceControlStar
    | typeof WS_METHODS.sourceControlPublishRepository
  >;

export const makeCollaborationHandlers = Effect.fn("ws.handlers.collaboration")(function* (deps: {
  readonly currentSession: EnvironmentAuth.AuthenticatedSession;
  readonly refreshGitStatus: (cwd: string) => Effect.Effect<void>;
}) {
  const workflows = yield* Workflows.Workflows;
  const workflowDefinitions = yield* WorkflowRuntime.WorkflowDefinitions;
  const workflowProposals = yield* makeWorkflowProposalOperations();
  const humanReader = verifyHumanReadPrincipal(deps.currentSession);
  const humanOperator = verifyHumanOperatePrincipal(deps.currentSession);
  const proposalDenied = () =>
    new WorkflowRequestError({ message: "A verified human session is required." });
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

  const automationServices =
    yield* Effect.context<Effect.Services<ReturnType<typeof decideAutomationDraft>>>();
  const automationDenied = () =>
    new AutomationDraftRequestError({ message: "A verified human session is required." });
  const handlers = {
    [WS_METHODS.automationGetDraft]: (ref) =>
      humanReader
        ? readAutomationDraft(ref, humanReader).pipe(Effect.provideContext(automationServices))
        : Effect.fail(automationDenied()),
    [WS_METHODS.automationConfirmDraft]: ({ remoteReadReview, ...ref }) =>
      humanOperator
        ? decideAutomationDraft(ref, humanOperator, true, remoteReadReview).pipe(
            Effect.provideContext(automationServices),
          )
        : Effect.fail(automationDenied()),
    [WS_METHODS.automationRejectDraft]: (ref) =>
      humanOperator
        ? decideAutomationDraft(ref, humanOperator, false).pipe(
            Effect.provideContext(automationServices),
          )
        : Effect.fail(automationDenied()),
    ...issueHandlersFor(issues, threadIssues, issueTrackers),
    ...workflowHandlersFor(workflows, workflowDefinitions, deps.currentSession),
    [WS_METHODS.workflowsGetPlanProposal]: (input) =>
      humanReader ? workflowProposals.read(input, humanReader) : Effect.fail(proposalDenied()),
    [WS_METHODS.workflowsConfirmPlan]: (input) =>
      humanOperator
        ? workflowProposals.confirm(input, humanOperator)
        : Effect.fail(proposalDenied()),
    [WS_METHODS.workflowsRejectPlan]: (input) =>
      humanOperator
        ? workflowProposals.reject(input, humanOperator)
        : Effect.fail(proposalDenied()),
    ...peerLinkHandlersFor(
      peerLinks,
      peerLinkRequests,
      peerThreadRelay,
      peerClientPairing,
      deps.currentSession,
    ),
    ...pullRequestHandlersFor(pullRequestCoordinator),
    ...sourceControlHandlersFor(
      sourceControlRepositories,
      sourceControlSignIn,
      repositoryIdentityResolver,
      deps.refreshGitStatus,
    ),
    ...(yield* executionHostHandlers()),
  } satisfies CollaborationHandlers;

  return handlers;
});
