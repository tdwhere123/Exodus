// @effect-diagnostics nodeBuiltinImport:off - fail at suite registration if pinned Pi is absent.
import * as NodeFS from "node:fs";
import { EventSinkV2 } from "../../../src/execution/engine/commit/EventSink.ts";
import { expect, it } from "@effect/vitest";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import { RequestId } from "@exodus/contracts/protocol/identity";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as EffectWorker from "../../../src/execution/engine/effects/EffectWorker.ts";
import { idleCompactionWindow } from "../../../src/execution/engine/policy/IdleCompaction.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const cases = [
  {
    name: "compacts once after the cache expires",
    ttl: 5,
    expire: true,
    fails: false,
    requests: 4,
    records: 1,
  },
  {
    name: "sends the message after the provider refuses maintenance",
    ttl: 5,
    expire: true,
    fails: true,
    requests: 4,
    records: 0,
  },
  {
    name: "does not compact before the cache expires",
    ttl: 60,
    expire: false,
    fails: false,
    requests: 3,
    records: 0,
  },
] as const;

const readyProvider = (
  pi: Effect.Success<ReturnType<typeof makePiTestHarness>>,
): ServerProvider => ({
  instanceId: pi.instanceId,
  driver: PI_DRIVER_KIND,
  enabled: true,
  installed: true,
  version: pi.version,
  status: "ready",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: "2026-11-26T00:00:00.000Z",
  models: [{ slug: pi.model, name: "Local fixture model", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});

it.live.each(cases)("$name", (scenario) =>
  Effect.gen(function* () {
    const live = yield* Clock.Clock;
    let wallOffsetMs = 0;
    const currentTimeMillisUnsafe = () => live.currentTimeMillisUnsafe() + wallOffsetMs;
    const currentTimeNanosUnsafe = () =>
      live.currentTimeNanosUnsafe() + BigInt(wallOffsetMs) * 1_000_000n;
    // Shift only calendar time. Process I/O, watchdogs and monotonic deadlines stay live.
    const clock: Clock.Clock = {
      currentTimeMillisUnsafe,
      currentTimeMillis: Effect.sync(currentTimeMillisUnsafe),
      currentTimeNanosUnsafe,
      currentTimeNanos: Effect.sync(currentTimeNanosUnsafe),
      monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
      monotonicTimeNanos: live.monotonicTimeNanos,
      sleep: (duration) => live.sleep(duration),
    };
    const pi = yield* makePiTestHarness({
      modelOptions: {
        promptCache: { short: scenario.ttl },
        cost: { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 100_000 },
      },
      replies: [
        { chunks: [{ text: "First completed turn." }] },
        { chunks: [{ text: "Second completed turn." }], promptTokens: 50_000 },
        scenario.fails
          ? { status: 400, message: "Fixture: maintenance refused" }
          : { chunks: [{ text: "Third provider reply or summary." }] },
        { chunks: [{ text: "Fourth provider reply." }] },
        { chunks: [{ text: "Fifth provider reply." }] },
      ],
    });
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.writeFileString(
      path.join(pi.agentDir, "settings.json"),
      JSON.stringify({
        compaction: { enabled: false, keepRecentTokens: 10 },
        cacheWarming: "off",
      }),
    );

    yield* Effect.gen(function* () {
      yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      const bots = yield* BotService;
      const main = yield* MainService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      const { bot } = yield* bots.createBot({
        name: "Idle compaction fixture",
        identityColor: "sage",
        defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
      });
      const send = Effect.fn("IdleCompactionFixture.send")(function* (ordinal: number) {
        const sent = yield* main.send({
          requestId: RequestId.make(`idle-compaction-send-${ordinal}`),
          botId: bot.botId,
          text: `Conversation turn ${ordinal}`,
        });
        const { threadId, messageId } = sent.result;
        const found = yield* (yield* EventSinkV2)
          .stream({ bounded: true, threadId, afterSequence: 0, eventType: "run.updated" })
          .pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.payload.userMessageId === messageId &&
                ["completed", "failed", "interrupted", "cancelled"].includes(event.payload.status),
            ),
            Stream.runHead,
            Effect.timeout("15 seconds"),
          );
        const terminal = Option.getOrThrow(found).event;
        if (terminal.type !== "run.updated") throw new Error("Missing terminal Run");
        expect(terminal.payload.status).toBe("completed");
        return { threadId, runId: terminal.payload.id };
      });
      yield* send(1);
      const { threadId, runId } = yield* send(2);
      expect(pi.endpoint.requests).toHaveLength(2);
      const initial = yield* orchestrator.getThreadProjection(threadId);
      const usage = initial.providerTurns.find(
        (turn) => turn.nodeId === initial.runs.find((run) => run.id === runId)?.rootNodeId,
      )?.tokenUsage;
      expect(usage?.usedTokens).toBeGreaterThanOrEqual(50_000);
      expect(usage?.promptCacheTtlMs).toBe(scenario.ttl * 1_000);
      const window = idleCompactionWindow(initial, DateTime.toEpochMillis(yield* DateTime.now));
      expect(window).not.toBeNull();
      if (window === null) throw new Error("Missing measured cache expiry");
      if (scenario.expire) {
        wallOffsetMs += Math.max(0, window.endMs - clock.currentTimeMillisUnsafe() + 1);
      }
      expect(clock.currentTimeMillisUnsafe() >= window.endMs).toBe(scenario.expire);
      expect(pi.endpoint.requests).toHaveLength(2); // no background request in on-return mode
      yield* send(3);
      expect(pi.endpoint.requests).toHaveLength(scenario.requests);
      if (scenario.requests === 4) {
        expect(pi.endpoint.requests[2]?.rawBody).not.toContain("Conversation turn 3");
      }
      expect(pi.endpoint.requests.at(-1)?.rawBody).toContain("Conversation turn 3");

      const returned = yield* orchestrator.getThreadProjection(threadId);
      expect(
        returned.messages.filter(({ role }) => role === "user").map(({ text }) => text),
      ).toEqual(["Conversation turn 1", "Conversation turn 2", "Conversation turn 3"]);
      const persisted = yield* sql<{ settled_run_id: string }>`
        SELECT settled_run_id FROM exodus_compaction_records WHERE thread_id = ${threadId}
      `;
      expect(persisted).toEqual(scenario.records === 1 ? [{ settled_run_id: runId }] : []);
      yield* send(4);
      expect(pi.endpoint.requests).toHaveLength(scenario.requests + 1);
    }).pipe(
      Effect.provide(
        ProjectionStore.layer.pipe(
          Layer.provideMerge(productionPiLayer(pi, { provider: readyProvider(pi) })),
        ),
      ),
      Effect.provideService(Clock.Clock, clock),
    );
  }).pipe(Effect.provide(piTestServices)),
);
