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
import {
  createWorkSchema,
  ensureWorkExpansionSchema,
  readWorkItemContractNeedsRepair,
} from "./domain/work.ts";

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
      "exodus_bot_batches_preserve_provenance",
      "exodus_bot_batch_items",
      "exodus_bot_batch_items_order_idx",
      "exodus_bot_batch_items_preserve_succeeded",
      "exodus_bot_deletion_jobs",
      "idx_exodus_bot_deletion_jobs_status",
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
      "exodus_rooms_verify_conversation",
      "exodus_rooms_preserve_invariants",
      "exodus_room_members",
      "exodus_room_members_bot_idx",
      "exodus_room_members_preserve_invariants",
      "exodus_room_messages",
      "exodus_room_messages_verify_source",
      "exodus_room_messages_preserve_invariants",
      "exodus_recipient_deliveries",
      "exodus_recipient_deliveries_room_message_idx",
      "exodus_recipient_deliveries_binding_status_idx",
      "exodus_recipient_deliveries_preserve_invariants",
    ],
  },
  {
    create: createForkSchema,
    objects: [
      "exodus_forks",
      "exodus_forks_verify_fork_conversation",
      "exodus_forks_verify_origin_conversation",
      "exodus_forks_verify_origin_binding",
      "exodus_forks_verify_fork_binding",
      "exodus_forks_verify_handoff",
      "exodus_forks_immutable_lineage",
      "idx_exodus_forks_origin",
      "idx_exodus_forks_bot",
      "exodus_fork_bring_backs",
      "exodus_fork_bring_backs_verify_insert",
      "exodus_fork_bring_backs_immutable_update",
      "exodus_fork_bring_backs_immutable_delete",
      "idx_exodus_fork_bring_backs_target",
      "idx_exodus_fork_bring_backs_fork",
    ],
  },
  {
    create: createObservationSchema,
    objects: [
      "exodus_observation_subscriptions",
      "exodus_observation_subscriptions_due_idx",
      "exodus_observation_subscriptions_shared_idx",
      "exodus_observation_subscriptions_bot_idx",
      "exodus_observation_cursors",
      "exodus_observation_events",
      "exodus_observation_events_occurred_idx",
      "exodus_observation_correlations",
      "exodus_automation_grants",
      "exodus_automation_grants_bot_scope_idx",
      "exodus_automation_grants_preserve_invariants",
      "exodus_observation_rules",
      "exodus_observation_rules_bot_idx",
      "exodus_observation_rules_subscription_idx",
      "exodus_observation_rules_preserve_invariants",
      "exodus_source_disclosure_grants",
      "exodus_disclosure_source_idx",
      "exodus_disclosure_subscription_idx",
      "exodus_source_disclosure_grants_preserve_invariants",
      "exodus_observation_deliveries",
      "exodus_delivery_grant_claim_idx",
      "exodus_observation_deliveries_preserve_invariants",
      "exodus_observation_coverage_intervals",
      "exodus_observation_coverage_intervals_immutable_update",
      "exodus_observation_coverage_intervals_immutable_delete",
    ],
  },
  {
    create: ensureWorkExpansionSchema,
    objects: [
      "exodus_work_items",
      "exodus_work_items_origin_idx",
      "exodus_work_items_responsible_bot_idx",
      "exodus_work_items_current_attempt_idx",
      "exodus_work_items_delivery_idx",
      "exodus_work_items_workflow_step_idx",
      "exodus_work_items_preserve_invariants",
      "exodus_work_attempts",
      "exodus_work_attempts_delegated_task_idx",
      "exodus_work_attempts_run_idx",
      "exodus_work_attempts_preserve_invariants",
      "exodus_work_deliveries",
      "exodus_work_deliveries_work_item_idx",
      "exodus_work_deliveries_target_idx",
      "exodus_work_deliveries_verify_target",
      "exodus_work_deliveries_preserve_invariants",
    ],
  },
  {
    create: createRichContentSchema,
    objects: [
      "exodus_ui_views",
      "exodus_ui_views_conversation_idx",
      "exodus_ui_views_author_idx",
      "exodus_ui_views_room_idx",
      "exodus_ui_action_receipts",
      "exodus_ui_action_receipts_view_idx",
    ],
  },
];

const readMissingExpandedSchemaGroups = Effect.fn("readMissingExpandedSchemaGroups")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const present = yield* sql<{ name: string }>`
    SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger')
  `;
  const have = new Set(present.map(({ name }) => name));
  const missing = expandedSchemaGroups.filter(({ objects }) =>
    objects.some((name) => !have.has(name)),
  );
  if (missing.some(({ create }) => create === ensureWorkExpansionSchema)) return missing;
  if (yield* readWorkItemContractNeedsRepair) {
    const work = expandedSchemaGroups.find(({ create }) => create === ensureWorkExpansionSchema);
    if (work !== undefined) return [...missing, work];
  }
  return missing;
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
