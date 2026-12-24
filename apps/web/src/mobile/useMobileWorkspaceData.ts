import { useAtomValue } from "@effect/atom-react";
import { selectActiveBots, selectBotById } from "@exodus/client-runtime/bot";
import {
  makeMainSendEnvelope,
  makeSendRoomMessageEnvelope,
  selectMainBindingForBot,
} from "@exodus/client-runtime/conversation";
import { derivePendingThreadRequests } from "@exodus/client-runtime/execution";
import {
  makePauseObservationSubscriptionEnvelope,
  makeResumeObservationSubscriptionEnvelope,
} from "@exodus/client-runtime/observation";
import { activityFeedItems, pendingAttentionItems } from "@exodus/client-runtime/work";
import { createTurnDiffQuery } from "@exodus/client-runtime/workspace";
import type { PersonaDocumentView } from "@exodus/contracts/bot";
import type { RichViewRecord } from "@exodus/contracts/content";
import type { ProviderApprovalDecision } from "@exodus/contracts/execution";
import {
  type BotId,
  type ObservationSubscriptionId,
  type ProviderInstanceId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { useTheme } from "~/appearance/useTheme";
import { connectionAtomRuntime } from "~/connection/runtime";
import type { InboxActivityEntry, InboxObservedKind } from "~/domains/work/inbox/inboxTypes";
import { dispatchOrchestrationCommand } from "~/environments/access";
import { useProjects } from "~/environments/entities";
import {
  useEnvironment,
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/environments/environments";
import {
  exodusStreams,
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusObservationProjection,
} from "~/environments/exodus";
import { primaryServerConfigAtom } from "~/environments/server";
import { environmentThreadDetails } from "~/environments/threads";
import { APP_VERSION } from "~/host/branding";
import { randomUUID } from "~/host/identity/clientIds";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { resolveNextExodusTheme } from "~/shell/command-palette/commandPaletteEntries";
import type { ProviderMarkId } from "~/ui/brand/ProviderMark";
import {
  buildMobileApprovalDispatch,
  canApproveMobilePendingItem,
  projectMobileApprovalTurnItem,
  resolveMobileAutomationApproval,
} from "./mobileApprovals";
import {
  buildMobileModelUpdateEnvelope,
  deriveUserInitials,
  mergeMobileDiffFiles,
  parseMobileAboutMeDocument,
  projectMobileArtifacts,
  projectTurnDiffSnapshotToMobileDiffFiles,
  projectTurnItemsToDiffFiles,
  reconcileOptimisticMessages,
  resolveMobileEffortFromSelection,
  type MobileEffortLevel,
  type OptimisticUserMessage,
} from "./mobileProjections";
import { selectMobileEnvironmentId } from "./mobileState";
import type {
  MobileAutomationGrantOption,
  MobileBotSummary,
  MobileChatTimelineItem,
  MobileModelOption,
  MobileMonitoringSource,
  MobilePendingCard,
  MobileRoomSummary,
  MobileRunningTask,
  MobileWorkspaceViewData,
} from "./mobileState";

const IDLE_THREAD_ATOM = Atom.make(null);
const turnDiffQueryAtom = createTurnDiffQuery(connectionAtomRuntime);

function resolveProviderMark(providerKind: string): ProviderMarkId {
  const normalized = providerKind.toLowerCase();
  if (normalized.includes("anthropic") || normalized.includes("claude")) return "anthropic";
  if (normalized.includes("openai") || normalized.includes("codex") || normalized.includes("gpt")) {
    return "openai";
  }
  if (normalized.includes("google") || normalized.includes("gemini")) return "google";
  if (normalized.includes("xai") || normalized.includes("grok")) return "grok";
  return "anthropic";
}

function resolveMonitoringKind(sourceKind: string): MobileMonitoringSource["kind"] {
  const lower = sourceKind.toLowerCase();
  if (lower.includes("github") || lower.includes("pr") || lower.includes("forge")) return "github";
  if (lower.includes("mail") || lower.includes("gmail") || lower.includes("imap")) return "mail";
  if (lower.includes("calendar")) return "calendar";
  if (lower.includes("rss") || lower.includes("feed")) return "rss";
  return "workspace";
}

function resolveObservedKind(sourceKind: string | undefined): InboxObservedKind | undefined {
  if (!sourceKind) return undefined;
  const lower = sourceKind.toLowerCase();
  if (lower.includes("imap")) return "imap";
  if (lower.includes("mail") || lower.includes("gmail")) return "gmail";
  if (lower.includes("pr") || lower.includes("github") || lower.includes("pull")) {
    return "pull-request";
  }
  if (lower.includes("issue")) return "issue";
  if (lower.includes("calendar")) return "calendar";
  if (lower.includes("rss") || lower.includes("feed")) return "rss";
  return "environment";
}

export interface MobileWorkspaceActions {
  readonly approvePending: (itemId: string, selectedGrant?: MobileAutomationGrantOption) => void;
  readonly rejectPending: (itemId: string) => void;
  readonly approveThreadDecision: (
    requestId: string,
    decision: ProviderApprovalDecision,
    selectedGrant?: MobileAutomationGrantOption,
  ) => void;
  readonly sendMessage: (text: string) => void;
  readonly selectModel: (modelId: string, providerId: string) => void;
  readonly selectEffort: (effort: MobileEffortLevel) => void;
  readonly toggleMonitoringSource: (source: MobileMonitoringSource) => void;
  readonly cycleTheme: () => void;
}

export function useMobileWorkspaceData(input: {
  readonly activeBotId: string | null;
  readonly activeRoomId: string | null;
}): {
  readonly data: MobileWorkspaceViewData;
  readonly actions: MobileWorkspaceActions;
} {
  const gt = useGT();
  const resolveMessages = useMessages();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const environmentId = selectMobileEnvironmentId({
    primaryEnvironmentId,
    savedEnvironments: environments.map((entry) => ({
      environmentId: entry.environmentId,
      connected: entry.connection.phase === "connected",
    })),
  });
  const environment = useEnvironment(environmentId);
  const domain = useExodusDomainProjection(environmentId);
  const observation = useExodusObservationProjection(environmentId);
  const projects = useProjects();
  const serverConfig = useAtomValue(primaryServerConfigAtom);
  const providersByEnvironment = useEnvironmentProviders();
  const dispatchExodus = useExodusDispatchCommand({ reportFailure: false });
  const dispatchOrchestration = useAtomCommand(dispatchOrchestrationCommand, {
    reportFailure: false,
  });
  const readPersonaCurrent = useAtomCommand(exodusStreams.personaCurrent, { reportFailure: false });
  const listRichContent = useAtomCommand(exodusStreams.richContentList, { reportFailure: false });
  const { theme, setTheme } = useTheme();

  const [selectedModelOverride, setSelectedModelOverride] = useState<{
    readonly botId: BotId | null;
    readonly modelId: string;
  } | null>(null);
  const [selectedEffortOverride, setSelectedEffortOverride] = useState<{
    readonly botId: BotId | null;
    readonly effort: MobileEffortLevel;
  } | null>(null);
  const [localSentMessages, setLocalSentMessages] = useState<readonly OptimisticUserMessage[]>([]);
  const [aboutMeState, setAboutMeState] = useState<{
    readonly environmentId: string;
    readonly doc: PersonaDocumentView | null;
  }>({ environmentId: "", doc: null });
  const [richViewsState, setRichViewsState] = useState<{
    readonly key: string;
    readonly views: readonly RichViewRecord[];
  }>({ key: "", views: [] });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- loads persisted about_me persona profile for active environment
  useEffect(() => {
    if (!environmentId) return;
    let cancelled = false;
    void readPersonaCurrent({
      environmentId,
      input: { selector: { kind: "about_me" } },
    }).then((result) => {
      if (cancelled || result._tag !== "Success") return;
      const doc = "selector" in result.value ? result.value : null;
      setAboutMeState({ environmentId, doc });
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, readPersonaCurrent]);

  const effectiveAboutMeDoc =
    environmentId && aboutMeState.environmentId === environmentId ? aboutMeState.doc : null;
  const defaultDisplayName = environment?.label?.trim() || gt("Personal Workspace");
  const parsedAboutMe = parseMobileAboutMeDocument(effectiveAboutMeDoc, defaultDisplayName);
  const workspaceName =
    environment?.label?.trim() || parsedAboutMe.displayName || gt("Personal Workspace");
  const userDisplayName = parsedAboutMe.displayName;
  const userInitials = deriveUserInitials(userDisplayName);

  const activeBots = selectActiveBots(domain.state);
  const resolvedBotId: BotId | null =
    input.activeBotId && selectBotById(domain.state, input.activeBotId as BotId)
      ? (input.activeBotId as BotId)
      : (activeBots[0]?.botId ?? null);
  const activeBotRecord = resolvedBotId ? selectBotById(domain.state, resolvedBotId) : null;

  const activeMainConversation = resolvedBotId
    ? (Object.values(domain.state.conversations).find(
        (conv) => conv.kind === "main" && conv.botId === resolvedBotId,
      ) ?? null)
    : null;
  const activeConversationId = activeMainConversation?.conversationId ?? null;
  const activeBinding = resolvedBotId ? selectMainBindingForBot(domain.state, resolvedBotId) : null;
  const activeThreadId = activeBinding?.threadId ?? null;
  const activeThreadRef =
    environmentId && activeThreadId ? { environmentId, threadId: activeThreadId } : null;
  const threadDetail = useAtomValue(
    activeThreadRef ? environmentThreadDetails.quietThreadAtom(activeThreadRef) : IDLE_THREAD_ATOM,
  );

  const envProjects = projects.filter(
    (p) => environmentId === null || p.environmentId === environmentId,
  );
  const activeProject = envProjects[0] ?? null;
  const activeProjectName = activeProject?.title ?? gt("未连接项目");

  const richViewsKey =
    environmentId && activeConversationId ? `${environmentId}:${activeConversationId}` : "";

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- fetches persisted RichViewRecord list for active conversation artifacts
  useEffect(() => {
    if (!environmentId || !activeConversationId || !richViewsKey) return;
    let cancelled = false;
    void listRichContent({
      environmentId,
      input: { conversationId: activeConversationId },
    }).then((result) => {
      if (cancelled || result._tag !== "Success") return;
      setRichViewsState({ key: richViewsKey, views: result.value.views });
    });
    return () => {
      cancelled = true;
    };
  }, [activeConversationId, environmentId, listRichContent, richViewsKey]);

  const activeRichViews = richViewsState.key === richViewsKey ? richViewsState.views : [];
  const projection = threadDetail?.projection ?? null;
  const userTurnCount =
    projection?.messages.filter((message) => message.role === "user").length ?? 0;

  const turnDiffQuery = useEnvironmentQuery(
    environmentId && activeThreadId && userTurnCount > 0
      ? turnDiffQueryAtom({
          environmentId,
          input: {
            threadId: activeThreadId,
            fromTurnCount: 0,
            toTurnCount: userTurnCount,
            ignoreWhitespace: false,
          },
        })
      : null,
    resolveMessages,
  );

  // Derive pending attention items & activity feed directly from @exodus/client-runtime/work
  const activeThreadPendingRequests = projection ? derivePendingThreadRequests(projection) : null;
  const activeLiveApprovals = activeThreadPendingRequests?.approvals ?? [];
  const activeThreadAttention =
    activeThreadId && projection && activeThreadPendingRequests
      ? [
          {
            id: activeThreadId,
            title: activeBotRecord?.name ?? activeProjectName,
            updatedAt: String(projection.messages.at(-1)?.createdAt ?? ""),
            runtimeRequests: projection.runtimeRequests,
            ...activeThreadPendingRequests,
          },
        ]
      : [];

  const rawPendingAttention = pendingAttentionItems({
    domainState: domain.state,
    observationState: observation.state,
    threads: activeThreadAttention,
  });

  const rawActivityFeed = activityFeedItems({
    domainState: domain.state,
    observationState: observation.state,
    limit: 40,
  });

  const activityEntries: readonly InboxActivityEntry[] = rawActivityFeed.map((entry) => {
    const sub = entry.subscriptionId
      ? observation.state.subscriptions[entry.subscriptionId]
      : undefined;
    const sourceKind = sub?.sourceKind;
    const kind = resolveObservedKind(sourceKind);
    const scope = entry.subscriptionId ?? sourceKind ?? entry.id;
    const label = sourceKind ? `${activeProjectName} · ${sourceKind}` : activeProjectName;
    return {
      id: entry.id,
      summary: entry.title,
      sourceLabel: label,
      timestampLabel: entry.occurredAt ? entry.occurredAt.slice(11, 16) : "",
      ...(kind
        ? {
            observedSource: {
              kind,
              scope,
              label,
            },
          }
        : {}),
    };
  });

  const runningTasks: readonly MobileRunningTask[] = Object.values(domain.state.workItems)
    .filter((item) => item.status === "running" || item.status === "open")
    .map((item) => {
      const bot = item.responsibleBotId ? selectBotById(domain.state, item.responsibleBotId) : null;
      return {
        id: item.workItemId,
        botId: bot?.botId ?? null,
        botName: bot?.name ?? gt("工作区任务"),
        botAvatar: bot?.avatar ?? null,
        statusLabel: gt("运行中"),
        elapsedLabel: item.updatedAt.slice(11, 16),
        title: item.goal,
      };
    });

  const pendingCards: readonly MobilePendingCard[] = rawPendingAttention.map((item) => {
    const bot = item.botId ? selectBotById(domain.state, item.botId) : null;
    const sourceLabel = bot ? `${bot.name} · ${activeProjectName}` : activeProjectName;
    const summaryText = item.detail ?? item.title;
    const [firstLine, ...restLines] = summaryText.split("\n");
    const automationContext =
      item.kind === "automation_approval"
        ? resolveMobileAutomationApproval(item, observation.state)
        : null;
    const canApprove = canApproveMobilePendingItem(
      item,
      observation.state,
      activeLiveApprovals,
      activeThreadId,
    );
    return {
      id: item.runtimeRequestId ?? item.id,
      botId: bot?.botId ?? null,
      botName: bot?.name ?? sourceLabel,
      botAvatar: bot?.avatar ?? null,
      sourceLabel,
      timestampLabel: item.occurredAt ? item.occurredAt.slice(11, 16) : gt("刚刚"),
      title: firstLine?.trim() || item.title,
      body: restLines.join(" ").trim() || summaryText,
      pathSummary: null,
      canApprove,
      canDeny: item.kind === "automation_approval" ? automationContext !== null : canApprove,
      ...(automationContext
        ? {
            automationGrants: automationContext.grants.map((grant) => ({
              grantId: grant.grantId,
              revision: grant.revision,
            })),
          }
        : {}),
      canDismiss: true,
      primaryActionLabel: gt("允许"),
      hasDiff: item.kind === "runtime_approval",
    };
  });

  const bots: readonly MobileBotSummary[] = activeBots.map((bot) => {
    const botPending = pendingCards.filter((item) => item.botId === bot.botId);
    const botRunning = runningTasks.some((task) => task.botId === bot.botId);
    const modelName = bot.defaultModel?.model ?? gt("默认模型");
    return {
      id: bot.botId,
      name: bot.name,
      avatar: bot.avatar ?? null,
      statusLabel: botPending.length > 0 ? gt("待你确认") : botRunning ? gt("运行中") : gt("空闲"),
      statusTone: botPending.length > 0 ? "accent" : "muted",
      summary: botPending[0]?.title ?? (botRunning ? gt("正在执行工作区任务") : gt("等待指令")),
      modelLabel: modelName,
      timestampLabel: botPending[0]?.timestampLabel ?? (botRunning ? gt("运行中") : gt("在线")),
      projectName: activeProjectName,
      pendingCount: botPending.length,
      isRunning: botRunning,
    };
  });

  const rooms: readonly MobileRoomSummary[] = Object.values(domain.state.rooms).map((room) => {
    const members = Object.values(domain.state.roomMembers)
      .filter((member) => member.roomId === room.roomId)
      .map((member) => selectBotById(domain.state, member.botId))
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    return {
      id: room.roomId,
      name: room.name,
      subtitle:
        members.length > 0
          ? gt("{names} · 协作房间", { names: members.map((m) => m.name).join("、") })
          : gt("协作房间"),
      memberNames: members.map((m) => m.name),
      memberAvatars: members.map((m) => ({ name: m.name, avatar: m.avatar ?? null })),
    };
  });

  const timelineItems: MobileChatTimelineItem[] = [];
  const serverMessages = projection?.messages ?? [];
  const turnItems = projection?.turnItems ?? [];

  if (projection) {
    for (const message of serverMessages) {
      if (message.role === "user") {
        timelineItems.push({ id: message.id, kind: "user", text: message.text });
      } else if (message.role === "assistant" && message.text.trim()) {
        timelineItems.push({ id: message.id, kind: "assistant", text: message.text });
      }
    }
    const workRows: Array<{ id: string; icon: "wrench" | "check" | "clock"; label: string }> = [];
    for (const turnItem of turnItems) {
      if (turnItem.type === "approval_request") {
        timelineItems.push({
          id: turnItem.id,
          kind: "approval",
          approval: projectMobileApprovalTurnItem(
            turnItem,
            activeLiveApprovals,
            {
              pending: gt("待审批"),
              completed: gt("已处理"),
              cancelled: gt("已取消"),
              expired: gt("已过期"),
              fallbackTitle: gt("等待审批确认"),
            },
            projection.runtimeRequests,
          ),
        });
      } else if (turnItem.type === "file_change") {
        workRows.push({
          id: turnItem.id,
          icon: "wrench",
          label: turnItem.title ?? turnItem.fileName,
        });
      } else if ("title" in turnItem && typeof turnItem.title === "string" && turnItem.title) {
        workRows.push({
          id: turnItem.id,
          icon: "check",
          label: turnItem.title,
        });
      }
    }
    if (workRows.length > 0) {
      timelineItems.push({ id: "thread-worklog", kind: "worklog", workRows: workRows.slice(-4) });
    }
  }

  const pendingOptimisticMessages = reconcileOptimisticMessages(serverMessages, localSentMessages);
  for (const msg of pendingOptimisticMessages) {
    timelineItems.push({ id: msg.id, kind: "user", text: msg.text });
  }

  if (!timelineItems.some((item) => item.kind === "approval") && pendingCards[0]) {
    const p = pendingCards[0];
    timelineItems.push({
      id: `pending-${p.id}`,
      kind: "approval",
      approval: {
        id: p.id,
        title: p.title,
        badge: gt("待审批 1/{count}", { count: pendingCards.length }),
        command: p.pathSummary ?? p.body,
        canApprove: p.canApprove,
        ...(p.canDeny !== undefined ? { canDeny: p.canDeny } : {}),
        ...(p.automationGrants !== undefined ? { automationGrants: p.automationGrants } : {}),
      },
    });
  }

  const turnDiffFiles =
    turnDiffQuery.data && turnDiffQuery.data.threadId === activeThreadId
      ? projectTurnDiffSnapshotToMobileDiffFiles(turnDiffQuery.data, activeProjectName)
      : [];
  const diffFiles = mergeMobileDiffFiles(turnDiffFiles, projectTurnItemsToDiffFiles(turnItems));

  const relevantWorkItems = Object.values(domain.state.workItems).filter(
    (item) =>
      item.artifacts.length > 0 &&
      (!resolvedBotId || item.responsibleBotId === resolvedBotId) &&
      (!activeProject || !item.projectId || item.projectId === activeProject.id),
  );
  const artifacts = projectMobileArtifacts({
    turnItems,
    richViews: activeRichViews,
    workItems: relevantWorkItems,
  });

  const providers =
    primaryEnvironmentId === null && environmentId !== null
      ? (providersByEnvironment.get(environmentId) ?? [])
      : (serverConfig?.providers ?? []);
  const serverBotModel = activeBotRecord?.defaultModel?.model ?? null;
  const activeModelOverride =
    selectedModelOverride &&
    selectedModelOverride.botId === resolvedBotId &&
    selectedModelOverride.modelId !== serverBotModel
      ? selectedModelOverride.modelId
      : null;
  const botModel = activeModelOverride ?? serverBotModel;

  const serverEffort = resolveMobileEffortFromSelection(activeBotRecord?.defaultModel?.effort);
  const reasoningEffort =
    selectedEffortOverride &&
    selectedEffortOverride.botId === resolvedBotId &&
    selectedEffortOverride.effort !== serverEffort
      ? selectedEffortOverride.effort
      : serverEffort;

  const models: MobileModelOption[] = [];
  for (const provider of providers) {
    const driverName = provider.displayName ?? provider.driver;
    for (const model of provider.models) {
      models.push({
        id: model.slug,
        providerId: provider.instanceId,
        providerMark: resolveProviderMark(provider.driver),
        name: model.name || model.slug,
        tag: driverName,
        description: model.slug,
        isCurrent: botModel ? model.slug === botModel : models.length === 0,
      });
    }
  }

  const monitoringSources: MobileMonitoringSource[] = [];
  const workspaceWatchers: MobileMonitoringSource[] = [];
  let activeMonitoringCount = 0;

  for (const sub of Object.values(observation.state.subscriptions)) {
    if (sub.status === "deleted" || sub.status === "revoked") continue;
    const enabled = sub.status === "active";
    if (enabled) activeMonitoringCount += 1;
    const kind = resolveMonitoringKind(sub.sourceKind);
    const entry: MobileMonitoringSource = {
      id: sub.subscriptionId,
      kind,
      title: sub.sourceKind,
      subtitle: sub.targetKey,
      enabled,
      version: sub.version,
    };
    if (kind === "workspace") workspaceWatchers.push(entry);
    else monitoringSources.push(entry);
  }

  if (workspaceWatchers.length === 0) {
    for (const project of envProjects) {
      workspaceWatchers.push({
        id: `project-${project.id}`,
        kind: "workspace",
        title: project.title,
        subtitle: project.title,
        enabled: true,
        version: null,
      });
    }
  }

  const approvalTurnItems = turnItems.filter((item) => item.type === "approval_request");

  const dispatchApprovalDecision = (
    requestId: string,
    decision: ProviderApprovalDecision,
    selectedGrant?: MobileAutomationGrantOption,
  ) => {
    if (!environmentId) return;
    const command = buildMobileApprovalDispatch({
      requestId,
      decision,
      rawPendingAttention,
      domainState: domain.state,
      observationState: observation.state,
      activeThreadId,
      liveApprovals: activeLiveApprovals,
      turnItems: approvalTurnItems,
      ...(projection ? { runtimeRequests: projection.runtimeRequests } : {}),
      selectedGrant,
      newId: randomUUID,
    });
    if (!command) return;
    if (command.channel === "exodus") {
      void dispatchExodus(environmentId, command.envelope);
      return;
    }
    void dispatchOrchestration({
      environmentId,
      input: command.input,
    });
  };

  const approvePending = (itemId: string, selectedGrant?: MobileAutomationGrantOption) => {
    dispatchApprovalDecision(itemId, "accept", selectedGrant);
  };

  const rejectPending = (itemId: string) => {
    dispatchApprovalDecision(itemId, "decline");
  };

  const sendMessage = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const baseServerUserCount = serverMessages.filter((msg) => msg.role === "user").length;
    setLocalSentMessages((prev) => [
      ...reconcileOptimisticMessages(serverMessages, prev),
      { id: `local-${Date.now()}-${prev.length}`, text: trimmed, baseServerUserCount },
    ]);
    if (!environmentId) return;
    if (input.activeRoomId) {
      const envelope = makeSendRoomMessageEnvelope({
        requestId: randomUUID(),
        roomId: input.activeRoomId as RoomId,
        text: trimmed,
      });
      void dispatchExodus(environmentId, envelope);
    } else if (resolvedBotId) {
      const envelope = makeMainSendEnvelope({
        requestId: randomUUID(),
        botId: resolvedBotId,
        text: trimmed,
      });
      void dispatchExodus(environmentId, envelope);
    }
  };

  const dispatchModelSelection = (
    providerId: ProviderInstanceId,
    modelId: string,
    effort: MobileEffortLevel,
  ) => {
    if (!environmentId || !resolvedBotId || !activeConversationId) return;
    const envelope = buildMobileModelUpdateEnvelope({
      botId: resolvedBotId,
      botVersion: activeBotRecord?.version ?? null,
      conversationId: activeConversationId,
      targetLabel: activeBotRecord?.name ?? "Exodus",
      projectName: activeProject?.title ?? null,
      projectId: activeProject?.id ?? null,
      providerId,
      modelId,
      effort,
      requestId: randomUUID(),
    });
    if (envelope) {
      void dispatchExodus(environmentId, envelope);
    }
  };

  const selectModel = (modelId: string, providerId: string) => {
    setSelectedModelOverride({ botId: resolvedBotId, modelId });
    const resolvedProviderId =
      (providerId as ProviderInstanceId | undefined) ?? activeBotRecord?.defaultModel?.instanceId;
    if (resolvedProviderId) {
      dispatchModelSelection(resolvedProviderId, modelId, reasoningEffort);
    }
  };

  const selectEffort = (nextEffort: MobileEffortLevel) => {
    setSelectedEffortOverride({ botId: resolvedBotId, effort: nextEffort });
    const currentOption = models.find((m) => m.isCurrent) ?? models[0] ?? null;
    const providerId =
      (currentOption?.providerId as ProviderInstanceId | undefined) ??
      activeBotRecord?.defaultModel?.instanceId;
    const modelId = currentOption?.id ?? activeBotRecord?.defaultModel?.model;
    if (providerId && modelId) {
      dispatchModelSelection(providerId, modelId, nextEffort);
    }
  };

  const toggleMonitoringSource = (source: MobileMonitoringSource) => {
    if (!environmentId || source.version === null) return;
    const envelope = source.enabled
      ? makePauseObservationSubscriptionEnvelope({
          requestId: randomUUID(),
          subscriptionId: source.id as ObservationSubscriptionId,
          expectedVersion: source.version,
        })
      : makeResumeObservationSubscriptionEnvelope({
          requestId: randomUUID(),
          subscriptionId: source.id as ObservationSubscriptionId,
          expectedVersion: source.version,
        });
    void dispatchExodus(environmentId, envelope);
  };

  const cycleTheme = () => {
    setTheme(resolveNextExodusTheme(theme));
  };

  const themeLabel =
    theme === "grove"
      ? gt("Grove 浅色")
      : theme === "dark"
        ? gt("深色")
        : theme === "ember"
          ? gt("Ember")
          : gt("Ocean");

  const data: MobileWorkspaceViewData = {
    workspaceName,
    userDisplayName,
    userInitials,
    hostStatusLabel:
      environment?.connection.phase === "connected" ? gt("主主机已连接") : gt("主主机离线"),
    activeProjectName,
    projectCount: envProjects.length,
    appVersion: APP_VERSION,
    themeLabel,
    defaultModelLabel: models.find((m) => m.isCurrent)?.name ?? gt("未配置模型"),
    reasoningEffort,
    automationRuleCount: Object.keys(observation.state.rules).length,
    activeMonitoringCount,
    bots,
    rooms,
    pendingCards,
    runningTasks,
    activityEntries,
    timelineItems,
    models,
    artifacts,
    diffFiles,
    monitoringSources,
    workspaceWatchers,
  };

  return {
    data,
    actions: {
      approvePending,
      rejectPending,
      approveThreadDecision: dispatchApprovalDecision,
      sendMessage,
      selectModel,
      selectEffort,
      toggleMonitoringSource,
      cycleTheme,
    },
  };
}
