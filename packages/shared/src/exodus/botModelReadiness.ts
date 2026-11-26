import { PI_DRIVER_KIND, type ServerProvider, type ServerProviderModel } from "@exodus/contracts";
import type { Bot, BotModelReadiness } from "@exodus/contracts/exodus";

import { resolveSelectableModel } from "../usage/model.ts";

export interface BotModelReadinessOptions {
  readonly cwd?: string | null;
  readonly fallbackReadiness?: BotModelReadiness;
}

export function isProviderReadyForBots(provider: ServerProvider): boolean {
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

export function resolveProviderModelsForCwd(
  provider: ServerProvider,
  cwd: string | null | undefined,
): ReadonlyArray<ServerProviderModel> {
  if (cwd === undefined || cwd === null || cwd.length === 0) return provider.models;
  const workspace = provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
  return workspace?.models ?? provider.models;
}

export function isModelEffortSupported(
  model: ServerProviderModel,
  effort: string | null,
): boolean {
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

export function evaluateBotModelReadiness(
  bot: Pick<Bot, "botId" | "defaultModel">,
  providers: ReadonlyArray<ServerProvider> | null | undefined,
  options?: BotModelReadinessOptions,
): BotModelReadiness {
  if (bot.defaultModel === null) {
    return {
      botId: bot.botId,
      status: "unready",
      model: null,
      reason: "unconfigured",
    };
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
  if (provider === undefined || !isProviderReadyForBots(provider)) {
    return {
      botId: bot.botId,
      status: "unready",
      model: bot.defaultModel,
      reason: "provider_unavailable",
    };
  }
  const slug = bot.defaultModel.model;
  if (slug.trim().toLowerCase() === "default") {
    return {
      botId: bot.botId,
      status: "unready",
      model: bot.defaultModel,
      reason: "model_unavailable",
    };
  }
  const models = resolveProviderModelsForCwd(provider, options?.cwd);
  const resolvedSlug = resolveSelectableModel(provider.driver, slug, models);
  const matched =
    resolvedSlug === null ? undefined : models.find((item) => item.slug === resolvedSlug);
  if (matched === undefined || !isModelEffortSupported(matched, bot.defaultModel.effort)) {
    return {
      botId: bot.botId,
      status: "unready",
      model: bot.defaultModel,
      reason: "model_unavailable",
    };
  }
  return {
    botId: bot.botId,
    status: "ready",
    model: bot.defaultModel,
    reason: null,
  };
}

export function evaluateBotsModelReadiness(
  bots: ReadonlyArray<Pick<Bot, "botId" | "defaultModel">>,
  providers: ReadonlyArray<ServerProvider>,
  cwd?: string | null,
): ReadonlyArray<BotModelReadiness> {
  return bots.map((bot) =>
    evaluateBotModelReadiness(bot, providers, cwd === undefined ? undefined : { cwd }),
  );
}
