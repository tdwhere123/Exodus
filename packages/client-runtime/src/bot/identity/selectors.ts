import type { ProjectId, Bot, BotId, PiModelSelection } from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import type {
  AvailableSkillEntry,
  TimelineBotBatchResultCard,
  TimelineBotBatchResultItem,
  BotModelReadiness,
  BotSkillConfig,
} from "@exodus/contracts/bot";
import type { SkillId } from "@exodus/contracts/execution";
import { evaluateBotModelReadiness } from "@exodus/shared/exodusModelReadiness";
import {
  readBotSkillCatalog,
  resolveBotSkills,
  type SkillCatalogFreshness,
} from "@exodus/shared/exodusSkills";

import type { DomainProjectionState } from "../../protocol/projection/projectionReducer.ts";

export interface BotBatchCreateCardView {
  readonly batchRequestId: TimelineBotBatchResultCard["batchRequestId"];
  readonly status: TimelineBotBatchResultCard["status"];
  readonly canRetryFailed: boolean;
  readonly succeededCount: number;
  readonly failedCount: number;
  readonly succeededItems: ReadonlyArray<
    Extract<TimelineBotBatchResultItem, { readonly status: "succeeded" }>
  >;
  readonly failedItems: ReadonlyArray<
    Extract<TimelineBotBatchResultItem, { readonly status: "failed" }>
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

export function selectBotModelReadiness(
  bot: Pick<Bot, "botId" | "defaultModel">,
  providers: ReadonlyArray<ServerProvider> | null | undefined,
  options?: {
    readonly cwd?: string | null;
    readonly fallbackReadiness?: BotModelReadiness;
  },
): BotModelReadiness {
  return evaluateBotModelReadiness(bot, providers, options);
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

export function selectAvailableSkillsForBot(input: {
  readonly state: DomainProjectionState;
  readonly botId: BotId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
  readonly cwd?: string | null;
  readonly modelSelection?: PiModelSelection | null;
}): {
  readonly freshness: SkillCatalogFreshness;
  readonly entries: ReadonlyArray<AvailableSkillEntry>;
  readonly allowedSkillIds: ReadonlyArray<SkillId>;
} {
  const bot = selectBotById(input.state, input.botId);
  const model = input.modelSelection === undefined ? bot?.defaultModel : input.modelSelection;
  const provider = input.providers.find((candidate) => candidate.instanceId === model?.instanceId);
  // @effect-diagnostics-next-line globalDate:off
  const catalog = readBotSkillCatalog(provider, input.projectId, input.cwd, Date.now());
  const managed = Object.values(input.state.managedSkills);
  const ready = catalog.freshness === "valid_empty" || catalog.freshness === "fresh";
  return {
    freshness: ready && managed.length ? "fresh" : catalog.freshness,
    ...resolveBotSkills({
      discovered: catalog.discovered,
      managed: ready ? managed : [],
      configs: selectBotSkillConfigs(input.state, input.botId),
      targetProjectId: input.projectId,
    }),
  };
}

export function selectBotBatchCreateCardView(
  card: TimelineBotBatchResultCard,
): BotBatchCreateCardView {
  const succeededItems: Array<
    Extract<TimelineBotBatchResultItem, { readonly status: "succeeded" }>
  > = [];
  const failedItems: Array<Extract<TimelineBotBatchResultItem, { readonly status: "failed" }>> = [];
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
