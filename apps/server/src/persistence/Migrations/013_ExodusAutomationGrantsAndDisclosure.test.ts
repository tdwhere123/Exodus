import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
const now = "2026-11-26T00:00:00.000Z";
const earlier = "2026-11-25T23:00:00.000Z";

const validCeilingJson = JSON.stringify({
  schemaVersion: 1,
  sourceSelectors: [{ sourceKind: "webhook", ownerKind: "project", projectId: "proj-1" }],
  triggers: ["webhook"],
  allowedActions: [{ schemaVersion: 1, executorKind: "bot_worker" }],
  allowedToolIds: ["read_file"],
  runtimeCeiling: { maxRuntimeMode: "auto-accept-edits" },
  allowedAudiences: [{ kind: "restricted_work" }],
  minIntervalMs: 1000,
  quotaWindowMs: 60_000,
  maxRunsPerWindow: 5,
  maxCostUnitsPerWindow: null,
  maxConcurrency: 1,
  maxDepth: 2,
  maxFanOut: 3,
  allowWebhook: true,
  allowOfflineCatchup: false,
});

const validActionJson = JSON.stringify({
  schemaVersion: 1,
  executorKind: "bot_worker",
  subject: "Check build health",
  params: { targetProjectId: "proj-1" },
  toolIds: ["read_file"],
  audience: { kind: "restricted_work" },
});

const validPendingProposalJson = JSON.stringify({
  schemaVersion: 1,
  proposalDigest: "sha256:proposal-1",
  expectedRuleVersion: 1,
  expectedGrantRevision: 1,
  requestId: "req-proposal-1",
  proposedAction: JSON.parse(validActionJson),
});

const validSealedActionJson = JSON.stringify({
  schemaVersion: 1,
  targetKind: "bot_worker",
  causalRootId: "root-1",
  causalParentId: null,
  causalDepth: 0,
  disclosures: [{ disclosureId: "disc-1", sourceId: "src-1", sourceRevision: 1, expiresAt: null }],
});

it.effect("migrates legacy observation rules and enforces grant, disclosure, and coverage constraints", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations({ toMigrationInclusive: 12 });

    yield* sql`
      INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
      VALUES ('bot-1', 'Mint', 'green', 'active', 1, ${now}, ${now}),
             ('bot-2', 'Sage', 'teal', 'active', 1, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_conversations (conversation_id, kind, bot_id, room_id, version, created_at, updated_at)
      VALUES ('conv-main', 'main', 'bot-1', NULL, 1, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_source_refs (
        source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
        author_kind, author_bot_id, revision, digest, publication_status, created_at
      ) VALUES (
        'src-1', 'user_private', 'user', 'environment_event', 'sub-1', 'ev-1',
        'system', NULL, 1, 'digest-1', 'committed', ${now}
      )
    `;
    yield* sql`
      INSERT INTO exodus_observation_subscriptions (
        subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
        owner_kind, owner_id, project_id, exclusive_bot_id, status, version, created_at, updated_at
      ) VALUES (
        'sub-1', 'webhook', 'hook-1', 'user', 'flt-1',
        'user_private', 'user', NULL, NULL, 'active', 1, ${now}, ${now}
      )
    `;
    yield* sql`
      INSERT INTO exodus_observation_cursors (
        subscription_id, cursor_value, coverage_mode, covered_from_at, covered_through_at,
        gap_reason, last_sync_at, version
      ) VALUES ('sub-1', 'c1', 'history_gap', ${earlier}, ${now}, 'missed window', ${now}, 2)
    `;
    yield* sql`
      INSERT INTO exodus_observation_rules (
        rule_id, subscription_id, executor_kind, responsible_bot_id, target_conversation_id,
        workflow_name, status, version, created_at, updated_at
      ) VALUES
        ('rule-legacy-conv', 'sub-1', 'bot_conversation', 'bot-1', 'conv-main', NULL, 'active', 1, ${now}, ${now}),
        ('rule-legacy-worker', 'sub-1', 'bot_worker', 'bot-1', NULL, NULL, 'active', 2, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_observation_deliveries (
        delivery_id, subscription_id, rule_id, channel, coalesce_key, event_ids_json,
        source_refs_json, status, created_at, updated_at
      ) VALUES (
        'del-legacy-wake', 'sub-1', 'rule-legacy-worker', 'bot_wake', 'k1', '["ev-1"]',
        '[]', 'delivered', ${now}, ${now}
      )
    `;

    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 13 }), [
      [13, "ExodusAutomationGrantsAndDisclosure"],
    ]);

    const migratedRules = yield* sql<{
      rule_id: string;
      executor_kind: string;
      creator_kind: string;
      status: string;
    }>`
      SELECT rule_id, executor_kind, creator_kind, status
      FROM exodus_observation_rules
      ORDER BY rule_id
    `;
    assert.deepEqual(migratedRules, [
      { rule_id: "rule-legacy-conv", executor_kind: "bot_worker", creator_kind: "user", status: "revoked" },
      { rule_id: "rule-legacy-worker", executor_kind: "bot_worker", creator_kind: "user", status: "active" },
    ]);

    const migratedDeliveries = yield* sql<{
      delivery_id: string;
      channel: string;
      status: string;
      rule_version: number | null;
    }>`
      SELECT delivery_id, channel, status, rule_version
      FROM exodus_observation_deliveries
    `;
    assert.deepEqual(migratedDeliveries, [
      { delivery_id: "del-legacy-wake", channel: "worker_execution", status: "admitted", rule_version: 2 },
    ]);

    const seededIntervals = yield* sql<{
      cursor_version: number;
      interval_ordinal: number;
      coverage_mode: string;
      gap_reason: string | null;
    }>`
      SELECT cursor_version, interval_ordinal, coverage_mode, gap_reason
      FROM exodus_observation_coverage_intervals
    `;
    assert.deepEqual(seededIntervals, [
      { cursor_version: 2, interval_ordinal: 0, coverage_mode: "history_gap", gap_reason: "missed window" },
    ]);

    // Coverage intervals are append-only and enforce ordered canonical bounds.
    yield* Effect.flip(sql`
      UPDATE exodus_observation_coverage_intervals SET coverage_mode = 'latest_snapshot', gap_reason = NULL
    `);
    yield* Effect.flip(sql`DELETE FROM exodus_observation_coverage_intervals`);
    yield* Effect.flip(sql`
      INSERT INTO exodus_observation_coverage_intervals (
        subscription_id, cursor_version, interval_ordinal, coverage_mode,
        covered_from_at, covered_through_at, gap_reason, created_at
      ) VALUES ('sub-1', 3, 0, 'full_catchup', ${now}, ${earlier}, NULL, ${now})
    `);

    // Deferred command receipt FK succeeds once the receipt is committed in the same transaction.
    yield* Effect.flip(sql`
      INSERT INTO exodus_automation_grants (
        grant_id, bot_id, project_id, ceiling_json, revision, revoked_at, command_request_id, created_at, updated_at
      ) VALUES ('grant-missing-key', 'bot-1', NULL, '{"schemaVersion":1}', 1, NULL, 'req-1', ${now}, ${now})
    `);
    yield* sql`
      INSERT INTO exodus_command_receipts (
        request_id, receipt_id, command, request_digest, payload_hash, outcome_json, created_at
      ) VALUES (
        'req-1', 'rec-1', 'automation.grant.create', 'dig-1', 'hash-1', '{"kind":"success","value":{}}', ${now}
      )
    `;
    yield* sql`
      INSERT INTO exodus_automation_grants (
        grant_id, bot_id, project_id, ceiling_json, revision, revoked_at, command_request_id, created_at, updated_at
      ) VALUES ('grant-1', 'bot-1', 'proj-1', ${validCeilingJson}, 1, NULL, 'req-1', ${now}, ${now})
    `;
    yield* Effect.flip(sql`UPDATE exodus_automation_grants SET project_id = 'proj-2' WHERE grant_id = 'grant-1'`);
    yield* sql`UPDATE exodus_automation_grants SET revoked_at = ${now}, revision = 2, updated_at = ${now} WHERE grant_id = 'grant-1'`;
    yield* Effect.flip(sql`UPDATE exodus_automation_grants SET revoked_at = NULL WHERE grant_id = 'grant-1'`);

    // Bot-managed active rule rejects mismatched bot grant via composite FK and requires grant.
    yield* Effect.flip(sql`
      INSERT INTO exodus_observation_rules (
        rule_id, subscription_id, executor_kind, responsible_bot_id, target_project_id,
        workflow_name, creator_kind, grant_id, grant_revision, action_json, status, version, created_at, updated_at
      ) VALUES (
        'rule-bad-bot', 'sub-1', 'bot_worker', 'bot-2', 'proj-1',
        NULL, 'bot', 'grant-1', 1, ${validActionJson}, 'active', 1, ${now}, ${now}
      )
    `);
    yield* Effect.flip(sql`
      INSERT INTO exodus_observation_rules (
        rule_id, subscription_id, executor_kind, responsible_bot_id, target_project_id,
        workflow_name, creator_kind, grant_id, grant_revision, action_json, status, version, created_at, updated_at
      ) VALUES (
        'rule-missing-proposal', 'sub-1', 'bot_worker', 'bot-1', 'proj-1',
        NULL, 'bot', 'grant-1', 1, ${validActionJson}, 'awaiting_approval', 1, ${now}, ${now}
      )
    `);
    yield* sql`
      INSERT INTO exodus_observation_rules (
        rule_id, subscription_id, executor_kind, responsible_bot_id, target_project_id,
        workflow_name, creator_kind, grant_id, grant_revision, action_json,
        pending_proposal_json, resume_after_sequence, status, version, created_at, updated_at
      ) VALUES (
        'rule-bot-1', 'sub-1', 'bot_worker', 'bot-1', 'proj-1',
        NULL, 'bot', 'grant-1', 1, ${validActionJson},
        ${validPendingProposalJson}, 0, 'awaiting_approval', 1, ${now}, ${now}
      )
    `;

    // Disclosure grant enforces exclusive selector and selector immutability.
    yield* Effect.flip(sql`
      INSERT INTO exodus_source_disclosure_grants (
        disclosure_id, target_bot_id, rule_id, source_id, source_revision, subscription_id,
        revision, command_request_id, created_at, updated_at
      ) VALUES ('disc-both', 'bot-1', 'rule-bot-1', 'src-1', 1, 'sub-1', 1, 'req-1', ${now}, ${now})
    `);
    yield* sql`
      INSERT INTO exodus_source_disclosure_grants (
        disclosure_id, target_bot_id, rule_id, source_id, source_revision, subscription_id,
        revision, command_request_id, created_at, updated_at
      ) VALUES ('disc-1', 'bot-1', 'rule-bot-1', 'src-1', 1, NULL, 1, 'req-1', ${now}, ${now})
    `;

    // Observation delivery separates view delivered, rule withholding, and sealed claimed execution.
    yield* Effect.flip(sql`
      INSERT INTO exodus_observation_deliveries (
        delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
        event_ids_json, source_refs_json, status, created_at, updated_at
      ) VALUES (
        'del-view-claim', 'sub-1', NULL, NULL, 'notification_view', 'v1',
        '[]', '[]', 'admitted', ${now}, ${now}
      )
    `);
    yield* Effect.flip(sql`
      INSERT INTO exodus_observation_deliveries (
        delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
        event_ids_json, source_refs_json, status, created_at, updated_at
      ) VALUES (
        'del-exec-delivered', 'sub-1', 'rule-bot-1', 1, 'worker_execution', 'e1',
        '[]', '[]', 'delivered', ${now}, ${now}
      )
    `);
    yield* Effect.flip(sql`
      INSERT INTO exodus_observation_deliveries (
        delivery_id, subscription_id, rule_id, rule_version, channel, grant_id, grant_revision,
        coalesce_key, event_ids_json, source_refs_json, sealed_action_json,
        claim_generation, claimed_mono_ms, status, created_at, updated_at
      ) VALUES (
        'del-withheld-claimed', 'sub-1', 'rule-bot-1', 1, 'worker_execution', 'grant-1', 1,
        'e2', '[]', '[]', ${validSealedActionJson},
        'gen-1', 100, 'withheld_rule_paused', ${now}, ${now}
      )
    `);
    yield* sql`
      INSERT INTO exodus_observation_deliveries (
        delivery_id, subscription_id, rule_id, rule_version, channel, grant_id, grant_revision,
        coalesce_key, event_ids_json, source_refs_json, sealed_action_json,
        timing_generation, due_mono_ms, claim_generation, claimed_mono_ms,
        status, created_at, updated_at
      ) VALUES (
        'del-admitted', 'sub-1', 'rule-bot-1', 1, 'worker_execution', 'grant-1', 1,
        'e3', '[]', '[]', ${validSealedActionJson},
        'tgen-1', 50, 'cgen-1', 100,
        'admitted', ${now}, ${now}
      )
    `;
    yield* Effect.flip(sql`
      UPDATE exodus_observation_deliveries
      SET sealed_action_json = ${validSealedActionJson}, claim_generation = 'cgen-2'
      WHERE delivery_id = 'del-admitted'
    `);
    assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(sqlite)),
);

it.effect("supports detached ephemeral bindings and closes nullable WorkDelivery target loopholes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations({ toMigrationInclusive: 13 });

    yield* sql`
      INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
      VALUES ('bot-1', 'Mint', 'green', 'active', 1, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_conversations (conversation_id, kind, bot_id, room_id, version, created_at, updated_at)
      VALUES ('conv-main', 'main', 'bot-1', NULL, 1, ${now}, ${now})
    `;
    // Only ephemeral_worker bindings may omit conversation_id.
    yield* Effect.flip(sql`
      INSERT INTO exodus_execution_bindings (
        binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id, status, version, created_at, updated_at
      ) VALUES ('bind-bad-main', NULL, 'bot-1', 'bot_main', 1, '/tmp', 'th-bad', 'valid', 1, ${now}, ${now})
    `);
    yield* sql`
      INSERT INTO exodus_execution_bindings (
        binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id, status, version, created_at, updated_at
      ) VALUES
        ('bind-main', 'conv-main', 'bot-1', 'bot_main', 1, '/tmp', 'th-main', 'valid', 1, ${now}, ${now}),
        ('bind-detached', NULL, 'bot-1', 'ephemeral_worker', 1, '/tmp', 'th-worker-detached', 'valid', 1, ${now}, ${now}),
        ('bind-conv-worker', 'conv-main', 'bot-1', 'ephemeral_worker', 1, '/tmp', 'th-worker-conv', 'valid', 1, ${now}, ${now})
    `;

    yield* sql`
      INSERT INTO exodus_observation_subscriptions (
        subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
        owner_kind, owner_id, status, version, created_at, updated_at
      ) VALUES ('sub-1', 'schedule', 's1', 'user', 'f1', 'user_private', 'user', 'active', 1, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_observation_rules (
        rule_id, subscription_id, executor_kind, responsible_bot_id, creator_kind,
        action_json, status, version, created_at, updated_at
      ) VALUES ('rule-1', 'sub-1', 'bot_worker', 'bot-1', 'user', ${validActionJson}, 'active', 1, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_observation_deliveries (
        delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
        event_ids_json, source_refs_json, status, created_at, updated_at
      ) VALUES ('obs-del-1', 'sub-1', 'rule-1', 1, 'worker_execution', 'ck-1', '[]', '[]', 'admitted', ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO workflow_runs (
        run_id, workflow, status, started_at, updated_at, input_json, idempotency_key
      ) VALUES ('wf-run-1', 'nightly', 'running', ${now}, ${now}, '{}', 'idem-1')
    `;
    yield* sql`
      INSERT INTO workflow_steps (run_id, name, ordinal, status, attempts, started_at, updated_at)
      VALUES ('wf-run-1', 'step-a', 1, 'running', 1, ${now}, ${now})
    `;

    yield* sql`
      INSERT INTO exodus_work_items (
        work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
        origin_initiator_kind, origin_audience_json, responsible_bot_id, status, version, created_at, updated_at
      ) VALUES (
        'work-conv', 'Goal', 'Done', 'conv-main', 'bind-main',
        'user', '{"kind":"user_private"}', 'bot-1', 'running', 1, ${now}, ${now}
      )
    `;
    yield* sql`
      INSERT INTO exodus_work_items (
        work_item_id, goal, completion_condition, origin_initiator_kind, origin_delivery_id,
        origin_audience_json, responsible_bot_id, status, version, created_at, updated_at
      ) VALUES (
        'work-auto', 'Goal', 'Done', 'automation', 'obs-del-1',
        '{"kind":"restricted_work","workItemId":"work-auto"}', 'bot-1', 'running', 1, ${now}, ${now}
      )
    `;
    yield* sql`
      INSERT INTO exodus_work_items (
        work_item_id, goal, completion_condition, origin_initiator_kind, workflow_run_id, workflow_step_name,
        origin_audience_json, responsible_bot_id, status, version, created_at, updated_at
      ) VALUES (
        'work-wf', 'Goal', 'Done', 'workflow_step', 'wf-run-1', 'step-a',
        '{"kind":"restricted_work","workItemId":"work-wf"}', 'bot-1', 'running', 1, ${now}, ${now}
      )
    `;

    // Origin variant uniqueness prevents duplicate WorkItems per delivery or workflow step.
    yield* Effect.flip(sql`
      INSERT INTO exodus_work_items (
        work_item_id, goal, completion_condition, origin_initiator_kind, origin_delivery_id,
        origin_audience_json, responsible_bot_id, status, version, created_at, updated_at
      ) VALUES (
        'work-auto-dup', 'Goal', 'Done', 'automation', 'obs-del-1',
        '{"kind":"restricted_work","workItemId":"work-auto-dup"}', 'bot-1', 'running', 1, ${now}, ${now}
      )
    `);
    yield* Effect.flip(sql`
      INSERT INTO exodus_work_items (
        work_item_id, goal, completion_condition, origin_initiator_kind, workflow_run_id, workflow_step_name,
        origin_audience_json, responsible_bot_id, status, version, created_at, updated_at
      ) VALUES (
        'work-wf-dup', 'Goal', 'Done', 'workflow_step', 'wf-run-1', 'step-a',
        '{"kind":"restricted_work","workItemId":"work-wf-dup"}', 'bot-1', 'running', 1, ${now}, ${now}
      )
    `);

    yield* sql`
      INSERT INTO exodus_work_attempts (
        attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id,
        launch_mode, phase, version, created_at, updated_at
      ) VALUES
        ('att-conv', 'work-conv', 1, 'bind-conv-worker', 'th-worker-conv', 'idle_standalone', 'result_committed', 1, ${now}, ${now}),
        ('att-auto', 'work-auto', 1, 'bind-detached', 'th-worker-detached', 'idle_standalone', 'result_committed', 1, ${now}, ${now})
    `;

    // Null delivery target must be rejected for conversational work items and required for detached ones.
    yield* Effect.flip(sql`
      INSERT INTO exodus_work_deliveries (
        delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id,
        kind, published_at, version
      ) VALUES ('wd-conv-null', 'work-conv', 'att-conv', NULL, NULL, 'result_published', ${now}, 1)
    `);
    yield* Effect.flip(sql`
      INSERT INTO exodus_work_deliveries (
        delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id,
        kind, published_at, version
      ) VALUES ('wd-auto-nonnull', 'work-auto', 'att-auto', 'conv-main', 'bind-main', 'result_published', ${now}, 1)
    `);
    yield* sql`
      INSERT INTO exodus_work_deliveries (
        delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id,
        kind, published_at, version
      ) VALUES ('wd-auto-ok', 'work-auto', 'att-auto', NULL, NULL, 'result_published', ${now}, 1)
    `;
    yield* Effect.flip(sql`
      UPDATE exodus_work_deliveries SET target_conversation_id = 'conv-main', target_binding_id = 'bind-main'
      WHERE delivery_id = 'wd-auto-ok'
    `);
    assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(sqlite)),
);
