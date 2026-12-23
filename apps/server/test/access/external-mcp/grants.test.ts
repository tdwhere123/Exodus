import { assert, it } from "@effect/vitest";
import { BotId, RunId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { activeGrants } from "../../../src/access/external-mcp/grants.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";

const botId = BotId.make("bot-grants-status");
const workerRunId = RunId.make("run-worker-grants-status");
const now = "2026-12-23T08:00:00.000Z";
const validUntil = "2026-12-23T09:00:00.000Z";

const seedWorkerGrantState = Effect.fn("GrantsTest.seed")(function* (input: {
  readonly status: "open" | "running" | "waiting" | "completed" | "cancelled" | "rejected";
  readonly waitingReason?:
    | "failed"
    | "user_decision"
    | "unknown_outcome"
    | "project_grant_approval"
    | "host_grant_approval"
    | null;
  readonly terminalOutcome?: "completed" | "failed" | "cancelled" | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = OFF`;
  yield* sql`INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
    VALUES (${botId}, 'Grants Bot', '#3b82f6', 'active', 1, ${now}, ${now})`;
  yield* sql`INSERT INTO exodus_external_mcp_servers (
      server_id, name, endpoint, credential_ref_json, version, state, checked_at, valid_until, tools_json
    ) VALUES (
      'books', 'Books', 'https://books.example/mcp', '{"provider":"test","reference":"ref"}',
      1, 'available', ${now}, ${validUntil}, '[{"name":"find"}]'
    )`;
  yield* sql`INSERT INTO exodus_external_mcp_grants (
      server_id, bot_id, tool_name, signature, delegated_workers, automation, ask_every_time
    ) VALUES ('books', ${botId}, 'find', 'sig-find', 1, 0, 0)`;
  yield* sql`INSERT INTO exodus_execution_bindings (
      binding_id, bot_id, kind, conversation_id, thread_id, project_id, cwd, status, generation, version, created_at, updated_at
    ) VALUES (
      'binding-parent', ${botId}, 'bot_main', 'conv-1', 'thread-parent', NULL, '/workspace', 'valid', 1, 1, ${now}, ${now}
    ), (
      'binding-worker', ${botId}, 'ephemeral_worker', NULL, 'thread-worker', NULL, '/workspace', 'valid', 1, 1, ${now}, ${now}
    )`;
  yield* sql`INSERT INTO exodus_execution_snapshots (
      snapshot_id, snapshot_json, run_id
    ) VALUES (
      'snap-worker',
      '{"snapshotId":"snap-worker","bindingId":"binding-worker","bindingGeneration":1,"t3ThreadId":"thread-worker","externalMcp":{"serverId":"books","version":1,"tool":"find"}}',
      ${workerRunId}
    )`;
  yield* sql`INSERT INTO exodus_work_attempts (
      attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id, launch_mode,
      execution_snapshot_id, phase, terminal_outcome, target_environment_id, version, created_at, updated_at
    ) VALUES (
      'attempt-1', 'work-1', 1, 'binding-worker', 'thread-worker', 'idle_standalone',
      'snap-worker', ${input.terminalOutcome ? "result_committed" : "result_pending"}, ${input.terminalOutcome ?? null}, 'local', 1, ${now}, ${now}
    )`;
  yield* sql`INSERT INTO exodus_work_items (
      work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
      origin_initiator_kind, origin_initiator_bot_id, origin_audience_json,
      responsible_bot_id, status, waiting_reason, current_attempt_id, version, created_at, updated_at
    ) VALUES (
      'work-1', 'Query books', 'Return match', 'conv-1', 'binding-parent',
      'bot', ${botId}, '{"kind":"main"}',
      ${botId}, ${input.status}, ${input.waitingReason ?? null}, 'attempt-1', 1, ${now}, ${now}
    )`;
  const rows = yield* sql<{ readonly tool: string }>`
    SELECT g.tool_name AS tool
    ${activeGrants(sql, botId, now, workerRunId, workerRunId)}
  `;
  return rows.map((row) => row.tool);
});

it.effect(
  "admits worker external MCP grants when work item is open, running, or waiting for user_decision",
  () =>
    Effect.gen(function* () {
      assert.deepEqual(
        yield* seedWorkerGrantState({ status: "open" }).pipe(Effect.provide(Sqlite.layerMemory)),
        ["find"],
      );
      assert.deepEqual(
        yield* seedWorkerGrantState({ status: "running" }).pipe(Effect.provide(Sqlite.layerMemory)),
        ["find"],
      );
      assert.deepEqual(
        yield* seedWorkerGrantState({
          status: "waiting",
          waitingReason: "user_decision",
        }).pipe(Effect.provide(Sqlite.layerMemory)),
        ["find"],
      );
    }),
);

it.effect(
  "denies worker external MCP grants for failed, unknown_outcome, completed, cancelled, rejected, or terminal attempts",
  () =>
    Effect.gen(function* () {
      for (const state of [
        { status: "waiting", waitingReason: "failed" },
        { status: "waiting", waitingReason: "unknown_outcome" },
        { status: "completed", waitingReason: null },
        { status: "cancelled", waitingReason: null },
        { status: "rejected", waitingReason: null },
        { status: "waiting", waitingReason: "user_decision", terminalOutcome: "failed" },
      ] as const) {
        assert.deepEqual(
          yield* seedWorkerGrantState(state).pipe(Effect.provide(Sqlite.layerMemory)),
          [],
          `expected denial for ${JSON.stringify(state)}`,
        );
      }
    }),
);
