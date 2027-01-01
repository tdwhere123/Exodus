import * as Schema from "effect/Schema";
import { ManageSkillPackageCommand } from "../../bot/identity/bots.ts";
import { WorkDecideHostGrantCommand } from "../../work/item/work.ts";
import {
  GitPreparePullRequestThreadInput,
  GitRunStackedActionInput,
} from "../../workspace/source-control/git/git.ts";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
} from "./auth.ts";
import { WORKSPACE_COLLAB_METHODS } from "../../workspace/files/collaboration.ts";
import { ObservationHumanCommands } from "../../automation/delivery/commands.ts";
import {
  EXODUS_EXTERNAL_ACCOUNT_METHODS,
  EXODUS_EXTERNAL_MCP_METHODS,
  EXODUS_INBOX_NOTIFICATION_METHODS,
  EXODUS_PERSONAL_READ_FOLDER_METHODS,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MATTER_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_OBSERVATION_SOURCE_QUERY_METHODS,
  EXODUS_PUBLIC_FEED_GRANT_METHOD,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  EXODUS_VOICE_METHODS,
  EXODUS_WS_METHODS,
  WS_METHODS,
} from "../../protocol/command/rpcMethods.ts";

/** Incremental client enforcement; the server still authorizes every request. */
export const CLIENT_GUARDED_RPC_SCOPES = {
  [WORKSPACE_COLLAB_METHODS.subscribeWriterLeases]: AuthFilesystemReadScope,
  [WORKSPACE_COLLAB_METHODS.interruptTakeover]: AuthFilesystemWriteScope,
  [WORKSPACE_COLLAB_METHODS.subscribeDraftProposals]: AuthFilesystemReadScope,
  [WORKSPACE_COLLAB_METHODS.readDraftTaskReview]: AuthFilesystemReadScope,
  [WORKSPACE_COLLAB_METHODS.decideDraftTaskReview]: AuthFilesystemWriteScope,
  [WORKSPACE_COLLAB_METHODS.submitDraftProposal]: AuthFilesystemWriteScope,
  [WORKSPACE_COLLAB_METHODS.reviewDraftProposal]: AuthFilesystemWriteScope,
  [WORKSPACE_COLLAB_METHODS.subscribeSpaceLayout]: AuthFilesystemReadScope,
  [WORKSPACE_COLLAB_METHODS.readSpaceLayout]: AuthFilesystemReadScope,
  [WORKSPACE_COLLAB_METHODS.putSpaceLayout]: AuthSettingsWriteScope,
  [WORKSPACE_COLLAB_METHODS.subscribeDeviceControl]: AuthOrchestrationReadScope,
  [WORKSPACE_COLLAB_METHODS.takeDeviceControl]: AuthOrchestrationOperateScope,
  [WORKSPACE_COLLAB_METHODS.releaseDeviceControl]: AuthOrchestrationOperateScope,
  [EXODUS_WS_METHODS.subscribeProjection]: AuthOrchestrationReadScope,
  [EXODUS_WS_METHODS.queryEvidence]: AuthDiagnosticsReadScope,
  [EXODUS_WS_METHODS.readRemoteWorkerDiff]: AuthOrchestrationReadScope,
  [EXODUS_WS_METHODS.readWorkDetail]: AuthOrchestrationReadScope,
  [EXODUS_WS_METHODS.readWorkHistory]: AuthOrchestrationReadScope,
  [EXODUS_WS_METHODS.readWorkBatch]: AuthOrchestrationReadScope,
  [EXODUS_WS_METHODS.readWorkDeliveryHistory]: AuthOrchestrationReadScope,
  [EXODUS_WS_METHODS.dispatchCommand]: AuthOrchestrationOperateScope,
  [EXODUS_PERSONA_QUERY_METHODS.current]: AuthOrchestrationReadScope,
  [EXODUS_PERSONA_QUERY_METHODS.history]: AuthOrchestrationReadScope,
  [EXODUS_TIMELINE_QUERY_METHODS.ruler]: AuthOrchestrationReadScope,
  [EXODUS_TIMELINE_QUERY_METHODS.windowAround]: AuthOrchestrationReadScope,
  [EXODUS_TIMELINE_QUERY_METHODS.search]: AuthOrchestrationReadScope,
  [EXODUS_TIMELINE_QUERY_METHODS.roomHistory]: AuthOrchestrationReadScope,
  [EXODUS_TIMELINE_QUERY_METHODS.editorMaterialSummary]: AuthOrchestrationReadScope,
  [EXODUS_TIMELINE_QUERY_METHODS.sourceRead]: AuthOrchestrationReadScope,
  [EXODUS_RICH_CONTENT_QUERY_METHODS.list]: AuthOrchestrationReadScope,
  [EXODUS_RICH_CONTENT_QUERY_METHODS.replay]: AuthOrchestrationReadScope,
  [EXODUS_RICH_CONTENT_QUERY_METHODS.listSaved]: AuthOrchestrationReadScope,
  [EXODUS_RICH_CONTENT_QUERY_METHODS.save]: AuthOrchestrationOperateScope,
  [EXODUS_RICH_CONTENT_QUERY_METHODS.reuse]: AuthOrchestrationOperateScope,
  [EXODUS_PERSONAL_READ_FOLDER_METHODS.list]: AuthAccessWriteScope,
  [EXODUS_PERSONAL_READ_FOLDER_METHODS.manage]: AuthAccessWriteScope,
  [EXODUS_INBOX_NOTIFICATION_METHODS.list]: AuthOrchestrationReadScope,
  [EXODUS_INBOX_NOTIFICATION_METHODS.setArchived]: AuthOrchestrationOperateScope,
  [EXODUS_OBSERVATION_QUERY_METHODS.snapshot]: AuthOrchestrationReadScope,
  [EXODUS_OBSERVATION_QUERY_METHODS.subscribe]: AuthOrchestrationReadScope,
  [EXODUS_OBSERVATION_QUERY_METHODS.summary]: AuthOrchestrationReadScope,
  [EXODUS_OBSERVATION_QUERY_METHODS.history]: AuthOrchestrationReadScope,
  [EXODUS_OBSERVATION_QUERY_METHODS.subscriptionGet]: AuthOrchestrationReadScope,
  [EXODUS_OBSERVATION_QUERY_METHODS.subscriptionList]: AuthOrchestrationReadScope,
  [EXODUS_OBSERVATION_QUERY_METHODS.workspaceFilePreview]: AuthFilesystemReadScope,
  [EXODUS_OBSERVATION_QUERY_METHODS.currentFile]: AuthFilesystemReadScope,
  [EXODUS_OBSERVATION_QUERY_METHODS.documentExtensions]: AuthSettingsWriteScope,
  [EXODUS_OBSERVATION_QUERY_METHODS.workspaceFileStatus]: AuthOrchestrationReadScope,
  [EXODUS_OBSERVATION_QUERY_METHODS.ruleGet]: AuthOrchestrationReadScope,
  [EXODUS_OBSERVATION_QUERY_METHODS.ruleList]: AuthOrchestrationReadScope,
  [EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.catalog]: AuthOrchestrationReadScope,
  [EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.news]: AuthOrchestrationOperateScope,
  [EXODUS_PUBLIC_FEED_GRANT_METHOD]: AuthAccessWriteScope,
  [EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.forge]: AuthOrchestrationOperateScope,
  [EXODUS_EXTERNAL_MCP_METHODS.list]: AuthSettingsWriteScope,
  [EXODUS_EXTERNAL_MCP_METHODS.oauth]: AuthSettingsWriteScope,
  [EXODUS_EXTERNAL_MCP_METHODS.change]: AuthSettingsWriteScope,
  [EXODUS_EXTERNAL_ACCOUNT_METHODS.list]: AuthOrchestrationReadScope,
  [EXODUS_EXTERNAL_ACCOUNT_METHODS.listGmailLabels]: AuthSettingsWriteScope,
  [EXODUS_EXTERNAL_ACCOUNT_METHODS.get]: AuthOrchestrationReadScope,
  [EXODUS_EXTERNAL_ACCOUNT_METHODS.create]: AuthSettingsWriteScope,
  [EXODUS_EXTERNAL_ACCOUNT_METHODS.revoke]: AuthSettingsWriteScope,
  [EXODUS_EXTERNAL_ACCOUNT_METHODS.beginAuthorization]: AuthSettingsWriteScope,
  [EXODUS_EXTERNAL_ACCOUNT_METHODS.completeAuthorization]: AuthSettingsWriteScope,
  [EXODUS_EXTERNAL_ACCOUNT_METHODS.testConnection]: AuthSettingsWriteScope,
  [EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.snapshot]: AuthOrchestrationReadScope,
  [EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.subscribe]: AuthOrchestrationReadScope,
  [EXODUS_MATTER_METHODS.query]: AuthOrchestrationReadScope,
  [EXODUS_MATTER_METHODS.change]: AuthOrchestrationOperateScope,
  [EXODUS_USAGE_QUERY_METHODS.query]: AuthOrchestrationReadScope,
  [EXODUS_USAGE_QUERY_METHODS.export]: AuthOrchestrationReadScope,
  [EXODUS_VOICE_METHODS.synthesize]: AuthOrchestrationOperateScope,
  [EXODUS_VOICE_METHODS.cancel]: AuthOrchestrationOperateScope,
  [EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact]: AuthOrchestrationReadScope,
  [EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob]: AuthOrchestrationReadScope,
  [EXODUS_MILESTONE_DEEP_LINK_METHODS.open]: AuthOrchestrationReadScope,
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  // Stopping a server signals its processes, as closing a terminal does.
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.serverRunStorageCleanup]: AuthSettingsWriteScope,
  // Restarts the server, as an update does.
  [WS_METHODS.serverReclaimDatabaseSpace]: AuthEnvironmentMaintainScope,
  [WS_METHODS.backupCreate]: AuthEnvironmentMaintainScope,
  [WS_METHODS.backupManage]: AuthEnvironmentMaintainScope,
  [WS_METHODS.backupVerify]: AuthEnvironmentMaintainScope,
  [WS_METHODS.backupRestore]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCheckOtlpEndpoint]: AuthSettingsWriteScope,
  [WS_METHODS.serverCheckSecretSource]: AuthSettingsWriteScope,
  // Listing models spends the stored API key, so only those who can choose a model may.
  [WS_METHODS.serverListTextGeneratorModels]: AuthSettingsWriteScope,
  [WS_METHODS.serverGetProviderQuotas]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRunAction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdateComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSubmitReview]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsReplyToThread]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetThreadResolution]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetReaction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetFilesViewed]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsRequestReviewers]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetLabels]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesCreate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesComment]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesSetState]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesReact]: AuthSourceControlWriteScope,
  // A tracker credential and a project's binding are settings, saved under the same grant.
  [WS_METHODS.issueTrackersConnect]: AuthSettingsWriteScope,
  [WS_METHODS.issueTrackersBindProject]: AuthSettingsWriteScope,
  // Writing a guide runs a model on this environment's providers, which reading one does not.
  [WS_METHODS.pullRequestsGenerateReviewGuide]: AuthOrchestrationOperateScope,
  [WS_METHODS.sourceControlPublishRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlStar]: AuthSourceControlWriteScope,
  // Signing in replaces the server's GitHub credential, as saving a token in Settings does.
  [WS_METHODS.accountUpdateProfile]: AuthSettingsWriteScope,
  [WS_METHODS.remoteAccessConfigure]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInStart]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInWait]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInCancel]: AuthSettingsWriteScope,
  [WS_METHODS.projectCloneStart]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneCancel]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneRetry]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsPull]: AuthSourceControlWriteScope,
  [WS_METHODS.gitStageFiles]: AuthSourceControlWriteScope,
  [WS_METHODS.gitUnstageFiles]: AuthSourceControlWriteScope,
  [WS_METHODS.gitDiscardFiles]: AuthSourceControlWriteScope,
  [WS_METHODS.gitCherryPick]: AuthSourceControlWriteScope,
  [WS_METHODS.gitMergeBranch]: AuthSourceControlWriteScope,
  [WS_METHODS.gitRunStackedAction]: AuthSourceControlWriteScope,
  [WS_METHODS.gitPreparePullRequestThread]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsRemoveWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.workspaceAddTaskFolderRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsSwitchRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsInit]: AuthSourceControlWriteScope,

  // An answer, a resume, a cancel and a start each decide what a run's agents do next.
  [WS_METHODS.workflowsAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsResume]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsStart]: AuthOrchestrationOperateScope,
  // The server runs this file: saving it is running code there, as a terminal does.
  [WS_METHODS.workflowsSaveDefinition]: AuthTerminalOperateScope,
  [WS_METHODS.automationConfirmDraft]: AuthOrchestrationOperateScope,
  [WS_METHODS.automationRejectDraft]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsConfirmPlan]: AuthTerminalOperateScope,
  [WS_METHODS.workflowsRejectPlan]: AuthTerminalOperateScope,
  [WS_METHODS.workflowsDeleteDefinition]: AuthTerminalOperateScope,
  [WS_METHODS.peerLinksLink]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksUnlink]: AuthAccessWriteScope,
  // A link lets every agent here reach the other environment: Settings' bar.
  [WS_METHODS.peerLinksAnswerRequest]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairClient]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairLink]: AuthAccessWriteScope,
  [WS_METHODS.sshHostsDiscover]: AuthAccessReadScope,
  [WS_METHODS.sshHostsTest]: AuthAccessReadScope,
  [WS_METHODS.executionHostsList]: AuthAccessReadScope,
  [WS_METHODS.executionHostsResources]: AuthAccessReadScope,
  [WS_METHODS.botHostGrantsList]: AuthAccessReadScope,
  [WS_METHODS.sshHostsConnect]: AuthAccessWriteScope,
  [WS_METHODS.sshHostsDisconnect]: AuthAccessWriteScope,
  [WS_METHODS.botHostGrantsGrant]: AuthAccessWriteScope,
  [WS_METHODS.botHostGrantsRevoke]: AuthAccessWriteScope,
} as const;
export type ClientGuardedRpcTag = keyof typeof CLIENT_GUARDED_RPC_SCOPES;

const observationHumanCommands = new Set<string>(ObservationHumanCommands);

const decodePrepareThread = Schema.decodeUnknownSync(GitPreparePullRequestThreadInput);
const decodeStackedAction = Schema.decodeUnknownSync(GitRunStackedActionInput);

export function clientRpcRequiredScopes(
  method: string,
  input: unknown,
): readonly AuthEnvironmentScope[] {
  if (
    method === WORKSPACE_COLLAB_METHODS.reviewDraftProposal ||
    method === WORKSPACE_COLLAB_METHODS.decideDraftTaskReview
  )
    return [AuthFilesystemWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope];
  if (method === EXODUS_MATTER_METHODS.change)
    return [AuthOrchestrationOperateScope, AuthOrchestrationReadScope];
  if (
    method === EXODUS_OBSERVATION_QUERY_METHODS.documentExtensions &&
    typeof input === "object" &&
    input !== null &&
    "action" in input &&
    input.action === "list"
  )
    return [AuthOrchestrationReadScope];
  if (method === WS_METHODS.workbenchFolder) {
    const read = [AuthFilesystemReadScope, AuthOrchestrationReadScope] as const;
    if (input && typeof input === "object" && "action" in input) {
      if (input.action === "inspect") return read;
      if (input.action === "confirm" && !("childName" in input))
        return [...read, AuthOrchestrationOperateScope];
    }
    return [...read, AuthOrchestrationOperateScope, AuthFilesystemWriteScope];
  }
  if (method === WS_METHODS.workbenchDocuments) {
    const action =
      input && typeof input === "object" && "action" in input ? input.action : undefined;
    const read = [AuthFilesystemReadScope, AuthOrchestrationReadScope] as const;
    if (
      typeof action === "string" &&
      ["list", "read", "delivery", "history", "version", "locate"].includes(action)
    )
      return read;
    if (action === "reveal") return [...read, AuthOrchestrationOperateScope];
    return [...read, AuthOrchestrationOperateScope, AuthFilesystemWriteScope];
  }
  if (
    method === EXODUS_WS_METHODS.dispatchCommand &&
    typeof input === "object" &&
    input !== null &&
    "command" in input &&
    typeof input.command === "string"
  ) {
    if (input.command === WorkDecideHostGrantCommand) {
      return [AuthOrchestrationOperateScope, AuthOrchestrationReadScope, AuthAccessWriteScope];
    }
    if (input.command === ManageSkillPackageCommand) {
      return [AuthOrchestrationOperateScope, AuthOrchestrationReadScope, AuthSettingsWriteScope];
    }
    if (observationHumanCommands.has(input.command)) {
      return [AuthOrchestrationOperateScope, AuthOrchestrationReadScope];
    }
  }
  if (method === WS_METHODS.gitPreparePullRequestThread && input !== undefined) {
    const payload = decodePrepareThread(input);
    if (payload.mode === "worktree" && payload.threadId !== undefined)
      return [AuthSourceControlWriteScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.gitRunStackedAction && input !== undefined) {
    const payload = decodeStackedAction(input);
    if (
      payload.threadId !== undefined &&
      (payload.action === "create_pr" || payload.action === "commit_push_pr")
    )
      return [AuthSourceControlWriteScope, AuthOrchestrationReadScope];
  }
  return Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)
    ? [CLIENT_GUARDED_RPC_SCOPES[method as ClientGuardedRpcTag]]
    : [];
}
