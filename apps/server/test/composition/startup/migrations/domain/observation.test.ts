import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../../../../src/composition/startup/migrations/Migrations.ts";

const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
const now = "2026-11-26T00:00:00.000Z";

it.effect("installs strict observation tables on a fresh database", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations();
    const tables = yield* sql<{ name: string; strict: number }>`
      SELECT name, strict FROM pragma_table_list
      WHERE type = 'table' AND name LIKE 'exodus_observation_%' ORDER BY name
    `;
    assert.deepEqual(
      tables,
      [
        "baselines",
        "changes",
        "collector_backoff",
        "consumer_cursors",
        "correlations",
        "coverage_intervals",
        "cursors",
        "deliveries",
        "entities",
        "event_reads",
        "events",
        "rules",
        "subscriptions",
      ].map((name) => ({
        name: `exodus_observation_${name}`,
        strict: 1,
      })),
    );
    assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(sqlite)),
);

it.effect("enforces audience, cursor, executor, and relationship constraints in SQLite", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations();
    const sub = {
      subscription_id: "sub",
      source_kind: "webhook",
      target_key: "hook",
      credential_scope_key: "user",
      filter_digest: "filter",
      owner_kind: "user_private",
      owner_id: "user",
      project_id: null,
      status: "active",
      version: 1,
      created_at: now,
      updated_at: now,
    } as const;
    for (const patch of [
      { source_kind: "" },
      { source_kind: " \t\n " },
      { owner_id: "another-user" },
      { owner_kind: "project", owner_id: "project", project_id: "wrong" },
      { owner_kind: "project", owner_id: "project" },
      { owner_kind: "bot_private", owner_id: "missing-bot" },
      { exclusive_bot_id: "missing-bot" },
      { schedule_json: "broken" },
    ]) {
      yield* Effect.flip(
        sql`INSERT INTO exodus_observation_subscriptions ${sql.insert({ ...sub, ...patch })}`,
      );
    }
    yield* sql`INSERT INTO exodus_observation_subscriptions ${sql.insert(sub)}`;
    yield* sql`INSERT INTO exodus_observation_subscriptions ${sql.insert({
      ...sub,
      subscription_id: "external-sub",
      source_kind: "acme.news-feed",
    })}`;
    for (const reason of [null, "   ", "\t\n"]) {
      yield* Effect.flip(sql`
        INSERT INTO exodus_observation_cursors (subscription_id, coverage_mode, gap_reason, last_sync_at, version)
        VALUES ('sub', 'history_gap', ${reason}, ${now}, 1)
      `);
    }
    yield* sql`
      INSERT INTO exodus_observation_cursors (subscription_id, coverage_mode, gap_reason, last_sync_at, version)
      VALUES ('sub', 'history_gap', 'expired history', ${now}, 1)
    `;
    yield* Effect.flip(
      sql`UPDATE exodus_observation_cursors SET coverage_mode = 'latest_snapshot'`,
    );
    yield* sql`
      INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
      VALUES ('bot', 'Mint', 'green', 'active', 1, ${now}, ${now})
    `;
    const rule = {
      rule_id: "rule",
      subscription_id: "sub",
      executor_kind: "deterministic_workflow",
      workflow_name: "workflow",
      responsible_bot_id: null,
      creator_kind: "user",
      status: "active",
      version: 1,
      created_at: now,
      updated_at: now,
    } as const;
    const ruleAction = (executorKind: string) =>
      JSON.stringify({
        schemaVersion: 1,
        executorKind,
        subject: "Process webhook",
        params: {},
        toolIds: [],
        audience: { kind: "user_private" },
      });
    for (const patch of [
      { workflow_name: null },
      { workflow_name: " " },
      { executor_kind: "bot_conversation", workflow_name: null },
      { executor_kind: "bot_worker", workflow_name: null },
      { executor_kind: "bot_worker", workflow_name: null, responsible_bot_id: "missing-bot" },
      { subscription_id: "missing-subscription" },
    ]) {
      const candidate = { ...rule, ...patch };
      yield* Effect.flip(
        sql`INSERT INTO exodus_observation_rules ${sql.insert({
          ...candidate,
          action_json: ruleAction(candidate.executor_kind),
        })}`,
      );
    }
    yield* sql`INSERT INTO exodus_observation_rules ${sql.insert({
      ...rule,
      action_json: ruleAction(rule.executor_kind),
    })}`;
    yield* sql`INSERT INTO exodus_observation_subscriptions ${sql.insert({ ...sub, subscription_id: "other" })}`;
    yield* Effect.flip(sql`
      INSERT INTO exodus_observation_deliveries (
        delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key, event_ids_json,
        source_refs_json, status, created_at, updated_at
      ) VALUES ('delivery', 'other', 'rule', 1, 'deterministic_execution', 'key', '[]', '[]', 'pending', ${now}, ${now})
    `);
    yield* Effect.flip(sql`
      INSERT INTO exodus_observation_events (
        event_id, subscription_id, dedupe_key, source_id, source_revision, occurred_at,
        received_at, summary_title, payload_json, created_at
      ) VALUES ('event', 'sub', 'key', 'missing-source', 1, ${now}, ${now}, 'Fact', '{}', ${now})
    `);
    assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(sqlite)),
);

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

it.effect("enforces automation grant, disclosure, and coverage constraints", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations();

    yield* sql`
      INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
      VALUES ('bot-1', 'Mint', 'green', 'active', 1, ${now}, ${now}),
             ('bot-2', 'Sage', 'teal', 'active', 1, ${now}, ${now})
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
      INSERT INTO exodus_observation_coverage_intervals (
        subscription_id, cursor_version, interval_ordinal, coverage_mode,
        covered_from_at, covered_through_at, gap_reason, created_at
      ) VALUES ('sub-1', 2, 0, 'history_gap', ${earlier}, ${now}, 'missed window', ${now})
    `;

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

    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
          INSERT INTO exodus_automation_grants (
            grant_id, bot_id, project_id, ceiling_json, revision, revoked_at, command_request_id, created_at, updated_at
          ) VALUES ('grant-1', 'bot-1', 'proj-1', ${validCeilingJson}, 1, NULL, 'req-1', ${now}, ${now})
        `;
        yield* sql`
          INSERT INTO exodus_command_receipts (
            request_id, receipt_id, command, request_digest, payload_hash, outcome_json, created_at
          ) VALUES (
            'req-1', 'rec-1', 'automation.grant.create', 'dig-1', 'hash-1', '{"kind":"success","value":{}}', ${now}
          )
        `;
      }),
    );
    yield* Effect.flip(sql`
      INSERT INTO exodus_automation_grants (
        grant_id, bot_id, project_id, ceiling_json, revision, revoked_at, command_request_id, created_at, updated_at
      ) VALUES ('grant-missing-key', 'bot-1', NULL, '{"schemaVersion":1}', 1, NULL, 'req-1', ${now}, ${now})
    `);
    yield* Effect.flip(
      sql`UPDATE exodus_automation_grants SET project_id = 'proj-2' WHERE grant_id = 'grant-1'`,
    );
    yield* sql`UPDATE exodus_automation_grants SET revoked_at = ${now}, revision = 2, updated_at = ${now} WHERE grant_id = 'grant-1'`;
    yield* Effect.flip(
      sql`UPDATE exodus_automation_grants SET revoked_at = NULL WHERE grant_id = 'grant-1'`,
    );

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
    yield* Effect.flip(sql`
      UPDATE exodus_observation_rules
      SET action_json = '{"schemaVersion":1,"executorKind":"bot_worker"}'
      WHERE rule_id = 'rule-bot-1'
    `);
    yield* Effect.flip(sql`
      UPDATE exodus_observation_rules
      SET pending_proposal_json = '{"schemaVersion":1}'
      WHERE rule_id = 'rule-bot-1'
    `);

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
    yield* Effect.flip(sql`
      UPDATE exodus_source_disclosure_grants SET source_revision = 2 WHERE disclosure_id = 'disc-1'
    `);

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
    yield* Effect.flip(sql`
      INSERT INTO exodus_observation_deliveries (
        delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
        event_ids_json, source_refs_json, sealed_action_json, status, created_at, updated_at
      ) VALUES (
        'del-missing-action-key', 'sub-1', 'rule-bot-1', 1, 'worker_execution', 'e3',
        '[]', '[]', '{"schemaVersion":1}', 'pending', ${now}, ${now}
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
