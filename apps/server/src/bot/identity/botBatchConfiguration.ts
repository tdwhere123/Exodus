import {
  BUILT_IN_BOT_PORTRAIT_IDS,
  isBuiltInBotPortraitId,
  type BotBatchCreateItem,
} from "@exodus/contracts/bot";
import type { ServerProvider } from "@exodus/contracts/host";
import { BotId, type PiModelSelection } from "@exodus/contracts/protocol/identity";
import { selectionWithPersistableEffort } from "@exodus/shared/exodusModelReadiness";
import * as Effect from "effect/Effect";

import { evaluateBotModelReadiness } from "../readiness/botModelReadiness.ts";

const validationBotId = BotId.make("bot-batch-validation");

function invalidInput(message: string) {
  return { _tag: "invalid_input" as const, message };
}

export const resolveBotBatchConfiguration = Effect.fn("BotBatch.resolveConfiguration")(function* (
  item: BotBatchCreateItem,
  providers: ReadonlyArray<ServerProvider>,
  portraitIndex: number,
) {
  const requested = item.avatar?.trim().toLowerCase() ?? "";
  if (requested.length > 0 && !isBuiltInBotPortraitId(requested)) {
    return yield* Effect.fail(
      invalidInput("Use a built-in Bot portrait ID, or omit avatar to use a built-in portrait."),
    );
  }
  const avatar =
    requested || BUILT_IN_BOT_PORTRAIT_IDS[portraitIndex % BUILT_IN_BOT_PORTRAIT_IDS.length]!;
  let defaultModel: PiModelSelection | null = null;
  if (item.defaultModel != null) {
    const selection = selectionWithPersistableEffort(providers, item.defaultModel);
    const readiness = evaluateBotModelReadiness(
      { botId: validationBotId, defaultModel: selection },
      providers,
    );
    if (readiness.status !== "ready" || readiness.model.model !== selection.model) {
      return yield* Effect.fail(
        invalidInput(
          readiness.reason === "effort_unavailable"
            ? "The configured model does not support that reasoning effort."
            : "Use the exact model ID and instance from a configured Pi provider, or omit defaultModel.",
        ),
      );
    }
    defaultModel = selection;
  }
  return { avatar, defaultModel };
});
