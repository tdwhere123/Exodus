import { expect, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  RunId,
  ThreadId,
  BindingId,
  ConversationId,
  WorkAttemptId,
  MessageId,
} from "@exodus/contracts/protocol/identity";
import { UsageDay, type TurnTokenUsage } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import {
  botId,
  insertBinding,
  insertConversation,
  mainCaller,
  otherBotId,
  otherCaller,
  projectA,
  roomCaller,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
  seedWorker,
  threadId,
  workerCaller,
} from "../../access/session/Authorization.testkit.ts";
import {
  attachAttemptRunIdInTx,
  createWorkItemWithInitialAttemptInTx,
} from "../../../src/work/item/workStore.ts";
import * as UsageAttribution from "../../../src/execution/usage/UsageAttribution.ts";
import { publishMainUserMessage } from "../../../src/source/reader/mainMessageSources.ts";

const now = "2026-11-20T00:00:00.000Z";
const pi = ProviderInstanceId.make("pi");
const piMain = ProviderInstanceId.make("piMain");
const forkConversationId = ConversationId.make("conversation:fork-usage");
const forkBindingId = BindingId.make("binding:fork-usage");
const forkThreadId = ThreadId.make("thread:fork-usage");
const observeThreadId = ThreadId.make("thread:observe-usage");
const workerAttemptId = WorkAttemptId.make("attempt:usage-worker");

const testLayer = UsageAttribution.layer.pipe(Layer.provideMerge(Sqlite.layerMemory));

const completeUsage = (
  inputTokens: number,
  outputTokens: number,
  extras: Partial<TurnTokenUsage> = {},
): TurnTokenUsage => ({
  usageScope: "main_agent",
  hasSubagents: false,
  ...extras,
  usageStatus: "complete",
  inputTokens,
  outputTokens,
});

const insertThread = Effect.fn("UsageAttributionFixture.insertThread")(function* (
  target: ThreadId,
  instanceId: ProviderInstanceId = pi,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT OR IGNORE INTO exodus_threads (
      thread_id, payload_json
    ) VALUES (
      ${target}, json_object(
        'id', ${target}, 'projectId', ${projectA}, 'title', 'Usage',
        'providerInstanceId', ${instanceId}, 'runtimeMode', 'full-access',
        'interactionMode', 'default', 'createdAt', ${now}, 'updatedAt', ${now}
      )
    )
  `;
});

const insertRun = Effect.fn("UsageAttributionFixture.insertRun")(function* (input: {
  readonly runId: RunId;
  readonly threadId: ThreadId;
  readonly ordinal: number;
  readonly requestedAt?: string;
  readonly completedAt?: string;
  readonly instanceId?: ProviderInstanceId | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  const instanceId = input.instanceId === undefined ? pi : input.instanceId;
  yield* insertThread(input.threadId, instanceId ?? pi);
  yield* sql`
    INSERT INTO exodus_runs (
      run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, completed_at, payload_json
    ) VALUES (
      ${input.runId}, ${input.threadId}, ${input.ordinal}, 'pi', ${instanceId},
      'completed', ${input.requestedAt ?? now}, ${input.completedAt ?? null}, '{}'
    )
  `;
});

const insertTurn = Effect.fn("UsageAttributionFixture.insertTurn")(function* (input: {
  readonly runId: RunId;
  readonly threadId: ThreadId;
  readonly turnId: string;
  readonly usage?: TurnTokenUsage | Record<string, unknown>;
  readonly via?: "attempt" | "node";
}) {
  const sql = yield* SqlClient.SqlClient;
  const via = input.via ?? "attempt";
  const attemptId = via === "node" ? null : `run-attempt:${input.runId}`;
  const [count] = yield* sql<{ readonly n: number }>`
    SELECT COUNT(*) AS n FROM exodus_runtime_turns
    WHERE provider_thread_id = ${input.threadId}
  `;
  const ordinal = Number(count?.n ?? 0) + 1;
  if (via === "node") {
    yield* sql`
      INSERT INTO exodus_execution_nodes (node_id, thread_id, payload_json)
      VALUES (${input.turnId}, ${input.threadId}, ${JSON.stringify({
        id: input.turnId,
        threadId: input.threadId,
        runId: input.runId,
        parentNodeId: null,
        rootNodeId: input.turnId,
        kind: "root_turn",
        status: "completed",
        countsForRun: true,
        providerThreadId: input.threadId,
        providerTurnId: input.turnId,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: null,
        completedAt: null,
      })})
    `;
  } else {
    yield* sql`
      INSERT INTO exodus_run_attempts (attempt_id, thread_id, payload_json)
      VALUES (${attemptId}, ${input.threadId}, ${JSON.stringify({ id: attemptId, runId: input.runId, attemptOrdinal: 1, rootNodeId: attemptId, providerThreadId: input.threadId, status: "completed", providerInstanceId: pi })})
      ON CONFLICT(attempt_id) DO NOTHING
    `;
  }
  yield* sql`
    INSERT INTO exodus_runtime_turns (provider_turn_id, thread_id, payload_json)
    VALUES (${input.turnId}, ${input.threadId}, ${JSON.stringify({ id: input.turnId, providerThreadId: input.threadId, nodeId: attemptId ?? input.turnId, runAttemptId: attemptId, ordinal, status: "completed", turnTokenUsage: input.usage })})
  `;
});

const seedFork = Effect.fn("UsageAttributionFixture.seedFork")(function* () {
  yield* insertConversation(forkConversationId, "fork", botId, null);
  yield* insertBinding({
    bindingId: forkBindingId,
    conversationId: forkConversationId,
    botId,
    kind: "bot_fork",
    projectId: projectA,
    threadId: forkThreadId,
  });
});

const seedWorkerAttempt = Effect.fn("UsageAttributionFixture.seedWorkerAttempt")(function* (
  runId: RunId,
) {
  yield* seedWorker();
  yield* insertRun({ runId, threadId: workerCaller.threadId, ordinal: 1 });
  const created = yield* createWorkItemWithInitialAttemptInTx({
    attemptId: workerAttemptId,
    goal: "Attribute worker usage",
    completionCondition: "The worker run is linked",
    origin: {
      conversationId: mainCaller.conversationId,
      bindingId: mainCaller.bindingId,
      initiator: { kind: "bot", botId },
      audience: { kind: "bot_private", botId },
      messageId: null,
    },
    responsibleBotId: botId,
    projectId: projectA,
    bindingId: workerCaller.bindingId,
    childThreadId: workerCaller.threadId,
    launchMode: "idle_standalone",
    parentRunId: null,
    delegatedTaskId: null,
    now,
  });
  yield* attachAttemptRunIdInTx({
    attemptId: created.attempt.attemptId,
    runId,
    now,
  });
  return created.attempt.attemptId;
});

const byRun = (entries: ReadonlyArray<{ readonly runId: RunId }>, runId: RunId) =>
  entries.find((entry) => entry.runId === runId);

const query = (filter?: UsageAttribution.AttributedUsageFilter) =>
  Effect.gen(function* () {
    const usage = yield* UsageAttribution.UsageAttribution;
    return yield* usage.queryAttributedUsage(filter);
  });

it.effect("attributes Main, Room, Fork, and Worker runs to the bound 4D key", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedRoomMember();
    yield* seedFork();
    const mainRun = RunId.make("run-main-usage");
    const roomRun = RunId.make("run-room-usage");
    const forkRun = RunId.make("run-fork-usage");
    const workerRun = RunId.make("run-worker-usage");
    yield* insertRun({ runId: mainRun, threadId, ordinal: 1, instanceId: piMain });
    yield* insertRun({ runId: roomRun, threadId: roomCaller.threadId, ordinal: 1 });
    yield* insertRun({ runId: forkRun, threadId: forkThreadId, ordinal: 1 });
    yield* seedWorkerAttempt(workerRun);
    yield* insertTurn({
      runId: mainRun,
      threadId,
      turnId: "turn-main",
      usage: completeUsage(10, 4, {
        cachedInputTokens: 1,
        cacheCreationTokens: 2,
        reasoningTokens: 3,
      }),
    });
    yield* insertTurn({
      runId: roomRun,
      threadId: roomCaller.threadId,
      turnId: "turn-room",
      usage: completeUsage(20, 5),
    });
    yield* insertTurn({
      runId: forkRun,
      threadId: forkThreadId,
      turnId: "turn-fork",
      usage: completeUsage(7, 1),
      via: "node",
    });
    yield* insertTurn({
      runId: workerRun,
      threadId: workerCaller.threadId,
      turnId: "turn-worker",
      usage: completeUsage(3, 8),
    });

    const result = yield* query();
    expect(result.entries.map((entry) => entry.runId).sort()).toEqual(
      [forkRun, mainRun, roomRun, workerRun].sort(),
    );
    expect(byRun(result.entries, mainRun)).toMatchObject({
      botId,
      runId: mainRun,
      attemptId: null,
      providerInstanceId: piMain,
      conversationId: mainCaller.conversationId,
      bindingKind: "bot_main",
      threadId,
      usageStatus: "complete",
      tokens: {
        inputTokens: 10,
        outputTokens: 4,
        cachedInputTokens: 1,
        cacheCreationTokens: 2,
        reasoningTokens: 3,
      },
    });
    expect(byRun(result.entries, roomRun)).toMatchObject({
      botId,
      attemptId: null,
      providerInstanceId: pi,
      conversationId: roomCaller.conversationId,
      bindingKind: "room_member",
      threadId: roomCaller.threadId,
      usageStatus: "complete",
    });
    expect(byRun(result.entries, forkRun)).toMatchObject({
      botId,
      attemptId: null,
      bindingKind: "bot_fork",
      threadId: forkThreadId,
      usageStatus: "complete",
      tokens: { inputTokens: 7, outputTokens: 1 },
    });
    expect(byRun(result.entries, workerRun)).toMatchObject({
      botId,
      runId: workerRun,
      attemptId: workerAttemptId,
      providerInstanceId: pi,
      conversationId: workerCaller.conversationId,
      bindingKind: "ephemeral_worker",
      usageStatus: "complete",
      tokens: { inputTokens: 3, outputTokens: 8 },
    });
    expect(result.rollup).toMatchObject({
      knownRunCount: 4,
      partialRunCount: 0,
      unknownRunCount: 0,
      completeness: "complete",
      knownTotals: {
        inputTokens: 40,
        outputTokens: 18,
        cachedInputTokens: 1,
        cacheCreationTokens: 2,
        reasoningTokens: 3,
      },
    });
    expect(result.buckets).toHaveLength(4);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("records missing and unavailable turn usage as unknown tokens", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    const missing = RunId.make("run-missing-usage");
    const unavailable = RunId.make("run-unavailable-usage");
    const zero = RunId.make("run-zero-usage");
    yield* insertRun({ runId: missing, threadId, ordinal: 1 });
    yield* insertRun({ runId: unavailable, threadId, ordinal: 2 });
    yield* insertRun({ runId: zero, threadId, ordinal: 3 });
    yield* insertTurn({
      runId: unavailable,
      threadId,
      turnId: "turn-unavailable",
      usage: {
        usageScope: "main_agent",
        usageStatus: "unavailable",
        hasSubagents: false,
      },
    });
    yield* insertTurn({
      runId: zero,
      threadId,
      turnId: "turn-zero",
      usage: completeUsage(0, 0),
    });

    const result = yield* query();
    expect(byRun(result.entries, missing)).toMatchObject({
      usageStatus: "unavailable",
      tokens: null,
    });
    expect(byRun(result.entries, unavailable)).toMatchObject({
      usageStatus: "unavailable",
      tokens: null,
    });
    expect(byRun(result.entries, zero)).toMatchObject({
      usageStatus: "complete",
      tokens: {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        reasoningTokens: 0,
      },
    });
    expect(byRun(result.buckets, missing)).toMatchObject({
      knownRunCount: 0,
      unknownRunCount: 1,
      completeness: "unknown",
      knownTotals: null,
    });
    expect(result.rollup).toMatchObject({
      knownRunCount: 1,
      partialRunCount: 0,
      unknownRunCount: 2,
      completeness: "partial",
      knownTotals: emptyKnown(),
    });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps partial and unknown counts out of coerced zero totals", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    const known = RunId.make("run-known-usage");
    const partial = RunId.make("run-partial-usage");
    const unknown = RunId.make("run-unknown-mix");
    yield* insertRun({ runId: known, threadId, ordinal: 1 });
    yield* insertRun({ runId: partial, threadId, ordinal: 2 });
    yield* insertRun({ runId: unknown, threadId, ordinal: 3 });
    yield* insertTurn({
      runId: known,
      threadId,
      turnId: "turn-known",
      usage: completeUsage(11, 6),
    });
    yield* insertTurn({
      runId: partial,
      threadId,
      turnId: "turn-partial",
      usage: {
        usageScope: "main_agent",
        usageStatus: "partial",
        hasSubagents: false,
        inputTokens: 5,
      },
    });
    yield* insertTurn({
      runId: unknown,
      threadId,
      turnId: "turn-mix-complete",
      usage: completeUsage(100, 100),
    });
    yield* insertTurn({
      runId: unknown,
      threadId,
      turnId: "turn-mix-unavailable",
      usage: {
        usageScope: "main_agent",
        usageStatus: "unavailable",
        hasSubagents: false,
      },
    });

    const result = yield* query();
    expect(byRun(result.entries, partial)).toMatchObject({
      usageStatus: "partial",
      tokens: { inputTokens: 5, outputTokens: 0 },
    });
    expect(byRun(result.entries, unknown)).toMatchObject({
      usageStatus: "unavailable",
      tokens: null,
    });
    expect(result.rollup).toEqual({
      knownTotals: {
        inputTokens: 16,
        outputTokens: 6,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        reasoningTokens: 0,
      },
      knownRunCount: 2,
      partialRunCount: 1,
      unknownRunCount: 1,
      completeness: "partial",
    });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("returns no Bot usage rows for unbound observation threads", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* insertRun({ runId: RunId.make("run-observe"), threadId: observeThreadId, ordinal: 1 });
    yield* insertTurn({
      runId: RunId.make("run-observe"),
      threadId: observeThreadId,
      turnId: "turn-observe",
      usage: completeUsage(9, 9),
    });
    yield* insertRun({
      runId: RunId.make("run-uninstanced"),
      threadId,
      ordinal: 1,
      instanceId: null,
    });
    yield* insertTurn({
      runId: RunId.make("run-uninstanced"),
      threadId,
      turnId: "turn-uninstanced",
      usage: completeUsage(4, 4),
    });

    const empty = yield* query();
    expect(empty).toEqual({
      entries: [],
      buckets: [],
      rollup: {
        knownTotals: emptyKnown(),
        knownRunCount: 0,
        partialRunCount: 0,
        unknownRunCount: 0,
        completeness: "complete",
      },
    });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("filters by bot, run, attempt, and provider instance", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedOtherBot();
    const mainRun = RunId.make("run-filter-main");
    const otherRun = RunId.make("run-filter-other");
    const workerRun = RunId.make("run-filter-worker");
    yield* insertRun({ runId: mainRun, threadId, ordinal: 1, instanceId: piMain });
    yield* insertRun({ runId: otherRun, threadId: otherCaller.threadId, ordinal: 1 });
    yield* seedWorkerAttempt(workerRun);
    yield* insertTurn({
      runId: mainRun,
      threadId,
      turnId: "turn-filter-main",
      usage: completeUsage(1, 1),
    });
    yield* insertTurn({
      runId: otherRun,
      threadId: otherCaller.threadId,
      turnId: "turn-filter-other",
      usage: completeUsage(2, 2),
    });
    yield* insertTurn({
      runId: workerRun,
      threadId: workerCaller.threadId,
      turnId: "turn-filter-worker",
      usage: completeUsage(3, 3),
    });

    const byBot = yield* query({ botId: otherBotId });
    expect(byBot.entries.map((entry) => entry.runId)).toEqual([otherRun]);
    const byRunId = yield* query({ runId: mainRun });
    expect(byRunId.entries.map((entry) => entry.runId)).toEqual([mainRun]);
    const byInstance = yield* query({ providerInstanceId: piMain });
    expect(byInstance.entries.map((entry) => entry.runId)).toEqual([mainRun]);
    const mains = yield* query({ attemptId: null });
    expect(mains.entries.map((entry) => entry.runId).sort()).toEqual([mainRun, otherRun].sort());
    const workers = yield* query({ attemptId: workerAttemptId });
    expect(workers.entries).toEqual([
      expect.objectContaining({ runId: workerRun, attemptId: workerAttemptId }),
    ]);
    const unfilteredExplicitUndefined = yield* query({ attemptId: undefined });
    expect(unfilteredExplicitUndefined.entries.map((entry) => entry.runId).sort()).toEqual(
      [mainRun, otherRun, workerRun].sort(),
    );
  }).pipe(Effect.provide(testLayer)),
);

function emptyKnown(): UsageAttribution.AttributedTokenTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    reasoningTokens: 0,
  };
}

it.effect("counts committed user messages by local date without requiring a billed run", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedFork();
    for (const [id, target, createdAt] of [
      ["outside", threadId, "2026-11-19T15:59:59.999Z"],
      ["first", threadId, "2026-11-19T16:00:00.000Z"],
      ["second", threadId, now],
      ["fork", forkThreadId, now],
      ["removed", threadId, now],
    ] as const) {
      yield* publishMainUserMessage({
        botId,
        threadId: target,
        messageId: MessageId.make(id),
        createdAt,
        projectId: null,
        text: "private message",
      });
    }
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_source_refs SET deleted_at = ${now} WHERE native_id = 'removed'`;
    yield* sql`
      INSERT INTO exodus_source_refs (
        source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
        author_kind, revision, digest, publication_status, created_at, metadata_json
      ) VALUES ('room-attachment:file:post', 'room', 'room', 'room_message', 'room',
        'room-attachment:file:post', 'user', 1, 'digest', 'committed', ${now},
        '{"location":{"kind":"managed_attachment","attachmentId":"file"},"parentSourceId":"post"}')
    `;
    const day = UsageDay.make("2026-11-20");
    const window = { sinceDay: day, untilDay: day, timeZone: "Asia/Shanghai" };
    const result = yield* query({ window });
    expect(result.entries).toEqual([]);
    expect(result.mainMessageCounts).toEqual([{ botId, count: 2 }]);
    expect(result.sentByDay).toEqual([{ day, count: 3 }]);
    const activitySinceDay = UsageDay.make("2025-11-21");
    const extended = yield* query({ window: { ...window, activitySinceDay } });
    expect(extended.sentByDay).toEqual(
      expect.arrayContaining([
        { day: "2026-11-19", count: 1 },
        { day, count: 3 },
      ]),
    );
    expect(extended.mainMessageCounts).toEqual(result.mainMessageCounts);
    expect((yield* query({ window, botId: otherBotId })).mainMessageCounts).toEqual([]);
    expect((yield* query({ window, providerInstanceId: pi })).mainMessageCounts).toBeUndefined();
  }).pipe(Effect.provide(testLayer)),
);

it.effect("filters attributed runs by local calendar date and retains unknown usage", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    const oldest = RunId.make("window-previous-day");
    const first = RunId.make("window-start-inclusive");
    const unknown = RunId.make("window-unknown-tokens");
    const next = RunId.make("window-following-day");
    yield* insertRun({
      runId: oldest,
      threadId,
      ordinal: 1,
      requestedAt: "2026-11-19T15:59:59.999Z",
    });
    yield* insertRun({
      runId: first,
      threadId,
      ordinal: 2,
      requestedAt: "2026-11-19T15:59:00.000Z",
      completedAt: "2026-11-19T16:00:00.000Z",
    });
    yield* insertRun({
      runId: unknown,
      threadId,
      ordinal: 3,
      requestedAt: "2026-11-20T15:59:59.999Z",
    });
    yield* insertRun({
      runId: next,
      threadId,
      ordinal: 4,
      requestedAt: "2026-11-20T16:00:00.000Z",
    });
    yield* insertTurn({
      runId: first,
      threadId,
      turnId: "window-turn",
      usage: completeUsage(17, 5),
    });
    const window = {
      sinceDay: UsageDay.make("2026-11-20"),
      untilDay: UsageDay.make("2026-11-20"),
      timeZone: "Asia/Shanghai",
    };
    const result = yield* query({ window });
    expect(result.entries.map(({ runId }) => runId)).toEqual([first, unknown]);
    expect(result.entries.map((entry) => entry.day)).toEqual([window.sinceDay, window.sinceDay]);
    expect(result.rollup).toMatchObject({
      knownTotals: { inputTokens: 17, outputTokens: 5 },
      knownRunCount: 1,
      unknownRunCount: 1,
      completeness: "partial",
    });
    expect((yield* query()).entries).toHaveLength(4);
    expect((yield* query({ window, runId: next })).entries).toEqual([]);
  }).pipe(Effect.provide(testLayer)),
);
