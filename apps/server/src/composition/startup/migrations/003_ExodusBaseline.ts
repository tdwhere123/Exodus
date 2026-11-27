import * as Effect from "effect/Effect";

import { createBotSchema } from "./domain/bots.ts";
import { createConversationSchema } from "./domain/conversations.ts";
import { createForkSchema } from "./domain/forks.ts";
import { createObservationSchema } from "./domain/observation.ts";
import { createRichContentSchema } from "./domain/richContent.ts";
import { createRoomSchema } from "./domain/rooms.ts";
import { createSourceAndReceiptSchema } from "./domain/sourcesAndReceipts.ts";
import { createWorkSchema } from "./domain/work.ts";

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
