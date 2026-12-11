import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as EventLoopMonitor from "../../../../src/host/diagnostics/metrics/EventLoopMonitor.ts";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";

const makeLayer = (
  sampler: Effect.Effect<EventLoopMonitor.EventLoopReadings>,
  options?: EventLoopMonitor.EventLoopMonitorOptions,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-elm-idle-" });
      return EventLoopMonitor.__testing.layerWith(
        Effect.succeed(sampler),
        {
          filePath: path.join(dir, "event-loop-stalls.ndjson"),
          maxBytes: 64 * 1024,
        },
        options,
      );
    }),
  ).pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "exodus-elm-cfg-" })),
    Layer.provide(NodeServices.layer),
  );

describe("EventLoopMonitor idle gating", () => {
  it.effect("executes zero 30s polling ticks when idle without OTLP metrics or subscribers", () =>
    Effect.gen(function* () {
      let sampleCount = 0;
      const sampler = Effect.sync((): EventLoopMonitor.EventLoopReadings => {
        sampleCount += 1;
        return {
          delayMaxNs: 1_000_000,
          activeMs: 5,
          utilization: 0.01,
          usage: {
            userCPUTime: 1000,
            systemCPUTime: 500,
            majorPageFault: 0,
            minorPageFault: 0,
            involuntaryContextSwitches: 0,
          },
          rssBytes: 64 * 1024 * 1024,
          heapUsedBytes: 16 * 1024 * 1024,
          cpuCount: 4,
          elapsedMs: 30_000,
          loadAverage: 0.1,
        };
      });

      yield* Effect.gen(function* () {
        yield* TestClock.adjust("95 seconds");
        assert.strictEqual(sampleCount, 0);

        const monitor = yield* EventLoopMonitor.EventLoopMonitor;
        assert.isUndefined(yield* monitor.latestNoticeableStall);
        assert.strictEqual(sampleCount, 1);
      }).pipe(Effect.provide(makeLayer(sampler, { otlpMetricsEnabled: false })));
    }),
  );

  it.effect(
    "samples on demand for noticeable stalls and polls only while subscriber retained",
    () =>
      Effect.gen(function* () {
        let sampleCount = 0;
        let nextDelayNs = 1_000_000;
        let nextActiveMs = 5;
        const sampler = Effect.sync((): EventLoopMonitor.EventLoopReadings => {
          sampleCount += 1;
          return {
            delayMaxNs: nextDelayNs,
            activeMs: nextActiveMs,
            utilization: 0.5,
            usage: {
              userCPUTime: 1000,
              systemCPUTime: 500,
              majorPageFault: 0,
              minorPageFault: 0,
              involuntaryContextSwitches: 0,
            },
            rssBytes: 64 * 1024 * 1024,
            heapUsedBytes: 16 * 1024 * 1024,
            cpuCount: 4,
            elapsedMs: 30_000,
            loadAverage: 0.5,
          };
        });

        yield* Effect.gen(function* () {
          const monitor = yield* EventLoopMonitor.EventLoopMonitor;
          assert.strictEqual(sampleCount, 0);

          // Attach a live diagnostics subscriber -> enables 30s ticks while retained.
          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* monitor.retainSubscriber ?? Effect.void;
              yield* TestClock.adjust("30 seconds");
              assert.strictEqual(sampleCount, 1);
              nextDelayNs = 7_500_000_000;
              nextActiveMs = 7_500;
              yield* TestClock.adjust("30 seconds");
              assert.strictEqual(sampleCount, 2);
            }),
          );

          // Subscriber released: advancing 90s incurs zero additional periodic ticks.
          const countAfterRelease = sampleCount;
          yield* TestClock.adjust("90 seconds");
          assert.strictEqual(sampleCount, countAfterRelease);

          // On-demand query still samples cleanly.
          const stall = yield* monitor.latestNoticeableStall;
          assert.strictEqual(sampleCount, countAfterRelease + 1);
          assert.strictEqual(stall?.durationMs, 6_500);
        }).pipe(Effect.provide(makeLayer(sampler, { otlpMetricsEnabled: false })));
      }),
  );
});
