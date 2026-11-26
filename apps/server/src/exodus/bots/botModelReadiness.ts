import type { ServerProvider } from "@exodus/contracts";
import type { Bot, BotModelReadiness } from "@exodus/contracts/exodus";
import { evaluateBotModelReadiness as evaluateSharedBotModelReadiness } from "@exodus/shared/exodusModelReadiness";

export function evaluateBotModelReadiness(
  bot: Pick<Bot, "botId" | "defaultModel">,
  providers: ReadonlyArray<ServerProvider>,
  cwd?: string | null,
  defaultEffort: "medium" | "off" = "medium",
): BotModelReadiness {
  return evaluateSharedBotModelReadiness(bot, providers, {
    ...(cwd === undefined ? {} : { cwd }),
    defaultEffort,
  });
}

export { evaluateBotsModelReadiness } from "@exodus/shared/exodusModelReadiness";
