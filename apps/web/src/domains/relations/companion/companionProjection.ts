import {
  selectAvailableSkillsForBot,
  selectBotById,
  selectBotModelReadiness,
} from "@exodus/client-runtime/bot";
import {
  selectMainBindingForBot,
  selectMainConversationForBot,
} from "@exodus/client-runtime/conversation";
import {
  emptyObservationProjectionState,
  selectObservationCursorHealth,
  selectObservationRules,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import {
  selectWorkItemsForBot,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { selectWorkItemsByOriginConversation } from "@exodus/client-runtime/work";
import type { ServerProvider } from "@exodus/contracts/host";
import type {
  ObservationDelivery,
  ObservationRule,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import type {
  BotId,
  ConversationId,
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import type { WorkItemProjection } from "@exodus/contracts/work";
import { msg } from "gt-react";

import type { InteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import type {
  AutomationLastRunStatus,
  AutomationRuleSummary,
} from "~/domains/work/automation/automationTypes";
import { m, type MessageResolver } from "~/i18n/messages";
import { resolveNeighborPortrait } from "../avatar/NeighborAvatar";
import type { BotSkillScope } from "../bot-config/botSkillScope";
import type {
  BotContextUsage,
  CompanionBotModel,
  CompanionPersonaSummary,
  CompanionProjectBinding,
  CompanionSkillSummary,
  CompanionWorkerSummary,
} from "./companionTypes";

export interface CompanionProjectLike {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot?: string | undefined;
  readonly isScratch?: boolean | undefined;
}

export interface MapDomainProjectionToCompanionBotInput {
  readonly domainState: DomainProjectionState;
  readonly observationState?: ObservationProjectionState | undefined;
  readonly botId: BotId | null;
  readonly providers?: ReadonlyArray<ServerProvider> | null | undefined;
  readonly projects?: ReadonlyArray<CompanionProjectLike> | undefined;
  readonly skillScope?: BotSkillScope | null;
  readonly isInternalScratchProject?: ((projectId: ProjectId) => boolean) | undefined;
  readonly personaSummary?: CompanionPersonaSummary | null | undefined;
  readonly contextUsage?: BotContextUsage | null | undefined;
  readonly nowMs?: number | undefined;
  readonly resolve?: MessageResolver | undefined;
}

export interface MapBotAutomationsForCompanionInput {
  readonly domainState: DomainProjectionState;
  readonly observationState: ObservationProjectionState;
  readonly botId: BotId | null;
  readonly resolve?: MessageResolver | undefined;
}

export interface BotAutomationItem extends AutomationRuleSummary {
  readonly ruleId: ObservationRuleId;
  readonly subscriptionId: ObservationSubscriptionId;
  readonly version: EntityVersion;
}

function resolveModelLabels(
  defaultModel: NonNullable<ReturnType<typeof selectBotById>>["defaultModel"],
  providers: ReadonlyArray<ServerProvider> | null | undefined,
  resolve: MessageResolver,
): { readonly modelLabel: string; readonly effortLabel: string | null } {
  if (defaultModel === null) {
    return { modelLabel: resolve(msg("No model selected")), effortLabel: null };
  }
  const provider = providers?.find((entry) => entry.instanceId === defaultModel.instanceId);
  const model = provider?.models.find(
    (candidate) =>
      candidate.slug === defaultModel.model ||
      (candidate.aliases?.includes(defaultModel.model) ?? false),
  );
  return {
    modelLabel: model?.shortName ?? model?.name ?? defaultModel.model,
    effortLabel: defaultModel.effort ?? null,
  };
}

function resolveBotStatusSubtitle(
  domainState: DomainProjectionState,
  bot: NonNullable<ReturnType<typeof selectBotById>>,
  providers: ReadonlyArray<ServerProvider> | null | undefined,
  resolve: MessageResolver,
): string | undefined {
  if (bot.lifecycle === "archived") return resolve(msg("Archived"));
  if (bot.lifecycle === "deleting") return resolve(msg("Deleting…"));
  const storedReadiness = domainState.botReadiness[bot.botId];
  if (!providers && bot.defaultModel && !storedReadiness) return resolve(msg("Loading…"));
  const readiness = selectBotModelReadiness(
    bot,
    providers,
    storedReadiness === undefined ? undefined : { fallbackReadiness: storedReadiness },
  );
  if (readiness.status === "unready") {
    switch (readiness.reason) {
      case "unconfigured":
        return resolve(msg("Model not configured"));
      case "provider_unavailable":
        return resolve(msg("Provider unavailable"));
      case "model_unavailable":
        return resolve(msg("Model unavailable"));
      case "effort_unavailable":
        return resolve(msg("Effort unavailable"));
    }
  }
  return undefined;
}

function formatWorkerElapsed(createdAt: string, nowMs: number, resolve: MessageResolver): string {
  const startedMs = Date.parse(createdAt);
  if (!Number.isFinite(startedMs) || !Number.isFinite(nowMs)) {
    return resolve(msg("Active"));
  }
  const diffSeconds = Math.max(0, Math.floor((nowMs - startedMs) / 1000));
  if (diffSeconds < 60) return `${diffSeconds}s`;
  const totalMinutes = Math.floor(diffSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

function collectActiveWorkersForBot(
  domainState: DomainProjectionState,
  botId: BotId,
  mainConversationId: ConversationId | null,
): ReadonlyArray<WorkItemProjection> {
  const seen = new Set<string>();
  const items: WorkItemProjection[] = [];
  const push = (item: WorkItemProjection) => {
    if (seen.has(item.workItemId)) return;
    if (item.status !== "open" && item.status !== "running" && item.status !== "waiting") return;
    seen.add(item.workItemId);
    items.push(item);
  };
  for (const item of selectWorkItemsForBot(domainState, botId)) {
    push(item);
  }
  if (mainConversationId !== null) {
    for (const item of selectWorkItemsByOriginConversation(domainState, mainConversationId)) {
      push(item);
    }
  }
  return items;
}

export function mapDomainProjectionToCompanionBot(
  input: MapDomainProjectionToCompanionBotInput,
): CompanionBotModel | null {
  if (input.botId === null) return null;
  const bot = selectBotById(input.domainState, input.botId);
  if (bot === undefined || bot.lifecycle === "deleted") return null;

  const resolve = input.resolve ?? m;
  const nowMs = input.nowMs ?? Date.now();
  const portrait = resolveNeighborPortrait(bot.avatar, "headshot");
  const scratchIds = new Set<ProjectId>(
    (input.projects ?? [])
      .filter((project) => project.isScratch === true)
      .map((project) => project.id),
  );
  const isScratch = (projectId: ProjectId) =>
    scratchIds.has(projectId) || input.isInternalScratchProject?.(projectId) === true;
  const visibleProjects = (input.projects ?? []).filter((project) => !isScratch(project.id));
  const mainConversation = selectMainConversationForBot(input.domainState, bot.botId);
  const mainBinding = selectMainBindingForBot(input.domainState, bot.botId, isScratch);
  const projectById = new Map<ProjectId, CompanionProjectLike>(
    visibleProjects.map((project) => [project.id, project]),
  );

  const boundProject: CompanionProjectBinding | null =
    mainBinding?.projectId != null
      ? (() => {
          const matched = projectById.get(mainBinding.projectId);
          return {
            id: mainBinding.projectId,
            name: matched?.title ?? mainBinding.projectId,
            ...(matched?.workspaceRoot ? { pathHint: matched.workspaceRoot } : {}),
          };
        })()
      : null;

  const activeWorkItems = collectActiveWorkersForBot(
    input.domainState,
    bot.botId,
    mainConversation?.conversationId ?? null,
  );
  const runningWorkers: CompanionWorkerSummary[] = activeWorkItems.map((item) => {
    const responsibleBot = selectBotById(input.domainState, item.responsibleBotId);
    const responsiblePortrait = resolveNeighborPortrait(responsibleBot?.avatar, "headshot");
    const workProjectId =
      item.projectId !== null && !isScratch(item.projectId) ? item.projectId : null;
    const workProject = workProjectId !== null ? projectById.get(workProjectId) : undefined;
    const workCopyLabel =
      workProjectId !== null && workProjectId !== boundProject?.id
        ? (workProject?.title ?? workProjectId)
        : undefined;
    return {
      id: item.workItemId,
      title: item.title ?? item.goal,
      elapsedLabel: formatWorkerElapsed(item.createdAt, nowMs, resolve),
      state: item.status === "waiting" ? "waiting" : "running",
      ...(responsibleBot?.defaultModel?.model
        ? { modelLabel: responsibleBot.defaultModel.model }
        : {}),
      ...(workCopyLabel ? { workCopyLabel } : {}),
      ...(responsiblePortrait.src ? { responsibleBotPortraitSrc: responsiblePortrait.src } : {}),
      ...(responsibleBot?.name ? { responsibleBotName: responsibleBot.name } : {}),
    };
  });

  const skillScope =
    input.skillScope === undefined
      ? { projectId: mainBinding?.projectId ?? null, modelSelection: bot.defaultModel }
      : input.skillScope;
  const skillCatalog = skillScope?.modelSelection
    ? selectAvailableSkillsForBot({
        state: input.domainState,
        botId: bot.botId,
        providers: input.providers ?? [],
        projectId: skillScope.projectId,
        cwd:
          skillScope.projectId === null
            ? null
            : (projectById.get(skillScope.projectId)?.workspaceRoot ?? null),
        modelSelection: skillScope.modelSelection,
      })
    : null;
  const skillsStatus =
    skillScope === null || skillCatalog?.freshness === "unloaded"
      ? "loading"
      : skillCatalog === null || skillCatalog.freshness === "load_failed"
        ? "unavailable"
        : skillCatalog.freshness === "stale"
          ? "stale"
          : "ready";
  const skills: CompanionSkillSummary[] = (skillCatalog?.entries ?? []).map((entry) => {
    const summary = entry.shortDescription ?? entry.description;
    return {
      id: entry.skillId,
      name: entry.displayName ?? entry.name,
      ...(summary ? { summary } : {}),
      enabled: entry.effective,
    };
  });

  const { modelLabel, effortLabel } = resolveModelLabels(
    bot.defaultModel,
    input.providers,
    resolve,
  );
  const statusSubtitle = resolveBotStatusSubtitle(input.domainState, bot, input.providers, resolve);

  return {
    id: bot.botId,
    displayName: bot.name,
    ...(statusSubtitle ? { statusSubtitle, modelIssue: bot.lifecycle === "active" } : {}),
    ...(portrait.src ? { portraitSrc: portrait.src } : {}),
    ...(bot.defaultModel?.model ? { modelId: bot.defaultModel.model } : {}),
    modelLabel,
    effortLabel,
    contextUsage: input.contextUsage ?? null,
    project: boundProject,
    runningWorkers,
    skills,
    skillsStatus,
    persona: input.personaSummary ?? null,
  };
}

function formatSubscriptionSchedule(
  subscription: ObservationSubscription | undefined,
  resolve: MessageResolver,
): string {
  if (!subscription) return "";
  const { schedule } = subscription;
  if (!schedule) return subscription.targetKey;
  switch (schedule.type) {
    case "interval": {
      const minutes = Math.round(schedule.everyMs / 60_000);
      if (minutes < 60) return resolve(msg("Every {count}m", { count: Math.max(1, minutes) }));
      const hours = Math.round(minutes / 60);
      return resolve(msg("Every {count}h", { count: hours }));
    }
    case "fixed_time": {
      const weekdays = schedule.weekdays;
      if (
        weekdays &&
        weekdays.length === 5 &&
        [1, 2, 3, 4, 5].every((day) => weekdays.includes(day))
      ) {
        return resolve(msg("Weekdays {time}", { time: schedule.timeOfDay }));
      }
      if (!weekdays || weekdays.length === 0 || weekdays.length === 7) {
        return resolve(msg("Daily {time}", { time: schedule.timeOfDay }));
      }
      return schedule.timeOfDay;
    }
    case "once":
      return resolve(msg("Once {date}", { date: schedule.runAt.slice(0, 10) }));
    case "webhook":
      return resolve(msg("Webhook"));
  }
}

function mapDeliveryToLastRunStatus(
  delivery: ObservationDelivery | undefined,
): AutomationLastRunStatus {
  if (delivery === undefined) return "never";
  switch (delivery.status) {
    case "pending":
      return "running";
    case "delivered":
    case "admitted":
      return "succeeded";
    case "failed":
    case "denied_auth":
    case "unsupported_source":
      return "failed";
    case "withheld_rule_paused":
    case "suppressed_quota":
    case "suppressed_offline":
    case "expired":
      return "skipped";
    case "unknown":
      return "unknown";
  }
}

function selectLatestDeliveryForRule(
  observationState: ObservationProjectionState,
  ruleId: ObservationRule["ruleId"],
): ObservationDelivery | undefined {
  let latest: ObservationDelivery | undefined;
  let latestSeq = -1;
  for (const delivery of Object.values(observationState.deliveries)) {
    if (delivery.ruleId !== ruleId) continue;
    const seq = observationState.deliverySequences[delivery.deliveryId] ?? 0;
    if (
      latest === undefined ||
      seq > latestSeq ||
      (seq === latestSeq && delivery.updatedAt.localeCompare(latest.updatedAt) > 0)
    ) {
      latest = delivery;
      latestSeq = seq;
    }
  }
  return latest;
}

export function mapBotAutomationsForCompanion(
  input: MapBotAutomationsForCompanionInput,
): ReadonlyArray<BotAutomationItem> {
  if (input.botId === null) return [];
  const resolve = input.resolve ?? m;
  const observationState = input.observationState ?? emptyObservationProjectionState;
  const bot = selectBotById(input.domainState, input.botId);
  const rules = selectObservationRules(observationState, { responsibleBotId: input.botId });

  return rules.map((rule) => {
    const subscription = observationState.subscriptions[rule.subscriptionId];
    const cursorHealth = selectObservationCursorHealth(observationState, rule.subscriptionId);
    const latestDelivery = selectLatestDeliveryForRule(observationState, rule.ruleId);
    const pendingApprovalId =
      rule.status === "awaiting_approval" && rule.pendingProposal !== null
        ? rule.pendingProposal.requestId
        : null;

    return {
      id: rule.ruleId,
      ruleId: rule.ruleId,
      subscriptionId: rule.subscriptionId,
      version: rule.version,
      title: rule.action.subject,
      kind: "rule",
      responsibleBotId: rule.responsibleBotId,
      responsibleBotName: bot?.name ?? null,
      scheduleSummary: formatSubscriptionSchedule(subscription, resolve),
      enabled: rule.status === "active",
      lifecycleState: rule.status,
      historyGap: cursorHealth.hasHistoryGap,
      lastRunStatus: mapDeliveryToLastRunStatus(latestDelivery),
      lastRunLabel: null,
      pendingApprovalId,
    };
  });
}

/**
 * Inserts an automation setup prompt strictly into the Bot's Main conversation draft.
 * Never dispatches a message or wakes any model.
 */
export function insertAutomationSetupDraft(input: {
  readonly store: Pick<InteractionTargetStore, "getDraft" | "setDraftText" | "setExplicitTarget">;
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
  readonly draftText: string;
}): ConversationId | null {
  const mainConversation = selectMainConversationForBot(input.domainState, input.botId);
  if (mainConversation === null) return null;
  const existing = input.store.getDraft(mainConversation.conversationId)?.text ?? "";
  const nextText = existing.trim().length > 0 ? `${existing}\n${input.draftText}` : input.draftText;
  input.store.setDraftText(mainConversation.conversationId, nextText);
  input.store.setExplicitTarget({ conversationId: mainConversation.conversationId }, "user-select");
  return mainConversation.conversationId;
}
