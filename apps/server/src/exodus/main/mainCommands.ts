import {
  type CommandEnvelope,
  MainUpdateModelCommand,
  MainUpdateModelPayload,
  type MainUpdateModelResult,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { CommandWrite } from "../admission/CommandAdmission.ts";
import { updateBotDefaultModelInTx } from "../bots/botStore.ts";

const decodeUpdateModel = Schema.decodeUnknownEffect(MainUpdateModelPayload);

export const applyUpdateMainModelCommand = Effect.fn("ExodusMainCommands.updateModel")(function* (
  envelope: CommandEnvelope<typeof MainUpdateModelCommand>,
) {
  const payload = yield* decodeUpdateModel(envelope.payload).pipe(
    Effect.mapError(() => ({ _tag: "target_invalidated" }) as const),
  );
  const { bot, changes } = yield* updateBotDefaultModelInTx({
    botId: payload.botId,
    defaultModel: payload.defaultModel,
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

export function buildMainModelCommandWrite(
  envelope: CommandEnvelope<typeof MainUpdateModelCommand>,
): CommandWrite<typeof MainUpdateModelCommand> {
  return applyUpdateMainModelCommand(envelope);
}
