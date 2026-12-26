import {
  ProviderInstanceId,
  RunId,
  ThreadId,
  BotId,
  ConversationId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import { TurnTokenUsage, UsageDay } from "@exodus/contracts/execution";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import {
  deriveRunUsageFromTurns,
  rollupAttributedUsageCountsBuckets,
  summarizeAttributedUsageCounts,
  type AttributedTokenTotals,
  type AttributedUsageBucket,
  type AttributedUsageCounts,
  type AttributedUsageEntry,
  type AttributedUsageFilter,
  type AttributedUsageResult,
  type RunUsageStatus,
  type UsageBindingKind,
  type UsageCompleteness,
} from "@exodus/shared/exodusUsageAttribution";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { makeDayFormatter } from "./usageAggregation.ts";

export type BindingKind = UsageBindingKind;
export type {
  AttributedTokenTotals,
  AttributedUsageBucket,
  AttributedUsageCounts,
  AttributedUsageEntry,
  AttributedUsageFilter,
  AttributedUsageResult,
  RunUsageStatus,
  UsageCompleteness,
};

const BindingKind = Schema.Literals(["bot_main", "room_member", "bot_fork", "ephemeral_worker"]);
const AttributedRunRow = Schema.Struct({
  day: Schema.optionalKey(UsageDay),
  botId: BotId,
  runId: RunId,
  attemptId: Schema.NullOr(WorkAttemptId),
  providerInstanceId: ProviderInstanceId,
  conversationId: Schema.NullOr(ConversationId),
  bindingKind: BindingKind,
  threadId: ThreadId,
});
const decodeAttributedRun = Schema.decodeUnknownEffect(AttributedRunRow);
const decodeTurnUsage = Schema.decodeUnknownOption(TurnTokenUsage);

const asFault = (cause: unknown) =>
  Effect.logError("Exodus usage attribution failed", cause).pipe(
    Effect.andThen(Effect.fail({ _tag: "internal_fault" } as const satisfies InternalFault)),
  );

const parseJson = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
};

const parseTurnUsage = (payloadJson: unknown): TurnTokenUsage | undefined => {
  const payload = parseJson(payloadJson);
  if (payload === null || typeof payload !== "object") return undefined;
  const decoded = decodeTurnUsage(
    (payload as { readonly turnTokenUsage?: unknown }).turnTokenUsage,
  );
  return Option.getOrUndefined(decoded);
};

const usageForTurns = (
  payloads: ReadonlyArray<unknown>,
): { readonly usageStatus: RunUsageStatus; readonly tokens: AttributedTokenTotals | null } =>
  deriveRunUsageFromTurns(payloads.map(parseTurnUsage));

interface RunRow {
  readonly day?: string;
  readonly usageAt: string;
  readonly botId: string;
  readonly runId: string;
  readonly attemptId: string | null;
  readonly providerInstanceId: string;
  readonly conversationId: string | null;
  readonly bindingKind: string;
  readonly threadId: string;
}

interface TurnRow {
  readonly runId: string;
  readonly turnId: string;
  readonly payloadJson: unknown;
}

export class UsageAttribution extends Context.Service<
  UsageAttribution,
  {
    readonly queryAttributedUsage: (
      filter?: AttributedUsageFilter,
    ) => Effect.Effect<AttributedUsageResult, InternalFault>;
  }
>()("@exodus/server/execution/usage/UsageAttribution") {}

function makeMessageCounter(sql: SqlClient.SqlClient) {
  // Count each user publication once, independent of Room deliveries or Worker runs.
  const countMessages = Effect.fn("UsageAttribution.countMessages")(function* (
    window: NonNullable<AttributedUsageFilter["window"]>,
    bot: AttributedUsageFilter["botId"],
  ) {
    const toDay = makeDayFormatter(window.timeZone);
    const activityStart = window.activitySinceDay ?? window.sinceDay;
    const scanStart =
      bot === undefined && activityStart < window.sinceDay ? activityStart : window.sinceDay;
    // Bound the UTC scan loosely so the calendar filter still owns local midnight and DST.
    const messages = yield* sql<{ botId: string | null; sentAt: string }>`
      SELECT active.bot_id AS botId, s.created_at AS sentAt
      FROM exodus_source_refs s
      LEFT JOIN exodus_execution_bindings b ON s.native_kind = 'thread_message'
        AND b.thread_id = s.native_scope_id AND b.kind = 'bot_main'
      LEFT JOIN exodus_bots active ON active.bot_id=b.bot_id AND active.lifecycle='active'
      WHERE s.native_kind IN ('thread_message','room_message') AND s.author_kind = 'user'
        AND json_extract(s.metadata_json, '$.location.kind') IS NOT 'managed_attachment'
        AND s.publication_status = 'committed' AND s.deleted_at IS NULL
        AND s.created_at >= date(${scanStart}, '-1 day')
        AND s.created_at < date(${window.untilDay}, '+2 days')
        ${bot === undefined ? sql`` : sql`AND b.bot_id = ${bot}`}
    `;
    const counts = new Map<string, number>();
    const daily = new Map<string, number>();
    for (const message of messages) {
      const time = Date.parse(message.sentAt);
      if (!Number.isFinite(time)) return yield* asFault("Invalid main message timestamp");
      const day = toDay(time);
      if (day > window.untilDay) continue;
      if (bot === undefined && day >= activityStart) daily.set(day, (daily.get(day) ?? 0) + 1);
      if (message.botId && day >= window.sinceDay)
        counts.set(message.botId, (counts.get(message.botId) ?? 0) + 1);
    }
    return {
      mainMessageCounts: Array.from(counts, ([id, count]) => ({ botId: BotId.make(id), count })),
      ...(bot === undefined
        ? { sentByDay: Array.from(daily, ([date, count]) => ({ day: UsageDay.make(date), count })) }
        : {}),
    };
  });
  return countMessages;
}

function turnPayloadsByRun(turnRows: readonly TurnRow[]) {
  const payloads = new Map<string, unknown[]>();
  const seenTurns = new Set<string>();
  for (const turn of turnRows) {
    const key = `${turn.runId}\0${turn.turnId}`;
    if (seenTurns.has(key)) continue;
    seenTurns.add(key);
    const list = payloads.get(turn.runId);
    if (list === undefined) payloads.set(turn.runId, [turn.payloadJson]);
    else list.push(turn.payloadJson);
  }
  return payloads;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const countMessages = makeMessageCounter(sql);
  const queryAttributedUsage = Effect.fn("UsageAttribution.queryAttributedUsage")(function* (
    filter: AttributedUsageFilter = {},
  ) {
    const attemptFilter =
      filter.attemptId === undefined
        ? sql``
        : filter.attemptId === null
          ? sql`AND work.attempt_id IS NULL`
          : sql`AND work.attempt_id = ${filter.attemptId}`;
    const rows = yield* sql<RunRow>`
      SELECT binding.bot_id AS botId, run.run_id AS runId, work.attempt_id AS attemptId,
             run.provider_instance_id AS providerInstanceId,
             binding.conversation_id AS conversationId, binding.kind AS bindingKind,
             run.thread_id AS threadId, COALESCE(run.completed_at, run.requested_at) AS usageAt
      FROM exodus_runs AS run
      JOIN exodus_execution_bindings AS binding ON binding.thread_id = run.thread_id
      LEFT JOIN exodus_work_attempts AS work ON work.run_id = run.run_id
      WHERE run.provider_instance_id IS NOT NULL
        ${filter.botId === undefined ? sql`` : sql`AND binding.bot_id = ${filter.botId}`}
        ${filter.runId === undefined ? sql`` : sql`AND run.run_id = ${filter.runId}`}
        ${
          filter.providerInstanceId === undefined
            ? sql``
            : sql`AND run.provider_instance_id = ${filter.providerInstanceId}`
        }
        ${attemptFilter}
      ORDER BY run.requested_at, run.run_id
    `;
    let scopedRows: readonly RunRow[] = rows;
    let messageSummary: Pick<AttributedUsageResult, "mainMessageCounts" | "sentByDay"> = {};
    if (filter.window !== undefined) {
      const { sinceDay, untilDay } = filter.window;
      if (sinceDay > untilDay || (filter.window.activitySinceDay ?? sinceDay) > untilDay)
        return yield* asFault("Invalid attribution date window");
      const toDay = makeDayFormatter(filter.window.timeZone);
      // The attribution unit is a run: use settlement time, or request time for open/legacy runs.
      // This keeps runs with unknown costs/tokens in the same dated population.
      const filtered: RunRow[] = [];
      for (const row of rows) {
        const timestampMs = Date.parse(row.usageAt);
        if (!Number.isFinite(timestampMs)) return yield* asFault("Invalid run usage timestamp");
        const day = toDay(timestampMs);
        if (day >= sinceDay && day <= untilDay) filtered.push({ ...row, day });
      }
      scopedRows = filtered;
      if (
        filter.runId === undefined &&
        filter.attemptId === undefined &&
        filter.providerInstanceId === undefined
      ) {
        messageSummary = yield* countMessages(filter.window, filter.botId);
      }
    }
    const decoded = yield* Effect.forEach(scopedRows, (row) =>
      decodeAttributedRun({
        ...row,
        attemptId: row.attemptId ?? null,
        conversationId: row.conversationId ?? null,
      }).pipe(Effect.catch(asFault)),
    );
    if (decoded.length === 0) {
      return {
        ...messageSummary,
        entries: [],
        buckets: [],
        rollup: summarizeAttributedUsageCounts([]),
      } satisfies AttributedUsageResult;
    }

    const runIds = decoded.map((row) => row.runId);
    const turnRows = yield* sql<TurnRow>`
      SELECT attempt.run_id AS runId, turn.provider_turn_id AS turnId,
             turn.payload_json AS payloadJson
      FROM exodus_runtime_turns AS turn
      JOIN exodus_run_attempts AS attempt
        ON attempt.attempt_id = turn.run_attempt_id
      WHERE attempt.run_id IN ${sql.in(runIds)}
      UNION
      SELECT node.run_id AS runId, turn.provider_turn_id AS turnId,
             turn.payload_json AS payloadJson
      FROM exodus_runtime_turns AS turn
      JOIN exodus_execution_nodes AS node ON node.node_id = turn.node_id
      WHERE node.run_id IS NOT NULL AND node.run_id IN ${sql.in(runIds)}
    `;
    const payloads = turnPayloadsByRun(turnRows);

    const entries = decoded.map((row) => {
      const { usageStatus, tokens } = usageForTurns(payloads.get(row.runId) ?? []);
      return { ...row, usageStatus, tokens } satisfies AttributedUsageEntry;
    });
    return {
      entries,
      ...messageSummary,
      buckets: rollupAttributedUsageCountsBuckets(entries),
      rollup: summarizeAttributedUsageCounts(entries),
    } satisfies AttributedUsageResult;
  });

  const run = <A>(effect: Effect.Effect<A, SqlError | InternalFault, SqlClient.SqlClient>) =>
    sql
      .withTransaction(effect)
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        NodeSqliteClient.readOnly,
        Effect.catchTags({ SqlError: asFault }),
      );

  return UsageAttribution.of({
    queryAttributedUsage: Effect.fn("UsageAttribution.queryAttributedUsage")((filter) =>
      run(queryAttributedUsage(filter)),
    ),
  });
});

export const layer = Layer.effect(UsageAttribution, make);
