import type { ExodusCommandTag } from "@exodus/contracts/protocol/command";
import type { ExodusRpcGroup } from "@exodus/contracts/protocol/rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";

type ExodusRpc = RpcGroup.Rpcs<typeof ExodusRpcGroup>;
export type ExodusRpcTag = ExodusRpc["_tag"];

type ServerOnlyBinding = { readonly kind: "server_only"; readonly reason: string };
type ClientRuntimeBinding = { readonly kind: "client_runtime"; readonly binding: string };
export type RpcBindingEntry =
  | (ClientRuntimeBinding & { readonly member?: string })
  | ServerOnlyBinding;
export type CommandBindingEntry = ClientRuntimeBinding | ServerOnlyBinding;

export const EXODUS_RPC_BINDING_MATRIX = {
  "exodus.command.dispatch": {
    kind: "client_runtime",
    binding: "createExodusDispatchCommand",
  },
  "exodus.projection.subscribe": {
    kind: "client_runtime",
    binding: "subscribeDomainProjection",
  },
  "exodus.evidence.query": {
    kind: "client_runtime",
    binding: "createExodusEvidenceQueryCommand",
  },
  "exodus.persona.current": {
    kind: "client_runtime",
    binding: "getExodusEnvironmentStreams",
    member: "personaCurrent",
  },
  "exodus.persona.history": {
    kind: "client_runtime",
    binding: "getExodusEnvironmentStreams",
    member: "personaHistory",
  },
  "exodus.timeline.ruler": {
    kind: "client_runtime",
    binding: "createTimelineQueryInvoker",
    member: "ruler",
  },
  "exodus.timeline.windowAround": {
    kind: "client_runtime",
    binding: "createTimelineQueryInvoker",
    member: "windowAround",
  },
  "exodus.timeline.search": {
    kind: "client_runtime",
    binding: "createTimelineQueryInvoker",
    member: "search",
  },
  "exodus.work.readDetail": {
    kind: "client_runtime",
    binding: "createWorkDetailQuery",
  },
  "exodus.work.readHistory": {
    kind: "client_runtime",
    binding: "createWorkHistoryQuery",
  },
  "exodus.work.readBatch": {
    kind: "client_runtime",
    binding: "createWorkBatchQuery",
  },
  "exodus.work.readDeliveryHistory": {
    kind: "client_runtime",
    binding: "createWorkDeliveryHistoryQuery",
  },
  "exodus.work.readRemoteWorkerDiff": {
    kind: "server_only",
    reason: "The remote Worker result view reads a single diff via its environment command.",
  },
  "exodus.timeline.roomHistory": {
    kind: "client_runtime",
    binding: "createTimelineQueryInvoker",
    member: "roomHistory",
  },
  "exodus.timeline.editorMaterialSummary": {
    kind: "client_runtime",
    binding: "getExodusEnvironmentStreams",
    member: "editorMaterialSummary",
  },
  "exodus.timeline.sourceRead": {
    kind: "client_runtime",
    binding: "getExodusEnvironmentStreams",
    member: "sourceRead",
  },
  "exodus.richContent.list": {
    kind: "client_runtime",
    binding: "createExodusRichContentListCommand",
  },
  "exodus.richContent.replay": {
    kind: "client_runtime",
    binding: "createExodusRichContentReplayCommand",
  },
  "exodus.richContent.listSaved": {
    kind: "client_runtime",
    binding: "createExodusRichContentListSavedCommand",
  },
  "exodus.richContent.save": {
    kind: "client_runtime",
    binding: "createExodusRichContentSaveCommand",
  },
  "personalReadFolders.list": {
    kind: "client_runtime",
    binding: "createPersonalReadFolderAccess",
    member: "list",
  },
  "personalReadFolders.manage": {
    kind: "client_runtime",
    binding: "createPersonalReadFolderAccess",
    member: "manage",
  },
  "exodus.richContent.reuse": {
    kind: "client_runtime",
    binding: "createExodusRichContentReuseCommand",
  },
  "exodus.observation.snapshot": {
    kind: "client_runtime",
    binding: "createExodusObservationSnapshotCommand",
  },
  "exodus.observation.subscribe": {
    kind: "client_runtime",
    binding: "getExodusEnvironmentStreams",
    member: "observationProjection",
  },
  "exodus.observation.summary": {
    kind: "client_runtime",
    binding: "createExodusObservationSummaryCommand",
  },
  "exodus.observation.history": {
    kind: "client_runtime",
    binding: "createExodusObservationHistoryCommand",
  },
  "exodus.observation.subscription.get": {
    kind: "client_runtime",
    binding: "createExodusObservationSubscriptionGetCommand",
  },
  "exodus.observation.subscription.list": {
    kind: "client_runtime",
    binding: "createExodusObservationSubscriptionListCommand",
  },
  "exodus.observation.workspaceFiles.current": {
    kind: "server_only",
    reason: "The editor reads one managed file via the selected environment command.",
  },
  "exodus.observation.documentExtensions": {
    kind: "client_runtime",
    binding: "getExodusEnvironmentStreams",
    member: "documentExtensions",
  },
  "exodus.observation.workspaceFiles.preview": {
    kind: "server_only",
    reason: "Web observation settings invokes the generic environment command for one path.",
  },
  "exodus.observation.workspaceFiles.status": {
    kind: "server_only",
    reason: "Web observation settings reads the selected Host's mount receipt directly.",
  },
  "exodus.automation.rule.get": {
    kind: "client_runtime",
    binding: "createExodusAutomationRuleGetCommand",
  },
  "exodus.automation.rule.list": {
    kind: "client_runtime",
    binding: "createExodusAutomationRuleListCommand",
  },
  "exodus.inbox.notification.list": {
    kind: "server_only",
    reason: "The desktop owner's web inbox reads the Host's durable archive directly.",
  },
  "exodus.inbox.notification.setArchived": {
    kind: "server_only",
    reason: "The desktop owner's web inbox writes archive state directly to the Host.",
  },
  "exodus.observation.sources.forge": {
    kind: "client_runtime",
    binding: "createObservationCatalogQueries",
    member: "queryForgeSource",
  },
  "exodus.observation.sources.news": {
    kind: "client_runtime",
    binding: "createObservationCatalogQueries",
    member: "queryNewsSource",
  },
  "exodus.observation.sources.catalog": {
    kind: "server_only",
    reason: "FE-23 reads the source catalog. This card exposes the server method only.",
  },
  "exodus.externalMcp.list": {
    kind: "server_only",
    reason: "Host settings catalog read directly by the web environment command.",
  },
  "exodus.externalMcp.oauth": {
    kind: "server_only",
    reason: "Host settings authorization uses the environment RPC directly.",
  },
  "exodus.externalMcp.change": {
    kind: "server_only",
    reason: "Host settings mutation used directly by the web environment command.",
  },
  "exodus.externalAccount.list": {
    kind: "server_only",
    reason: "FE-23 lists external accounts. This card exposes the server method only.",
  },
  "exodus.externalAccount.listGmailLabels": {
    kind: "client_runtime",
    binding: "createObservationCatalogQueries",
    member: "listGmailLabels",
  },
  "exodus.observation.publicFeedGrant": {
    kind: "client_runtime",
    binding: "createObservationCatalogQueries",
    member: "publicFeedGrant",
  },
  "exodus.externalAccount.get": {
    kind: "server_only",
    reason: "FE-23 reads one external account. This card exposes the server method only.",
  },
  "exodus.externalAccount.create": {
    kind: "server_only",
    reason: "FE-23 creates an external account. This card exposes the server method only.",
  },
  "exodus.externalAccount.revoke": {
    kind: "server_only",
    reason: "FE-23 revokes an external account. This card exposes the server method only.",
  },
  "exodus.externalAccount.beginAuthorization": {
    kind: "server_only",
    reason: "FE-23 starts OAuth2 PKCE. This card exposes the server method only.",
  },
  "exodus.externalAccount.completeAuthorization": {
    kind: "server_only",
    reason: "FE-23 completes OAuth2 PKCE. This card exposes the server method only.",
  },
  "exodus.externalAccount.testConnection": {
    kind: "server_only",
    reason: "FE-23 tests an external account. This card exposes the server method only.",
  },
  "exodus.matter.query": {
    kind: "client_runtime",
    binding: "getExodusEnvironmentStreams",
    member: "matterQuery",
  },
  "exodus.matter.change": {
    kind: "client_runtime",
    binding: "getExodusEnvironmentStreams",
    member: "matterChange",
  },
  "exodus.usage.query": {
    kind: "client_runtime",
    binding: "createExodusUsageQueryCommand",
  },
  "exodus.usage.export": {
    kind: "server_only",
    reason: "Usage export is a server read. The client has no export command yet.",
  },
  "exodus.voice.synthesize": {
    kind: "server_only",
    reason: "Speech synthesis is a server operation. The client has no voice command yet.",
  },
  "exodus.voice.cancel": {
    kind: "server_only",
    reason: "Speech cancellation is a server operation. The client has no voice command yet.",
  },
  "exodus.lifecycle.archiveImpact": {
    kind: "client_runtime",
    binding: "createExodusArchiveImpactQueryCommand",
  },
  "exodus.lifecycle.deletionJob": {
    kind: "client_runtime",
    binding: "createExodusDeletionJobQueryCommand",
  },
  "exodus.milestoneDeepLink.open": {
    kind: "client_runtime",
    binding: "createResolveResourceRefCommand",
  },
  "exodus.physicalResource.snapshot": {
    kind: "client_runtime",
    binding: "createExodusPhysicalResourceSnapshotCommand",
  },
  "exodus.physicalResource.subscribe": {
    kind: "client_runtime",
    binding: "subscribePhysicalResourceAdmission",
  },
} as const satisfies Record<ExodusRpcTag, RpcBindingEntry>;

export const EXODUS_COMMAND_BINDING_MATRIX = {
  "bot.project.grant": { kind: "client_runtime", binding: "makeGrantBotProjectEnvelope" },
  "bot.project.revoke": { kind: "client_runtime", binding: "makeRevokeBotProjectEnvelope" },
  "access.approveProjectGrantRequest": {
    kind: "client_runtime",
    binding: "makeApproveProjectGrantRequestEnvelope",
  },
  "access.rejectProjectGrantRequest": {
    kind: "client_runtime",
    binding: "makeRejectProjectGrantRequestEnvelope",
  },
  "bot.create": { kind: "client_runtime", binding: "makeCreateBotEnvelope" },
  "bot.rename": { kind: "client_runtime", binding: "makeRenameBotEnvelope" },
  "bot.updateAvatar": { kind: "client_runtime", binding: "makeUpdateBotAvatarEnvelope" },
  "bot.updateDefaultModel": {
    kind: "client_runtime",
    binding: "makeUpdateBotDefaultModelEnvelope",
  },
  "bot.setVoiceProfile": { kind: "client_runtime", binding: "makeSetBotVoiceProfileEnvelope" },
  "bot.setMain": { kind: "client_runtime", binding: "makeSetMainBotEnvelope" },
  "bot.batchRetryFailed": { kind: "client_runtime", binding: "makeRetryFailedBotBatchEnvelope" },
  "bot.manageSkillPackage": { kind: "client_runtime", binding: "makeManageSkillPackageEnvelope" },
  "bot.setSkillEnabled": { kind: "client_runtime", binding: "makeSetBotSkillEnabledEnvelope" },
  "bot.setSkillsConfig": { kind: "client_runtime", binding: "makeSetBotSkillsConfigEnvelope" },
  "bot.archive": { kind: "client_runtime", binding: "makeArchiveBotEnvelope" },
  "bot.restore": { kind: "client_runtime", binding: "makeRestoreBotEnvelope" },
  "bot.permanentDelete": { kind: "client_runtime", binding: "makePermanentDeleteBotEnvelope" },
  "bot.resumeDeletionCleanup": {
    kind: "client_runtime",
    binding: "makeResumeDeletionCleanupEnvelope",
  },
  "persona.about_me.edit": { kind: "client_runtime", binding: "makeEditAboutMeEnvelope" },
  "persona.revert": { kind: "client_runtime", binding: "makeRevertPersonaEnvelope" },
  "persona.reset": { kind: "client_runtime", binding: "makeResetPersonaEnvelope" },
  "main.send": { kind: "client_runtime", binding: "makeMainSendEnvelope" },
  "main.stopRun": { kind: "client_runtime", binding: "makeMainStopRunEnvelope" },
  "main.editQueuedItem": { kind: "client_runtime", binding: "makeMainEditQueuedItemEnvelope" },
  "main.cancelQueuedItem": { kind: "client_runtime", binding: "makeMainCancelQueuedItemEnvelope" },
  "main.promoteQueuedItemToSteer": {
    kind: "client_runtime",
    binding: "makeMainPromoteQueuedItemToSteerEnvelope",
  },
  "main.resumeQueue": { kind: "client_runtime", binding: "makeMainResumeQueueEnvelope" },
  "main.clearQueue": { kind: "client_runtime", binding: "makeMainClearQueueEnvelope" },
  "main.updateModel": { kind: "client_runtime", binding: "makeMainUpdateModelEnvelope" },
  "segment.switchProject": { kind: "client_runtime", binding: "makeSegmentSwitchProjectEnvelope" },
  "segment.openNew": { kind: "client_runtime", binding: "makeSegmentOpenNewEnvelope" },
  "segment.restore": { kind: "client_runtime", binding: "makeSegmentRestoreEnvelope" },
  "segment.restart": { kind: "client_runtime", binding: "makeSegmentRestartEnvelope" },
  "segment.confirmRestartSummary": {
    kind: "client_runtime",
    binding: "makeSegmentConfirmRestartSummaryEnvelope",
  },
  "chapter.createMark": { kind: "client_runtime", binding: "makeChapterCreateMarkEnvelope" },
  "chapter.renameMark": { kind: "client_runtime", binding: "makeChapterRenameMarkEnvelope" },
  "chapter.deleteMark": { kind: "client_runtime", binding: "makeChapterDeleteMarkEnvelope" },
  "conversation.markRead": { kind: "client_runtime", binding: "makeConversationMarkReadEnvelope" },
  "conversation.markAllRead": {
    kind: "client_runtime",
    binding: "makeConversationMarkAllReadEnvelope",
  },
  "room.create": { kind: "client_runtime", binding: "makeCreateRoomEnvelope" },
  "room.rename": { kind: "client_runtime", binding: "makeRenameRoomEnvelope" },
  "room.addMember": { kind: "client_runtime", binding: "makeAddRoomMemberEnvelope" },
  "room.removeMember": { kind: "client_runtime", binding: "makeRemoveRoomMemberEnvelope" },
  "room.changeCoordinator": {
    kind: "client_runtime",
    binding: "makeChangeRoomCoordinatorEnvelope",
  },
  "room.setProject": { kind: "client_runtime", binding: "makeSetRoomProjectEnvelope" },
  "room.decideInvitation": { kind: "client_runtime", binding: "makeDecideRoomInvitationEnvelope" },
  "room.setInvitationGrant": {
    kind: "client_runtime",
    binding: "makeSetRoomInvitationGrantEnvelope",
  },
  "room.sendMessage": { kind: "client_runtime", binding: "makeSendRoomMessageEnvelope" },
  "room.reconcileDelivery": {
    kind: "client_runtime",
    binding: "makeReconcileRoomDeliveryEnvelope",
  },
  "room.retryDelivery": { kind: "client_runtime", binding: "makeRetryRoomDeliveryEnvelope" },
  "room.cancelDelivery": { kind: "client_runtime", binding: "makeCancelRoomDeliveryEnvelope" },
  "room.stopMemberRun": { kind: "client_runtime", binding: "makeStopRoomMemberRunEnvelope" },
  "room.resumeMemberQueue": {
    kind: "client_runtime",
    binding: "makeRoomResumeMemberQueueEnvelope",
  },
  "room.clearMemberQueue": { kind: "client_runtime", binding: "makeRoomClearMemberQueueEnvelope" },
  "fork.createNative": { kind: "client_runtime", binding: "makeCreateNativeForkEnvelope" },
  "fork.createSummaryContinuation": {
    kind: "client_runtime",
    binding: "makeCreateSummaryContinuationEnvelope",
  },
  "fork.updateModelOverride": {
    kind: "client_runtime",
    binding: "makeUpdateForkModelOverrideEnvelope",
  },
  "fork.sendMessage": { kind: "client_runtime", binding: "makeSendForkMessageEnvelope" },
  "fork.bringBackConclusion": {
    kind: "client_runtime",
    binding: "makeBringBackForkConclusionEnvelope",
  },
  "fork.stopRun": { kind: "client_runtime", binding: "makeForkStopRunEnvelope" },
  "fork.resumeQueue": { kind: "client_runtime", binding: "makeForkResumeQueueEnvelope" },
  "fork.clearQueue": { kind: "client_runtime", binding: "makeForkClearQueueEnvelope" },
  "work.cancel": { kind: "client_runtime", binding: "makeCancelWorkEnvelope" },
  "work.retry": { kind: "client_runtime", binding: "makeRetryWorkEnvelope" },
  "work.markUiDelivered": { kind: "client_runtime", binding: "makeMarkWorkUiDeliveredEnvelope" },
  "work.markUserViewed": { kind: "client_runtime", binding: "makeMarkWorkUserViewedEnvelope" },
  "work.answerRuntimeRequest": {
    kind: "client_runtime",
    binding: "makeAnswerWorkRuntimeRequestEnvelope",
  },
  "work.setForkRemoteFocus": { kind: "client_runtime", binding: "makeSetForkRemoteFocusEnvelope" },
  "work.decideHostGrant": { kind: "client_runtime", binding: "makeDecideHostGrantEnvelope" },
  "rich_view.action": { kind: "client_runtime", binding: "makeRichViewCommandEnvelope" },
  "observation.subscription.create": {
    kind: "client_runtime",
    binding: "makeCreateObservationSubscriptionEnvelope",
  },
  "observation.subscription.update": {
    kind: "client_runtime",
    binding: "makeUpdateObservationSubscriptionEnvelope",
  },
  "observation.subscription.pause": {
    kind: "client_runtime",
    binding: "makePauseObservationSubscriptionEnvelope",
  },
  "observation.subscription.resume": {
    kind: "client_runtime",
    binding: "makeResumeObservationSubscriptionEnvelope",
  },
  "observation.subscription.delete": {
    kind: "client_runtime",
    binding: "makeDeleteObservationSubscriptionEnvelope",
  },
  "automation.rule.create": { kind: "client_runtime", binding: "makeCreateAutomationRuleEnvelope" },
  "automation.rule.update": { kind: "client_runtime", binding: "makeUpdateAutomationRuleEnvelope" },
  "automation.rule.pause": { kind: "client_runtime", binding: "makePauseAutomationRuleEnvelope" },
  "automation.rule.resume": { kind: "client_runtime", binding: "makeResumeAutomationRuleEnvelope" },
  "automation.rule.revoke": { kind: "client_runtime", binding: "makeRevokeAutomationRuleEnvelope" },
  "automation.putGrant": { kind: "client_runtime", binding: "makePutAutomationGrantEnvelope" },
  "automation.revokeGrant": {
    kind: "client_runtime",
    binding: "makeRevokeAutomationGrantEnvelope",
  },
  "automation.confirmProposal": {
    kind: "client_runtime",
    binding: "makeConfirmAutomationProposalEnvelope",
  },
  "automation.rejectProposal": {
    kind: "client_runtime",
    binding: "makeRejectAutomationProposalEnvelope",
  },
  "automation.setPaused": {
    kind: "client_runtime",
    binding: "makeSetAutomationRulePausedEnvelope",
  },
  "disclosure.grant": { kind: "client_runtime", binding: "makeGrantSourceDisclosureEnvelope" },
  "disclosure.revoke": { kind: "client_runtime", binding: "makeRevokeSourceDisclosureEnvelope" },
} as const satisfies Record<ExodusCommandTag, CommandBindingEntry>;
