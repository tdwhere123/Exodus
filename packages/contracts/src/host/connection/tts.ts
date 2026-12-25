import * as Schema from "effect/Schema";

import { BotVoiceProfile } from "../../protocol/identity/domain.ts";
import { BotId } from "../../protocol/identity/ids.ts";
import { TrimmedNonEmptyString } from "../../protocol/identity/baseSchemas.ts";

const TtsAudioContentType = Schema.Literals(["audio/mpeg", "audio/wav", "audio/ogg"]);

export const TtsSynthesisRequest = Schema.Struct({
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(4000)),
  requestId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(80))),
  botId: Schema.optionalKey(BotId),
  profile: Schema.optionalKey(BotVoiceProfile),
});

export const TtsSynthesisResponse = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  contentType: TtsAudioContentType,
  audioBase64: TrimmedNonEmptyString,
});

export const TtsCancelRequest = Schema.Struct({
  requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
});

export const TtsCancelResponse = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  cancelled: Schema.Boolean,
});
