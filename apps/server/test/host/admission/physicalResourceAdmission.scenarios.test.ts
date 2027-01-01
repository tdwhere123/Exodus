import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  PhysicalResourceContainmentLevel,
  ServerSettingsError,
} from "@exodus/contracts/host";
import { ExecutionContainmentLevel } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Deferred from "effect/Deferred";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";
import * as DomainEvents from "../../../src/platform/sqlite/DomainEvents.ts";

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
  classifyAuthorizedOperation,
  decideReservation,
  type ResourceRequest,
} from "../../../src/host/admission/resourceAdmission.ts";
import { makeTestAdmission } from "./resourceAdmission.testkit.ts";
import { ServerSettingsService } from "../../../src/host/settings/serverSettings.ts";
import { isHeavyGitCommand } from "../../../src/workspace/source-control/git/admission/gitResourceAdmission.ts";
import {
  operationWorkspaceReservation,
  withCheckpointRestoreReservation,
} from "../../../src/workspace/files/leases/workspaceLease.ts";
import {
  PhysicalResourceProjection,
  layer as physicalResourceProjectionLayer,
} from "../../../src/host/admission/PhysicalResourceProjection.ts";

const GiB = 1024 ** 3;

function makeSample(overrides: Partial<ResourceSample> = {}): ResourceSample {
  return {
    epoch: "host-epoch-1",
    revision: 1,
    sampledAt: 0,
    freshness: "fresh",
    cpuCount: 4,
    cpuUtilization: 0.2,
    cpuAllowance: 4,
    totalMemoryBytes: 8 * GiB,
    availableMemoryBytes: 6 * GiB,
    guestTotalBytes: 8 * GiB,
    guestHeadroomBytes: 6 * GiB,
    memoryDomains: [{ path: workloadControlGroup, limitBytes: 6 * GiB, headroomBytes: 5 * GiB }],
    swapFreeBytes: null,
    memoryPressureAvg10: 0,
    oomKills: 0,
    provenance: {},
    ...overrides,
  };
}

function makeControlledCgroupFs(
  realFs: FileSystem.FileSystem,
  options: {
    readonly existingDirs?: Set<string>;
    readonly hasBwrap?: boolean;
    readonly memoryMaxByDir?: Map<string, string>;
    readonly procCwdByPid?: Map<number, string>;
    readonly allowMemoryController?: boolean;
  } = {},
) {
  const createdDirs = options.existingDirs ?? new Set<string>();
  const writtenFiles = new Map<string, string>();
  const memoryMax = options.memoryMaxByDir ?? new Map<string, string>();
  const allowMemory = options.allowMemoryController ?? true;
  const hasBwrap = options.hasBwrap ?? true;

  return FileSystem.layerNoop({
    exists: (target) => {
      if (target === "/usr/bin/bwrap") return Effect.succeed(hasBwrap);
      if (target === workloadControlGroup || createdDirs.has(target)) return Effect.succeed(true);
      return realFs.exists(target);
    },
    realPath: (target) => {
      const pidMatch = /^\/proc\/(\d+)\/cwd$/.exec(target);
      if (pidMatch) {
        const mapped = options.procCwdByPid?.get(Number(pidMatch[1]));
        return mapped === undefined ? realFs.realPath(target) : Effect.succeed(mapped);
      }
      return realFs.realPath(target);
    },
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
        if (file.endsWith("/memory.max")) {
          const dir = file.slice(0, -"/memory.max".length);
          memoryMax.set(dir, data);
        }
      }),
    readFileString: (file) => {
      if (file.endsWith("/cgroup.subtree_control")) {
        return Effect.succeed(allowMemory ? "memory pids" : "pids");
      }
      if (file.endsWith("/memory.max")) {
        const dir = file.slice(0, -"/memory.max".length);
        return Effect.succeed(memoryMax.get(dir) ?? String(GiB));
      }
      if (file.endsWith("/cgroup.procs")) {
        return Effect.succeed("4242");
      }
      const procCgroupMatch = /^\/proc\/(\d+)\/cgroup$/.exec(file);
      if (procCgroupMatch) {
        const activeDir = [...createdDirs].find((entry) => entry.includes("operation-"));
        const rel = activeDir ? activeDir.slice("/sys/fs/cgroup".length) : "";
        return Effect.succeed(`0::${rel}`);
      }
      return Effect.succeed(writtenFiles.get(file) ?? "");
    },
    stat: (target) => realFs.stat(target),
  });
}

function makeScenarioHarness(options: {
  readonly initialSample?: ResourceSample;
  readonly acquire?: () => Promise<{ close(): Promise<void> } | null>;
  readonly drainScope?: Parameters<typeof makeTestAdmission>[1];
  readonly setHeavyActivity?: (active: boolean) => Effect.Effect<void>;
  readonly fsOptions?: Parameters<typeof makeControlledCgroupFs>[1];
  readonly readSettings?: ServerSettingsService["Service"]["getSettings"];
}) {
  return Effect.gen(function* () {
    const baseFs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* baseFs.makeTempDirectoryScoped({ prefix: "exodus-resource-scenarios-" });
    const projAlphaDir = path.join(tempDir, "proj-alpha");
    const projBetaDir = path.join(tempDir, "proj-beta");
    yield* baseFs.makeDirectory(projAlphaDir, { recursive: true });
    yield* baseFs.makeDirectory(projBetaDir, { recursive: true });

    let currentSample = options.initialSample ?? makeSample();
    const acquire =
      options.acquire ??
      (() =>
        Promise.resolve({
          close: async () => {},
        }));
    const drainScope =
      options.drainScope ?? (() => Effect.succeed({ empty: true, oomKilled: false }));

    const dbPath = path.join(tempDir, "resource.sqlite");
    const controlledFsLayer = makeControlledCgroupFs(baseFs, options.fsOptions);
    const hostLayer = Layer.succeed(HostResources, {
      read: Effect.sync(() => toHostResourcesSnapshot(currentSample)),
      perception: {
        epoch: currentSample.epoch,
        latest: Effect.sync(() => currentSample),
        refresh: Effect.sync(() => currentSample),
        history: Effect.sync(() => [currentSample]),
        setHeavyActivity: options.setHeavyActivity ?? (() => Effect.void),
      },
    });
    const dbLayer = OrchestrationEventStore.layer.pipe(
      Layer.provideMerge(Sqlite.layerFromPath(dbPath)),
      Layer.provide(NodeServices.layer),
    );

    const serviceLayer = Layer.effect(
      PhysicalResourceAdmission,
      makeTestAdmission(acquire, drainScope),
    ).pipe(
      Layer.provide(
        options.readSettings
          ? Layer.mock(ServerSettingsService)({ getSettings: options.readSettings })
          : Layer.empty,
      ),
      Layer.provide(Layer.succeed(OperationWorkspaceReservation, operationWorkspaceReservation)),
      Layer.provideMerge(hostLayer),
      Layer.provideMerge(controlledFsLayer),
      Layer.provideMerge(NodeServices.layer),
      Layer.provideMerge(dbLayer),
    );

    return {
      serviceLayer,
      projAlphaDir,
      projBetaDir,
      setSample: (next: ResourceSample) => {
        currentSample = next;
      },
    };
  });
}

it.effect(
  "scenario 1: serializes cross-project heavy contention on the single slot and promotes FIFO waiter through full phase lifecycle",
  () =>
    Effect.gen(function* () {
      const harness = yield* makeScenarioHarness({});
      yield* Effect.gen(function* () {
        const admission = yield* PhysicalResourceAdmission;

        const firstReserve = yield* admission.handle({
          action: "reserve",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:proj-alpha",
          sessionId: "sess:alpha",
          operationId: "op-alpha-init",
        });
        expect(firstReserve.status).toBe(200);
        expect(firstReserve.reason).toBe("reserved");
        expect(
          (yield* SubscriptionRef.get(admission.snapshot)).notices.filter((n) =>
            n.reason.startsWith("wait_"),
          ),
        ).toEqual([]);

        // Competing heavy operation from Project Beta enters FIFO wait queue.
        const secondWait = yield* admission.handle({
          action: "reserve",
          workload: { kind: "script" },
          cwd: harness.projBetaDir,
          runId: "run:proj-beta",
          sessionId: "sess:beta",
          operationId: "op-beta-init",
        });
        expect(secondWait.status).toBe(202);
        expect(secondWait.reason).toBe("waiting");

        const snapDuringContention = yield* SubscriptionRef.get(admission.snapshot);
        expect(snapDuringContention.reservedBytes).toBe(GiB);
        expect(snapDuringContention.operations[1]).toMatchObject({
          runId: "run:proj-beta",
          phase: "waiting",
          waitReason: "slot",
          queuePosition: 1,
        });

        // Drive first operation reserved -> launching -> running -> draining/terminal.
        const launched = yield* admission.handle({
          action: "launch",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:proj-alpha",
          sessionId: "sess:alpha",
          operationId: firstReserve.operationId!,
          epoch: firstReserve.epoch,
        });
        expect(launched.status).toBe(200);
        expect(launched.directory).toContain("operation-");

        const finished = yield* admission.handle({
          action: "finish",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:proj-alpha",
          sessionId: "sess:alpha",
          operationId: firstReserve.operationId!,
          epoch: firstReserve.epoch,
        });
        expect(finished.status).toBe(200);
        expect(finished.reason).toBe("released");

        // Second waiter automatically transitions waiting -> reserved with 1 GiB reserved.
        const snapAfterRelease = yield* SubscriptionRef.get(admission.snapshot);
        expect(snapAfterRelease.reservedBytes).toBe(GiB);
        expect(snapAfterRelease.operations[0]).toMatchObject({
          runId: "run:proj-beta",
          phase: "reserved",
          waitReason: null,
          queuePosition: null,
        });
        expect(
          snapAfterRelease.notices
            .filter((n) => n.reason.startsWith("wait_"))
            .map((n) => [n.operationId, n.reason]),
        ).toEqual([
          [secondWait.operationId, "wait_entry"],
          [secondWait.operationId, "wait_recovered"],
        ]);
      }).pipe(Effect.provide(harness.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "scenario 2: enforces 2 GiB safety watermark backoff with automatic pressure recovery and refuses impossible requests",
  () =>
    Effect.gen(function* () {
      const pressureSample = makeSample({
        revision: 1,
        availableMemoryBytes: 2.5 * GiB,
        guestHeadroomBytes: 2.5 * GiB,
        memoryDomains: [
          { path: workloadControlGroup, limitBytes: 6 * GiB, headroomBytes: 2.5 * GiB },
        ],
      });
      const harness = yield* makeScenarioHarness({ initialSample: pressureSample });

      yield* Effect.gen(function* () {
        const admission = yield* PhysicalResourceAdmission;

        // Pressure: 2.5 GiB headroom - 2 GiB watermark = 0.5 GiB < 1 GiB requested.
        const waiting = yield* admission.handle({
          action: "reserve",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:pressure-1",
          sessionId: "sess:pressure-1",
          operationId: "op-pressure-1",
        });
        expect(waiting.status).toBe(202);
        const snapPressure = yield* SubscriptionRef.get(admission.snapshot);
        expect(snapPressure.operations[0]?.waitReason).toBe("pressure");
        expect(snapPressure.notices.some((n) => n.reason === "pressure")).toBe(true);

        // Fresh recovered headroom > 3 GiB triggers automatic recovery on reconcileStartup/poll.
        harness.setSample(
          makeSample({
            revision: 2,
            availableMemoryBytes: 5 * GiB,
            guestHeadroomBytes: 5 * GiB,
            memoryDomains: [
              { path: workloadControlGroup, limitBytes: 6 * GiB, headroomBytes: 5 * GiB },
            ],
          }),
        );
        yield* admission.reconcileStartup();
        const recovered = yield* admission.handle({
          action: "reserve",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:pressure-1",
          sessionId: "sess:pressure-1",
          operationId: waiting.operationId!,
          epoch: waiting.epoch,
        });
        expect(recovered.status).toBe(200);
        expect(recovered.reason).toBe("reserved");

        // Impossible domain ceiling (limit 2.5 GiB - 2 GiB watermark < 1 GiB) refuses distinctly with 422.
        yield* admission.handle({
          action: "finish",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:pressure-1",
          sessionId: "sess:pressure-1",
          operationId: waiting.operationId!,
          epoch: waiting.epoch,
        });
        harness.setSample(
          makeSample({
            revision: 3,
            availableMemoryBytes: 5 * GiB,
            guestHeadroomBytes: 5 * GiB,
            memoryDomains: [
              { path: workloadControlGroup, limitBytes: 2.5 * GiB, headroomBytes: 2.5 * GiB },
            ],
          }),
        );
        const impossible = yield* admission.handle({
          action: "reserve",
          workload: { kind: "shell" },
          cwd: harness.projBetaDir,
          runId: "run:impossible",
          sessionId: "sess:impossible",
          operationId: "op-impossible",
        });
        expect(impossible.status).toBe(422);
        expect(impossible.reason).toBe("impossible");
      }).pipe(Effect.provide(harness.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "scenario 3: retains reservation until descendants empty and separates confirmed OOM from unexplained SIGKILL",
  () =>
    Effect.gen(function* () {
      let drainBehavior = { empty: false, oomKilled: false };
      const pidCwdMap = new Map<number, string>();
      const harness = yield* makeScenarioHarness({
        drainScope: () => Effect.sync(() => drainBehavior),
        fsOptions: { procCwdByPid: pidCwdMap },
      });
      pidCwdMap.set(4242, harness.projAlphaDir);

      yield* Effect.gen(function* () {
        const admission = yield* PhysicalResourceAdmission;

        const res1 = yield* admission.handle({
          action: "reserve",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:oom-1",
          sessionId: "sess:oom-1",
          operationId: "op-oom-1",
        });
        yield* admission.handle({
          action: "launch",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:oom-1",
          sessionId: "sess:oom-1",
          operationId: res1.operationId!,
          epoch: res1.epoch,
        });
        const confirm1 = yield* admission.handle({
          action: "confirm",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:oom-1",
          sessionId: "sess:oom-1",
          operationId: res1.operationId!,
          epoch: res1.epoch,
          pid: 4242,
        });
        expect(confirm1.status).toBe(200);

        // Descendants still alive -> stays charged as cleanup_unknown & emits single unverified_drain notice.
        const stillPopulated1 = yield* admission.handle({
          action: "finish",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:oom-1",
          sessionId: "sess:oom-1",
          operationId: res1.operationId!,
          epoch: res1.epoch,
        });
        const stillPopulated2 = yield* admission.handle({
          action: "finish",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:oom-1",
          sessionId: "sess:oom-1",
          operationId: res1.operationId!,
          epoch: res1.epoch,
        });
        expect(stillPopulated1.status).toBe(409);
        expect(stillPopulated1.reason).toBe("cleanup_unknown");
        expect(stillPopulated2.status).toBe(409);
        const quarantineSnap = yield* SubscriptionRef.get(admission.snapshot);
        expect(quarantineSnap.reservedBytes).toBe(GiB);
        expect(quarantineSnap.notices.filter((n) => n.reason === "unverified_drain")).toHaveLength(
          1,
        );

        // Once descendants exit with cgroup OOM counter incremented -> confirmed_oom releases capacity.
        drainBehavior = { empty: true, oomKilled: true };
        const oomSettled = yield* admission.handle({
          action: "finish",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:oom-1",
          sessionId: "sess:oom-1",
          operationId: res1.operationId!,
          epoch: res1.epoch,
          exitSignal: "SIGKILL",
        });
        expect(oomSettled.status).toBe(200);
        expect(oomSettled.reason).toBe("confirmed_oom");

        // Second run terminated by external SIGKILL with oomKills=0 reports unexplained_sigkill.
        drainBehavior = { empty: true, oomKilled: false };
        const res2 = yield* admission.handle({
          action: "reserve",
          workload: { kind: "shell" },
          cwd: harness.projBetaDir,
          runId: "run:sigkill-1",
          sessionId: "sess:sigkill-1",
          operationId: "op-sigkill-1",
        });
        const externalSigkill = yield* admission.handle({
          action: "finish",
          workload: { kind: "shell" },
          cwd: harness.projBetaDir,
          runId: "run:sigkill-1",
          sessionId: "sess:sigkill-1",
          operationId: res2.operationId!,
          epoch: res2.epoch,
          exitSignal: "SIGKILL",
        });
        expect(externalSigkill.status).toBe(200);
        expect(externalSigkill.reason).toBe("unexplained_sigkill");
      }).pipe(Effect.provide(harness.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "scenario 4: fences cancel-before-launch, stale epochs, competing server domain locks, and quarantines surviving startup scopes as cleanup_unknown",
  () =>
    Effect.gen(function* () {
      const survivorDir = `${workloadControlGroup}/operation-11111111-1111-4111-8111-111111111111`;
      const existingDirs = new Set([survivorDir]);
      let lockTaken = false;
      const acquire = () => {
        if (lockTaken) return Promise.resolve(null);
        lockTaken = true;
        return Promise.resolve({
          close: async () => {
            lockTaken = false;
          },
        });
      };

      const harness = yield* makeScenarioHarness({
        acquire,
        drainScope: (dir) =>
          Effect.succeed(
            dir === survivorDir
              ? { empty: false, oomKilled: null }
              : { empty: true, oomKilled: false },
          ),
        fsOptions: { existingDirs, memoryMaxByDir: new Map([[survivorDir, String(2 * GiB)]]) },
      });

      yield* Effect.gen(function* () {
        const primary = yield* PhysicalResourceAdmission;
        // Surviving prior scope quarantined cleanly on startup with a single unverified_drain notice.
        const snap = yield* SubscriptionRef.get(primary.snapshot);
        expect(snap.reservedBytes).toBe(2 * GiB);
        expect(snap.operations[0]).toMatchObject({
          operationId: survivorDir,
          requestedBytes: 2 * GiB,
          estimatedBytes: null,
          linuxHardLimitBytes: 2 * GiB,
          phase: "cleanup_unknown",
        });
        expect(snap.notices.filter((n) => n.reason === "unverified_drain")).toHaveLength(1);

        // Competing second broker cannot acquire the physical domain lock and fails closed (503).
        const peer = yield* makeTestAdmission(acquire, () =>
          Effect.succeed({ empty: true, oomKilled: false }),
        );
        const peerDenied = yield* peer.handle({
          action: "reserve",
          workload: { kind: "shell" },
          cwd: harness.projBetaDir,
          runId: "run:peer-denied",
          sessionId: "sess:peer",
          operationId: "op-peer",
        });
        expect(peerDenied.status).toBe(503);
        expect(peerDenied.reason).toBe("containment_unavailable");

        // Cancel-before-launch fences late spawn attempt without capacity leak (with free survivor).
        existingDirs.delete(survivorDir);
        const freeAcquire = () => Promise.resolve({ close: async () => {} });
        const cleanBroker = yield* makeTestAdmission(freeAcquire, () =>
          Effect.succeed({ empty: true, oomKilled: false }),
        );
        const reserved = yield* cleanBroker.handle({
          action: "reserve",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:cancel-before-launch",
          sessionId: "sess:cancel",
          operationId: "op-cancel",
        });
        expect(reserved.status).toBe(200);
        const cancelled = yield* cleanBroker.handle({
          action: "finish",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:cancel-before-launch",
          sessionId: "sess:cancel",
          operationId: reserved.operationId!,
          epoch: reserved.epoch,
        });
        expect(cancelled.status).toBe(200);
        const lateLaunch = yield* cleanBroker.handle({
          action: "launch",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:cancel-before-launch",
          sessionId: "sess:cancel",
          operationId: reserved.operationId!,
          epoch: reserved.epoch,
        });
        expect(lateLaunch.status).toBe(409);
        expect(lateLaunch.reason).toBe("stale_operation");
        expect((yield* SubscriptionRef.get(cleanBroker.snapshot)).reservedBytes).toBe(0);
      }).pipe(Effect.provide(harness.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
);

const launchInWorkspace = Effect.fn("launchInWorkspace")(function* (cwd: string) {
  const admission = yield* PhysicalResourceAdmission;
  const request = {
    workload: { kind: "shell" },
    cwd,
    runId: "run:restore",
    sessionId: "sess:restore",
    operationId: "op-restore",
  } as const;
  const reserved = yield* admission.handle({ ...request, action: "reserve" });
  expect(reserved.status).toBe(200);
  const launch = yield* admission.handle({
    ...request,
    action: "launch",
    epoch: reserved.epoch,
    operationId: reserved.operationId!,
  });
  expect(launch.status).toBe(200);
});

const watchRestore = Effect.fn("watchRestore")(function* (cwd: string) {
  const canonical = yield* (yield* FileSystem.FileSystem).realPath(cwd);
  const restored = yield* Deferred.make<void>();
  yield* withCheckpointRestoreReservation(
    FileSystem.makeNoop({ realPath: () => Effect.succeed(canonical) }),
    yield* Path.Path,
    cwd,
    Deferred.succeed(restored, undefined),
  ).pipe(Effect.forkScoped({ startImmediately: true }));
  return Deferred.isDone(restored);
});

it.effect("releases the workspace when shutdown interrupts the waiter after group removal", () =>
  Effect.gen(function* () {
    const existingDirs = new Set<string>();
    const removed = yield* Deferred.make<void>();
    const returned = yield* Deferred.make<void>();
    const harness = yield* makeScenarioHarness({
      fsOptions: { existingDirs },
      drainScope: (directory) =>
        Effect.gen(function* () {
          if (!existingDirs.delete(directory)) return { empty: false, oomKilled: null };
          yield* Deferred.succeed(removed, undefined);
          yield* Deferred.await(returned);
          return { empty: true, oomKilled: false };
        }),
    });
    const started = yield* Deferred.make<void>();
    const service = yield* Effect.gen(function* () {
      yield* launchInWorkspace(harness.projAlphaDir);
      yield* Deferred.succeed(started, undefined);
      yield* Deferred.await(removed);
    }).pipe(Effect.provide(harness.serviceLayer), Effect.forkScoped);
    yield* Deferred.await(started);
    const restored = yield* watchRestore(harness.projAlphaDir);
    expect(yield* restored).toBe(false);
    yield* TestClock.adjust("31 seconds");
    expect(yield* Deferred.isDone(removed)).toBe(true);
    yield* Deferred.succeed(returned, undefined);
    yield* Fiber.join(service);
    expect(yield* restored).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("clears sampling before unlocking when startup is cancelled during takeover", () =>
  Effect.gen(function* () {
    const prior = `${workloadControlGroup}/operation-11111111-1111-4111-8111-111111111111`;
    const claiming = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    const events: Array<boolean | "unlock"> = [];
    const harness = yield* makeScenarioHarness({
      acquire: async () => ({
        close: async () => {
          events.push("unlock");
        },
      }),
      fsOptions: { existingDirs: new Set([prior]) },
      drainScope: () => Effect.succeed({ empty: false, oomKilled: null }),
      setHeavyActivity: (active) =>
        Effect.gen(function* () {
          events.push(active);
          if (active) {
            yield* Deferred.succeed(claiming, undefined);
            yield* Deferred.await(resume);
          }
        }),
    });
    const service = yield* Effect.never.pipe(
      Effect.provide(harness.serviceLayer),
      Effect.forkScoped,
    );
    yield* Deferred.await(claiming);
    const shutdown = yield* Fiber.interrupt(service).pipe(Effect.forkScoped);
    yield* TestClock.adjust(1);
    yield* Deferred.succeed(resume, undefined);
    yield* Fiber.join(shutdown);
    expect(events.slice(-2)).toEqual([false, "unlock"]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps a workspace reserved until a rebuilt admission service verifies the drain", () =>
  Effect.gen(function* () {
    let empty = false;
    let sampling = false;
    const harness = yield* makeScenarioHarness({
      setHeavyActivity: (active) =>
        Effect.sync(() => {
          sampling = active;
        }),
      drainScope: () => Effect.sync(() => ({ empty, oomKilled: false })),
    });
    yield* Effect.gen(function* () {
      yield* launchInWorkspace(harness.projAlphaDir);
      expect(sampling).toBe(true);
    }).pipe(Effect.provide(harness.serviceLayer));
    expect(sampling).toBe(false);
    const restored = yield* watchRestore(harness.projAlphaDir);
    expect(yield* restored).toBe(false);
    empty = true;
    yield* Effect.gen(function* () {
      const admission = yield* PhysicalResourceAdmission;
      expect((yield* SubscriptionRef.get(admission.snapshot)).reservedBytes).toBe(0);
    }).pipe(Effect.provide(harness.serviceLayer));
    expect(yield* restored).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("quarantines a prior unbounded scope until an empty drain is verified", () =>
  Effect.gen(function* () {
    const prior = `${workloadControlGroup}/operation-11111111-1111-4111-8111-111111111111`;
    let empty = false;
    const harness = yield* makeScenarioHarness({
      drainScope: (directory, terminate) => {
        if (directory === prior) {
          expect(terminate).toBe(false);
          return Effect.succeed({ empty, oomKilled: false });
        }
        return Effect.succeed({ empty: true, oomKilled: false });
      },
      fsOptions: { existingDirs: new Set([prior]), memoryMaxByDir: new Map([[prior, "max"]]) },
    });
    yield* Effect.gen(function* () {
      const admission = yield* PhysicalResourceAdmission;
      const reserve = admission.handle({
        action: "reserve",
        workload: { kind: "shell" },
        cwd: harness.projAlphaDir,
        runId: "run:unknown-cap",
        sessionId: "sess:unknown-cap",
        operationId: "op-unknown-cap",
      });
      expect(yield* reserve).toMatchObject({ status: 503, reason: "containment_unavailable" });
      expect((yield* SubscriptionRef.get(admission.snapshot)).heavyAdmissionFreeSlots).toBeNull();
      empty = true;
      expect((yield* reserve).status).toBe(200);
    }).pipe(Effect.provide(harness.serviceLayer));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "scenario 5: keeps lightweight reads unblocked under contention and reports workspace_conflict without queueing",
  () =>
    Effect.gen(function* () {
      const harness = yield* makeScenarioHarness({});
      const realFs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      expect(classifyAuthorizedOperation({ kind: "bounded_read", maxBytes: 64 * 1024 })).toBe(
        "light",
      );
      expect(classifyAuthorizedOperation({ kind: "bounded_read", maxBytes: 64 * 1024 + 1 })).toBe(
        "heavy",
      );
      expect(isHeavyGitCommand(["status"])).toBe(false);
      expect(isHeavyGitCommand(["worktree", "add", "/tmp/wt"])).toBe(true);
      expect(isHeavyGitCommand(["reset", "--hard"])).toBe(true);

      yield* Effect.gen(function* () {
        const admission = yield* PhysicalResourceAdmission;

        // Heavy slot held by proj-alpha, yet bounded_read succeeds immediately (204) without waiting or modifying heavy reservations.
        const held = yield* admission.handle({
          action: "reserve",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:heavy-held",
          sessionId: "sess:held",
          operationId: "op-held",
        });
        expect(held.status).toBe(200);

        const light = yield* admission.handle({
          action: "reserve",
          workload: { kind: "bounded_read", maxBytes: 1024 },
          cwd: harness.projBetaDir,
          runId: "run:light-read",
          sessionId: "sess:light",
          operationId: "op-light",
        });
        expect(light.status).toBe(204);
        expect(light.reason).toBe("bounded_read");

        // Workspace checkpoint restore reservation triggers immediate non-blocking 409 workspace_conflict during launch.
        yield* admission.handle({
          action: "finish",
          workload: { kind: "shell" },
          cwd: harness.projAlphaDir,
          runId: "run:heavy-held",
          sessionId: "sess:held",
          operationId: held.operationId!,
          epoch: held.epoch,
        });
        const nextHeavy = yield* admission.handle({
          action: "reserve",
          workload: { kind: "script" },
          cwd: harness.projBetaDir,
          runId: "run:conflict-check",
          sessionId: "sess:conflict",
          operationId: "op-conflict",
        });
        expect(nextHeavy.status).toBe(200);

        const conflictLaunch = yield* withCheckpointRestoreReservation(
          realFs,
          path,
          harness.projBetaDir,
          admission.handle({
            action: "launch",
            workload: { kind: "script" },
            cwd: harness.projBetaDir,
            runId: "run:conflict-check",
            sessionId: "sess:conflict",
            operationId: nextHeavy.operationId!,
            epoch: nextHeavy.epoch,
          } satisfies ResourceRequest),
        );
        expect(conflictLaunch.status).toBe(409);
        expect(conflictLaunch.reason).toBe("workspace_conflict");
        const postConflictSnap = yield* SubscriptionRef.get(admission.snapshot);
        expect(postConflictSnap.reservedBytes).toBe(0);
        expect(postConflictSnap.notices.some((n) => n.reason === "workspace_conflict")).toBe(true);
      }).pipe(Effect.provide(harness.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "scenario 6: fails closed on degraded containment, classifies enforcement boundaries truthfully, and keeps exodus_domain_events notices bounded without 1Hz telemetry rows",
  () =>
    Effect.gen(function* () {
      // Missing bwrap binary causes protected heavy admission to fail closed with 503 containment_unavailable.
      const degradedHarness = yield* makeScenarioHarness({
        fsOptions: { hasBwrap: false },
      });
      yield* Effect.gen(function* () {
        const admission = yield* PhysicalResourceAdmission;
        const refused = yield* admission.handle({
          action: "reserve",
          workload: { kind: "shell" },
          cwd: degradedHarness.projAlphaDir,
          runId: "run:degraded",
          sessionId: "sess:degraded",
          operationId: "op-degraded",
        });
        expect(refused.status).toBe(503);
        expect(refused.reason).toBe("containment_unavailable");
      }).pipe(Effect.provide(degradedHarness.serviceLayer));

      // Verify truthful host measurementScope & query projection containment classification + bounded notices in SQLite.
      const hostOnlySnapshot = toHostResourcesSnapshot(
        makeSample({
          memoryDomains: [{ path: "/unbounded", limitBytes: null, headroomBytes: null }],
        }),
      );
      expect(hostOnlySnapshot.measurementScope.containment).toBe("host_only");
      expect(hostOnlySnapshot.provenance.cgroupHeadroom).toBe("unknown");
      expect(
        decideReservation({
          sample: makeSample({
            memoryDomains: [{ path: "/unbounded", limitBytes: null, headroomBytes: null }],
          }),
          epoch: "host-epoch-1",
          now: 0,
          requested: GiB,
          reserved: 0,
          contained: true,
        }),
      ).toBe("containment");

      const containedHarness = yield* makeScenarioHarness({
        fsOptions: { procCwdByPid: new Map([[4242, "/tmp"]]) },
      });
      yield* Effect.gen(function* () {
        const admission = yield* PhysicalResourceAdmission;
        const sql = yield* SqlClient.SqlClient;
        const projection = yield* PhysicalResourceProjection;

        const committed = yield* Deferred.make<void>();
        const append = DomainEvents.appendHostResourceNotices;
        using _record = vi
          .spyOn(DomainEvents, "appendHostResourceNotices")
          .mockImplementation((client, rows) =>
            append(client, rows).pipe(
              Effect.tap(() =>
                rows.some((row) => row.payloadJson.includes('"run:notice-269"'))
                  ? client.afterCommit(Deferred.succeed(committed, undefined).pipe(Effect.asVoid))
                  : Effect.void,
              ),
            ),
          );
        // Cancel real waiters behind one occupied slot. None can have recovered.
        const request = {
          workload: { kind: "shell" },
          cwd: containedHarness.projAlphaDir,
          runId: "run:holder",
          sessionId: "sess:holder",
          operationId: "op:holder",
        } as const;
        const holder = yield* admission.handle({ ...request, action: "reserve" });
        expect(holder.status).toBe(200);
        const queued: string[] = [];
        for (let idx = 0; idx < 270; idx += 1) {
          const target = {
            ...request,
            runId: `run:notice-${idx}`,
            sessionId: `sess:${idx}`,
            operationId: `op:${idx}`,
          };
          const r = yield* admission.handle({ ...target, action: "reserve" });
          expect(r.status).toBe(202);
          queued.push(r.operationId!);
          const cancelled = yield* admission.handle({
            ...target,
            action: "finish",
            operationId: r.operationId!,
            epoch: r.epoch,
          });
          expect(cancelled.status).toBe(200);
        }
        yield* admission.handle({
          ...request,
          action: "finish",
          operationId: holder.operationId!,
          epoch: holder.epoch,
        });
        yield* Deferred.await(committed);

        const querySnap = yield* projection.readSnapshot();
        expect(querySnap.hostResources.measurementScope.containment).toBe("cgroup_and_host");
        const retained = queued.slice(-256).reverse();
        expect(querySnap.notices.map((n) => n.operationId)).toEqual(retained);
        expect(querySnap.notices.every((n) => n.kind === "wait_entered")).toBe(true);

        const persisted = yield* sql<{ readonly operationId: string }>`
          SELECT json_extract(payload_json,'$.operationId') AS operationId
          FROM exodus_domain_events WHERE aggregate_kind = 'host_resource' ORDER BY sequence DESC
        `;
        expect(persisted.map((row) => row.operationId)).toEqual(retained);
        const telemetrySampleRows = yield* sql<{ readonly eventType: string }>`
          SELECT event_type AS eventType FROM exodus_domain_events
          WHERE event_type LIKE '%telemetry%' OR event_type LIKE '%sample%'
        `;
        expect(telemetrySampleRows).toEqual([]);
        expect(PhysicalResourceContainmentLevel).toBeDefined();
        expect(ExecutionContainmentLevel).toBeDefined();
      }).pipe(
        Effect.provide(
          physicalResourceProjectionLayer.pipe(Layer.provideMerge(containedHarness.serviceLayer)),
        ),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "fixes Linux estimate and hard cap per reservation, preserves queued values, and pauses admission when policy cannot be read",
  () =>
    Effect.gen(function* () {
      const memoryMax = new Map<string, string>();
      const pidCwdMap = new Map<number, string>();
      let policy = {
        ...DEFAULT_SERVER_SETTINGS.resourceAdmission,
        heavyMemoryEstimateBytes: GiB + 512 * 1024 ** 2,
        linuxOperationLimitBytes: GiB,
      };
      let failed = false;
      const harness = yield* makeScenarioHarness({
        fsOptions: { memoryMaxByDir: memoryMax, procCwdByPid: pidCwdMap },
        readSettings: Effect.suspend(() =>
          failed
            ? Effect.fail(
                new ServerSettingsError({ settingsPath: "fixture", operation: "read-file" }),
              )
            : Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, resourceAdmission: policy }),
        ),
      });
      pidCwdMap.set(4242, harness.projAlphaDir);
      yield* Effect.gen(function* () {
        const admission = yield* PhysicalResourceAdmission;
        const request = (id: string): ResourceRequest => ({
          action: "reserve",
          workload: { kind: "build" },
          cwd: harness.projAlphaDir,
          runId: id,
          sessionId: id,
          operationId: id,
        });
        const firstReq = request("first");
        const first = yield* admission.handle(firstReq);
        expect(first.status).toBe(200);
        expect((yield* SubscriptionRef.get(admission.snapshot)).operations[0]).toMatchObject({
          requestedBytes: GiB + 512 * 1024 ** 2,
          estimatedBytes: GiB + 512 * 1024 ** 2,
          linuxHardLimitBytes: GiB,
        });
        expect([...memoryMax.values()]).toContain(String(GiB));
        policy = {
          ...policy,
          heavyMemoryEstimateBytes: 512 * 1024 ** 2,
          linuxOperationLimitBytes: 2 * GiB,
        };
        const firstIdentity = { ...firstReq, epoch: first.epoch, operationId: first.operationId! };
        expect((yield* admission.handle({ ...firstIdentity, action: "launch" })).status).toBe(200);
        expect(
          (yield* admission.handle({ ...firstIdentity, action: "confirm", pid: 4242 })).status,
        ).toBe(200);
        expect((yield* SubscriptionRef.get(admission.snapshot)).operations[0]).toMatchObject({
          phase: "running",
          containment: "verified",
          linuxHardLimitBytes: GiB,
        });
        const secondReq = request("second");
        const second = yield* admission.handle(secondReq);
        expect(second.status).toBe(202);
        expect((yield* SubscriptionRef.get(admission.snapshot)).operations[1]).toMatchObject({
          requestedBytes: 512 * 1024 ** 2,
          estimatedBytes: 512 * 1024 ** 2,
          linuxHardLimitBytes: 2 * GiB,
          phase: "waiting",
        });
        policy = { ...policy, heavyMemoryEstimateBytes: GiB, linuxOperationLimitBytes: GiB };
        failed = true;
        const denied = yield* admission.handle(request("third"));
        expect(denied).toMatchObject({ status: 503, reason: "admission_policy_unavailable" });
        expect((yield* SubscriptionRef.get(admission.snapshot)).heavyAdmissionFreeSlots).toBeNull();
        expect(
          (yield* admission.handle({
            ...firstReq,
            action: "finish",
            epoch: first.epoch,
            operationId: first.operationId!,
          })).status,
        ).toBe(200);
        const stalled = yield* SubscriptionRef.get(admission.snapshot);
        expect(stalled.reservedBytes).toBe(0);
        expect(stalled.operations[0]).toMatchObject({
          operationId: second.operationId,
          phase: "waiting",
          estimatedBytes: 512 * 1024 ** 2,
          linuxHardLimitBytes: 2 * GiB,
        });
        failed = false;
        // A malformed but supplied policy is not a missing settings service.
        policy = { ...policy, heavyMemoryEstimateBytes: 1 };
        expect((yield* admission.handle(request("invalid"))).status).toBe(503);
        policy = { ...policy, heavyMemoryEstimateBytes: GiB };
        expect(
          (yield* admission.handle({
            ...secondReq,
            epoch: second.epoch,
            operationId: second.operationId!,
          })).status,
        ).toBe(200);
        const resumed = yield* SubscriptionRef.get(admission.snapshot);
        expect(resumed.reservedBytes).toBe(512 * 1024 ** 2);
        expect(resumed.operations[0]).toMatchObject({
          requestedBytes: 512 * 1024 ** 2,
          estimatedBytes: 512 * 1024 ** 2,
          linuxHardLimitBytes: 2 * GiB,
          phase: "reserved",
        });
        expect([...memoryMax.values()]).toContain(String(2 * GiB));
        expect(
          (yield* admission.handle({
            ...secondReq,
            action: "finish",
            epoch: second.epoch,
            operationId: second.operationId!,
          })).status,
        ).toBe(200);
        expect((yield* SubscriptionRef.get(admission.snapshot)).reservedBytes).toBe(0);
      }).pipe(Effect.provide(harness.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "admits concurrent Linux estimates under trusted headroom while independently enforcing the larger hard cap",
  () =>
    Effect.gen(function* () {
      const estimate = 512 * 1024 ** 2;
      const cap = 4 * GiB;
      const memoryMax = new Map<string, string>();
      const pidCwdMap = new Map<number, string>();
      let drainBehavior = { empty: true, oomKilled: false };
      const harness = yield* makeScenarioHarness({
        initialSample: makeSample({
          availableMemoryBytes: 2 * GiB,
          guestHeadroomBytes: 2 * GiB,
          memoryDomains: [
            { path: workloadControlGroup, limitBytes: 6 * GiB, headroomBytes: 2 * GiB },
          ],
        }),
        fsOptions: { memoryMaxByDir: memoryMax, procCwdByPid: pidCwdMap },
        drainScope: () => Effect.sync(() => drainBehavior),
        readSettings: Effect.succeed({
          ...DEFAULT_SERVER_SETTINGS,
          resourceAdmission: {
            ...DEFAULT_SERVER_SETTINGS.resourceAdmission,
            safetyWatermarkBytes: estimate,
            heavyMemoryEstimateBytes: estimate,
            linuxOperationLimitBytes: cap,
            maxConcurrentHeavy: 4,
          },
        }),
      });
      pidCwdMap.set(4242, harness.projAlphaDir);
      yield* Effect.gen(function* () {
        const admission = yield* PhysicalResourceAdmission;
        const requests: ResourceRequest[] = Array.from({ length: 4 }, (_, index) => ({
          action: "reserve",
          workload: { kind: "build" },
          cwd: harness.projAlphaDir,
          runId: `run:independent:${index}`,
          sessionId: `session:independent:${index}`,
          operationId: `request:independent:${index}`,
        }));
        const decisions = yield* Effect.forEach(requests, (request) => admission.handle(request), {
          concurrency: "unbounded",
        });
        expect(decisions.filter((decision) => decision.status === 200)).toHaveLength(3);
        expect(decisions.filter((decision) => decision.status === 202)).toHaveLength(1);

        const snapshot = yield* SubscriptionRef.get(admission.snapshot);
        const first = snapshot.operations[0]!;
        const waiting = snapshot.operations.find((op) => op.phase === "waiting")!;
        expect(snapshot.availableBytes).toBe(2 * GiB);
        expect(snapshot.reservedBytes).toBe(3 * estimate);
        expect(snapshot.heavyAdmissionFreeSlots).toBe(1);
        expect(waiting.waitReason).toBe("pressure");
        expect(
          snapshot.operations.every(
            (op) =>
              op.requestedBytes === estimate &&
              op.estimatedBytes === estimate &&
              op.linuxHardLimitBytes === cap,
          ),
        ).toBe(true);
        expect([...memoryMax.values()]).toEqual([String(cap), String(cap), String(cap)]);

        const byRun = (runId: string) => requests.find((request) => request.runId === runId)!;
        const identity = (op: typeof first) => ({
          ...byRun(op.runId),
          epoch: snapshot.epoch,
          operationId: op.operationId,
        });
        const firstRequest = identity(first);
        expect((yield* admission.handle({ ...firstRequest, action: "launch" })).status).toBe(200);
        // The fixture verifies actual scope membership/cwd and the pinned memory.max
        // via the same Linux scope methods; it does not launch a real heavy process.
        expect(
          (yield* admission.handle({ ...firstRequest, action: "confirm", pid: 4242 })).status,
        ).toBe(200);
        expect((yield* SubscriptionRef.get(admission.snapshot)).operations[0]).toMatchObject({
          operationId: first.operationId,
          phase: "running",
          containment: "verified",
          requestedBytes: estimate,
          linuxHardLimitBytes: cap,
        });

        // A failed drain must keep its estimate charged and must not wake the waiter.
        drainBehavior = { empty: false, oomKilled: false };
        expect(yield* admission.handle({ ...firstRequest, action: "finish" })).toMatchObject({
          status: 409,
          reason: "cleanup_unknown",
        });
        const quarantined = yield* SubscriptionRef.get(admission.snapshot);
        expect(quarantined.reservedBytes).toBe(3 * estimate);
        expect(quarantined.operations[0]?.phase).toBe("cleanup_unknown");
        expect(
          quarantined.operations.find((op) => op.operationId === waiting.operationId)?.phase,
        ).toBe("waiting");

        drainBehavior = { empty: true, oomKilled: false };
        expect((yield* admission.handle({ ...firstRequest, action: "finish" })).status).toBe(200);
        const promoted = yield* SubscriptionRef.get(admission.snapshot);
        expect(promoted.reservedBytes).toBe(3 * estimate);
        expect(
          promoted.operations.find((op) => op.operationId === waiting.operationId),
        ).toMatchObject({
          phase: "reserved",
          waitReason: null,
          requestedBytes: estimate,
          linuxHardLimitBytes: cap,
        });
        expect([...memoryMax.values()]).toEqual([
          String(cap),
          String(cap),
          String(cap),
          String(cap),
        ]);
        for (const op of promoted.operations)
          expect((yield* admission.handle({ ...identity(op), action: "finish" })).status).toBe(200);
        const settled = yield* SubscriptionRef.get(admission.snapshot);
        expect(settled.reservedBytes).toBe(0);
        expect(settled.operations).toEqual([]);
      }).pipe(Effect.provide(harness.serviceLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
);
