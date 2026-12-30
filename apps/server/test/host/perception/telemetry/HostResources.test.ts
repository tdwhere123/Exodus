import { assert, describe, it } from "@effect/vitest";
import type * as NodeOS from "node:os";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as HostResources from "../../../../src/host/perception/telemetry/HostResources.ts";
import { workloadControlGroup } from "../../../../src/platform/process/scope/linuxOperationScope.ts";

it("reports statfs capacity and keeps an unreadable gpu unknown", () => {
  assert.deepEqual(HostResources.readDiskCapacity(null), {
    availableBytes: null,
    provenance: "unknown",
  });
  assert.deepEqual(HostResources.readDiskCapacity({ bavail: 4n, bsize: 512n }), {
    availableBytes: 2048,
    provenance: "statfs",
  });
  assert.deepEqual(HostResources.readGpuCapacity("not a gpu"), {
    availableBytes: null,
    provenance: "unknown",
  });
  assert.deepEqual(HostResources.readGpuCapacity("1024, 8192"), {
    availableBytes: 1024 * 1024 * 1024,
    provenance: "nvidia_smi",
  });
});

// An 8-CPU host; every cpus() call advances each CPU by 100 ms at `host.busy` utilization.
const host = vi.hoisted(() => ({ busy: 0, reads: 0 }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOS>();
  return {
    ...actual,
    totalmem: () => 4 * 1024 ** 3,
    cpus: () => {
      const elapsed = 100 * host.reads++;
      const times = {
        user: elapsed * host.busy,
        nice: 0,
        sys: 0,
        idle: elapsed * (1 - host.busy),
        irq: 0,
      };
      return Array.from({ length: 8 }, () => ({ model: "test", speed: 1, times }));
    },
  };
});
const setup = (busy = 0) => {
  host.busy = busy;
  host.reads = 0;
};

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const cgroup = "/sys/fs/cgroup/t3.slice/server.scope";
const unlimitedCgroup = {
  "/proc/self/cgroup": ["0::/t3.slice/server.scope\n"],
  "/proc/meminfo": [`MemTotal: ${4 * 1024 * 1024} kB\nMemAvailable: ${2 * 1024 * 1024} kB\n`],
  [`${cgroup}/cpu.max`]: ["max 100000\n"],
  [`${cgroup}/cpu.stat`]: ["usage_usec 5000000\n"],
  [`${cgroup}/memory.max`]: ["max\n"],
  [`${cgroup}/memory.current`]: [`${600 * MiB}\n`],
  [`${cgroup}/memory.stat`]: [`anon ${450 * MiB}\ninactive_file ${100 * MiB}\n`],
};

// Each path serves its values in order and repeats the last one.
const linuxHost = (files: Record<string, ReadonlyArray<string>>) => {
  const reads = new Map<string, number>();
  return HostResources.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        FileSystem.layerNoop({
          readFileString: (path) => {
            const values = files[path];
            if (!values) {
              return Effect.fail(
                PlatformError.systemError({
                  _tag: "NotFound",
                  module: "FileSystem",
                  method: "readFileString",
                  pathOrDescriptor: path,
                }),
              );
            }
            const index = reads.get(path) ?? 0;
            reads.set(path, index + 1);
            return Effect.succeed(values[Math.min(index, values.length - 1)]!);
          },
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

const read = Effect.gen(function* () {
  const host = yield* HostResources.HostResources;
  const fiber = yield* Effect.forkChild(host.read);
  yield* TestClock.adjust("200 millis");
  return yield* Fiber.join(fiber);
});

describe("HostResources.layer", () => {
  it.effect(
    "samples workload ancestors and retains unavailable metrics without a subscriber",
    () => {
      const target = workloadControlGroup;
      const parent = target.slice(0, target.lastIndexOf("/"));
      return Effect.gen(function* () {
        const host = yield* HostResources.HostResources;
        yield* TestClock.adjust("200 millis");
        const perception = host.perception!;
        const sample = yield* perception.latest;
        assert.strictEqual(sample.epoch, perception.epoch);
        assert.strictEqual(sample.guestHeadroomBytes, 2 * GiB);
        assert.deepEqual(sample.memoryDomains.slice(0, 2), [
          { path: target, limitBytes: "max", headroomBytes: "max" },
          { path: parent, limitBytes: GiB, headroomBytes: GiB - MiB },
        ]);
        assert.strictEqual(sample.swapFreeBytes, null);
        assert.strictEqual(sample.provenance["swapFreeBytes"], "unknown");
        assert.strictEqual(sample.provenance["gpu"], "unknown");
        assert.strictEqual(sample.gpuAvailableBytes ?? null, null);
        assert.ok(
          sample.provenance["disk"] === "statfs" || sample.provenance["disk"] === "unknown",
        );
        if (sample.provenance["disk"] === "statfs") {
          assert.ok(
            typeof sample.diskAvailableBytes === "number" &&
              Number.isSafeInteger(sample.diskAvailableBytes) &&
              sample.diskAvailableBytes >= 0,
          );
        } else {
          assert.strictEqual(sample.diskAvailableBytes ?? null, null);
        }
        yield* perception.setHeavyActivity(true);
        yield* TestClock.adjust("2 seconds");
        const history = yield* perception.history;
        assert.isTrue(history.length > 1);
        assert.isTrue(history[history.length - 1]!.revision > sample.revision);
      }).pipe(
        Effect.provide(
          linuxHost({
            ...unlimitedCgroup,
            [target + "/memory.max"]: ["max"],
            [parent + "/memory.max"]: [String(GiB)],
            [parent + "/memory.current"]: [String(MiB)],
          }),
        ),
      );
    },
  );
  it.effect("reports the CPU quota and usage of the server's cgroup", () =>
    Effect.gen(function* () {
      setup();
      const snapshot = yield* read;

      // One CPU of quota, 150 ms of it used during the 200 ms sample.
      assert.strictEqual(snapshot.cpuCount, 1);
      assert.strictEqual(snapshot.cpuUtilization, 0.75);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          [`${cgroup}/cpu.max`]: ["100000 100000\n"],
          [`${cgroup}/cpu.stat`]: [
            "usage_usec 5000000\nuser_usec 4000000\nsystem_usec 1000000\n",
            "usage_usec 5150000\nuser_usec 4100000\nsystem_usec 1050000\n",
          ],
        }),
      ),
    ),
  );

  it.effect("reports memory against the server cgroup's memory.max", () =>
    Effect.gen(function* () {
      setup();
      const snapshot = yield* read;

      assert.strictEqual(snapshot.totalMemoryBytes, GiB);
      // 600 MiB charged, of which 100 MiB is reclaimable page cache.
      assert.strictEqual(snapshot.availableMemoryBytes, GiB - 500 * MiB);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          [`${cgroup}/memory.max`]: [`${GiB}\n`],
        }),
      ),
    ),
  );

  it.effect("counts a busy host against an idle, quota-limited server cgroup", () =>
    Effect.gen(function* () {
      // Agents in sibling cgroups keep the host 90% busy; the server's own cgroup is idle.
      setup(0.9);
      const snapshot = yield* read;

      assert.strictEqual(snapshot.cpuCount, 2);
      // Only 0.8 of 8 host CPUs are free, which is 60% of the 2-CPU quota in use.
      assert.closeTo(snapshot.cpuUtilization ?? Number.NaN, 0.6, 1e-9);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          [`${cgroup}/cpu.max`]: ["200000 100000\n"],
        }),
      ),
    ),
  );

  it.effect("samples the CPUs the server is pinned to by id, not by os.cpus() index", () =>
    Effect.gen(function* () {
      setup();
      const snapshot = yield* read;

      assert.strictEqual(snapshot.cpuCount, 1);
      assert.strictEqual(snapshot.cpuUtilization, 1);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          "/proc/self/status": ["Name:\tnode\nCpus_allowed_list:\t4\n"],
          // CPU 1 is offline; the server's CPU 4 is saturated, everything else is idle.
          "/proc/stat": [0, 100].map((elapsed) =>
            [0, 2, 3, 4, 5, 6, 7]
              .map((id) =>
                id === 4
                  ? `cpu${id} ${elapsed} 0 0 0 0 0 0 0`
                  : `cpu${id} 0 0 0 ${elapsed} 0 0 0 0`,
              )
              .join("\n"),
          ),
        }),
      ),
    ),
  );

  it.effect("keeps host memory when the cgroup's memory.current is unreadable", () =>
    Effect.gen(function* () {
      setup();
      const snapshot = yield* read;

      assert.strictEqual(snapshot.totalMemoryBytes, 4 * GiB);
      assert.strictEqual(snapshot.availableMemoryBytes, 2 * GiB);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          [`${cgroup}/memory.max`]: [`${GiB}\n`],
          [`${cgroup}/memory.current`]: [""],
        }),
      ),
    ),
  );

  it.effect("keeps host values when the cgroup has no limits", () =>
    Effect.gen(function* () {
      setup(0.25);
      const snapshot = yield* read;

      assert.strictEqual(snapshot.cpuCount, 8);
      assert.closeTo(snapshot.cpuUtilization ?? Number.NaN, 0.25, 1e-9);
      assert.strictEqual(snapshot.availableMemoryBytes, 2 * GiB);
    }).pipe(Effect.provide(linuxHost(unlimitedCgroup))),
  );

  it.effect("falls back to host load when the cgroup's cpu.stat is unreadable", () =>
    Effect.gen(function* () {
      setup(0.9);
      const snapshot = yield* read;

      assert.strictEqual(snapshot.cpuCount, 2);
      assert.closeTo(snapshot.cpuUtilization ?? Number.NaN, 0.6, 1e-9);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          [`${cgroup}/cpu.max`]: ["200000 100000\n"],
          [`${cgroup}/cpu.stat`]: [""],
        }),
      ),
    ),
  );

  it.effect("emits canonical freshness, measurementScope, provenance, and headroom on read", () => {
    const target = workloadControlGroup;
    const parent = target.slice(0, target.lastIndexOf("/"));
    return Effect.gen(function* () {
      const stallSecondSample = yield* Deferred.make<void>();
      let cgroupReads = 0;
      const files: Record<string, ReadonlyArray<string>> = {
        ...unlimitedCgroup,
        [`${cgroup}/cpu.max`]: ["200000 100000\n"],
        [`${cgroup}/memory.max`]: [`${GiB}\n`],
        [parent + "/memory.max"]: [String(512 * MiB)],
        [parent + "/memory.current"]: [String(256 * MiB)],
      };
      const reads = new Map<string, number>();
      const stalledLinuxHost = HostResources.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            FileSystem.layerNoop({
              readFileString: (path) => {
                if (path === "/proc/self/cgroup" && cgroupReads++ >= 1) {
                  return Deferred.await(stallSecondSample).pipe(Effect.as(files[path]![0]!));
                }
                const values = files[path];
                if (!values) {
                  return Effect.fail(
                    PlatformError.systemError({
                      _tag: "NotFound",
                      module: "FileSystem",
                      method: "readFileString",
                      pathOrDescriptor: path,
                    }),
                  );
                }
                const index = reads.get(path) ?? 0;
                reads.set(path, index + 1);
                return Effect.succeed(values[Math.min(index, values.length - 1)]!);
              },
            }),
            Layer.succeed(HostProcess.Platform, "linux"),
            Layer.succeed(
              ChildProcessSpawner.ChildProcessSpawner,
              ChildProcessSpawner.make(() => Effect.die("HostResources spawned on linux")),
            ),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        setup(0.25);
        const host = yield* HostResources.HostResources;
        yield* TestClock.adjust("200 millis");
        const freshSnapshot = yield* host.read;

        assert.strictEqual(freshSnapshot.epoch, host.perception?.epoch);
        assert.isAtLeast(freshSnapshot.revision, 1);
        assert.deepEqual(freshSnapshot.freshness, {
          status: "fresh",
          maxStalenessMs: HostResources.HOST_RESOURCE_MAX_STALENESS_MS,
        });
        assert.deepEqual(freshSnapshot.measurementScope, {
          containment: "cgroup_and_host",
          cgroupPath: cgroup,
          memoryDomain: "cgroup_clamped_host",
        });
        assert.deepEqual(freshSnapshot.provenance, {
          cpuUtilization: "cgroup_v2",
          cpuCount: "cgroup_v2",
          availableMemoryBytes: "cgroup_v2",
          totalMemoryBytes: "cgroup_v2",
          cgroupHeadroom: "cgroup_v2",
        });
        assert.strictEqual(freshSnapshot.cpuQuotaPercent, 200);
        assert.strictEqual(freshSnapshot.limitingHeadroomBytes, 256 * MiB);
        assert.strictEqual(freshSnapshot.swapFreeBytes, null);

        // When the next background sample stalls past the freshness window, reads surface stale without blocking.
        yield* TestClock.adjust("10 seconds");
        const staleSnapshot = yield* host.read;
        assert.strictEqual(staleSnapshot.freshness.status, "stale");
      }).pipe(Effect.provide(stalledLinuxHost));
    });
  });
});
