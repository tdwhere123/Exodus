import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { createBotExpansionSchema, createBotSchema } from "./domain/bots.ts";
import {
  createConversationExpansionSchema,
  createConversationSchema,
} from "./domain/conversations.ts";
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

/** Create 003 objects that the EngineBaseline-era 003 did not record, without re-running 001. */
export const ensureExpandedExodusBaselineSchema = Effect.fn("ensureExpandedExodusBaselineSchema")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql<{ name: string }>`
      SELECT name FROM sqlite_master WHERE type = 'table'
    `;
    const have = new Set(tables.map(({ name }) => name));
    if (!have.has("exodus_bot_skill_configs")) yield* createBotExpansionSchema;
    if (!have.has("exodus_chapter_anchors")) yield* createConversationExpansionSchema;
    if (!have.has("exodus_rooms")) yield* createRoomSchema;
    if (!have.has("exodus_forks")) yield* createForkSchema;
    if (!have.has("exodus_observation_subscriptions")) yield* createObservationSchema;
    if (!have.has("exodus_work_items")) yield* createWorkSchema;
    if (!have.has("exodus_ui_views")) yield* createRichContentSchema;
  },
);
