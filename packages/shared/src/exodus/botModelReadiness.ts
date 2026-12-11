import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider, ServerProviderModel } from "@exodus/contracts/host";
import type { Bot, PiModelSelection } from "@exodus/contracts/protocol/identity";
import type { BotModelReadiness } from "@exodus/contracts/bot";

import { resolveSelectableModel } from "../usage/model.ts";

const KNOWN_EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const REASONING_DESCRIPTOR_IDS = new Set([
  "reasoningEffort",
  "effort",
  "reasoning",
  "variant",
  "reasoning_effort",
  "thinking_level",
  "thought_level",
  "thinking",
]);

type EffortChoice = { readonly id: string; readonly isDefault?: boolean | undefined };

function isKnownEffort(value: string): boolean {
  return (KNOWN_EFFORTS as readonly string[]).includes(value);
}

function normalizeEffortPreference(preference: string | null): string | null {
  if (preference === null) return null;
  return preference.trim().toLowerCase() === "default" ? null : preference;
}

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

function thinkingSelect(model: ServerProviderModel) {
  const descriptors = model.capabilities?.optionDescriptors;
  if (descriptors === undefined) return undefined;
  const thinking = descriptors.find(
    (option) =>
      option.type === "select" &&
      (option.id === "thinking" ||
        option.role === "reasoning" ||
        REASONING_DESCRIPTOR_IDS.has(option.id)),
  );
  if (thinking === undefined || thinking.type !== "select") return null;
  return thinking;
}

function listedEffortChoices(model: ServerProviderModel): ReadonlyArray<EffortChoice> | undefined {
  const thinking = thinkingSelect(model);
  if (thinking === undefined) return undefined;
  if (thinking === null) return [];
  return thinking.options;
}

export function listExplicitBotModelEfforts(model: ServerProviderModel): ReadonlyArray<string> {
  const choices = listedEffortChoices(model);
  if (choices === undefined) return KNOWN_EFFORTS;
  return choices.length === 0 ? ["off"] : choices.map((choice) => choice.id);
}

/** Resolves an automatic preference against one model list. Explicit choices stay as written. */
function selectPersistableEffort(
  options: ReadonlyArray<EffortChoice> | undefined,
  preference: string | null,
  defaultEffort: "medium" | "off" = "medium",
): string | null {
  const requested = normalizeEffortPreference(preference);
  if (requested !== null) return preference;
  if (options === undefined) return isKnownEffort(defaultEffort) ? defaultEffort : "off";
  const known = options.filter((option) => isKnownEffort(option.id));
  if (known.length === 0) return "off";
  if (known.some((option) => option.id === defaultEffort)) return defaultEffort;
  return known.find((option) => option.isDefault === true)?.id ?? known[0]!.id;
}

export function resolveEffectiveEffort(
  model: ServerProviderModel,
  preference: string | null,
  defaultEffort: "medium" | "off",
): string | null {
  const requested = normalizeEffortPreference(preference);
  const choices = listedEffortChoices(model);
  // Pi can omit metadata for custom models. Preserve their explicit selection for runtime validation.
  if (choices === undefined) {
    const effort = requested ?? defaultEffort;
    return isKnownEffort(effort) ? effort : null;
  }
  if (requested !== null) {
    if (choices.length === 0) return requested === "off" ? "off" : null;
    return choices.some((option) => option.id === requested) ? requested : null;
  }
  const resolved = selectPersistableEffort(choices, null, defaultEffort);
  return resolved !== null && isKnownEffort(resolved) ? resolved : null;
}

export function isPiDefaultModel(value: string): boolean {
  return ["default", "pi default"].includes(value.trim().toLowerCase());
}

export function selectionWithPersistableEffort<T extends PiModelSelection>(
  _providers: ReadonlyArray<ServerProvider>,
  selection: T,
): T {
  // Automatic effort stays null. The bound directory's catalog resolves it at send time.
  if (isPiDefaultModel(selection.model)) return selection;
  if (normalizeEffortPreference(selection.effort) !== null) return selection;
  return selection.effort === null ? selection : { ...selection, effort: null };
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
  if (isPiDefaultModel(slug)) {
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
  if (matched === undefined || !/^\S+\/\S+$/.test(matched.slug)) {
    return {
      botId: bot.botId,
      status: "unready",
      model: bot.defaultModel,
      reason: "model_unavailable",
    };
  }
  if (effort === null) {
    return {
      botId: bot.botId,
      status: "unready",
      model: bot.defaultModel,
      reason:
        normalizeEffortPreference(bot.defaultModel.effort) === null
          ? "model_unavailable"
          : "effort_unavailable",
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
