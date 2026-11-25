import { ProviderInstanceId, RunId, ThreadId, TurnTokenUsage } from "@exodus/contracts";
import {
  BotId,
  ConversationId,
  type ExecutionCallerContext,
  type InternalFault,
  WorkAttemptId,
} from "@exodus/contracts/exodus";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

export type BindingKind = ExecutionCallerContext["kind"];
export type RunUsageStatus = "complete" | "partial" | "unavailable";
export type UsageCompleteness = "complete" | "partial" | "unknown";

export interface AttributedTokenTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly reasoningTokens: number;
}

export interface AttributedUsageEntry {
  readonly botId: BotId;
  readonly runId: RunId;
  readonly attemptId: WorkAttemptId | null;
  readonly providerInstanceId: ProviderInstanceId;
  readonly conversationId: ConversationId;
  readonly bindingKind: BindingKind;
  readonly threadId: ThreadId;
  readonly usageStatus: RunUsageStatus;
  readonly tokens: AttributedTokenTotals | null;
}

export interface AttributedUsageFilter {
  readonly botId?: BotId;
  readonly runId?: RunId;
  readonly attemptId?: WorkAttemptId | null;
  readonly providerInstanceId?: ProviderInstanceId;
}

export interface AttributedUsageCounts {
  readonly knownTotals: AttributedTokenTotals | null;
  readonly knownRunCount: number;
  readonly partialRunCount: number;
  readonly unknownRunCount: number;
  readonly completeness: UsageCompleteness;
}

export interface AttributedUsageBucket extends AttributedUsageCounts {
  readonly botId: BotId;
  readonly runId: RunId;
  readonly attemptId: WorkAttemptId | null;
  readonly providerInstanceId: ProviderInstanceId;
}

export interface AttributedUsageResult {
  readonly entries: ReadonlyArray<AttributedUsageEntry>;
  readonly buckets: ReadonlyArray<AttributedUsageBucket>;
  readonly rollup: AttributedUsageCounts;
}

const BindingKind = Schema.Literals(["bot_main", "room_member", "bot_fork", "ephemeral_worker"]);
const AttributedRunRow = Schema.Struct({
  botId: BotId,
  runId: RunId,
  attemptId: Schema.NullOr(WorkAttemptId),
  providerInstanceId: ProviderInstanceId,
  conversationId: ConversationId,
  bindingKind: BindingKind,
  threadId: ThreadId,
});
const decodeAttributedRun = Schema.decodeUnknownEffect(AttributedRunRow);
const decodeTurnUsage = Schema.decodeUnknownOption(TurnTokenUsage);

const asFault = (cause: unknown) =>
  Effect.logError("Exodus usage attribution failed", cause).pipe(
    Effect.andThen(Effect.fail({ _tag: "internal_fault" } as const satisfies InternalFault)),
  );

const emptyTotals = (): {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  reasoningTokens: number;
} => ({
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  reasoningTokens: 0,
});

const addReported = (target: ReturnType<typeof emptyTotals>, usage: TurnTokenUsage): void => {
  if (usage.inputTokens !== undefined) target.inputTokens += usage.inputTokens;
  if (usage.outputTokens !== undefined) target.outputTokens += usage.outputTokens;
  if (usage.cachedInputTokens !== undefined) target.cachedInputTokens += usage.cachedInputTokens;
  if (usage.cacheCreationTokens !== undefined)
    target.cacheCreationTokens += usage.cacheCreationTokens;
  if (usage.reasoningTokens !== undefined) target.reasoningTokens += usage.reasoningTokens;
};

const addKnownTotals = (
  target: AttributedTokenTotals,
  tokens: AttributedTokenTotals,
): AttributedTokenTotals => ({
  inputTokens: target.inputTokens + tokens.inputTokens,
  outputTokens: target.outputTokens + tokens.outputTokens,
  cachedInputTokens: target.cachedInputTokens + tokens.cachedInputTokens,
  cacheCreationTokens: target.cacheCreationTokens + tokens.cacheCreationTokens,
  reasoningTokens: target.reasoningTokens + tokens.reasoningTokens,
});

const completenessOf = (
  knownRunCount: number,
  partialRunCount: number,
  unknownRunCount: number,
): UsageCompleteness => {
  if (knownRunCount === 0 && unknownRunCount === 0) return "complete";
  if (knownRunCount === 0) return "unknown";
  if (partialRunCount > 0 || unknownRunCount > 0) return "partial";
  return "complete";
};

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

// Unknown usage stays `tokens: null`. A reported 0 is complete.
const usageForTurns = (
  payloads: ReadonlyArray<unknown>,
): { readonly usageStatus: RunUsageStatus; readonly tokens: AttributedTokenTotals | null } => {
  if (payloads.length === 0) return { usageStatus: "unavailable", tokens: null };
  let unavailable = false;
  let partial = false;
  const totals = emptyTotals();
  for (const payload of payloads) {
    const usage = parseTurnUsage(payload);
    if (usage === undefined || usage.usageStatus === "unavailable") {
      unavailable = true;
      continue;
    }
    if (usage.usageStatus === "partial") partial = true;
    addReported(totals, usage);
  }
  if (unavailable) return { usageStatus: "unavailable", tokens: null };
  return { usageStatus: partial ? "partial" : "complete", tokens: totals };
};

const summarize = (entries: ReadonlyArray<AttributedUsageEntry>): AttributedUsageCounts => {
  let knownRunCount = 0;
  let partialRunCount = 0;
  let unknownRunCount = 0;
  let knownTotals = emptyTotals();
  for (const entry of entries) {
    if (entry.usageStatus === "unavailable" || entry.tokens === null) {
      unknownRunCount += 1;
      continue;
    }
    knownRunCount += 1;
    if (entry.usageStatus === "partial") partialRunCount += 1;
    knownTotals = addKnownTotals(knownTotals, entry.tokens);
  }
  const completeness = completenessOf(knownRunCount, partialRunCount, unknownRunCount);
  return {
    knownTotals: completeness === "unknown" ? null : knownTotals,
    knownRunCount,
    partialRunCount,
    unknownRunCount,
    completeness,
  };
};

const bucketKey = (entry: AttributedUsageEntry): string =>
  `${entry.botId}\0${entry.runId}\0${entry.attemptId ?? ""}\0${entry.providerInstanceId}`;

const rollupBuckets = (entries: ReadonlyArray<AttributedUsageEntry>): AttributedUsageBucket[] => {
  const groups = new Map<string, AttributedUsageEntry[]>();
  for (const entry of entries) {
    const key = bucketKey(entry);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [entry]);
    else group.push(entry);
  }
  return [...groups.values()].map((group) => {
    const first = group[0]!;
    return {
      botId: first.botId,
      runId: first.runId,
      attemptId: first.attemptId,
      providerInstanceId: first.providerInstanceId,
      ...summarize(group),
    };
  });
};

interface RunRow {
  readonly botId: string;
  readonly runId: string;
  readonly attemptId: string | null;
  readonly providerInstanceId: string;
  readonly conversationId: string;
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
>()("@exodus/server/exodus/usage/UsageAttribution") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const queryAttributedUsage = Effect.fn("UsageAttribution.queryAttributedUsage")(function* (
    filter: AttributedUsageFilter = {},
  ) {
    const attemptFilter =
      "attemptId" in filter
        ? filter.attemptId === null
          ? sql`AND work.attempt_id IS NULL`
          : sql`AND work.attempt_id = ${filter.attemptId}`
        : sql``;
    const rows = yield* sql<RunRow>`
      SELECT binding.bot_id AS botId, run.run_id AS runId, work.attempt_id AS attemptId,
             run.provider_instance_id AS providerInstanceId,
             binding.conversation_id AS conversationId, binding.kind AS bindingKind,
             run.thread_id AS threadId
      FROM orchestration_v2_projection_runs AS run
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
    const decoded = yield* Effect.forEach(rows, (row) =>
      decodeAttributedRun({ ...row, attemptId: row.attemptId ?? null }).pipe(Effect.catch(asFault)),
    );
    if (decoded.length === 0) {
      return {
        entries: [],
        buckets: [],
        rollup: summarize([]),
      } satisfies AttributedUsageResult;
    }

    const runIds = decoded.map((row) => row.runId);
    const turnRows = yield* sql<TurnRow>`
      SELECT attempt.run_id AS runId, turn.provider_turn_id AS turnId,
             turn.payload_json AS payloadJson
      FROM orchestration_v2_projection_provider_turns AS turn
      JOIN orchestration_v2_projection_run_attempts AS attempt
        ON attempt.attempt_id = turn.run_attempt_id
      WHERE attempt.run_id IN ${sql.in(runIds)}
      UNION
      SELECT node.run_id AS runId, turn.provider_turn_id AS turnId,
             turn.payload_json AS payloadJson
      FROM orchestration_v2_projection_provider_turns AS turn
      JOIN orchestration_v2_projection_nodes AS node ON node.node_id = turn.node_id
      WHERE node.run_id IS NOT NULL AND node.run_id IN ${sql.in(runIds)}
    `;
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

    const entries = decoded.map((row) => {
      const { usageStatus, tokens } = usageForTurns(payloads.get(row.runId) ?? []);
      return { ...row, usageStatus, tokens } satisfies AttributedUsageEntry;
    });
    return {
      entries,
      buckets: rollupBuckets(entries),
      rollup: summarize(entries),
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
