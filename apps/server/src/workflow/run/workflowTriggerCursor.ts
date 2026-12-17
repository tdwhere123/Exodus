import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

export type TriggerCoverageMode = "full_catchup" | "latest_snapshot" | "history_gap";
export interface TriggerCursorCoverage {
  readonly triggerId: string;
  readonly watermarkAt: string;
  readonly coverageMode: TriggerCoverageMode;
  readonly gapReason: string | null;
  readonly coveredFromAt: string | null;
  readonly coveredToAt: string | null;
  readonly gapFromAt: string | null;
  readonly gapToAt: string | null;
  readonly observedCount: number | null;
  readonly updatedAt: string;
}
export type TriggerCursorCoverageInput = Omit<TriggerCursorCoverage, "triggerId">;

export interface OpenedPullRequestScan {
  readonly throughAt: string;
  readonly after: string;
}

const encodeTriggerCursorState = (
  nextAt: string,
  coverage?: TriggerCursorCoverageInput,
  openedScan?: OpenedPullRequestScan,
) => (coverage === undefined ? nextAt : JSON.stringify({ at: nextAt, coverage, openedScan }));

const decodeTriggerCursorState = (triggerId: string, raw: string) => {
  let at = raw;
  let parsed: Record<string, unknown> | undefined;
  let openedScan: OpenedPullRequestScan | undefined;
  if (raw.startsWith("{")) {
    try {
      const json = JSON.parse(raw) as {
        readonly at?: unknown;
        readonly coverage?: unknown;
        readonly openedScan?: Partial<OpenedPullRequestScan>;
      };
      const c = json.coverage as Record<string, unknown> | undefined;
      if (
        typeof json.at === "string" &&
        c &&
        typeof c === "object" &&
        typeof c.watermarkAt === "string" &&
        typeof c.updatedAt === "string" &&
        (c.coverageMode === "full_catchup" ||
          c.coverageMode === "latest_snapshot" ||
          c.coverageMode === "history_gap")
      ) {
        at = json.at;
        parsed = c;
        if (
          typeof json.openedScan?.throughAt === "string" &&
          typeof json.openedScan.after === "string" &&
          Number.isFinite(Date.parse(json.openedScan.throughAt))
        )
          openedScan = { throughAt: json.openedScan.throughAt, after: json.openedScan.after };
      }
    } catch {}
  }
  const str = (key: string, or: string | null = null) =>
    parsed && typeof parsed[key] === "string" ? (parsed[key] as string) : or;
  const coverage: TriggerCursorCoverage = {
    triggerId,
    watermarkAt: parsed ? (parsed.watermarkAt as string) : raw,
    coverageMode: (parsed?.coverageMode as TriggerCoverageMode | undefined) ?? "latest_snapshot",
    gapReason: str("gapReason"),
    coveredFromAt: str("coveredFromAt", parsed ? null : raw),
    coveredToAt: str("coveredToAt", parsed ? null : raw),
    gapFromAt: str("gapFromAt"),
    gapToAt: str("gapToAt"),
    observedCount: parsed && typeof parsed.observedCount === "number" ? parsed.observedCount : null,
    updatedAt: parsed ? (parsed.updatedAt as string) : raw,
  };
  return { at, coverage, openedScan };
};

export function workflowTriggerCursors(sql: SqlClient.SqlClient) {
  return {
    triggerCursor: Effect.fn("WorkflowStore.triggerCursor")(function* (triggerId: string) {
      const [row] = yield* sql<{ next_at: string }>`
        SELECT next_at FROM workflow_triggers WHERE trigger_id = ${triggerId}
      `;
      return row === undefined ? undefined : decodeTriggerCursorState(triggerId, row.next_at);
    }, Effect.orDie),
    triggerSet: Effect.fn("WorkflowStore.triggerSet")(function* (
      triggerId: string,
      nextAt: string,
      coverage?: TriggerCursorCoverageInput,
      openedScan?: OpenedPullRequestScan,
    ) {
      yield* sql`
        INSERT INTO workflow_triggers (trigger_id, next_at) VALUES (${triggerId}, ${encodeTriggerCursorState(nextAt, coverage, openedScan)})
        ON CONFLICT (trigger_id) DO UPDATE SET next_at = excluded.next_at
      `;
    }, Effect.orDie),
    triggerCursorCoverage: Effect.fn("WorkflowStore.triggerCursorCoverage")(function* (
      triggerId: string | undefined,
    ) {
      return (yield* sql<{ trigger_id: string; next_at: string }>`
        SELECT trigger_id, next_at FROM workflow_triggers
        WHERE (${triggerId ?? null} IS NULL OR trigger_id = ${triggerId ?? null}) ORDER BY trigger_id
      `).map((row) => decodeTriggerCursorState(row.trigger_id, row.next_at).coverage);
    }, Effect.orDie),
    triggersKeep: Effect.fn("WorkflowStore.triggersKeep")(function* (
      triggerIds: ReadonlyArray<string>,
    ) {
      for (const { trigger_id } of yield* sql<{
        trigger_id: string;
      }>`SELECT trigger_id FROM workflow_triggers`) {
        if (!triggerIds.includes(trigger_id)) {
          yield* sql`DELETE FROM workflow_triggers WHERE trigger_id = ${trigger_id}`;
        }
      }
    }, Effect.orDie),
  };
}
