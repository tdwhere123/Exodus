import {
  type CommandEnvelope,
  MainUpdateModelCommand,
  MainUpdateModelPayload,
  MainUpdateModelResult,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { CommandAdmission } from "../admission/CommandAdmission.ts";
import { updateBotDefaultModelInTx } from "../bots/botStore.ts";

type MainCommandWrite = Parameters<CommandAdmission["Service"]["admit"]>[1];

const decodeUpdateModel = Schema.decodeUnknownEffect(MainUpdateModelPayload);
const encodeUpdateModelResult = Schema.encodeEffect(MainUpdateModelResult);

const updateModel = Effect.fn("ExodusMainCommands.updateModel")(function* (
  envelope: Parameters<CommandAdmission["Service"]["admit"]>[0],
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
  const result: MainUpdateModelResult = {
    botId: bot.botId,
    version: bot.version,
    defaultModel: bot.defaultModel,
  };
  const encoded = yield* encodeUpdateModelResult(result).pipe(
    Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
  );
  return {
    value: encoded as CommandEnvelope["payload"],
    changes,
    effects: [],
  };
});

export const mainCommandHandlers: ReadonlyMap<
  string,
  (envelope: Parameters<CommandAdmission["Service"]["admit"]>[0]) => MainCommandWrite
> = new Map([[MainUpdateModelCommand, updateModel]]);
