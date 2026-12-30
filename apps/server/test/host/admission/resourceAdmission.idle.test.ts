import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { makeTestAdmission } from "./resourceAdmission.testkit.ts";
import type { ResourceRequest } from "../../../src/host/admission/resourceAdmission.ts";
import {
  HostResources,
  type ResourceSample,
  toHostResourcesSnapshot,
} from "../../../src/host/perception/telemetry/HostResources.ts";

const GiB = 1024 * 1024 * 1024;

const makeSample = (sampledAt: number, freshness: "fresh" | "stale"): ResourceSample => ({
  sampledAt,
  epoch: "sampler",
  revision: 1,
  freshness,
  cpuCount: 2,
  cpuUtilization: 0.1,
  cpuAllowance: 2,
  totalMemoryBytes: 8 * GiB,
  availableMemoryBytes: 5 * GiB,
  guestTotalBytes: 8 * GiB,
  guestHeadroomBytes: 5 * GiB,
  memoryDomains: [{ path: "/parent", limitBytes: 6 * GiB, headroomBytes: 4 * GiB }],
  swapFreeBytes: null,
  memoryPressureAvg10: null,
  oomKills: null,
  provenance: {},
});

const reserveReq = (operationId: string): ResourceRequest => ({
  cwd: "/workspace/idle-test",
  workload: { kind: "shell" },
  action: "reserve",
  operationId,
  sessionId: "sess-1",
  runId: "run-1",
});

it.effect(
  "parks the waiter loop at 0 ticks when idle and refreshes stale samples on demand at reserve",
  () =>
    Effect.gen(function* () {
      let latestCalls = 0;
      let refreshCalls = 0;
      let heavyActivity = false;
      let drains = 0;
      let currentSample = makeSample(0, "stale");

      const hostLayer = Layer.succeed(HostResources, {
        read: Effect.sync(() => toHostResourcesSnapshot(currentSample)),
        perception: {
          epoch: "sampler",
          latest: Effect.sync(() => {
            latestCalls += 1;
            return currentSample;
          }),
          refresh: Effect.gen(function* () {
            refreshCalls += 1;
            const nowMs = yield* Clock.currentTimeMillis;
            currentSample = makeSample(nowMs, "fresh");
            return currentSample;
          }),
          history: Effect.sync(() => [currentSample]),
          setHeavyActivity: (active) =>
            Effect.sync(() => {
              heavyActivity = active;
            }),
        },
      });

      const fsLayer = FileSystem.layerNoop({
        exists: () => Effect.succeed(true),
        readDirectory: () => Effect.succeed([]),
        makeDirectory: () => Effect.void,
        writeFileString: () => Effect.void,
        readFileString: (file) =>
          Effect.succeed(file.endsWith("/memory.max") ? String(GiB) : "memory"),
      });

      yield* Effect.gen(function* () {
        const broker = yield* makeTestAdmission(
          async () => ({ close: async () => undefined }),
          () =>
            Effect.sync(() => {
              assert.strictEqual(heavyActivity, true);
              drains++;
              return { empty: true, oomKilled: false };
            }),
        );

        // Idle: advancing 65s must perform 0 waiter polls (0 latestCalls / refreshCalls).
        const initialLatestCalls = latestCalls;
        for (let i = 0; i < 65; i += 1) {
          yield* TestClock.adjust("1 second");
        }
        assert.strictEqual(latestCalls, initialLatestCalls);
        assert.strictEqual(refreshCalls, 0);
        assert.strictEqual(heavyActivity, false);

        // On-demand reserve while stale/paused immediately takes a fresh sample and enables heavyActivity.
        const admitted = yield* broker.handle(reserveReq("op-1"));
        assert.strictEqual(admitted.status, 200);
        assert.strictEqual(refreshCalls, 1);
        assert.strictEqual(heavyActivity, true);

        // Releasing (`finish`) returns heavyActivity to false and stops waiter polling cleanly.
        const released = yield* broker.handle({
          ...reserveReq("op-1"),
          operationId: admitted.operationId!,
          action: "finish",
          epoch: admitted.epoch,
        });
        assert.strictEqual(released.status, 200);
        assert.strictEqual(heavyActivity, false);

        yield* Effect.yieldNow;
        const callsAfterRelease = latestCalls;
        for (let i = 0; i < 65; i += 1) {
          yield* TestClock.adjust("1 second");
        }
        assert.strictEqual(latestCalls, callsAfterRelease);
        assert.strictEqual(refreshCalls, 1);

        // The shared host service can outlive the admission scope.
        currentSample = makeSample(yield* Clock.currentTimeMillis, "fresh");
        assert.strictEqual((yield* broker.handle(reserveReq("op-2"))).status, 200);
        assert.strictEqual(heavyActivity, true);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(hostLayer, fsLayer, Path.layer)));
      assert.strictEqual(drains, 2);
      assert.strictEqual(heavyActivity, false);
    }),
);
