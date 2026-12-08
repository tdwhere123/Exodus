import type { ServerProvider } from "@exodus/contracts/host";
import type { Bot, PiModelSelection } from "@exodus/contracts/protocol/identity";
import type { BotModelReadiness } from "@exodus/contracts/bot";
import {
  evaluateBotModelReadiness as evaluateSharedBotModelReadiness,
  selectionWithPersistableEffort,
  type BotModelReadinessOptions,
} from "@exodus/shared/exodusModelReadiness";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ProviderRegistry } from "../../execution/provider/registry/ProviderRegistry.ts";

export function evaluateBotModelReadiness(
  bot: Pick<Bot, "botId" | "defaultModel">,
  providers: ReadonlyArray<ServerProvider>,
  cwdOrOptions?: string | null | BotModelReadinessOptions,
  defaultEffort: "medium" | "off" = "medium",
): BotModelReadiness {
  const options: BotModelReadinessOptions =
    cwdOrOptions !== null && typeof cwdOrOptions === "object"
      ? { ...cwdOrOptions, defaultEffort: cwdOrOptions.defaultEffort ?? defaultEffort }
      : { ...(cwdOrOptions === undefined ? {} : { cwd: cwdOrOptions }), defaultEffort };
  return evaluateSharedBotModelReadiness(bot, providers, options);
}

export const persistableModelSelection = Effect.fn("BotModelReadiness.persistSelection")(function* (
  selection: PiModelSelection,
) {
  const registry = yield* Effect.serviceOption(ProviderRegistry);
  const providers = Option.isNone(registry) ? [] : yield* registry.value.getProviders;
  return selectionWithPersistableEffort(providers, selection);
});

export { evaluateBotsModelReadiness } from "@exodus/shared/exodusModelReadiness";
