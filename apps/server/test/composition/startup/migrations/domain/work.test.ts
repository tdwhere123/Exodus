import { assert, describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../../../../src/composition/startup/migrations/Migrations.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });

const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES ('bot-1', 'Orchid', 'sage', 'active', 1, 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES
      ('conv-main', 'main', 'bot-1', NULL, 1, ${timestamp}, ${timestamp}),
      ('conv-other', 'fork', 'bot-1', NULL, 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at
    ) VALUES
      ('bind-origin', 'conv-main', 'bot-1', 'bot_main', 1, NULL,
       '/scratch', 'thread-origin', 'valid', 1, ${timestamp}, ${timestamp}),
      ('bind-other', 'conv-other', 'bot-1', 'bot_fork', 1, NULL,
       '/scratch', 'thread-other', 'valid', 1, ${timestamp}, ${timestamp}),
      ('bind-worker-1', 'conv-main', 'bot-1', 'ephemeral_worker', 1, 'proj-1',
       '/proj-1', 'thread-worker-1', 'valid', 1, ${timestamp}, ${timestamp}),
      ('bind-worker-2', 'conv-main', 'bot-1', 'ephemeral_worker', 2, 'proj-1',
       '/proj-1', 'thread-worker-2', 'valid', 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at
    ) VALUES (
      'src-result-1', 'restricted_work', 'work-1', 'work_artifact', 'work-1', 'summary.md',
      'bot', 'bot-1', 1, 'digest-1', 'committed', ${timestamp}
    )
  `;
  return sql;
});

describe("WorkItem persistence", () => {
  it.effect("enforces WorkItem origin immutability and forbids resurrecting cancelled items", () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const audienceJson = JSON.stringify({ kind: "bot_private", botId: "bot-1" });
      yield* sql`
        INSERT INTO exodus_bots (
          bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
        ) VALUES ('bot-2', 'Cedar', 'amber', 'active', 0, 1, ${timestamp}, ${timestamp})
      `;

      yield* sql`
        INSERT INTO exodus_work_items (
          work_item_id, title, goal, completion_condition,
          origin_conversation_id, origin_binding_id, origin_message_id,
          origin_initiator_kind, origin_initiator_bot_id, origin_audience_json,
          responsible_bot_id, project_id, status, waiting_reason, current_attempt_id,
          result_source_id, result_source_revision, artifacts_json, version, created_at, updated_at
        ) VALUES (
          'work-1', 'Build feature', 'Implement task', 'Tests pass',
          'conv-main', 'bind-origin', 'msg-1',
          'bot', 'bot-1', ${audienceJson},
          'bot-1', 'proj-1', 'open', NULL, NULL,
          NULL, NULL, '[]', 1, ${timestamp}, ${timestamp}
        )
      `;

      // Initiator kind/bot_id mismatch must fail CHECK.
      yield* Effect.flip(sql`
        INSERT INTO exodus_work_items (
          work_item_id, goal, completion_condition,
          origin_conversation_id, origin_binding_id, origin_message_id,
          origin_initiator_kind, origin_initiator_bot_id, origin_audience_json,
          responsible_bot_id, project_id, status, waiting_reason,
          artifacts_json, version, created_at, updated_at
        ) VALUES (
          'work-bad-initiator', 'Goal', 'Done',
          'conv-main', 'bind-origin', NULL,
          'bot', NULL, ${audienceJson},
          'bot-1', NULL, 'open', NULL,
          '[]', 1, ${timestamp}, ${timestamp}
        )
      `);

      // waiting_reason must be paired with status = 'waiting'.
      yield* Effect.flip(sql`
        UPDATE exodus_work_items SET waiting_reason = 'failed' WHERE work_item_id = 'work-1'
      `);
      yield* Effect.flip(sql`
        UPDATE exodus_work_items SET status = 'waiting', waiting_reason = NULL WHERE work_item_id = 'work-1'
      `);

      // Origin columns are immutable after insert.
      yield* Effect.flip(sql`
        UPDATE exodus_work_items SET origin_conversation_id = 'conv-other' WHERE work_item_id = 'work-1'
      `);
      yield* Effect.flip(sql`
        UPDATE exodus_work_items SET origin_binding_id = 'bind-other' WHERE work_item_id = 'work-1'
      `);
      yield* Effect.flip(sql`
        UPDATE exodus_work_items SET origin_initiator_bot_id = 'bot-2'
        WHERE work_item_id = 'work-1'
      `);
      yield* Effect.flip(sql`
        UPDATE exodus_work_items SET origin_initiator_kind = 'automation', origin_initiator_bot_id = NULL
        WHERE work_item_id = 'work-1'
      `);
      yield* Effect.flip(sql`
        UPDATE exodus_work_items SET origin_audience_json = '{"kind":"room","roomId":"r-1"}'
        WHERE work_item_id = 'work-1'
      `);

      // Cancelled WorkItems can NEVER resurrect to open, running, completed, or waiting.
      yield* sql`
        UPDATE exodus_work_items SET status = 'cancelled', version = 2 WHERE work_item_id = 'work-1'
      `;
      yield* Effect.flip(sql`
        UPDATE exodus_work_items SET status = 'open', version = 3 WHERE work_item_id = 'work-1'
      `);
      yield* Effect.flip(sql`
        UPDATE exodus_work_items SET status = 'running', version = 3 WHERE work_item_id = 'work-1'
      `);
      yield* Effect.flip(sql`
        UPDATE exodus_work_items SET status = 'completed', version = 3 WHERE work_item_id = 'work-1'
      `);
      yield* Effect.flip(sql`
        UPDATE exodus_work_items SET status = 'waiting', waiting_reason = 'failed', version = 3
        WHERE work_item_id = 'work-1'
      `);
      expect(
        yield* sql`SELECT status, version FROM exodus_work_items WHERE work_item_id = 'work-1'`,
      ).toEqual([{ status: "cancelled", version: 2 }]);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect(
    "enforces WorkAttempt launch mode, phase/outcome pairing, and WorkDelivery receipt separation",
    () =>
      Effect.gen(function* () {
        const sql = yield* setup;
        const audienceJson = JSON.stringify({ kind: "bot_private", botId: "bot-1" });

        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`
              INSERT INTO exodus_work_items (
                work_item_id, goal, completion_condition,
                origin_conversation_id, origin_binding_id, origin_message_id,
                origin_initiator_kind, origin_initiator_bot_id, origin_audience_json,
                responsible_bot_id, project_id, status, waiting_reason, current_attempt_id,
                artifacts_json, version, created_at, updated_at
              ) VALUES (
                'work-1', 'Run check', 'Check passes',
                'conv-main', 'bind-origin', NULL,
                'bot', 'bot-1', ${audienceJson},
                'bot-1', 'proj-1', 'open', NULL, 'att-1',
                '[]', 1, ${timestamp}, ${timestamp}
              )
            `;
            yield* sql`
              INSERT INTO exodus_work_attempts (
                attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id,
                launch_mode, parent_run_id, delegated_task_id, run_id, execution_snapshot_id,
                phase, terminal_outcome, result_source_id, result_source_revision,
                failure_reason, is_archived_late_result, version, created_at, updated_at
              ) VALUES (
                'att-1', 'work-1', 1, 'bind-worker-1', 'thread-worker-1',
                'idle_standalone', NULL, NULL, NULL, NULL,
                'accepted', NULL, NULL, NULL, NULL, 0, 1, ${timestamp}, ${timestamp}
              )
            `;
          }),
        );

        // parent_run_delegation requires non-null parent_run_id; idle_standalone forbids it.
        yield* Effect.flip(sql`
          INSERT INTO exodus_work_attempts (
            attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id,
            launch_mode, parent_run_id, phase, version, created_at, updated_at
          ) VALUES (
            'att-bad-mode', 'work-1', 2, 'bind-worker-2', 'thread-worker-2',
            'parent_run_delegation', NULL, 'accepted', 1, ${timestamp}, ${timestamp}
          )
        `);
        yield* Effect.flip(sql`
          INSERT INTO exodus_work_attempts (
            attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id,
            launch_mode, parent_run_id, phase, version, created_at, updated_at
          ) VALUES (
            'att-bad-idle', 'work-1', 2, 'bind-worker-2', 'thread-worker-2',
            'idle_standalone', 'run-parent', 'accepted', 1, ${timestamp}, ${timestamp}
          )
        `);

        // Commit outcome on att-1, then verify committed outcome cannot regress.
        yield* sql`
          UPDATE exodus_work_attempts
          SET run_id = 'child-run-1', phase = 'result_committed', terminal_outcome = 'completed',
              result_source_id = 'src-result-1', result_source_revision = 1, version = 2
          WHERE attempt_id = 'att-1'
        `;
        yield* Effect.flip(sql`
          UPDATE exodus_work_attempts SET run_id = 'child-run-other', version = 3 WHERE attempt_id = 'att-1'
        `);
        yield* Effect.flip(sql`
          UPDATE exodus_work_attempts SET terminal_outcome = 'failed', version = 3 WHERE attempt_id = 'att-1'
        `);

        // Delivery must point to frozen origin conversation/binding.
        yield* Effect.flip(sql`
          INSERT INTO exodus_work_deliveries (
            delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id,
            kind, result_source_id, result_source_revision, published_at, version
          ) VALUES (
            'del-wrong-target', 'work-1', 'att-1', 'conv-other', 'bind-other',
            'result_published', 'src-result-1', 1, ${timestamp}, 1
          )
        `);

        // observed_by_run_id = NULL with non-null observed_at MUST be rejected at SQLite level.
        yield* Effect.flip(sql`
          INSERT INTO exodus_work_deliveries (
            delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id,
            kind, result_source_id, result_source_revision, published_at,
            observed_by_run_id, observed_at, version
          ) VALUES (
            'del-fake-observed', 'work-1', 'att-1', 'conv-main', 'bind-origin',
            'result_published', 'src-result-1', 1, ${timestamp},
            NULL, ${timestamp}, 1
          )
        `);

        yield* sql`
          INSERT INTO exodus_work_deliveries (
            delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id,
            kind, result_source_id, result_source_revision, published_at, version
          ) VALUES (
            'del-1', 'work-1', 'att-1', 'conv-main', 'bind-origin',
            'result_published', 'src-result-1', 1, ${timestamp}, 1
          )
        `;

        // Updating ui_delivered_at leaves user_viewed_at and observed_by_run_id null.
        yield* sql`
          UPDATE exodus_work_deliveries
          SET ui_delivered_at = ${timestamp}, version = 2
          WHERE delivery_id = 'del-1'
        `;
        // Setting observed_at without observed_by_run_id is forbidden.
        yield* Effect.flip(sql`
          UPDATE exodus_work_deliveries
          SET observed_by_run_id = NULL, observed_at = ${timestamp}, version = 3
          WHERE delivery_id = 'del-1'
        `);
        // Setting observed_by_run_id = '   ' (blank) is forbidden.
        yield* Effect.flip(sql`
          UPDATE exodus_work_deliveries
          SET observed_by_run_id = '   ', observed_at = ${timestamp}, version = 3
          WHERE delivery_id = 'del-1'
        `);

        expect(
          yield* sql`
            SELECT ui_delivered_at, user_viewed_at, observed_by_run_id, observed_at, version
            FROM exodus_work_deliveries WHERE delivery_id = 'del-1'
          `,
        ).toEqual([
          {
            ui_delivered_at: timestamp,
            user_viewed_at: null,
            observed_by_run_id: null,
            observed_at: null,
            version: 2,
          },
        ]);
      }).pipe(Effect.provide(sqlite)),
  );
});

it.effect(
  "supports detached ephemeral bindings and closes nullable WorkDelivery target loopholes",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const actionJson = JSON.stringify({
        schemaVersion: 1,
        executorKind: "bot_worker",
        subject: "Check build health",
        params: {},
        toolIds: [],
        audience: { kind: "user_private" },
      });
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations();

      yield* sql`
      INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
      VALUES ('bot-1', 'Mint', 'green', 'active', 1, ${timestamp}, ${timestamp})
    `;
      yield* sql`
      INSERT INTO exodus_conversations (conversation_id, kind, bot_id, room_id, version, created_at, updated_at)
      VALUES ('conv-main', 'main', 'bot-1', NULL, 1, ${timestamp}, ${timestamp})
    `;
      // Only ephemeral_worker bindings may omit conversation_id.
      yield* Effect.flip(sql`
      INSERT INTO exodus_execution_bindings (
        binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id, status, version, created_at, updated_at
      ) VALUES ('bind-bad-main', NULL, 'bot-1', 'bot_main', 1, '/tmp', 'th-bad', 'valid', 1, ${timestamp}, ${timestamp})
    `);
      yield* sql`
      INSERT INTO exodus_execution_bindings (
        binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id, status, version, created_at, updated_at
      ) VALUES
        ('bind-main', 'conv-main', 'bot-1', 'bot_main', 1, '/tmp', 'th-main', 'valid', 1, ${timestamp}, ${timestamp}),
        ('bind-detached', NULL, 'bot-1', 'ephemeral_worker', 1, '/tmp', 'th-worker-detached', 'valid', 1, ${timestamp}, ${timestamp}),
        ('bind-conv-worker', 'conv-main', 'bot-1', 'ephemeral_worker', 1, '/tmp', 'th-worker-conv', 'valid', 1, ${timestamp}, ${timestamp})
    `;

      yield* sql`
      INSERT INTO exodus_observation_subscriptions (
        subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
        owner_kind, owner_id, status, version, created_at, updated_at
      ) VALUES ('sub-1', 'schedule', 's1', 'user', 'f1', 'user_private', 'user', 'active', 1, ${timestamp}, ${timestamp})
    `;
      yield* sql`
      INSERT INTO exodus_observation_rules (
        rule_id, subscription_id, executor_kind, responsible_bot_id, creator_kind,
        action_json, status, version, created_at, updated_at
      ) VALUES ('rule-1', 'sub-1', 'bot_worker', 'bot-1', 'user', ${actionJson}, 'active', 1, ${timestamp}, ${timestamp})
    `;
      yield* sql`
      INSERT INTO exodus_observation_deliveries (
        delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
        event_ids_json, source_refs_json, status, created_at, updated_at
      ) VALUES ('obs-del-1', 'sub-1', 'rule-1', 1, 'worker_execution', 'ck-1', '[]', '[]', 'admitted', ${timestamp}, ${timestamp})
    `;
      yield* sql`
      INSERT INTO workflow_runs (
        run_id, workflow, version, engine_tag, idempotency_key, title, status, started_at, updated_at
      ) VALUES ('wf-run-1', 'nightly', 1, 'test', 'idem-1', 'Nightly', 'running', ${timestamp}, ${timestamp})
    `;
      yield* sql`
      INSERT INTO workflow_steps (run_id, name, kind, status, attempts, started_at)
      VALUES ('wf-run-1', 'step-a', 'agent', 'running', 1, ${timestamp})
    `;

      yield* sql`
      INSERT INTO exodus_work_items (
        work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
        origin_initiator_kind, origin_initiator_bot_id, origin_audience_json, responsible_bot_id,
        status, version, created_at, updated_at
      ) VALUES (
        'work-conv', 'Goal', 'Done', 'conv-main', 'bind-main',
        'bot', 'bot-1', '{"kind":"user_private"}', 'bot-1', 'running', 1, ${timestamp}, ${timestamp}
      )
    `;
      yield* sql`
      INSERT INTO exodus_work_items (
        work_item_id, goal, completion_condition, origin_initiator_kind, origin_delivery_id,
        origin_audience_json, responsible_bot_id, status, version, created_at, updated_at
      ) VALUES (
        'work-auto', 'Goal', 'Done', 'automation', 'obs-del-1',
        '{"kind":"restricted_work","workItemId":"work-auto"}', 'bot-1', 'running', 1, ${timestamp}, ${timestamp}
      )
    `;
      yield* sql`
      INSERT INTO exodus_work_items (
        work_item_id, goal, completion_condition, origin_initiator_kind, workflow_run_id, workflow_step_name,
        origin_audience_json, responsible_bot_id, status, version, created_at, updated_at
      ) VALUES (
        'work-wf', 'Goal', 'Done', 'workflow_step', 'wf-run-1', 'step-a',
        '{"kind":"restricted_work","workItemId":"work-wf"}', 'bot-1', 'running', 1, ${timestamp}, ${timestamp}
      )
    `;

      // Origin variant uniqueness prevents duplicate WorkItems per delivery or workflow step.
      yield* Effect.flip(sql`
      INSERT INTO exodus_work_items (
        work_item_id, goal, completion_condition, origin_initiator_kind, origin_delivery_id,
        origin_audience_json, responsible_bot_id, status, version, created_at, updated_at
      ) VALUES (
        'work-auto-dup', 'Goal', 'Done', 'automation', 'obs-del-1',
        '{"kind":"restricted_work","workItemId":"work-auto-dup"}', 'bot-1', 'running', 1, ${timestamp}, ${timestamp}
      )
    `);
      yield* Effect.flip(sql`
      INSERT INTO exodus_work_items (
        work_item_id, goal, completion_condition, origin_initiator_kind, workflow_run_id, workflow_step_name,
        origin_audience_json, responsible_bot_id, status, version, created_at, updated_at
      ) VALUES (
        'work-wf-dup', 'Goal', 'Done', 'workflow_step', 'wf-run-1', 'step-a',
        '{"kind":"restricted_work","workItemId":"work-wf-dup"}', 'bot-1', 'running', 1, ${timestamp}, ${timestamp}
      )
    `);

      yield* sql`
      INSERT INTO exodus_work_attempts (
        attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id,
        launch_mode, phase, terminal_outcome, version, created_at, updated_at
      ) VALUES
        ('att-conv', 'work-conv', 1, 'bind-conv-worker', 'th-worker-conv', 'idle_standalone', 'result_committed', 'completed', 1, ${timestamp}, ${timestamp}),
        ('att-auto', 'work-auto', 1, 'bind-detached', 'th-worker-detached', 'idle_standalone', 'result_committed', 'completed', 1, ${timestamp}, ${timestamp})
    `;

      // Null delivery target must be rejected for conversational work items and required for detached ones.
      yield* Effect.flip(sql`
      INSERT INTO exodus_work_deliveries (
        delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id,
        kind, published_at, version
      ) VALUES ('wd-conv-null', 'work-conv', 'att-conv', NULL, NULL, 'result_published', ${timestamp}, 1)
    `);
      yield* Effect.flip(sql`
      INSERT INTO exodus_work_deliveries (
        delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id,
        kind, published_at, version
      ) VALUES ('wd-auto-nonnull', 'work-auto', 'att-auto', 'conv-main', 'bind-main', 'result_published', ${timestamp}, 1)
    `);
      yield* sql`
      INSERT INTO exodus_work_deliveries (
        delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id,
        kind, published_at, version
      ) VALUES ('wd-auto-ok', 'work-auto', 'att-auto', NULL, NULL, 'result_published', ${timestamp}, 1)
    `;
      yield* Effect.flip(sql`
      UPDATE exodus_work_deliveries SET target_conversation_id = 'conv-main', target_binding_id = 'bind-main'
      WHERE delivery_id = 'wd-auto-ok'
    `);
      assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
    }).pipe(Effect.provide(sqlite)),
);
