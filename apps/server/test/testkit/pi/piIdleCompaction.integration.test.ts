// @effect-diagnostics nodeBuiltinImport:off - fail at suite registration if pinned Pi is absent.
import * as NodeFS from "node:fs";
import { EventSinkV2 } from "../../../src/execution/engine/commit/EventSink.ts";
import { expect, it, vi } from "@effect/vitest";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import { RequestId } from "@exodus/contracts/protocol/identity";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as McpSessionRegistry from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import * as EffectWorker from "../../../src/execution/engine/effects/EffectWorker.ts";
import {
  idleCompactionNowMs,
  idleCompactionWindow,
  type IdleCompactionClockSample,
} from "../../../src/execution/engine/policy/IdleCompaction.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as IdleCompactionService from "../../../src/execution/engine/reactions/IdleCompactionService.ts";
import type { IdleCompactionRecord } from "../../../src/execution/engine/sessions/IdleCompactionMaintenance.ts";
import * as ProviderSessionManager from "../../../src/execution/engine/sessions/ProviderSessionManager.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices, requirePinnedPiExecutable } from "./piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const cases = [
  {
    name: "an ordinary Main return persists maintenance before the next reply",
    ttl: 0.001,
    tokens: 50_000,
    requests: 1,
    onReturn: true,
  },
  { name: "Pi reports no prompt cache TTL", ttl: undefined, tokens: 50_000, requests: 0 },
  { name: "measured context is under the native threshold", ttl: 5, tokens: 1_000, requests: 0 },
  {
    name: "an eligible settled Run compacts once with cache warming enabled",
    ttl: 21,
    tokens: 50_000,
    requests: 1,
    warming: true,
  },
  {
    name: "a live permit fails after binding invalidation",
    ttl: 5,
    tokens: 50_000,
    requests: 0,
    invalidate: true,
  },
  {
    name: "a dropped RPC reconciles the persisted native summary",
    ttl: 6,
    tokens: 50_000,
    requests: 1,
    dropReply: true,
  },
  {
    name: "a released Pi process resumes for maintenance",
    ttl: 8,
    tokens: 50_000,
    requests: 1,
    release: true,
  },
  {
    name: "a successor send supersedes the idle cache window",
    ttl: 5,
    tokens: 50_000,
    requests: 0,
    successor: true,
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
    const clock = yield* Clock.Clock;
    const monotonicMs = () => Number(clock.monotonicTimeNanosUnsafe() / 1_000_000n);
    let requestClock: IdleCompactionClockSample | undefined;
    let modelRequestAt: number | undefined;
    const pi = yield* makePiTestHarness({
      ...(scenario.ttl === undefined
        ? {}
        : {
            modelOptions: {
              promptCache: { short: scenario.ttl },
              cost: { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 100_000 },
            },
          }),
      ...("dropReply" in scenario
        ? {
            extensionSource:
              'export default (pi) => pi.on("session_compact", () => process.exit(0));',
          }
        : {}),
      replies: [
        { chunks: [{ text: "First completed turn." }] },
        { chunks: [{ text: "Second completed turn." }], promptTokens: scenario.tokens },
        {
          chunks: [
            {
              text: "Summary from the local endpoint.",
              ...("warming" in scenario ? { delayMs: 1_500 } : {}),
            },
          ],
          beforeReply: () => {
            // The service pins its deadline to monotonic time. Civil time may jump during the wait.
            if (requestClock)
              modelRequestAt = idleCompactionNowMs(
                { wallMs: clock.currentTimeMillisUnsafe(), monotonicMs: monotonicMs() },
                requestClock,
              );
            return Promise.resolve();
          },
        },
        ...("onReturn" in scenario
          ? [{ chunks: [{ text: "Expected reply after compaction." }] }]
          : []),
      ],
    });
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.writeFileString(
      path.join(pi.agentDir, "settings.json"),
      JSON.stringify({
        compaction: { enabled: false, keepRecentTokens: "dropReply" in scenario ? 1 : 10 },
        cacheWarming: "warming" in scenario ? "idle" : "off",
      }),
    );

    yield* Effect.gen(function* () {
      yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      const bots = yield* BotService;
      const main = yield* MainService;
      const projectionReads = yield* ProjectionStore.ProjectionStoreV2;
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
      const initial = yield* projectionReads.getThreadProjection(threadId);
      const usage = initial.providerTurns.find(
        (turn) => turn.nodeId === initial.runs.find((run) => run.id === runId)?.rootNodeId,
      )?.tokenUsage;
      expect(usage?.usedTokens).toBeGreaterThanOrEqual(scenario.tokens);
      expect(usage?.promptCacheTtlMs).toBe(
        scenario.ttl === undefined ? undefined : scenario.ttl * 1_000,
      );
      if ("onReturn" in scenario) {
        const expiresAt = Date.parse(usage?.promptCacheExpiresAt ?? "");
        // The fixture reports a 1 ms TTL; the persisted turn receipt arrives after expiry.
        expect(expiresAt).toBeLessThanOrEqual(clock.currentTimeMillisUnsafe());
        expect(pi.endpoint.requests).toHaveLength(2);

        yield* send(3);

        expect(pi.endpoint.requests).toHaveLength(4);
        expect(JSON.stringify(pi.endpoint.requests[2]?.body)).not.toContain("Conversation turn 3");
        const nextRequest = JSON.stringify(pi.endpoint.requests[3]?.body);
        expect(nextRequest).toContain("Conversation turn 3");
        expect(nextRequest).toContain("Summary from the local endpoint.");
        const stored = yield* sql<{ summary_text: string; settled_run_id: string }>`
          SELECT summary_text, settled_run_id FROM exodus_compaction_records
          WHERE thread_id = ${threadId}
        `;
        expect(stored).toHaveLength(1);
        expect(stored[0]).toEqual({
          summary_text: expect.stringContaining("Summary from the local endpoint."),
          settled_run_id: runId,
        });
        const projection = yield* projectionReads.getThreadProjection(threadId);
        expect(projection.runs).toHaveLength(3);
        expect(projection.messages.some(({ text }) => text === "/compact")).toBe(false);
        return;
      }
      const window = idleCompactionWindow(initial, DateTime.toEpochMillis(yield* DateTime.now));
      expect(window === null).toBe(scenario.ttl === undefined || scenario.tokens < 49_152);

      const records: IdleCompactionRecord[] = [];
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const compact = manager.compactIdleThread;
      if (!compact) return yield* Effect.die("Expected idle compaction support");
      const service = yield* IdleCompactionService.makeWithSink((record) =>
        Effect.sync(() => {
          records.push(record);
        }),
      ).pipe(
        Effect.provideService(ProviderSessionManager.ProviderSessionManagerV2, {
          ...manager,
          compactIdleThread: (input) =>
            input.readNowMs.pipe(
              Effect.flatMap((wallMs) => {
                requestClock = { wallMs, monotonicMs: monotonicMs() };
                return compact(input);
              }),
            ),
        }),
        Effect.provide(
          ServerSettings.layerTest({
            idleCompaction: "beforeCacheExpires",
            providerInstances: { [pi.instanceId]: { driver: "pi", enabled: true } },
          }),
        ),
      );

      if ("release" in scenario) {
        const session = initial.providerThreads.find(
          ({ id }) => id === initial.thread.activeProviderThreadId,
        )?.providerSessionId;
        if (session == null) throw new Error("Missing live provider session");
        yield* manager.close(session);
      }
      if ("invalidate" in scenario) {
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const check = registry.authorizeMaintenance;
        if (check === undefined) return yield* Effect.die("Missing maintenance authorization");
        const entered = yield* Deferred.make<void>();
        const proceed = yield* Deferred.make<void>();
        const decision = yield* Deferred.make<boolean>();
        const spy = vi
          .spyOn(registry, "authorizeMaintenance")
          .mockImplementation(
            <E>(
              caller: Parameters<typeof check>[0],
              operationId: string,
              authorize: Effect.Effect<boolean, E>,
            ) =>
              Effect.gen(function* () {
                yield* Deferred.succeed(entered, undefined);
                yield* Deferred.await(proceed);
                const allowed = yield* check(caller, operationId, authorize);
                yield* Deferred.succeed(decision, allowed);
                return allowed;
              }),
          );
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            spy.mockRestore();
          }),
        );
        yield* Effect.addFinalizer(() => Deferred.succeed(proceed, undefined));
        const task = yield* service.compactWhenDue(threadId, runId).pipe(Effect.forkScoped);
        yield* Deferred.await(entered).pipe(Effect.timeout("12 seconds"));
        yield* sql`UPDATE exodus_execution_bindings SET generation = generation + 1 WHERE thread_id = ${threadId}`;
        yield* Deferred.succeed(proceed, undefined);
        expect(yield* Deferred.await(decision)).toBe(false);
        yield* Fiber.join(task);
      } else if ("successor" in scenario) {
        yield* Effect.all([service.compactWhenDue(threadId, runId), send(3)], { concurrency: 2 });
      } else {
        yield* Effect.all(
          [service.compactWhenDue(threadId, runId), service.compactWhenDue(threadId, runId)],
          { concurrency: 2 },
        );
      }
      const runCount = "successor" in scenario ? 3 : 2;
      expect(pi.endpoint.requests).toHaveLength(runCount + scenario.requests);
      const projection = yield* projectionReads.getThreadProjection(threadId);
      expect(projection.runs).toHaveLength(runCount);
      expect(projection.messages.filter(({ role }) => role === "user")).toHaveLength(runCount);
      expect(projection.messages.some(({ text }) => text === "/compact")).toBe(false);
      expect(records).toHaveLength(scenario.requests);
      if (scenario.requests === 0) return;
      expect(modelRequestAt).toBeGreaterThanOrEqual(window!.startMs);
      expect(modelRequestAt).toBeLessThan(window!.endMs);
      const [record] = records;
      expect(record).toMatchObject({
        threadId,
        settledRunId: runId,
        summaryText: expect.stringContaining("Summary from the local endpoint."),
        firstKeptEntryId: expect.any(String),
        entryId: expect.any(String),
        coveredRunOrdinalFrom: 1,
        coveredRunOrdinalTo: "dropReply" in scenario ? 2 : 1,
      });
      expect(record!.beforeTokenCount).toBeGreaterThanOrEqual(scenario.tokens);
      expect(record!.afterTokenCount).toBeLessThan(record!.beforeTokenCount);
      const sessionFile = yield* fs.readFileString(record!.sessionFile);
      expect(sessionFile).toContain(`"id":"${record!.entryId}"`);
      expect(sessionFile).toContain(`"firstKeptEntryId":"${record!.firstKeptEntryId}"`);
    }).pipe(
      Effect.provide(
        ProjectionStore.layer.pipe(
          Layer.provideMerge(productionPiLayer(pi, { provider: readyProvider(pi) })),
        ),
      ),
    );
  }).pipe(Effect.provide(piTestServices)),
);
