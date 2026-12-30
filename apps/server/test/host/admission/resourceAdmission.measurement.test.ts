// @effect-diagnostics nodeBuiltinImport:off -- Cloud VM stress measurement records RSS and wall time.
import * as NodeOS from "node:os";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";

import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { workloadControlGroup } from "../../../src/platform/process/scope/linuxOperationScope.ts";
import {
  HostResources,
  toHostResourcesSnapshot,
  type ResourceSample,
} from "../../../src/host/perception/telemetry/HostResources.ts";
import {
  OperationWorkspaceReservation,
  PhysicalResourceAdmission,
} from "../../../src/host/admission/resourceAdmission.ts";
import { makeTestAdmission } from "./resourceAdmission.testkit.ts";
import { operationWorkspaceReservation } from "../../../src/workspace/files/leases/workspaceLease.ts";

const GiB = 1024 ** 3;

const percentile = (samples: ReadonlyArray<number>, p: number) => {
  const sorted = [...samples].sort((left, right) => left - right);
  if (sorted.length === 0) return 0;
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank]!;
};

const rssMb = () => Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;

const RSS_SAMPLE_SCOPE =
  "checkpoint samples: idle, after each light/heavy/waiter/finish/recovery step; not a continuous profiler";

function makeControlledCgroupFs(realFs: FileSystem.FileSystem) {
  const createdDirs = new Set<string>();
  const writtenFiles = new Map<string, string>();
  const memoryMax = new Map<string, string>();
  return FileSystem.layerNoop({
    exists: (target) => {
      if (target === "/usr/bin/bwrap") return Effect.succeed(true);
      if (target === workloadControlGroup || createdDirs.has(target)) return Effect.succeed(true);
      return realFs.exists(target);
    },
    realPath: (target) => realFs.realPath(target),
    readDirectory: (dir) => {
      if (dir === "/sys/fs/cgroup/user.slice") {
        const uidMatch = /user-(\d+)\.slice/.exec(workloadControlGroup);
        return Effect.succeed(uidMatch ? [`user-${uidMatch[1]}.slice`] : []);
      }
      if (dir === workloadControlGroup) {
        const prefix = workloadControlGroup + "/";
        const entries = [...createdDirs]
          .filter((entry) => entry.startsWith(prefix))
          .map((entry) => entry.slice(prefix.length).split("/")[0]!)
          .filter((name, idx, all) => name.length > 0 && all.indexOf(name) === idx);
        return Effect.succeed(entries);
      }
      return Effect.succeed([]);
    },
    makeDirectory: (dir) =>
      Effect.sync(() => {
        createdDirs.add(dir);
      }),
    writeFileString: (file, data) =>
      Effect.sync(() => {
        writtenFiles.set(file, data);
        if (file.endsWith("/memory.max")) memoryMax.set(file.slice(0, -"/memory.max".length), data);
      }),
    readFileString: (file) => {
      if (file.endsWith("/cgroup.subtree_control")) return Effect.succeed("memory pids");
      if (file.endsWith("/memory.max")) {
        return Effect.succeed(memoryMax.get(file.slice(0, -"/memory.max".length)) ?? String(GiB));
      }
      return Effect.succeed(writtenFiles.get(file) ?? "");
    },
    stat: (target) => realFs.stat(target),
  });
}

function makeSample(overrides: Partial<ResourceSample> = {}): ResourceSample {
  return {
    epoch: "host-epoch-1",
    revision: 1,
    sampledAt: 0,
    freshness: "fresh",
    cpuCount: NodeOS.cpus().length,
    cpuUtilization: 0.2,
    cpuAllowance: NodeOS.cpus().length,
    totalMemoryBytes: 8 * GiB,
    availableMemoryBytes: 6 * GiB,
    guestTotalBytes: 8 * GiB,
    guestHeadroomBytes: 6 * GiB,
    memoryDomains: [{ path: workloadControlGroup, limitBytes: 8 * GiB, headroomBytes: 6 * GiB }],
    swapFreeBytes: null,
    memoryPressureAvg10: 0,
    oomKills: 0,
    provenance: {},
    ...overrides,
  };
}

const makeHarness = Effect.fn("ResourceAdmissionMeasurement.harness")(function* (
  options: {
    readonly initialSample?: ResourceSample;
    readonly acquire?: () => Promise<{ close(): Promise<void> } | null>;
    readonly drainScope?: Parameters<typeof makeTestAdmission>[1];
  } = {},
) {
  const baseFs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tempDir = yield* baseFs.makeTempDirectoryScoped({ prefix: "exodus-resource-measure-" });
  const cwd = path.join(tempDir, "proj");
  yield* baseFs.makeDirectory(cwd, { recursive: true });
  let currentSample = options.initialSample ?? makeSample();
  const hostLayer = Layer.succeed(HostResources, {
    read: Effect.sync(() => toHostResourcesSnapshot(currentSample)),
    perception: {
      epoch: currentSample.epoch,
      latest: Clock.currentTimeMillis.pipe(
        Effect.map((sampledAt) => ({ ...currentSample, sampledAt })),
      ),
      refresh: Clock.currentTimeMillis.pipe(
        Effect.map((sampledAt) => ({ ...currentSample, sampledAt })),
      ),
      history: Effect.sync(() => [currentSample]),
      setHeavyActivity: () => Effect.void,
    },
  });
  const dbLayer = OrchestrationEventStore.layer.pipe(
    Layer.provideMerge(Sqlite.layerFromPath(path.join(tempDir, "resource.sqlite"))),
    Layer.provide(NodeServices.layer),
  );
  const serviceLayer = Layer.effect(
    PhysicalResourceAdmission,
    makeTestAdmission(
      options.acquire ?? (() => Promise.resolve({ close: async () => {} })),
      options.drainScope ?? (() => Effect.succeed({ empty: true, oomKilled: false })),
    ),
  ).pipe(
    Layer.provide(Layer.succeed(OperationWorkspaceReservation, operationWorkspaceReservation)),
    Layer.provideMerge(hostLayer),
    Layer.provideMerge(makeControlledCgroupFs(baseFs)),
    Layer.provideMerge(NodeServices.layer),
    // Nested harnesses have separate files and must each run SQLite setup.
    Layer.provideMerge(Layer.fresh(dbLayer)),
  );
  return {
    serviceLayer,
    cwd,
    setSample: (next: ResourceSample) => {
      currentSample = next;
    },
  };
});

const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.clockWith((clock) =>
    clock.currentTimeNanos.pipe(
      Effect.flatMap((started) =>
        effect.pipe(
          Effect.flatMap((value) =>
            clock.currentTimeNanos.pipe(
              Effect.map((ended) => ({
                value,
                millis: Number(ended - started) / 1_000_000,
              })),
            ),
          ),
        ),
      ),
    ),
  );

const REPRODUCE =
  "vp test run apps/server/test/host/admission/resourceAdmission.measurement.test.ts";

it.live(
  "records Cloud VM admission wait, light-path latency, and RSS without changing production",
  () =>
    Effect.gen(function* () {
      const rssSamples: Array<number> = [];
      const sampleRss = () => {
        const value = rssMb();
        rssSamples.push(value);
        return value;
      };
      const startRssMb = sampleRss();
      const harness = yield* makeHarness();
      const unknownHarness = yield* makeHarness({
        drainScope: () => Effect.succeed({ empty: false, oomKilled: false }),
      });
      const ownerHarness = yield* makeHarness({
        acquire: () => Promise.resolve({ close: async () => {} }),
      });
      const blockedHarness = yield* makeHarness({
        acquire: () => Promise.resolve(null),
      });
      const recoveryHarness = yield* makeHarness({
        initialSample: makeSample({
          revision: 2,
          availableMemoryBytes: 2.5 * GiB,
          guestHeadroomBytes: 2.5 * GiB,
          memoryDomains: [
            { path: workloadControlGroup, limitBytes: 8 * GiB, headroomBytes: 2.5 * GiB },
          ],
        }),
      });
      const report = yield* Effect.gen(function* () {
        const admission = yield* PhysicalResourceAdmission;
        const light: Array<number> = [];
        for (let i = 0; i < 80; i++) {
          const { millis } = yield* timed(
            admission.handle({
              action: "reserve",
              workload: { kind: "bounded_read", maxBytes: 1024 },
              cwd: harness.cwd,
              runId: `run:light:${i}`,
              sessionId: "sess:light",
              operationId: `op-light-${i}`,
            }),
          );
          light.push(millis);
          sampleRss();
        }

        const { value: first, millis: firstReserveMs } = yield* timed(
          admission.handle({
            action: "reserve",
            workload: { kind: "shell" },
            cwd: harness.cwd,
            runId: "run:heavy-1",
            sessionId: "sess:heavy",
            operationId: "op-heavy-1",
          }),
        );
        expect(first.status).toBe(200);
        sampleRss();

        const waiterLatencies: Array<number> = [];
        const lightDuringHeavy: Array<number> = [];
        const waiters: Array<{ operationId: string; runId: string }> = [];
        for (let i = 0; i < 8; i++) {
          const waiting = yield* admission.handle({
            action: "reserve",
            workload: { kind: "script" },
            cwd: harness.cwd,
            runId: `run:wait:${i}`,
            sessionId: "sess:wait",
            operationId: `op-wait-${i}`,
          });
          expect(waiting.status).toBe(202);
          waiters.push({ operationId: waiting.operationId!, runId: `run:wait:${i}` });
          const { millis: lightMs } = yield* timed(
            admission.handle({
              action: "reserve",
              workload: { kind: "bounded_read", maxBytes: 64 },
              cwd: harness.cwd,
              runId: `run:light-during:${i}`,
              sessionId: "sess:light-during",
              operationId: `op-light-during-${i}`,
            }),
          );
          lightDuringHeavy.push(lightMs);
          sampleRss();
        }

        const cancelled = yield* admission.handle({
          action: "finish",
          workload: { kind: "script" },
          cwd: harness.cwd,
          runId: waiters[7]!.runId,
          sessionId: "sess:wait",
          operationId: waiters[7]!.operationId,
          epoch: first.epoch,
        });
        expect(cancelled.status).toBe(200);

        const occupants = [
          { operationId: first.operationId!, runId: "run:heavy-1", sessionId: "sess:heavy" },
          ...waiters.slice(0, 7).map((waiter) => ({ ...waiter, sessionId: "sess:wait" })),
        ];
        for (const occupant of occupants) {
          const started = yield* timed(
            admission.handle({
              action: "finish",
              workload: { kind: "shell" },
              cwd: harness.cwd,
              runId: occupant.runId,
              sessionId: occupant.sessionId,
              operationId: occupant.operationId,
              epoch: first.epoch,
            }),
          );
          waiterLatencies.push(started.millis);
          sampleRss();
        }

        const unknown = yield* Effect.gen(function* () {
          const unknownAdmission = yield* PhysicalResourceAdmission;
          const reserved = yield* unknownAdmission.handle({
            action: "reserve",
            workload: { kind: "shell" },
            cwd: unknownHarness.cwd,
            runId: "run:unknown",
            sessionId: "sess:unknown",
            operationId: "op-unknown",
          });
          yield* unknownAdmission.handle({
            action: "launch",
            workload: { kind: "shell" },
            cwd: unknownHarness.cwd,
            runId: "run:unknown",
            sessionId: "sess:unknown",
            operationId: reserved.operationId!,
            epoch: reserved.epoch,
          });
          const finished = yield* unknownAdmission.handle({
            action: "finish",
            workload: { kind: "shell" },
            cwd: unknownHarness.cwd,
            runId: "run:unknown",
            sessionId: "sess:unknown",
            operationId: reserved.operationId!,
            epoch: reserved.epoch,
          });
          const snap = yield* SubscriptionRef.get(unknownAdmission.snapshot);
          return { finished, phase: snap.operations[0]?.phase };
        }).pipe(Effect.provide(unknownHarness.serviceLayer));
        expect(unknown.phase).toBe("cleanup_unknown");
        sampleRss();

        const firstOwner = yield* Effect.gen(function* () {
          const admission = yield* PhysicalResourceAdmission;
          return yield* admission.handle({
            action: "reserve",
            workload: { kind: "shell" },
            cwd: ownerHarness.cwd,
            runId: "run:owner",
            sessionId: "sess:owner",
            operationId: "op-owner",
          });
        }).pipe(Effect.provide(ownerHarness.serviceLayer));
        expect(firstOwner.status).toBe(200);
        const secondOwner = yield* Effect.gen(function* () {
          const admission = yield* PhysicalResourceAdmission;
          return yield* admission.handle({
            action: "reserve",
            workload: { kind: "shell" },
            cwd: blockedHarness.cwd,
            runId: "run:blocked",
            sessionId: "sess:blocked",
            operationId: "op-blocked",
          });
        }).pipe(Effect.provide(blockedHarness.serviceLayer));
        expect(secondOwner.status).toBe(503);
        sampleRss();

        const sampleRecoveryMs = yield* Effect.gen(function* () {
          const recoveryAdmission = yield* PhysicalResourceAdmission;
          const waiting = yield* recoveryAdmission.handle({
            action: "reserve",
            workload: { kind: "shell" },
            cwd: recoveryHarness.cwd,
            runId: "run:pressure",
            sessionId: "sess:pressure",
            operationId: "op-pressure",
          });
          expect(waiting.status).toBe(202);
          recoveryHarness.setSample(
            makeSample({
              revision: 3,
              availableMemoryBytes: 6 * GiB,
              guestHeadroomBytes: 6 * GiB,
            }),
          );
          const started = yield* Clock.currentTimeMillis;
          const recovered = yield* SubscriptionRef.changes(recoveryAdmission.snapshot).pipe(
            Stream.filter((snapshot) =>
              snapshot.operations.some((operation) => operation.phase === "reserved"),
            ),
            Stream.runHead,
            Effect.timeout("5 seconds"),
            Effect.map(Option.getOrThrow),
          );
          expect(recovered.operations.some((operation) => operation.phase === "reserved")).toBe(
            true,
          );
          return (yield* Clock.currentTimeMillis) - started;
        }).pipe(Effect.provide(recoveryHarness.serviceLayer));
        sampleRss();

        return {
          light,
          firstReserveMs,
          waiterLatencies,
          lightDuringHeavy,
          sampleRecoveryMs,
          startRssMb,
          endRssMb: sampleRss(),
          checkpointHighWaterRssMb: Math.max(...rssSamples),
          rssSampleCount: rssSamples.length,
        };
      }).pipe(Effect.provide(harness.serviceLayer));

      process.stderr.write(
        `${JSON.stringify({
          kind: "resource-admission-measurement",
          reproduce: REPRODUCE,
          release: NodeOS.release(),
          cpus: NodeOS.cpus().length,
          totalmemMb: Math.round(NodeOS.totalmem() / (1024 * 1024)),
          freememMb: Math.round(NodeOS.freemem() / (1024 * 1024)),
          node: process.version,
          rssSampleScope: RSS_SAMPLE_SCOPE,
          startRssMb: report.startRssMb,
          endRssMb: report.endRssMb,
          checkpointHighWaterRssMb: report.checkpointHighWaterRssMb,
          rssSampleCount: report.rssSampleCount,
          lightMs: {
            p50: percentile(report.light, 50),
            p95: percentile(report.light, 95),
            max: Math.max(...report.light),
          },
          firstHeavyReserveMs: report.firstReserveMs,
          fifoFinishPromoteMs: {
            p50: percentile(report.waiterLatencies, 50),
            p95: percentile(report.waiterLatencies, 95),
            max: Math.max(...report.waiterLatencies),
          },
          lightDuringHeavyMs: {
            p50: percentile(report.lightDuringHeavy, 50),
            p95: percentile(report.lightDuringHeavy, 95),
            max: Math.max(...report.lightDuringHeavy),
          },
          sampleDrivenRecoveryMs: report.sampleRecoveryMs,
        })}\n`,
      );

      expect(percentile(report.light, 95)).toBeLessThan(50);
      expect(percentile(report.lightDuringHeavy, 95)).toBeLessThan(50);
      expect(Math.max(...report.waiterLatencies)).toBeLessThan(250);
      expect(report.sampleRecoveryMs).toBeGreaterThan(0);
      expect(report.sampleRecoveryMs).toBeLessThan(5_000);
    }).pipe(Effect.provide(NodeServices.layer)),
);
