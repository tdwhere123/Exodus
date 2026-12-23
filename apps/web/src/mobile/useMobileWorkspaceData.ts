import { useAtomValue } from "@effect/atom-react";
import { selectActiveBots, selectBotById } from "@exodus/client-runtime/bot";
import {
  makeMainSendEnvelope,
  makeSendRoomMessageEnvelope,
  selectMainBindingForBot,
} from "@exodus/client-runtime/conversation";
import {
  makePauseObservationSubscriptionEnvelope,
  makeResumeObservationSubscriptionEnvelope,
} from "@exodus/client-runtime/observation";
import type { ProviderApprovalDecision } from "@exodus/contracts/execution";
import {
  RequestId,
  type BotId,
  type ObservationSubscriptionId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useState } from "react";

import { useTheme } from "~/appearance/useTheme";
import { buildAttentionCommand } from "~/domains/work/attention/attentionController";
import { useAttentionController } from "~/domains/work/attention/useAttentionController";
import { useProjects } from "~/environments/entities";
import { useEnvironment, usePrimaryEnvironmentId } from "~/environments/environments";
import {
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusObservationProjection,
} from "~/environments/exodus";
import { primaryServerConfigAtom } from "~/environments/server";
import { environmentThreadDetails } from "~/environments/threads";
import { APP_VERSION } from "~/host/branding";
import { randomUUID } from "~/host/identity/clientIds";
import { resolveNextExodusTheme } from "~/shell/command-palette/commandPaletteEntries";
import type { ProviderMarkId } from "~/ui/brand/ProviderMark";
import type {
  MobileArtifactItem,
  MobileBotSummary,
  MobileChatTimelineItem,
  MobileDiffFile,
  MobileModelOption,
  MobileMonitoringSource,
  MobilePendingCard,
  MobileRoomSummary,
  MobileRunningTask,
  MobileWorkspaceViewData,
} from "./mobileState";

const IDLE_THREAD_ATOM = Atom.make(null);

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

export interface MobileWorkspaceActions {
  readonly approvePending: (itemId: string) => void;
  readonly approveThreadDecision: (requestId: string, decision: ProviderApprovalDecision) => void;
  readonly sendMessage: (text: string) => void;
  readonly selectModel: (modelId: string, providerId: string) => void;
  readonly selectEffort: (effort: "off" | "low" | "medium" | "high") => void;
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
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const domain = useExodusDomainProjection(environmentId);
  const observation = useExodusObservationProjection(environmentId);
  const attention = useAttentionController(environmentId, true);
  const projects = useProjects();
  const serverConfig = useAtomValue(primaryServerConfigAtom);
  const dispatchExodus = useExodusDispatchCommand({ reportFailure: false });
  const { theme, setTheme } = useTheme();

  const [selectedModelOverride, setSelectedModelOverride] = useState<string | null>(null);
  const [reasoningEffort, setReasoningEffort] = useState<"off" | "low" | "medium" | "high">(
    "medium",
  );
  const [localSentMessages, setLocalSentMessages] = useState<
    ReadonlyArray<{ readonly id: string; readonly text: string }>
  >([]);

  const cardPendingItems = attention.projection.card.pendingItems;
  const cardRunningTasks = attention.projection.card.runningTasks;
  const cardActivityEntries = attention.projection.card.activityEntries;

  const activeBots = selectActiveBots(domain.state);
  const resolvedBotId: BotId | null =
    input.activeBotId && selectBotById(domain.state, input.activeBotId as BotId)
      ? (input.activeBotId as BotId)
      : (activeBots[0]?.botId ?? null);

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
  const activeProjectName = envProjects[0]?.title ?? gt("未连接项目");

  const bots: readonly MobileBotSummary[] = activeBots.map((bot) => {
    const botPending = cardPendingItems.filter((item) => item.sourceLabel.includes(bot.name));
    const botRunning = cardRunningTasks.some((task) => task.sourceLabel.includes(bot.name));
    const modelName = bot.defaultModel?.model ?? gt("默认模型");
    return {
      id: bot.botId,
      name: bot.name,
      avatar: bot.avatar ?? null,
      statusLabel: botPending.length > 0 ? gt("待你确认") : botRunning ? gt("运行中") : gt("空闲"),
      statusTone: botPending.length > 0 ? "accent" : "muted",
      summary: botPending[0]?.summary ?? (botRunning ? gt("正在执行工作区任务") : gt("等待指令")),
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
      .map((member) => domain.state.bots[member.botId])
      .filter((bot): bot is NonNullable<typeof bot> => bot !== undefined);
    const names = members.map((m) => m.name);
    return {
      id: room.roomId,
      name: room.name,
      memberNames: names,
      memberAvatars: members.map((m) => ({ name: m.name, avatar: m.avatar ?? null })),
      subtitle:
        names.length > 0 ? gt("{names} · 协作房间", { names: names.join("、") }) : gt("协作房间"),
    };
  });

  const pendingCards: readonly MobilePendingCard[] = cardPendingItems.map((item) => {
    const matchedBot =
      activeBots.find((bot) => item.sourceLabel.includes(bot.name)) ?? activeBots[0] ?? null;
    const [firstLine, ...restLines] = item.summary.split("\n");
    return {
      id: item.id,
      botId: matchedBot?.botId ?? null,
      botName: matchedBot?.name ?? item.sourceLabel,
      botAvatar: matchedBot?.avatar ?? null,
      sourceLabel: item.sourceLabel,
      timestampLabel: item.timestampLabel,
      title: firstLine?.trim() || item.summary,
      body: restLines.join(" ").trim() || item.summary,
      pathSummary: null,
      canApprove: Boolean(item.canApprove),
      canDismiss: Boolean(item.canDismiss),
      primaryActionLabel: item.primaryActionLabel ?? gt("允许"),
      hasDiff: item.kind === "approval",
    };
  });

  const runningTasks: readonly MobileRunningTask[] = cardRunningTasks.map((task) => {
    const matchedBot = activeBots.find((bot) => task.sourceLabel.includes(bot.name)) ?? null;
    return {
      id: task.id,
      botId: matchedBot?.botId ?? null,
      botName: matchedBot?.name ?? task.sourceLabel,
      botAvatar: matchedBot?.avatar ?? null,
      statusLabel: gt("运行中"),
      elapsedLabel: task.elapsedLabel,
      title: task.title,
    };
  });

  const timelineItems: MobileChatTimelineItem[] = [];
  const artifacts: MobileArtifactItem[] = [];
  const diffFiles: MobileDiffFile[] = [];

  const projection = threadDetail?.projection;
  if (projection) {
    for (const message of projection.messages) {
      if (message.role === "user") {
        timelineItems.push({ id: message.id, kind: "user", text: message.text });
      } else if (message.role === "assistant" && message.text.trim()) {
        timelineItems.push({ id: message.id, kind: "assistant", text: message.text });
      }
    }
    const workRows: Array<{ id: string; icon: "wrench" | "check" | "clock"; label: string }> = [];
    for (const turnItem of projection.turnItems) {
      if (turnItem.type === "approval_request") {
        timelineItems.push({
          id: turnItem.id,
          kind: "approval",
          approval: {
            id: turnItem.requestId,
            title: turnItem.title ?? gt("等待审批确认"),
            badge: gt("待审批"),
            command: turnItem.title ?? turnItem.requestId,
            canApprove: true,
          },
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

  for (const msg of localSentMessages) {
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
      },
    });
  }

  const providers = serverConfig?.providers ?? [];
  const botModel =
    selectedModelOverride ??
    (resolvedBotId ? selectBotById(domain.state, resolvedBotId)?.defaultModel?.model : null) ??
    null;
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

  const dispatchApprovalDecision = (itemId: string, decision: ProviderApprovalDecision) => {
    const row = attention.projection.card.pendingItems.find((item) => item.id === itemId);
    if (!row || !("action" in row)) return;
    const cmd = buildAttentionCommand(
      row as Parameters<typeof buildAttentionCommand>[0],
      RequestId.make(randomUUID()),
      { kind: "approval", decision },
    );
    if (cmd) void attention.dispatch(cmd);
  };

  const approvePending = (itemId: string) => {
    dispatchApprovalDecision(itemId, "accept");
  };

  const sendMessage = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setLocalSentMessages((prev) => [...prev, { id: `local-${Date.now()}`, text: trimmed }]);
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

  const selectModel = (modelId: string) => {
    setSelectedModelOverride(modelId);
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
    workspaceName: "Personal Workspace",
    userDisplayName: gt("当前账号"),
    userInitials: "EX",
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
    activityEntries: cardActivityEntries,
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
      approveThreadDecision: dispatchApprovalDecision,
      sendMessage,
      selectModel,
      selectEffort: setReasoningEffort,
      toggleMonitoringSource,
      cycleTheme,
    },
  };
}
