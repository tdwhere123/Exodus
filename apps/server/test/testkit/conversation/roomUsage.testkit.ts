import { expect } from "@effect/vitest";
import type { BotId, PiModelSelection, RoomId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { RoomCrudService } from "../../../src/conversation/room/crud/roomCrudService.ts";
import { listRoomTimelineMessages } from "../../../src/conversation/room/timeline/roomHistoryQuery.ts";
import { syncUsageLedgerInTx } from "../../../src/execution/usage/usageBudget.ts";

export const createUsageRoom = Effect.fn("RoomTest.createUsageRoom")(function* (
  defaultModel: PiModelSelection,
) {
  const bots = yield* BotService;
  const rooms = yield* RoomCrudService;
  const { bot: coordinator } = yield* bots.createBot({
    name: "Alder",
    identityColor: "sage",
    defaultModel,
  });
  const { bot: recipient } = yield* bots.createBot({
    name: "Birch",
    identityColor: "blue",
    defaultModel,
  });
  const { bot: other } = yield* bots.createBot({
    name: "Cedar",
    identityColor: "green",
    defaultModel,
  });
  const { room } = yield* rooms.createRoom({
    name: "Usage fixture",
    coordinatorBotId: coordinator.botId,
    memberBotIds: [recipient.botId, other.botId],
  });
  return { room, coordinator, recipient, other };
});

// Each fixture owns an isolated database. Read Runs independently of deliveries
// so an unintended wake cannot disappear from the comparison.
export const checkRoomUsage = Effect.fn("RoomTest.checkUsage")(function* (
  roomId: RoomId,
  requests: ReadonlyArray<{ body: unknown }>,
  expected: {
    initial: BotId[];
    runs: BotId[];
    calls: number[];
    inputTokens?: number[];
    publicMessages: number;
  },
) {
  const sql = yield* SqlClient.SqlClient;
  // Run completion can precede the last public reply commit.
  const { runs, timeline } = yield* Effect.gen(function* () {
    const runs = yield* sql<{ botId: BotId; runId: string; status: string }>`
      SELECT b.bot_id AS botId, r.run_id AS runId, r.status
      FROM exodus_runs r
      JOIN exodus_execution_bindings b ON b.thread_id = r.thread_id
    `;
    const timeline = yield* listRoomTimelineMessages({ roomId });
    return { runs, timeline };
  }).pipe(
    Effect.repeat({
      until: ({ runs, timeline }) =>
        runs.length >= expected.runs.length &&
        runs.every((r) => r.status === "completed") &&
        timeline.filter((m) => m.publicationStatus === "committed").length >=
          expected.publicMessages,
      schedule: Schedule.spaced("50 millis"),
    }),
    Effect.timeout("20 seconds"),
  );
  expect(timeline).toHaveLength(expected.publicMessages);
  const deliveries = yield* sql<{ messageId: string; botId: BotId; runId: string }>`
    SELECT message_id AS messageId, recipient_bot_id AS botId, native_run_id AS runId
    FROM exodus_recipient_deliveries WHERE room_id = ${roomId} ORDER BY rowid
  `;
  expect(
    deliveries
      .filter((d) => d.messageId === timeline[0]!.messageId)
      .map((d) => d.botId)
      .sort(),
  ).toEqual(expected.initial.toSorted());
  expect(runs.map((r) => r.botId).sort()).toEqual(expected.runs.toSorted());
  expect(deliveries.map(({ botId, runId }) => ({ botId, runId }))).toEqual(
    expect.arrayContaining(runs.map(({ botId, runId }) => ({ botId, runId }))),
  );
  expect(deliveries).toHaveLength(runs.length);
  const calls = expected.calls.reduce((a, b) => a + b, 0);
  expect(requests).toHaveLength(calls);
  const original = timeline[0]!.bodyText;
  const messagesByRequest = requests.map(({ body }) => {
    const { messages } = body as { messages: Array<{ role: string; content: unknown }> };
    return messages;
  });
  const continuations = messagesByRequest.filter(
    (messages) => messages.at(-1)?.role === "tool",
  ).length;
  expect(continuations).toBe(calls - runs.length);
  const occurrences = messagesByRequest.map((messages) =>
    messages.flatMap(({ role, content }, index) =>
      JSON.stringify(content ?? "")
        .split(JSON.stringify(original).slice(1, -1))
        .slice(1)
        .map(() => ({ role, index })),
    ),
  );
  for (const matches of occurrences) expect(matches.length).toBeGreaterThan(0);
  yield* sql.withTransaction(syncUsageLedgerInTx());
  const ledger = yield* sql<{
    runId: string;
    botId: BotId;
    input: number | null;
    output: number | null;
    state: string;
  }>`
    SELECT run_id AS runId, bot_id AS botId, input_tokens AS input, output_tokens AS output, token_state AS state
    FROM exodus_usage_cost_ledger
  `;
  expect(ledger).toHaveLength(runs.length);
  expect(expected.calls).toHaveLength(deliveries.length);
  if (expected.inputTokens !== undefined)
    expect(expected.inputTokens).toHaveLength(deliveries.length);
  for (const [index, { botId, runId }] of deliveries.entries()) {
    const count = expected.calls[index]!;
    expect(ledger).toContainEqual({
      botId,
      runId,
      input: expected.inputTokens?.[index] ?? count * 10,
      output: count * 5,
      state: "known",
    });
  }
  // The programmable endpoint reports fixed counters for each response.
  // Keep the observed ledger separate: a tool continuation is not a new Run.
  const reported = {
    input: expected.inputTokens?.reduce((a, b) => a + b, 0) ?? requests.length * 10,
    output: requests.length * 5,
  };
  expect(ledger.reduce((total, row) => total + row.input!, 0)).toBe(reported.input);
  expect(ledger.reduce((total, row) => total + row.output!, 0)).toBe(reported.output);
  const recorded = ledger.map(({ input, output }) => ({ input, output }));
  yield* Effect.log("Room usage", {
    initial: deliveries.filter((d) => d.messageId === timeline[0]!.messageId).length,
    runs: runs.length,
    participants: new Set(runs.map(({ botId }) => botId)).size,
    requests: requests.length,
    continuations,
    reported,
    recorded,
    originalByRole: occurrences,
    publicMessages: timeline.length,
  });
});
