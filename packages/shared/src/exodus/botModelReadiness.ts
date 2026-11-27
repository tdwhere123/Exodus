import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider, ServerProviderModel } from "@exodus/contracts/host";
import type { Bot } from "@exodus/contracts/protocol/identity";
import type { BotModelReadiness } from "@exodus/contracts/bot";

import { resolveSelectableModel } from "../usage/model.ts";

export interface BotModelReadinessOptions {
  readonly defaultEffort?: "medium" | "off";
  readonly cwd?: string | null;
  readonly fallbackReadiness?: BotModelReadiness;
}

function isProviderReadyForBots(provider: ServerProvider): boolean {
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

function resolveProviderModelsForCwd(
  provider: ServerProvider,
  cwd: string | null | undefined,
): ReadonlyArray<ServerProviderModel> {
  if (cwd === undefined || cwd === null || cwd.length === 0) return provider.models;
  const workspace = provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
  return workspace?.models ?? provider.models;
}

export function resolveEffectiveEffort(
  model: ServerProviderModel,
  preference: string | null,
  defaultEffort: "medium" | "off",
): string | null {
  const descriptors = model.capabilities?.optionDescriptors;
  const effort = preference ?? defaultEffort;
  if (!["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(effort)) return null;
  // Pi can omit metadata for custom models. Preserve their explicit selection for runtime validation.
  if (descriptors === undefined) return effort;
  const thinking = descriptors.find((option) => option.id === "thinking");
  if (thinking === undefined) return preference === null || preference === "off" ? "off" : null;
  return thinking.type === "select" && thinking.options.some((option) => option.id === effort)
    ? effort
    : null;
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
  const slug = bot.defaultModel.model;
  if (["default", "pi default"].includes(slug.trim().toLowerCase())) {
    return {
      botId: bot.botId,
      status: "unready",
      model: bot.defaultModel,
      reason: "model_unavailable",
    };
  }
  if (providers === null || providers === undefined) {
    const cached = options?.fallbackReadiness;
    if (
      cached !== undefined &&
      cached.botId === bot.botId &&
      (cached.status !== "ready" ||
        (cached.model !== null &&
          /^\S+\/\S+$/.test(cached.model.model) &&
          cached.model.effort !== null)) &&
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
  const models = resolveProviderModelsForCwd(provider, options?.cwd);
  const resolvedSlug = resolveSelectableModel(provider.driver, slug, models);
  const matched =
    resolvedSlug === null ? undefined : models.find((item) => item.slug === resolvedSlug);
  const effort =
    matched === undefined
      ? null
      : resolveEffectiveEffort(
          matched,
          bot.defaultModel.effort,
          options?.defaultEffort ?? "medium",
        );
  if (matched === undefined || effort === null || !/^\S+\/\S+$/.test(matched.slug)) {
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
    model: { ...bot.defaultModel, model: matched.slug, effort },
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
