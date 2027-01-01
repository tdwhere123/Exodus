import { assert, it } from "@effect/vitest";
import { BotId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  decideCostCeiling,
  enforceUsageBudgetsInTx,
  exportUsageLedger,
  readBudgetStatus,
  recordUsageCostInTx,
  syncUsageLedgerInTx,
} from "../../../src/execution/usage/usageBudget.ts";

const botId = BotId.make("11111111-1111-4111-8111-111111111111");
const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });

const row = (patch: {
  readonly runId: string;
  readonly costUnits: number | null;
  readonly costState: "known" | "unknown";
  readonly inputTokens?: number | null;
  readonly outputTokens?: number | null;
  readonly tokenState?: "known" | "partial" | "unknown";
}) =>
  recordUsageCostInTx({
    runId: patch.runId,
    attemptId: "",
    botId,
    providerInstanceId: "pi",
    occurredAt: "2026-12-05T03:00:00.000Z",
    inputTokens: patch.inputTokens ?? null,
    outputTokens: patch.outputTokens ?? null,
    costUnits: patch.costUnits,
    costState: patch.costState,
    tokenState: patch.tokenState ?? "unknown",
  });

it("does not treat an unknown cost as zero", () => {
  assert.deepEqual(decideCostCeiling({ ceiling: 10, knownCostUnits: 0, unknownCostCount: 1 }), {
    kind: "unknown",
  });
  assert.deepEqual(decideCostCeiling({ ceiling: 10, knownCostUnits: 0, unknownCostCount: 0 }), {
    kind: "allow",
  });
  assert.deepEqual(decideCostCeiling({ ceiling: 4, knownCostUnits: 4, unknownCostCount: 0 }), {
    kind: "exceeded",
  });
});

it.effect("blocks a grant ceiling when known spend is over the limit or cost is unknown", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-12-05T12:00:00.000Z"));
    yield* runMigrations();
    const unreadable = yield* enforceUsageBudgetsInTx({
      botId,
      maxCostUnitsPerWindow: null,
      quotaWindowMs: 86_400_000,
    });
    assert.equal(unreadable?.kind, "unknown");
    assert.isUndefined(unreadable?.retry);
    const open = yield* enforceUsageBudgetsInTx({
      botId,
      maxCostUnitsPerWindow: null,
      quotaWindowMs: 86_400_000,
      periods: [],
    });
    assert.isUndefined(open);

    yield* row({ runId: "known", costUnits: 5, costState: "known" });
    const exhausted = yield* enforceUsageBudgetsInTx({
      botId,
      maxCostUnitsPerWindow: 4,
      quotaWindowMs: 86_400_000,
      periods: [],
    });
    assert.equal(exhausted?.kind, "exceeded");
    assert.deepEqual(exhausted?.retry, {
      kind: "window",
      atMs: Date.parse("2026-12-06T03:00:00.001Z"),
    });
    const zero = yield* enforceUsageBudgetsInTx({
      botId,
      maxCostUnitsPerWindow: 0,
      quotaWindowMs: 86_400_000,
      periods: [],
    });
    assert.equal(zero?.kind, "exceeded");
    assert.isUndefined(zero?.retry);

    yield* row({ runId: "missing", costUnits: null, costState: "unknown" });
    const unknown = yield* enforceUsageBudgetsInTx({
      botId,
      maxCostUnitsPerWindow: 100,
      quotaWindowMs: 86_400_000,
      periods: [],
    });
    assert.equal(unknown?.kind, "unknown");
    assert.deepEqual(unknown?.retry, {
      kind: "settlement",
      atMs: Date.parse("2026-12-06T03:00:00.001Z"),
    });
    const daily = yield* enforceUsageBudgetsInTx({
      botId,
      maxCostUnitsPerWindow: null,
      quotaWindowMs: 0,
      periods: [
        { period: "day", scope: "bot", maxCostUnits: 1, maxTokens: null, enforcement: "hard" },
      ],
    });
    assert.equal(daily?.kind, "unknown");
    assert.deepEqual(daily?.retry, {
      kind: "settlement",
      atMs: Date.parse("2026-12-06T00:00:00.000Z"),
    });

    yield* row({ runId: "kept", costUnits: 1, costState: "known" });
    yield* syncUsageLedgerInTx();
    const sql = yield* SqlClient.SqlClient;
    const kept = yield* sql<{ readonly runId: string }>`
      SELECT run_id AS runId FROM exodus_usage_cost_ledger WHERE run_id = 'kept'
    `;
    assert.equal(kept.length, 1);

    const exported = yield* exportUsageLedger({ format: "csv" });
    assert.equal(exported.completeness === "complete", false);
    assert.include(
      exported.body,
      "botId,runId,attemptId,occurredAt,inputTokens,outputTokens,costUnits,costState,tokenState",
    );
    assert.include(exported.body, `${botId},missing,,2026-12-05T03:00:00.000Z,,,,unknown,unknown`);
    const json = yield* exportUsageLedger({ format: "json" });
    const document = JSON.parse(json.body) as {
      rows: Array<{ runId: string; costUnits: number | null }>;
    };
    assert.equal(document.rows.find((item) => item.runId === "missing")?.costUnits, null);

    const soft = yield* enforceUsageBudgetsInTx({
      botId,
      maxCostUnitsPerWindow: null,
      quotaWindowMs: 86_400_000,
      periods: [
        { period: "day", scope: "bot", maxCostUnits: 1, maxTokens: null, enforcement: "soft" },
      ],
    });
    assert.isUndefined(soft);
    const status = yield* readBudgetStatus({
      botId,
      periods: [
        { period: "day", scope: "bot", maxCostUnits: 1, maxTokens: null, enforcement: "soft" },
      ],
    });
    assert.isTrue(
      status.alerts.some((alert) => alert.kind === "exceeded" || alert.kind === "unknown"),
    );
  }).pipe(Effect.provide(sqlite)),
);
