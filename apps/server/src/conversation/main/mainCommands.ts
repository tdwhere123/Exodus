import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  MainUpdateModelCommand,
  MainUpdateModelPayload,
  type MainUpdateModelResult,
} from "@exodus/contracts/conversation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { persistableModelSelection } from "../../bot/readiness/botModelReadiness.ts";
import { updateBotDefaultModelInTx } from "../../bot/identity/botStore.ts";

const decodeUpdateModel = Schema.decodeUnknownEffect(MainUpdateModelPayload);

export const applyUpdateMainModelCommand = Effect.fn("ExodusMainCommands.updateModel")(function* (
  envelope: CommandEnvelope<typeof MainUpdateModelCommand>,
) {
  const payload = yield* decodeUpdateModel(envelope.payload).pipe(
    Effect.mapError(() => ({ _tag: "target_invalidated" }) as const),
  );
  const defaultModel = yield* persistableModelSelection(payload.defaultModel);
  const { bot, changes } = yield* updateBotDefaultModelInTx({
    botId: payload.botId,
    defaultModel,
    expectedVersion: envelope.expectedVersion,
  });
  if (bot.defaultModel === null) {
    return yield* Effect.fail({ _tag: "internal_fault" } as const);
  }
  const value: MainUpdateModelResult = {
    botId: bot.botId,
    version: bot.version,
    defaultModel: bot.defaultModel,
  };
  return {
    value,
    changes,
    effects: [] as const,
  };
});
