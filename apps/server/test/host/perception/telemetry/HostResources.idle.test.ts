import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthSessionId, RpcClientId } from "@exodus/contracts/protocol/identity";
import type { ClientActivityReportInput, HostPowerSnapshot } from "@exodus/contracts/execution";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/process";

import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";
import * as PhysicalResourceProjection from "../../../../src/host/admission/PhysicalResourceProjection.ts";
import { PhysicalResourceAdmission } from "../../../../src/host/admission/resourceAdmission.ts";
import * as BackgroundPolicy from "../../../../src/host/perception/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../../../../src/host/perception/HostPowerMonitor.ts";
import * as HostResources from "../../../../src/host/perception/telemetry/HostResources.ts";
import { workloadControlGroup } from "../../../../src/platform/process/scope/linuxOperationScope.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import { makeEmptyAdmissionSnapshot } from "../../admission/resourceAdmission.testkit.ts";

const makeHostLayer = () => {
  const cgroup = workloadControlGroup;
  const parent = cgroup.slice(0, cgroup.lastIndexOf("/"));
  const files: Record<string, string> = {
    "/proc/meminfo": "MemTotal: 8388608 kB\nMemAvailable: 4194304 kB\nSwapFree: 0 kB\n",
    "/proc/stat": "cpu 100 0 100 1000 0 0 0 0\n",
    "/proc/loadavg": "0.10 0.10 0.10 1/100 1\n",
    "/proc/self/cgroup": `0::${cgroup}\n`,
    "/proc/pressure/memory": "some avg10=0.00 avg60=0.00 avg300=0.00 total=0\n",
    [`${cgroup}/cpu.max`]: "200000 100000\n",
    [`${cgroup}/memory.max`]: `${4 * 1024 * 1024 * 1024}\n`,
    [`${cgroup}/memory.current`]: `${256 * 1024 * 1024}\n`,
    [`${parent}/memory.max`]: `${4 * 1024 * 1024 * 1024}\n`,
    [`${parent}/memory.current`]: `${512 * 1024 * 1024}\n`,
  };
  return HostResources.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-host-idle-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
        FileSystem.layerNoop({
          exists: (target) => Effect.succeed(target in files),
          readFileString: (target) =>
            target in files
              ? Effect.succeed(files[target]!)
              : Effect.fail(
                  PlatformError.systemError({
                    _tag: "NotFound",
                    module: "FileSystem",
                    method: "readFileString",
                    pathOrDescriptor: target,
                  }),
                ),
        }),
        Layer.succeed(HostProcess.Platform, "linux"),
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.die("HostResources spawned on linux")),
        ),
      ),
    ),
  );
};

const TEST_NOW = DateTime.makeUnsafe("2026-05-13T00:00:00.000Z");

const nominalHostPower: HostPowerSnapshot = {
  source: "unknown",
  idle: "unknown",
  idleSeconds: null,
  locked: "unknown",
  suspended: false,
  onBattery: "unknown",
  lowPowerMode: "unknown",
  thermalState: "unknown",
  stale: true,
  updatedAt: TEST_NOW,
};

function makeReport(overrides: Partial<ClientActivityReportInput> = {}): ClientActivityReportInput {
  return {
    clientId: "client-1",
    clientKind: "web",
    visible: true,
    focused: true,
    recentlyInteracted: true,
    scopes: [{ type: "vcs-status", cwd: "/repo" }],
    ttlMs: 45_000,
    observedAt: TEST_NOW,
    ...overrides,
  };
}

describe("HostResources and BackgroundPolicy idle gating", () => {
  it.effect(
    "does not sample for projection observers; resumes for real demand and parks when it ends",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const host = yield* HostResources.HostResources;
        const projection = yield* PhysicalResourceProjection.PhysicalResourceProjection;
        const perception = host.perception;
        assert.isDefined(perception);
        if (perception === undefined) return;

        // Startup takes one initial sample (after async proc reads complete), then parks at 0 polling ticks over 65s idle.
        const initialRead = yield* Effect.forkChild(host.read);
        yield* TestClock.adjust("500 millis");
        yield* Fiber.join(initialRead);
        assert.strictEqual((yield* perception.history).length, 1);

        for (let i = 0; i < 65; i += 1) {
          yield* TestClock.adjust("1 second");
        }
        assert.strictEqual((yield* perception.history).length, 1);

        const fiber = yield* projection
          .subscribeSnapshot()
          .pipe(Stream.runDrain, Effect.forkScoped);
        for (let i = 0; i < 7; i += 1) yield* TestClock.adjust("1 second");
        assert.strictEqual((yield* perception.history).length, 1);
        // A passive reader signals old measurements, not freshly sampled values.
        assert.strictEqual(
          (yield* projection.readSnapshot()).hostResources.freshness.status,
          "stale",
        );
        yield* projection.readNotices();
        assert.strictEqual((yield* perception.history).length, 1);

        const readers = yield* Effect.all(
          Array.from({ length: 10 }, () => projection.readMemoryHistory()),
          { concurrency: "unbounded" },
        ).pipe(Effect.forkChild);
        yield* TestClock.adjust("200 millis");
        const histories = yield* Fiber.join(readers);
        assert.isTrue(histories.every((samples) => samples.at(-1)?.revision === 2));
        yield* TestClock.adjust("4799 millis");
        assert.strictEqual((yield* projection.readMemoryHistory()).length, 2);
        yield* TestClock.adjust("1 millis");
        const nextRead = yield* Effect.forkChild(projection.readMemoryHistory());
        yield* TestClock.adjust("200 millis");
        assert.strictEqual((yield* Fiber.join(nextRead)).length, 3);
        yield* TestClock.adjust("15 seconds");
        assert.strictEqual((yield* perception.history).length, 3);

        // Real admission work resumes sampling, independently of any open page.
        yield* perception.setHeavyActivity(true);
        for (let i = 0; i < 7; i += 1) yield* TestClock.adjust("1 second");
        const busyCount = (yield* perception.history).length;
        assert.isAbove(busyCount, 3);
        assert.strictEqual((yield* projection.readMemoryHistory()).length, busyCount);

        // Leave the projection reader open; completing the work still parks sampling.
        yield* perception.setHeavyActivity(false);
        yield* TestClock.adjust("2 seconds");
        const settledCount = (yield* perception.history).length;
        for (let i = 0; i < 65; i += 1) yield* TestClock.adjust("1 second");
        assert.strictEqual((yield* perception.history).length, settledCount);
        yield* Fiber.interrupt(fiber);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          (() => {
            const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
            const hostLayer = makeHostLayer();
            const admissionLayer = Layer.effect(
              PhysicalResourceAdmission,
              Effect.map(makeEmptyAdmissionSnapshot(), (snapshot) =>
                PhysicalResourceAdmission.of({
                  snapshot,
                  handle: () => Effect.die("unused"),
                  reconcileStartup: () => Effect.succeed(false),
                }),
              ),
            );
            const projectionLayer = PhysicalResourceProjection.layer.pipe(
              Layer.provide(Layer.mergeAll(admissionLayer, hostLayer, sqlite)),
            );
            return Layer.mergeAll(projectionLayer, hostLayer, sqlite);
          })(),
        ),
      ),
  );

  it.effect(
    "BackgroundPolicy idles with 0 timer polling when empty and prunes leases on exact expiry without polling",
    () =>
      Effect.gen(function* () {
        const policy = yield* BackgroundPolicy.BackgroundPolicy;
        // 0 leases: advancing 65 seconds runs without error or spurious leases.
        for (let i = 0; i < 65; i += 1) {
          yield* TestClock.adjust("1 second");
        }
        assert.strictEqual((yield* policy.snapshot).leases.length, 0);

        yield* policy.reportClientActivity(
          AuthSessionId.make("session-idle"),
          RpcClientId.make(1),
          makeReport({ ttlMs: 5_000, observedAt: yield* DateTime.now }),
        );
        assert.strictEqual((yield* policy.snapshot).leases.length, 1);

        // Expires automatically around 5s without needing a 15s polling interval.
        yield* TestClock.adjust("6 seconds");
        yield* Effect.yieldNow;
        assert.strictEqual((yield* policy.snapshot).leases.length, 0);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          (() => {
            const layerHost = Layer.effect(
              HostPowerMonitor.HostPowerMonitor,
              Effect.gen(function* () {
                const changes = yield* PubSub.sliding<HostPowerSnapshot>(1);
                let snapshot = nominalHostPower;
                return HostPowerMonitor.HostPowerMonitor.of({
                  snapshot: Effect.sync(() => snapshot),
                  report: (next) =>
                    Effect.sync(() => {
                      snapshot = next;
                    }).pipe(Effect.andThen(PubSub.publish(changes, next)), Effect.asVoid),
                  streamChanges: Stream.fromPubSub(changes),
                });
              }),
            );
            return BackgroundPolicy.layer.pipe(
              Layer.provide(Layer.merge(layerHost, ServerSettings.layerTest({}))),
            );
          })(),
        ),
      ),
  );
});
