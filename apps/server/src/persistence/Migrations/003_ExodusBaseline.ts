import * as Effect from "effect/Effect";

import { createBotSchema } from "./exodus/bots.ts";
import { createConversationSchema } from "./exodus/conversations.ts";
import { createForkSchema } from "./exodus/forks.ts";
import { createObservationSchema } from "./exodus/observation.ts";
import { createRichContentSchema } from "./exodus/richContent.ts";
import { createRoomSchema } from "./exodus/rooms.ts";
import { createSourceAndReceiptSchema } from "./exodus/sourcesAndReceipts.ts";
import { createWorkSchema } from "./exodus/work.ts";

export default Effect.gen(function* () {
  yield* createBotSchema;
  yield* createConversationSchema;
  yield* createSourceAndReceiptSchema;
  yield* createRoomSchema;
  yield* createForkSchema;
  yield* createObservationSchema;
  yield* createWorkSchema;
  yield* createRichContentSchema;
});
