import { PI_DRIVER_KIND, type ServerProvider, type ServerProviderModel } from "@exodus/contracts";
import type { Bot, BotModelReadiness } from "@exodus/contracts/exodus";

function resolveModelsForCwd(
  provider: ServerProvider,
  cwd: string | null | undefined,
): ReadonlyArray<ServerProviderModel> {
  if (cwd === undefined || cwd === null || cwd.length === 0) return provider.models;
  const workspace = provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
  return workspace?.models ?? provider.models;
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

export function evaluateBotModelReadiness(
  bot: Pick<Bot, "botId" | "defaultModel">,
  providers: ReadonlyArray<ServerProvider>,
  cwd?: string | null,
): BotModelReadiness {
  if (bot.defaultModel === null) {
    return {
      botId: bot.botId,
      status: "unready",
      model: null,
      reason: "unconfigured",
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
  if (slug === "default") {
    return {
      botId: bot.botId,
      status: "unready",
      model: bot.defaultModel,
      reason: "model_unavailable",
    };
  }
  const models = resolveModelsForCwd(provider, cwd);
  const matched = models.find((item) => item.slug === slug || item.aliases?.includes(slug));
  if (matched === undefined || !isEffortSupported(matched, bot.defaultModel.effort)) {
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
  return bots.map((bot) => evaluateBotModelReadiness(bot, providers, cwd));
}
