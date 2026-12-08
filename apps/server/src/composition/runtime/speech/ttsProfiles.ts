import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { readBotById } from "../../../bot/identity/botStore.ts";
import { liveLayer, TtsVoiceProfileReader } from "../../../content/media/speech/tts/TtsService.ts";

export const readRuntimeBotVoiceProfile = Effect.fn("TtsVoiceProfileReader.read")(function* (
  botId: Parameters<typeof readBotById>[0],
) {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (sql._tag === "None") return undefined;
  return yield* readBotById(botId).pipe(
    Effect.provideService(SqlClient.SqlClient, sql.value),
    Effect.map((bot) => bot?.voiceProfile ?? undefined),
    Effect.orElseSucceed(() => undefined),
  );
});

export const layerTtsWithBotProfiles = liveLayer.pipe(
  Layer.provide(Layer.succeed(TtsVoiceProfileReader, readRuntimeBotVoiceProfile)),
);
