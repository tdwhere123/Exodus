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

const expandedSchemaGroups = [
  {
    create: createBotExpansionSchema,
    tables: [
      "exodus_bot_skill_configs",
      "exodus_bot_batches",
      "exodus_bot_batch_items",
      "exodus_bot_deletion_jobs",
      "exodus_bot_deletion_steps",
    ],
  },
  {
    create: createConversationExpansionSchema,
    tables: ["exodus_chapter_anchors", "exodus_compaction_records", "exodus_handoff_evidence"],
  },
  {
    create: createRoomSchema,
    tables: [
      "exodus_rooms",
      "exodus_room_members",
      "exodus_room_messages",
      "exodus_recipient_deliveries",
    ],
  },
  {
    create: createForkSchema,
    tables: ["exodus_forks", "exodus_fork_bring_backs"],
  },
  {
    create: createObservationSchema,
    tables: [
      "exodus_observation_subscriptions",
      "exodus_observation_cursors",
      "exodus_observation_events",
      "exodus_observation_correlations",
      "exodus_automation_grants",
      "exodus_observation_rules",
      "exodus_source_disclosure_grants",
      "exodus_observation_deliveries",
      "exodus_observation_coverage_intervals",
    ],
  },
  {
    create: createWorkSchema,
    tables: ["exodus_work_items", "exodus_work_attempts", "exodus_work_deliveries"],
  },
  {
    create: createRichContentSchema,
    tables: ["exodus_ui_views", "exodus_ui_action_receipts"],
  },
];

const applyExpandedSchemaGroup = Effect.fn("applyExpandedSchemaGroup")(function* ({
  create,
  tables,
}: (typeof expandedSchemaGroups)[number]) {
  const sql = yield* SqlClient.SqlClient;
  const present = yield* sql<{ name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table'
  `;
  const have = new Set(present.map(({ name }) => name));
  if (tables.every((table) => have.has(table))) return;
  // One table is not the group. Drop whatever landed, then create every object in this group.
  for (const table of tables.toReversed()) {
    if (!have.has(table)) continue;
    yield* sql.unsafe(`DROP TABLE IF EXISTS "${table}"`);
  }
  yield* create;
});

/** Create 003 objects that the EngineBaseline-era 003 did not record, without re-running 001. */
export const ensureExpandedExodusBaselineSchema = Effect.fn("ensureExpandedExodusBaselineSchema")(
  function* () {
    for (const group of expandedSchemaGroups) {
      yield* applyExpandedSchemaGroup(group);
    }
  },
);
