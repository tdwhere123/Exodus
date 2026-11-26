import type { ServerProvider } from "@exodus/contracts";
import type { Bot, BotModelReadiness } from "@exodus/contracts/exodus";
import {
  evaluateBotModelReadiness as evaluateSharedBotModelReadiness,
  evaluateBotsModelReadiness as evaluateSharedBotsModelReadiness,
} from "@exodus/shared/exodusModelReadiness";

export function evaluateBotModelReadiness(
  bot: Pick<Bot, "botId" | "defaultModel">,
  providers: ReadonlyArray<ServerProvider>,
  cwd?: string | null,
): BotModelReadiness {
  return evaluateSharedBotModelReadiness(
    bot,
    providers,
    cwd === undefined ? undefined : { cwd },
  );
}

export function evaluateBotsModelReadiness(
  bots: ReadonlyArray<Pick<Bot, "botId" | "defaultModel">>,
  providers: ReadonlyArray<ServerProvider>,
  cwd?: string | null,
): ReadonlyArray<BotModelReadiness> {
  return evaluateSharedBotsModelReadiness(bots, providers, cwd);
}
