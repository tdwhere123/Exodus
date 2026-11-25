import {
  PI_DRIVER_KIND,
  type ProjectId,
  type ServerProvider,
  type ServerProviderModel,
  type ServerProviderSkill,
} from "@exodus/contracts";
import {
  deriveBotSkillId,
  type AvailableSkillEntry,
  type Bot,
  type BotBatchCreateResultCard,
  type BotBatchCreateResultItem,
  type BotId,
  type BotModelReadiness,
  type BotSkillConfig,
  type BotSkillScope,
  type SkillId,
} from "@exodus/contracts/exodus";

import type { DomainProjectionState } from "../projectionReducer.ts";

export interface BotBatchCreateCardView {
  readonly batchRequestId: BotBatchCreateResultCard["batchRequestId"];
  readonly status: BotBatchCreateResultCard["status"];
  readonly canRetryFailed: boolean;
  readonly succeededCount: number;
  readonly failedCount: number;
  readonly succeededItems: ReadonlyArray<
    Extract<BotBatchCreateResultItem, { readonly status: "succeeded" }>
  >;
  readonly failedItems: ReadonlyArray<
    Extract<BotBatchCreateResultItem, { readonly status: "failed" }>
  >;
}

export function selectAllBots(state: DomainProjectionState): ReadonlyArray<Bot> {
  return Object.values(state.bots).sort(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) || left.botId.localeCompare(right.botId),
  );
}

export function selectActiveBots(state: DomainProjectionState): ReadonlyArray<Bot> {
  return selectAllBots(state).filter((bot) => bot.lifecycle === "active");
}

export function selectMainBot(state: DomainProjectionState): Bot | undefined {
  return selectActiveBots(state).find((bot) => bot.isMain);
}

export function selectBotById(state: DomainProjectionState, botId: BotId): Bot | undefined {
  return state.bots[botId];
}

function isProviderReady(provider: ServerProvider): boolean {
  return (
    provider.driver === PI_DRIVER_KIND &&
    provider.enabled &&
    provider.installed &&
    provider.availability !== "unavailable" &&
    provider.status !== "error" &&
    provider.status !== "disabled" &&
    provider.auth.status !== "unauthenticated"
  );
}

function isEffortSupported(model: ServerProviderModel, effort: string | null): boolean {
  if (effort === null) return true;
  const descriptors = model.capabilities?.optionDescriptors;
  if (descriptors === undefined || descriptors.length === 0) return true;
  const thinking = descriptors.find(
    (descriptor) => descriptor.type === "select" && descriptor.id === "thinking",
  );
  if (thinking === undefined || thinking.type !== "select" || thinking.options.length === 0) {
    return true;
  }
  return thinking.options.some((option) => option.id === effort);
}

export function selectBotModelReadiness(
  bot: Pick<Bot, "botId" | "defaultModel">,
  providers: ReadonlyArray<ServerProvider> | null | undefined,
  options?: {
    readonly cwd?: string | null;
    readonly fallbackReadiness?: BotModelReadiness;
  },
): BotModelReadiness {
  if (bot.defaultModel === null) {
    return { botId: bot.botId, status: "unready", model: null, reason: "unconfigured" };
  }
  if (providers === null || providers === undefined) {
    const cached = options?.fallbackReadiness;
    if (
      cached !== undefined &&
      cached.model?.instanceId === bot.defaultModel.instanceId &&
      cached.model?.model === bot.defaultModel.model &&
      cached.model?.effort === bot.defaultModel.effort
    ) {
      return cached;
    }
    return {
      botId: bot.botId,
      status: "unready",
      model: bot.defaultModel,
      reason: "provider_unavailable",
    };
  }
  const provider = providers.find((item) => item.instanceId === bot.defaultModel!.instanceId);
  if (provider === undefined || !isProviderReady(provider)) {
    return {
      botId: bot.botId,
      status: "unready",
      model: bot.defaultModel,
      reason: "provider_unavailable",
    };
  }
  if (bot.defaultModel.model === "default") {
    return {
      botId: bot.botId,
      status: "unready",
      model: bot.defaultModel,
      reason: "model_unavailable",
    };
  }
  const models =
    options?.cwd && options.cwd.length > 0
      ? (provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === options.cwd)?.models ??
        provider.models)
      : provider.models;
  const matched = models.find(
    (item) =>
      item.slug === bot.defaultModel!.model || item.aliases?.includes(bot.defaultModel!.model),
  );
  if (matched === undefined || !isEffortSupported(matched, bot.defaultModel.effort)) {
    return {
      botId: bot.botId,
      status: "unready",
      model: bot.defaultModel,
      reason: "model_unavailable",
    };
  }
  return { botId: bot.botId, status: "ready", model: bot.defaultModel, reason: null };
}

export function selectAllBotsModelReadiness(
  state: DomainProjectionState,
  providers: ReadonlyArray<ServerProvider> | null | undefined,
  cwd?: string | null,
): Readonly<Record<string, BotModelReadiness>> {
  const result: Record<string, BotModelReadiness> = {};
  for (const bot of selectAllBots(state)) {
    result[bot.botId] = selectBotModelReadiness(bot, providers, {
      ...(cwd === undefined ? {} : { cwd }),
      ...(state.botReadiness[bot.botId] === undefined
        ? {}
        : { fallbackReadiness: state.botReadiness[bot.botId] }),
    });
  }
  return result;
}

export function selectBotSkillConfigs(
  state: DomainProjectionState,
  botId: BotId,
): ReadonlyArray<BotSkillConfig> {
  return Object.values(state.skillConfigs)
    .filter((config) => config.botId === botId)
    .sort((left, right) => left.skillId.localeCompare(right.skillId));
}

export function selectBotSkillEnabledMap(
  state: DomainProjectionState,
  botId: BotId,
): ReadonlyMap<SkillId, boolean> {
  return new Map(
    selectBotSkillConfigs(state, botId).map((config) => [config.skillId, config.enabled]),
  );
}

function classifySkillScope(
  rawScope: string | undefined,
  projectId: ProjectId | null,
): BotSkillScope {
  if (projectId === null) return "pi_global";
  const normalized = rawScope?.trim().toLowerCase();
  if (normalized === "project" || normalized === "workspace" || normalized === "local") {
    return "project";
  }
  return "pi_global";
}

function collectProviderSkills(
  providers: ReadonlyArray<ServerProvider>,
  projectId: ProjectId | null,
  cwd?: string | null,
): ReadonlyArray<{
  readonly skill: ServerProviderSkill;
  readonly scope: BotSkillScope;
  readonly projectId: ProjectId | null;
  readonly skillId: SkillId;
}> {
  const items: Array<{
    readonly skill: ServerProviderSkill;
    readonly scope: BotSkillScope;
    readonly projectId: ProjectId | null;
    readonly skillId: SkillId;
  }> = [];
  for (const provider of providers) {
    if (
      provider.driver !== PI_DRIVER_KIND ||
      !provider.enabled ||
      !provider.installed ||
      provider.availability === "unavailable"
    ) {
      continue;
    }
    const rawSkills =
      projectId !== null && cwd
        ? (provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd)?.skills ??
          provider.skills)
        : provider.skills;
    for (const skill of rawSkills) {
      const scope = classifySkillScope(skill.scope, projectId);
      const scopedProjectId = scope === "project" ? projectId : null;
      items.push({
        skill,
        scope,
        projectId: scopedProjectId,
        skillId: deriveBotSkillId({ scope, projectId: scopedProjectId, path: skill.path }),
      });
    }
  }
  return items;
}

export function selectAvailableSkillsForBot(input: {
  readonly state: DomainProjectionState;
  readonly botId: BotId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
  readonly cwd?: string | null;
}): {
  readonly entries: ReadonlyArray<AvailableSkillEntry>;
  readonly allowedSkillIds: ReadonlyArray<SkillId>;
} {
  const discovered = collectProviderSkills(input.providers, input.projectId, input.cwd);
  const winnersByName = new Map<string, (typeof discovered)[number] & { readonly index: number }>();
  discovered.forEach((item, index) => {
    const current = winnersByName.get(item.skill.name);
    if (current === undefined || (current.scope === "pi_global" && item.scope === "project")) {
      winnersByName.set(item.skill.name, { ...item, index });
    }
  });

  const enabledMap = selectBotSkillEnabledMap(input.state, input.botId);
  const entries: Array<AvailableSkillEntry> = [];
  const allowedSkillIds: Array<SkillId> = [];

  discovered.forEach((item, index) => {
    const winner = winnersByName.get(item.skill.name)!;
    const isWinner = winner.index === index;
    const enabled = enabledMap.get(item.skillId) ?? true;
    const effective = isWinner && item.skill.enabled && enabled;
    entries.push({
      skillId: item.skillId,
      name: item.skill.name,
      scope: item.scope,
      projectId: item.projectId,
      path: item.skill.path,
      ...(item.skill.description === undefined ? {} : { description: item.skill.description }),
      ...(item.skill.displayName === undefined ? {} : { displayName: item.skill.displayName }),
      ...(item.skill.shortDescription === undefined
        ? {}
        : { shortDescription: item.skill.shortDescription }),
      providerEnabled: item.skill.enabled,
      enabled,
      effective,
      shadowedBy: isWinner
        ? null
        : {
            skillId: winner.skillId,
            name: winner.skill.name,
            scope: winner.scope,
            projectId: winner.projectId,
            path: winner.skill.path,
          },
    });
    if (effective) allowedSkillIds.push(item.skillId);
  });

  return { entries, allowedSkillIds };
}

export function selectBotBatchCreateCardView(
  card: BotBatchCreateResultCard,
): BotBatchCreateCardView {
  const succeededItems: Array<Extract<BotBatchCreateResultItem, { readonly status: "succeeded" }>> =
    [];
  const failedItems: Array<Extract<BotBatchCreateResultItem, { readonly status: "failed" }>> = [];
  for (const item of card.items) {
    if (item.status === "succeeded") succeededItems.push(item);
    else failedItems.push(item);
  }
  return {
    batchRequestId: card.batchRequestId,
    status: card.status,
    canRetryFailed: card.canRetryFailed,
    succeededCount: card.succeededCount,
    failedCount: card.failedCount,
    succeededItems,
    failedItems,
  };
}
