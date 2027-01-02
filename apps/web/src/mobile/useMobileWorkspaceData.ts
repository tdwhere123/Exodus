import type { ProviderApprovalDecision } from "@exodus/contracts/execution";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useGT, useMessages } from "gt-react";
import {
  mainPresenceFeedback,
  neighborActivity,
  useMainPortraitReactionSource,
} from "~/domains/relations/avatar/neighborPresence";

import { APP_VERSION } from "~/host/branding";
import { useMobileAttentionData } from "./mobileAttention";
import { useMobileComposer } from "./mobileComposer";
import { useMobileContactsData } from "./mobileContacts";
import { useMobileConversationData } from "./mobileConversation";
import { useMobileEnvironment } from "./mobileEnvironment";
import type { MobileEffortLevel } from "./mobileProjections";
import { useMobileSettingsData } from "./mobileSettings";
import {
  deriveMobileHostConnectionState,
  type MobileAutomationGrantOption,
  type MobileMonitoringSource,
  type MobileWorkspaceViewData,
} from "./mobileState";

export interface MobileWorkspaceActions {
  readonly retryConnection?: (() => void) | undefined;
  readonly selectEnvironment?: (environmentId: EnvironmentId) => void;
  readonly approvePending: (itemId: string, selectedGrant?: MobileAutomationGrantOption) => void;
  readonly rejectPending: (itemId: string) => void;
  readonly approveThreadDecision: (
    requestId: string,
    decision: ProviderApprovalDecision,
    selectedGrant?: MobileAutomationGrantOption,
  ) => void;
  readonly setComposerDraft?: ((draft: string) => void) | undefined;
  readonly selectConversationTarget?: ((conversationId: ConversationId | null) => void) | undefined;
  readonly composerControls?: ReturnType<typeof useMobileComposer>["controls"] | undefined;
  readonly sendMessage: (text?: string) => void;
  readonly retryUnknownSend?: (() => void) | undefined;
  readonly dismissSendRecovery?: (() => void) | undefined;
  readonly selectModel: (modelId: string, providerId: string) => void;
  readonly selectEffort: (effort: MobileEffortLevel) => void;
  readonly toggleMonitoringSource: (source: MobileMonitoringSource) => void;
  readonly cycleTheme: () => void;
}

/**
 * Thin composition facade wiring focused mobile domain hooks onto the shared
 * @exodus/client-runtime projections and InteractionTargetStore composer authority.
 */
export function useMobileWorkspaceData(input: {
  readonly activeBotId: string | null;
  readonly activeRoomId: string | null;
  readonly artifactHistoryVisible: boolean;
}): {
  readonly data: MobileWorkspaceViewData;
  readonly actions: MobileWorkspaceActions;
} {
  const gt = useGT();
  const resolve = useMessages();
  const env = useMobileEnvironment();
  const settings = useMobileSettingsData({
    environmentId: env.environmentId,
    environmentLabel: env.environment?.label,
  });
  const attention = useMobileAttentionData({
    environmentId: env.environmentId,
    projects: env.allEnvProjects,
  });
  const contacts = useMobileContactsData({
    environmentId: env.environmentId,
    projects: env.allEnvProjects,
    pendingCards: attention.pendingCards,
    runningTasks: attention.runningTasks,
    runningThreadIds: attention.runningThreadIds,
  });
  const conversation = useMobileConversationData({
    artifactHistoryVisible: input.artifactHistoryVisible,
    environmentId: env.environmentId,
    activeBotId: input.activeBotId,
    activeRoomId: input.activeRoomId,
    projects: env.allEnvProjects,
    pendingCards: attention.pendingCards,
    runningTasks: attention.runningTasks,
    runningThreadIds: attention.runningThreadIds,
    threadsById: attention.threadsById,
  });
  const composer = useMobileComposer({
    environmentId: env.environmentId,
    primaryEnvironmentId: env.primaryEnvironmentId,
    target: conversation.target,
    domainState: conversation.domainState,
    online: conversation.ready && env.environment?.connection.phase === "connected",
    hostConnected: env.environment?.connection.phase === "connected",
  });

  const activeApprovalContext = {
    activeThreadId: conversation.target.threadId,
    liveApprovals: conversation.activeLiveApprovals,
    turnItems: conversation.approvalTurnItems,
    ...(conversation.activeThreadRuntimeRequests
      ? { runtimeRequests: conversation.activeThreadRuntimeRequests }
      : {}),
  };

  const approvePending = (itemId: string, selectedGrant?: MobileAutomationGrantOption) => {
    attention.dispatchApprovalDecision(itemId, "accept", selectedGrant, activeApprovalContext);
  };

  const rejectPending = (itemId: string) => {
    attention.dispatchApprovalDecision(itemId, "decline", undefined, activeApprovalContext);
  };

  const approveThreadDecision = (
    requestId: string,
    decision: ProviderApprovalDecision,
    selectedGrant?: MobileAutomationGrantOption,
  ) => {
    attention.dispatchApprovalDecision(requestId, decision, selectedGrant, activeApprovalContext);
  };

  const hostConnectionState = deriveMobileHostConnectionState({
    environmentId: env.environmentId,
    phase: env.environment?.connection.phase,
    savedEnvironmentCount: env.environments.length,
    hasPrimaryEnvironment: env.primaryEnvironmentId !== null,
  });

  const hostStatusLabel =
    hostConnectionState === "unpaired"
      ? gt("Host not paired")
      : hostConnectionState === "connecting"
        ? gt("Connecting")
        : hostConnectionState === "connected"
          ? gt("Connected")
          : gt("Host offline");

  const mainFeedback = mainPresenceFeedback(
    conversation.mainPresence,
    conversation.ready,
    composer.composer.sendPhase,
  );
  const reactionSource = useMainPortraitReactionSource(
    env.environmentId,
    conversation.mainPresence,
    conversation.ready,
  );
  const data: MobileWorkspaceViewData = {
    workspaceName: settings.workspaceName,
    userDisplayName: settings.userDisplayName,
    userInitials: settings.userInitials,
    userAvatar: settings.userAvatar,
    hostConnectionState,
    hostStatusLabel,
    activeProjectName: conversation.target.projectName,
    projectCount: env.envProjects.length,
    appVersion: APP_VERSION,
    themeLabel: settings.themeLabel,
    defaultModelLabel: composer.defaultModelLabel,
    modelCatalogStatus: composer.modelCatalogStatus,
    reasoningEffort: composer.reasoningEffort,
    automationRuleCount: settings.automationRuleCount,
    activeMonitoringCount: settings.activeMonitoringCount,
    monitoringStatus: settings.monitoringStatus,
    activeConversation: conversation.target.activeConversation
      ? {
          ...conversation.target.activeConversation,
          isRunning: composer.controls.queues.some(({ queue }) => queue.activeRun !== null),
        }
      : null,
    composer: composer.composer,
    bots: contacts.bots,
    botDirectoryStatus: contacts.directoryStatus,
    rooms: contacts.rooms,
    pendingCards: attention.pendingCards,
    runningTasks: attention.runningTasks,
    activityEntries: attention.activityEntries,
    timelineItems: conversation.timelineItems,
    timelineRows: conversation.timelineRows,
    readContext: conversation.readContext,
    acceptedHandoffs: conversation.acceptedHandoffs,
    mainFeedback:
      conversation.target.kind === "main"
        ? {
            state: mainFeedback.state,
            statusText: mainFeedback.message ? resolve(mainFeedback.message) : "",
            replying: Boolean(mainFeedback.replying),
            activity: neighborActivity(conversation.mainPresence) ?? "static",
            reactionSource,
          }
        : undefined,
    timelineEnvironmentId: conversation.timelineEnvironmentId,
    resolveRoomBotName: conversation.resolveRoomBotName,
    renderRichContentSlot: conversation.renderRichContentSlot,
    onOpenTimelineAnchor: conversation.onOpenTimelineAnchor,
    requestArrival: conversation.requestArrival,
    runtimeRequestStatusById: conversation.runtimeRequestStatusById,
    history: conversation.history,
    environments:
      env.primaryEnvironmentId === null
        ? env.environments.map((entry) => ({
            environmentId: entry.environmentId,
            label: entry.label,
            connected: entry.connection.phase === "connected",
          }))
        : [],
    environmentId: env.environmentId,
    renderRoomContent: conversation.renderRoomContent,
    models: composer.models,
    artifacts: conversation.artifacts,
    artifactHistory: conversation.artifactHistory,
    diffFiles: conversation.diffFiles,
    monitoringSources: settings.monitoringSources,
    workspaceWatchers: settings.workspaceWatchers,
  };

  return {
    data,
    actions: {
      selectEnvironment: env.selectEnvironment,
      retryConnection: env.retryConnection,
      approvePending,
      rejectPending,
      approveThreadDecision,
      setComposerDraft: composer.setComposerDraft,
      selectConversationTarget: composer.selectConversationTarget,
      composerControls: composer.controls,
      sendMessage: composer.sendMessage,
      retryUnknownSend: composer.retryUnknownSend,
      dismissSendRecovery: composer.dismissSendRecovery,
      selectModel: composer.selectModel,
      selectEffort: composer.selectEffort,
      toggleMonitoringSource: settings.toggleMonitoringSource,
      cycleTheme: settings.cycleTheme,
    },
  };
}
