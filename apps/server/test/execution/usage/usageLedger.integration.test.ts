// @effect-diagnostics nodeBuiltinImport:off - Reopen a temporary SQLite file after a failed ledger transaction.
import { assert, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  EventId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
} from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import { makeSqliteRunWriter } from "../../../src/execution/projection/apply/sqliteRunWriter.ts";
import {
  enforceUsageBudgetsInTx,
  exportUsageLedger,
  readBudgetStatus,
} from "../../../src/execution/usage/usageBudget.ts";
import { syncUsageLedgerInTx } from "../../../src/execution/usage/usageLedger.ts";
import {
  botId,
  mainCaller,
  otherCaller,
  seedMainBot,
  seedOtherBot,
} from "../../access/session/Authorization.testkit.ts";

const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
const now = "2026-12-05T12:00:00.000Z";
const start = "2026-12-05T11:00:00.000Z";
const setup = Effect.fn("UsageLedgerTest.setup")(function* (migration?: number) {
  yield* TestClock.setTime(Date.parse(now));
  yield* runMigrations(migration === undefined ? {} : { toMigrationInclusive: migration });
  yield* seedMainBot();
  yield* seedOtherBot();
});

const seedRun = Effect.fn("UsageLedgerTest.seedRun")(function* (
  id: string,
  at: string | null = start,
  other = false,
) {
  const sql = yield* SqlClient.SqlClient;
  const threadId = other ? otherCaller.threadId : mainCaller.threadId;
  yield* sql`INSERT INTO exodus_runs (
    run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, payload_json
  ) VALUES (${id}, ${threadId}, (SELECT COALESCE(MAX(ordinal), 0) + 1 FROM exodus_runs WHERE thread_id = ${threadId}),
    'pi', 'pi', 'completed', ${at}, '{}')`;
  yield* sql`INSERT INTO exodus_run_attempts (attempt_id, thread_id, payload_json)
    VALUES (${`attempt:${id}`}, ${threadId}, ${JSON.stringify({
      id: `attempt:${id}`,
      runId: id,
      attemptOrdinal: 1,
      rootNodeId: `node:${id}`,
      providerThreadId: threadId,
      status: "completed",
    })})`;
  yield* sql`INSERT INTO exodus_execution_nodes (node_id, thread_id, payload_json)
    VALUES (${`node:${id}`}, ${threadId}, ${JSON.stringify({
      id: `node:${id}`,
      runId: id,
      rootNodeId: `node:${id}`,
      kind: "root_turn",
      status: "completed",
    })})`;
  yield* sql`INSERT INTO exodus_runtime_turns (provider_turn_id, thread_id, payload_json)
    VALUES (${`turn:${id}`}, ${threadId}, ${JSON.stringify({
      id: `turn:${id}`,
      providerThreadId: threadId,
      nodeId: `node:${id}`,
      runAttemptId: `attempt:${id}`,
      ordinal: Number(
        (yield* sql<{
          n: number;
        }>`SELECT COALESCE(MAX(ordinal), 0) + 1 AS n FROM exodus_runtime_turns WHERE thread_id = ${threadId}`)[0]!
          .n,
      ),
      status: "completed",
      nativeTurnRef: null,
      startedAt: null,
      completedAt: null,
      costUsd: 4,
      turnTokenUsage: {
        usageScope: "main_agent",
        hasSubagents: false,
        usageStatus: "complete",
        inputTokens: 10,
        outputTokens: 2,
      },
    })})`;
});

const readLedger = Effect.fn("UsageLedgerTest.read")(function* (id: string) {
  const sql = yield* SqlClient.SqlClient;
  return (yield* sql<{
    cost: number | null;
    input: number | null;
    costState: string;
    tokenState: string;
  }>`
    SELECT cost_units AS cost, input_tokens AS input, cost_state AS costState, token_state AS tokenState
    FROM exodus_usage_cost_ledger WHERE run_id = ${id}`)[0];
});

const ceiling = (limit = 10) =>
  enforceUsageBudgetsInTx({
    botId,
    maxCostUnitsPerWindow: limit,
    quotaWindowMs: 3_600_000,
    periods: [],
  });

it.effect(
  "counts proven cancellation before start as zero while an unreported failure stays unknown",
  () =>
    Effect.gen(function* () {
      yield* setup();
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO exodus_runs (run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, payload_json)
      VALUES ('cancelled', ${mainCaller.threadId}, 1, 'pi', 'pi', 'cancelled', ${start}, '{"startedAt":null,"queueRevision":1}')`;
      yield* syncUsageLedgerInTx();
      assert.deepEqual(yield* readLedger("cancelled"), {
        cost: 0,
        input: 0,
        costState: "known",
        tokenState: "known",
      });
      assert.isUndefined(yield* ceiling(1));
      yield* sql`INSERT INTO exodus_runs (run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, payload_json)
      VALUES ('failed', ${mainCaller.threadId}, 2, 'pi', 'pi', 'failed', ${start}, '{"startedAt":null,"queueRevision":1}')`;
      assert.equal((yield* ceiling(100))?.kind, "unknown");
    }).pipe(Effect.provide(sqlite)),
);

it.effect(
  "upgrades stale accounting and reconciles one Run only once through both ownership paths",
  () =>
    Effect.gen(function* () {
      yield* setup(6);
      yield* seedRun("upgrade");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO exodus_usage_cost_ledger (
      run_id, attempt_id, bot_id, provider_instance_id, occurred_at, input_tokens, output_tokens, cost_units, cost_state, token_state
    ) VALUES ('upgrade', '', ${botId}, 'pi', ${start}, 1, 1, 1, 'known', 'known')`;
      yield* runMigrations({ toMigrationInclusive: 7 });
      assert.equal((yield* runMigrations({ toMigrationInclusive: 7 })).length, 0);
      assert.equal((yield* sql`SELECT * FROM exodus_usage_ledger_dirty`).length, 1);
      yield* syncUsageLedgerInTx();
      assert.deepEqual(yield* readLedger("upgrade"), {
        cost: 4,
        input: 10,
        costState: "known",
        tokenState: "known",
      });
      yield* syncUsageLedgerInTx();
      assert.equal((yield* sql`SELECT * FROM exodus_usage_ledger_dirty`).length, 0);
      assert.equal((yield* sql`SELECT * FROM exodus_usage_cost_ledger`).length, 1);
      yield* runMigrations();
      assert.equal((yield* runMigrations()).length, 0);
    }).pipe(Effect.provide(sqlite)),
);

it.effect(
  "commits Turn usage with its fact, without requiring a SqlClient in the writer caller context",
  () =>
    Effect.gen(function* () {
      yield* setup();
      yield* seedRun("native");
      yield* syncUsageLedgerInTx();
      const sql = yield* SqlClient.SqlClient;
      const writer = makeSqliteRunWriter(sql);
      const update = (input: number) =>
        writer.writeExecutionEvent(
          {
            id: EventId.make(`event:${input}`),
            threadId: mainCaller.threadId,
            occurredAt: DateTime.makeUnsafe(now),
            type: "provider-turn.updated",
            payload: {
              id: ProviderTurnId.make("turn:native"),
              providerThreadId: ProviderThreadId.make(mainCaller.threadId),
              nodeId: NodeId.make("node:native"),
              runAttemptId: RunAttemptId.make("attempt:native"),
              nativeTurnRef: null,
              ordinal: 1,
              status: "completed",
              startedAt: null,
              completedAt: null,
              turnTokenUsage: {
                usageScope: "main_agent",
                hasSubagents: false,
                usageStatus: "complete",
                inputTokens: input,
                outputTokens: 2,
              },
            },
          },
          undefined,
        );
      yield* sql.withTransaction(
        update(15).pipe(
          Effect.updateContext((context: Context.Context<never>) =>
            Context.omit(SqlClient.SqlClient)(context),
          ),
        ),
      );
      assert.equal((yield* readLedger("native"))?.input, 15);
      assert.equal((yield* sql`SELECT * FROM exodus_usage_ledger_dirty`).length, 0);
      yield* sql`CREATE TRIGGER reject_usage BEFORE INSERT ON exodus_usage_cost_ledger BEGIN SELECT RAISE(ABORT, 'disk failure'); END`;
      assert.isTrue(Exit.isFailure(yield* Effect.exit(sql.withTransaction(update(25)))));
      assert.equal((yield* readLedger("native"))?.input, 15);
      const [turn] = yield* sql<{
        input: number;
      }>`SELECT json_extract(payload_json, '$.turnTokenUsage.inputTokens') AS input FROM exodus_runtime_turns WHERE provider_turn_id = 'turn:native'`;
      assert.equal(turn?.input, 15);
    }).pipe(Effect.provide(sqlite)),
);

it.effect(
  "retains failed repair obligations and refuses stale JSON and CSV until atomic reconciliation succeeds",
  () =>
    Effect.gen(function* () {
      yield* setup();
      yield* seedRun("first");
      yield* seedRun("second");
      yield* syncUsageLedgerInTx();
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_runtime_turns SET payload_json = json_set(payload_json, '$.costUsd', 7)`;
      yield* sql`CREATE TRIGGER reject_second BEFORE INSERT ON exodus_usage_cost_ledger WHEN NEW.run_id = 'second' BEGIN SELECT RAISE(ABORT, 'disk failure'); END`;
      for (const format of ["json", "csv"] as const)
        assert.isTrue(Exit.isFailure(yield* Effect.exit(exportUsageLedger({ format }))));
      assert.equal((yield* readLedger("first"))?.cost, 4);
      assert.equal((yield* sql`SELECT * FROM exodus_usage_ledger_dirty`).length, 2);
      assert.equal((yield* ceiling())?.kind, "unknown");
      const status = yield* readBudgetStatus({
        botId,
        periods: [
          { period: "day", scope: "bot", maxCostUnits: 100, maxTokens: null, enforcement: "soft" },
        ],
      });
      assert.equal(status.alerts[0]?.kind, "unknown");
      yield* sql`DROP TRIGGER reject_second`;
      assert.equal((yield* ceiling())?.kind, "exceeded");
      assert.equal((yield* readLedger("first"))?.cost, 7);
      assert.equal((yield* sql`SELECT * FROM exodus_usage_ledger_dirty`).length, 0);
      assert.equal((yield* exportUsageLedger({ format: "json" })).completeness, "complete");
    }).pipe(Effect.provide(sqlite)),
);

it.effect("recovers a failed usage repair after closing and reopening the database", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const directory = yield* Effect.acquireRelease(
        Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-usage-"))),
        (path) => Effect.sync(() => NodeFS.rmSync(path, { recursive: true, force: true })),
      );
      const filename = NodePath.join(directory, "usage.sqlite");
      yield* Effect.gen(function* () {
        yield* setup();
        yield* seedRun("durable");
        yield* syncUsageLedgerInTx();
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE exodus_runtime_turns SET payload_json = json_set(payload_json, '$.costUsd', 7)`;
        yield* sql`CREATE TRIGGER deny_usage_repair BEFORE INSERT ON exodus_usage_cost_ledger
        BEGIN SELECT RAISE(ABORT, 'storage unavailable'); END`;
        assert.isTrue(Exit.isFailure(yield* Effect.exit(exportUsageLedger({ format: "json" }))));
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        assert.equal((yield* runMigrations()).length, 0);
        assert.equal((yield* sql`SELECT * FROM exodus_usage_ledger_dirty`).length, 1);
        assert.equal((yield* readLedger("durable"))?.cost, 4);
        assert.isTrue(Exit.isFailure(yield* Effect.exit(exportUsageLedger({ format: "csv" }))));
        yield* sql`DROP TRIGGER deny_usage_repair`;
        assert.equal((yield* exportUsageLedger({ format: "json" })).completeness, "complete");
        assert.equal((yield* readLedger("durable"))?.cost, 7);
        assert.equal((yield* sql`SELECT * FROM exodus_usage_ledger_dirty`).length, 0);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));
    }),
  ),
);

it.effect.each([0, 1000])(
  "reads and writes only the short Bot window with %i unrelated historical Runs",
  (history) =>
    Effect.gen(function* () {
      yield* setup();
      const sql = yield* SqlClient.SqlClient;
      // Bulk generation exercises the real indexes and invalidation triggers.
      yield* sql`INSERT INTO exodus_runs (run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, payload_json)
      WITH RECURSIVE history(n) AS (SELECT 1 WHERE ${history} > 0 UNION ALL SELECT n + 1 FROM history WHERE n < ${history})
      SELECT 'history:' || n, CASE WHEN n % 2 = 0 THEN ${mainCaller.threadId} ELSE ${otherCaller.threadId} END,
        n, 'pi', 'pi', 'completed', '2020-01-01T00:00:00.000Z', '{}' FROM history`;
      yield* sql`INSERT INTO exodus_run_attempts(attempt_id, thread_id, payload_json)
        SELECT 'attempt:' || run_id, thread_id, json_object('id', 'attempt:' || run_id, 'runId', run_id,
          'attemptOrdinal', 1, 'rootNodeId', 'node:' || run_id, 'providerThreadId', thread_id, 'status', 'completed')
        FROM exodus_runs WHERE run_id LIKE 'history:%'`;
      yield* sql`INSERT INTO exodus_execution_nodes(node_id, thread_id, payload_json)
        SELECT 'node:' || run_id, thread_id, json_object('id', 'node:' || run_id, 'runId', run_id,
          'rootNodeId', 'node:' || run_id, 'kind', 'root_turn', 'status', 'completed')
        FROM exodus_runs WHERE run_id LIKE 'history:%'`;
      yield* sql`INSERT INTO exodus_runtime_turns(provider_turn_id, thread_id, payload_json)
        SELECT 'turn:' || run_id, thread_id, json_object('id', 'turn:' || run_id, 'providerThreadId', thread_id,
          'nodeId', 'node:' || run_id, 'runAttemptId', 'attempt:' || run_id, 'ordinal', ordinal, 'status', 'completed',
          'costUsd', 4, 'turnTokenUsage', json_object('usageScope', 'main_agent', 'hasSubagents', json('false'),
            'usageStatus', 'complete', 'inputTokens', 10, 'outputTokens', 2))
        FROM exodus_runs WHERE run_id LIKE 'history:%'`;
      yield* seedRun("recent");
      yield* seedRun("old", "2020-01-01T00:00:00.000Z");
      yield* seedRun("future", "2026-12-05T12:00:00.001Z");
      yield* seedRun("peer", start, true);
      yield* sql`CREATE TABLE ledger_writes (run_id TEXT)`;
      yield* sql`CREATE TRIGGER count_usage AFTER INSERT ON exodus_usage_cost_ledger BEGIN INSERT INTO ledger_writes VALUES (NEW.run_id); END`;
      yield* sql`CREATE TRIGGER count_usage_update AFTER UPDATE ON exodus_usage_cost_ledger BEGIN INSERT INTO ledger_writes VALUES (NEW.run_id); END`;
      assert.isUndefined(yield* ceiling());
      assert.deepEqual(
        (yield* sql<{ id: string }>`SELECT run_id AS id FROM ledger_writes`).map((r) => r.id),
        ["recent"],
      );
      assert.equal((yield* sql`SELECT * FROM exodus_usage_ledger_dirty`).length, history + 3);
      assert.isUndefined(yield* ceiling());
      assert.equal((yield* sql`SELECT * FROM ledger_writes`).length, 1);
      const plan = yield* sql<{
        detail: string;
      }>`EXPLAIN QUERY PLAN SELECT run_id FROM exodus_usage_ledger_dirty WHERE bot_id = ${botId} AND occurred_at >= ${start} AND occurred_at <= ${now}
      UNION ALL SELECT run_id FROM exodus_usage_ledger_dirty WHERE bot_id = ${botId} AND occurred_at IS NULL LIMIT 256`;
      assert.isTrue(
        plan.some(
          (row) =>
            row.detail.includes("exodus_usage_ledger_dirty_bot_time") &&
            row.detail.includes("occurred_at>?"),
        ),
      );
      const turnPlan = yield* sql<{ detail: string }>`EXPLAIN QUERY PLAN
          SELECT turn.provider_turn_id FROM exodus_runtime_turns AS turn
          JOIN exodus_execution_nodes AS node ON node.node_id = turn.node_id WHERE node.run_id = 'recent'
          UNION SELECT turn.provider_turn_id FROM exodus_runtime_turns AS turn
          JOIN exodus_run_attempts AS attempt ON attempt.attempt_id = turn.run_attempt_id WHERE attempt.run_id = 'recent'`;
      assert.isFalse(turnPlan.some((row) => /SCAN (turn|node|attempt)/u.test(row.detail)));
      const global = yield* enforceUsageBudgetsInTx({
        botId,
        maxCostUnitsPerWindow: null,
        quotaWindowMs: 0,
        periods: [
          {
            period: "day",
            scope: "global",
            maxCostUnits: 8,
            maxTokens: null,
            enforcement: "hard",
          },
        ],
      });
      assert.equal(global?.kind, "exceeded");
      assert.equal((yield* sql`SELECT * FROM ledger_writes`).length, 2);
    }).pipe(Effect.provide(sqlite)),
);

it.effect(
  "uses inclusive time boundaries, preserves unknown timestamps, and distinguishes a valid empty export",
  () =>
    Effect.gen(function* () {
      yield* setup();
      assert.equal((yield* exportUsageLedger({ format: "json" })).completeness, "complete");
      yield* seedRun("start", start);
      yield* seedRun("offset", "2026-12-05T13:00:00.000+02:00");
      yield* seedRun("end", now);
      yield* seedRun("before", "2026-12-05T10:59:59.999Z");
      yield* seedRun("after", "2026-12-05T12:00:00.001Z");
      assert.equal((yield* ceiling(12))?.kind, "exceeded");
      const doc = JSON.parse(
        (yield* exportUsageLedger({ format: "json", botId, from: start, to: now })).body,
      ) as { rows: Array<{ runId: string }> };
      assert.deepEqual(
        doc.rows.map((r) => r.runId),
        ["offset", "start", "end"],
      );
      assert.equal(
        (yield* enforceUsageBudgetsInTx({
          botId,
          maxCostUnitsPerWindow: 4,
          quotaWindowMs: 0,
          periods: [],
        }))?.kind,
        "exceeded",
      );
      yield* seedRun("unknown-time", "invalid-time");
      assert.equal((yield* ceiling(100))?.kind, "unknown");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_runtime_turns SET payload_json = json_set(payload_json, '$.turnTokenUsage.usageStatus', 'partial') WHERE provider_turn_id = 'turn:start'`;
      const tokenCheck = yield* enforceUsageBudgetsInTx({
        botId,
        maxCostUnitsPerWindow: null,
        quotaWindowMs: 0,
        periods: [
          { period: "day", scope: "bot", maxCostUnits: null, maxTokens: 100, enforcement: "hard" },
        ],
      });
      assert.equal(tokenCheck?.kind, "unknown");
    }).pipe(Effect.provide(sqlite)),
);

it.effect.each(
  (["run", "binding", "turn"] as const).flatMap((source) =>
    [false, true].map((pending) => ({ source, pending })),
  ),
)("preserves accounting before deleting $source with pending=$pending", ({ source, pending }) =>
  Effect.gen(function* () {
    yield* setup();
    yield* seedRun("pruned");
    if (!pending) yield* syncUsageLedgerInTx();
    const sql = yield* SqlClient.SqlClient;
    if (source === "run") yield* sql`DELETE FROM exodus_runs WHERE run_id = 'pruned'`;
    else if (source === "binding")
      yield* sql`DELETE FROM exodus_execution_bindings WHERE binding_id = ${mainCaller.bindingId}`;
    else yield* sql`DELETE FROM exodus_runtime_turns WHERE provider_turn_id = 'turn:pruned'`;
    yield* syncUsageLedgerInTx();
    const row = yield* readLedger("pruned");
    assert.equal(row?.costState, pending ? "unknown" : "known");
    assert.equal(row?.cost, pending ? null : 4);
    assert.equal((yield* ceiling(1))?.kind, pending ? "unknown" : "exceeded");
    if (source === "turn") {
      yield* sql`UPDATE exodus_runs SET status = 'failed' WHERE run_id = 'pruned'`;
      assert.equal((yield* ceiling(100))?.kind, "unknown");
    } else {
      yield* sql`UPDATE exodus_runtime_turns SET payload_json = json_set(payload_json, '$.costUsd', 7)
        WHERE provider_turn_id = 'turn:pruned'`;
      assert.equal((yield* ceiling(100))?.kind, "unknown");
      assert.equal((yield* exportUsageLedger({ format: "json" })).completeness, "unknown");
    }
  }).pipe(Effect.provide(sqlite)),
);
