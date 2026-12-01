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
    objects: [
      "exodus_bot_skill_configs",
      "exodus_bot_batches",
      "exodus_bot_batch_items",
      "exodus_bot_deletion_jobs",
      "exodus_bot_deletion_steps",
    ],
  },
  {
    create: createConversationExpansionSchema,
    objects: [
      "exodus_chapter_anchors",
      "exodus_chapter_anchors_conversation_order_idx",
      "exodus_chapter_anchors_binding_kind_idx",
      "exodus_chapter_anchors_preserve_invariants",
      "exodus_compaction_records",
      "exodus_compaction_records_binding_entry_idx",
      "exodus_compaction_records_conversation_idx",
      "exodus_compaction_records_immutable",
      "exodus_handoff_evidence",
      "exodus_handoff_evidence_target_binding_idx",
      "exodus_handoff_evidence_target_run_idx",
    ],
  },
  {
    create: createRoomSchema,
    objects: [
      "exodus_rooms",
      "exodus_room_members",
      "exodus_room_messages",
      "exodus_recipient_deliveries",
    ],
  },
  {
    create: createForkSchema,
    objects: ["exodus_forks", "exodus_fork_bring_backs"],
  },
  {
    create: createObservationSchema,
    objects: [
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
    objects: ["exodus_work_items", "exodus_work_attempts", "exodus_work_deliveries"],
  },
  {
    create: createRichContentSchema,
    objects: ["exodus_ui_views", "exodus_ui_action_receipts"],
  },
];

const readMissingExpandedSchemaGroups = Effect.fn("readMissingExpandedSchemaGroups")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const present = yield* sql<{ name: string }>`
    SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger')
  `;
  const have = new Set(present.map(({ name }) => name));
  return expandedSchemaGroups.filter(({ objects }) => objects.some((name) => !have.has(name)));
});

export const hasMissingExpandedExodusBaselineSchema = readMissingExpandedSchemaGroups().pipe(
  Effect.map((groups) => groups.length > 0),
);

/** Create 003 objects that the EngineBaseline-era 003 did not record, without re-running 001. */
export const ensureExpandedExodusBaselineSchema = Effect.fn("ensureExpandedExodusBaselineSchema")(
  function* () {
    for (const { create } of yield* readMissingExpandedSchemaGroups()) {
      yield* create;
    }
  },
);
