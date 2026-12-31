import {
  ResourceAdmissionSettings,
  DEFAULT_RESOURCE_ADMISSION_SETTINGS,
} from "@exodus/contracts/host";
import * as HostProcess from "@exodus/shared/HostProcess";
import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Path from "effect/Path";

import {
  HOST_RESOURCE_MAX_STALENESS_MS,
  HostResources,
  toHostResourcesSnapshot,
  type ResourceSample,
} from "../../../src/host/perception/telemetry/HostResources.ts";
import {
  classifyAuthorizedOperation,
  decideReservation,
  layer as physicalResourceAdmissionLayer,
  PhysicalResourceAdmission,
  type ResourceRequest,
} from "../../../src/host/admission/resourceAdmission.ts";
import { makeTestAdmission, layerNativeTestScope } from "./resourceAdmission.testkit.ts";
import { LinuxOperationScope } from "../../../src/platform/process/scope/agentScope.ts";
import {
  linuxOperationScope,
  workloadControlGroup,
} from "../../../src/platform/process/scope/linuxOperationScope.ts";

const decodeSyncResourceAdmissionSettings = Schema.decodeSync(ResourceAdmissionSettings);

const GiB = 1024 ** 3;
const sample: ResourceSample = {
  sampledAt: 0,
  epoch: "sampler",
  revision: 1,
  freshness: "fresh",
  cpuCount: 2,
  cpuUtilization: null,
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
};

it("only bypasses a heavy permit for explicitly bounded reads", () => {
  assert.equal(classifyAuthorizedOperation({ kind: "bounded_read", maxBytes: 1024 }), "light");
  assert.equal(classifyAuthorizedOperation({ kind: "bounded_read", maxBytes: Infinity }), "heavy");
  assert.equal(classifyAuthorizedOperation({ kind: "shell" }), "heavy");
});

it("checks sample epoch, age, containment, every ancestor and outstanding charges", () => {
  const request = {
    sample,
    epoch: sample.epoch,
    requested: GiB,
    reserved: 0,
    contained: true,
    now: 0,
  };
  assert.equal(decideReservation(request), "reserve");
  assert.equal(decideReservation({ ...request, epoch: "old" }), "stale");
  assert.equal(decideReservation({ ...request, now: HOST_RESOURCE_MAX_STALENESS_MS }), "reserve");
  assert.equal(decideReservation({ ...request, now: HOST_RESOURCE_MAX_STALENESS_MS + 1 }), "stale");
  assert.equal(decideReservation({ ...request, now: -1 }), "stale");
  assert.equal(decideReservation({ ...request, contained: false }), "containment");
  assert.equal(decideReservation({ ...request, reserved: GiB }), "slot");
  assert.equal(decideReservation({ ...request, requested: 5 * GiB }), "impossible");
  const domain = { path: "/ancestor", limitBytes: 6 * GiB, headroomBytes: GiB };
  assert.equal(
    decideReservation({ ...request, sample: { ...sample, memoryDomains: [domain] } }),
    "pressure",
  );
  assert.equal(
    decideReservation({
      ...request,
      sample: { ...sample, memoryDomains: [{ ...domain, headroomBytes: null }] },
    }),
    "containment",
  );
  assert.equal(
    decideReservation({
      ...request,
      native: true,
      sample: { ...sample, guestTotalBytes: null, guestHeadroomBytes: null, memoryDomains: [] },
    }),
    "reserve",
  );
});

it("admits a second heavy slot when the configured limit allows it", () => {
  const request = {
    sample,
    epoch: sample.epoch,
    requested: GiB,
    reserved: 0,
    contained: true,
    now: 0,
    activeHeavy: 1,
    policy: {
      ...DEFAULT_RESOURCE_ADMISSION_SETTINGS,
      safetyWatermarkBytes: 2 * GiB,
      maxConcurrentHeavy: 2,
      maxQueue: 32,
    },
  };
  assert.equal(decideReservation(request), "reserve");
  assert.equal(decideReservation({ ...request, activeHeavy: 2 }), "slot");
  assert.equal(
    decideReservation({ ...request, policy: { ...request.policy, maxQueue: 0 } }),
    "slot",
  );
  assert.equal(
    decideReservation({
      ...request,
      activeHeavy: 0,
      requested: 2 * GiB,
      policy: {
        ...DEFAULT_RESOURCE_ADMISSION_SETTINGS,
        safetyWatermarkBytes: 5 * GiB,
        maxConcurrentHeavy: 1,
        maxQueue: 32,
      },
    }),
    "impossible",
  );
  assert.throws(() =>
    decodeSyncResourceAdmissionSettings({
      safetyWatermarkBytes: 0,
      maxConcurrentHeavy: 1,
      maxQueue: 32,
    }),
  );
  assert.throws(() =>
    decodeSyncResourceAdmissionSettings({
      safetyWatermarkBytes: 2 * GiB,
      maxConcurrentHeavy: 0,
      maxQueue: 32,
    }),
  );
});

it.effect("fences a competing owner and a cancelled launch, and promotes the FIFO waiter", () =>
  Effect.gen(function* () {
    let locked = false;
    const acquire = () => {
      if (locked) return Promise.resolve(null);
      locked = true;
      return Promise.resolve({
        close: async () => {
          locked = false;
        },
      });
    };
    const first = yield* makeTestAdmission(acquire, () =>
      Effect.succeed({ empty: true, oomKilled: false }),
    );
    const second = yield* makeTestAdmission(acquire);
    const req: ResourceRequest = {
      action: "reserve",
      workload: { kind: "shell" },
      cwd: "/work",
      runId: "run",
      sessionId: "session",
      operationId: "first",
    };
    assert.equal((yield* second.handle(req)).status, 503);
    const acquired = yield* first.handle(req);
    assert.equal(acquired.status, 200);
    const waiter = { ...req, operationId: "next" };
    const waited = yield* first.handle(waiter);
    assert.equal(waited.status, 202);
    const held = { ...req, operationId: acquired.operationId! };
    assert.equal((yield* first.handle({ ...held, epoch: "old", action: "finish" })).status, 409);
    assert.equal(
      (yield* first.handle({ ...held, epoch: acquired.epoch, action: "finish" })).status,
      200,
    );
    assert.equal(
      (yield* first.handle({ ...held, epoch: acquired.epoch, action: "launch" })).status,
      409,
    );
    assert.equal(
      (yield* first.handle({ ...waiter, operationId: waited.operationId!, epoch: acquired.epoch }))
        .status,
      200,
    );
    assert.equal((yield* SubscriptionRef.get(first.snapshot)).reservedBytes, GiB);
  }).pipe(
    Effect.provideService(HostResources, {
      read: Effect.succeed(toHostResourcesSnapshot(sample)),
      perception: {
        epoch: sample.epoch,
        latest: Effect.succeed(sample),
        refresh: Effect.succeed(sample),
        history: Effect.succeed([sample]),
        setHeavyActivity: () => Effect.void,
      },
    }),
    Effect.provide(
      Layer.merge(
        FileSystem.layerNoop({
          exists: () => Effect.succeed(true),
          readDirectory: () => Effect.succeed([]),
          makeDirectory: () => Effect.void,
          writeFileString: () => Effect.void,
          readFileString: (file) =>
            Effect.succeed(file.endsWith("/memory.max") ? String(GiB) : "memory"),
        }),
        Path.layer,
      ),
    ),
    Effect.scoped,
  ),
);

it.effect("quarantines a surviving prior scope until its empty drain is verified", () =>
  Effect.gen(function* () {
    let evacuated = false;
    const broker = yield* makeTestAdmission(
      async () => ({ close: async () => {} }),
      (_directory, terminate) =>
        Effect.succeed({ empty: terminate !== false || evacuated, oomKilled: null }),
    );
    const initial = yield* SubscriptionRef.get(broker.snapshot);
    assert.equal(initial.reservedBytes, GiB);
    assert.equal(initial.operations[0]?.phase, "cleanup_unknown");
    assert.deepEqual(
      initial.notices.map(({ phase, reason }) => ({ phase, reason })),
      [{ phase: "cleanup_unknown", reason: "unverified_drain" }],
    );
    assert.equal(
      (yield* broker.handle({
        action: "finish",
        workload: { kind: "shell" },
        cwd: "/work",
        operationId: initial.operations[0]!.operationId,
        sessionId: "",
        runId: "",
        epoch: "prior",
      })).status,
      409,
    );
    const request = {
      action: "reserve",
      workload: { kind: "shell" },
      cwd: "/work",
      operationId: "new",
      sessionId: "session",
      runId: "run",
    } as const;
    const wait = yield* broker.handle(request);
    assert.equal(wait.status, 202);
    // Repeated failed re-drain keeps cleanup_unknown without duplicating notices.
    assert.isTrue(yield* broker.reconcileStartup());
    assert.equal(
      (yield* SubscriptionRef.get(broker.snapshot)).notices.filter(
        (n) => n.reason === "unverified_drain",
      ).length,
      1,
    );
    evacuated = true;
    // Startup reconciliation drains cleanup_unknown and immediately promotes waiting operations.
    assert.isTrue(yield* broker.reconcileStartup());
    const afterDrain = yield* SubscriptionRef.get(broker.snapshot);
    assert.equal(afterDrain.operations[0]?.operationId, wait.operationId);
    assert.equal(afterDrain.operations[0]?.phase, "reserved");
    assert.isTrue(
      afterDrain.notices.some((n) => n.phase === "reserved" && n.reason === "wait_recovered"),
    );
    const admitted = yield* broker.handle({
      ...request,
      operationId: wait.operationId!,
      epoch: wait.epoch,
    });
    assert.equal(admitted.status, 200);
    assert.equal((yield* SubscriptionRef.get(broker.snapshot)).operations.length, 1);
  }).pipe(
    Effect.provideService(HostResources, {
      read: Effect.succeed(toHostResourcesSnapshot(sample)),
      perception: {
        epoch: sample.epoch,
        latest: Effect.succeed(sample),
        refresh: Effect.succeed(sample),
        history: Effect.succeed([sample]),
        setHeavyActivity: () => Effect.void,
      },
    }),
    Effect.provide(
      Layer.merge(
        FileSystem.layerNoop({
          exists: () => Effect.succeed(true),
          readDirectory: (path) =>
            Effect.succeed(
              path.endsWith("/user.slice")
                ? ["user-1000.slice"]
                : ["operation-01234567-1234-4321-8123-123456789abc"],
            ),
          readFileString: (path) =>
            Effect.succeed(path.endsWith("/memory.max") ? String(GiB) : "memory"),
          makeDirectory: () => Effect.void,
          writeFileString: () => Effect.void,
        }),
        Path.layer,
      ),
    ),
    Effect.scoped,
  ),
);

it.effect.each(["win32", "darwin"] as const)(
  "uses native resource admission on %s through the production layer without invoking Linux operations",
  (platform) =>
    Effect.gen(function* () {
      const linuxCalls: string[] = [];
      const nativeSample: ResourceSample = {
        ...sample,
        guestTotalBytes: null,
        guestHeadroomBytes: null,
        memoryDomains: [],
      };
      const serviceLayer = physicalResourceAdmissionLayer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, platform),
            layerNativeTestScope,
            Layer.succeed(LinuxOperationScope, {
              ...linuxOperationScope,
              lockPhysicalDomain: async () => {
                linuxCalls.push("lock");
                return null;
              },
            }),
            Layer.succeed(HostResources, {
              read: Effect.succeed(toHostResourcesSnapshot(nativeSample)),
              perception: {
                epoch: nativeSample.epoch,
                latest: Effect.succeed(nativeSample),
                refresh: Effect.succeed(nativeSample),
                history: Effect.succeed([nativeSample]),
                setHeavyActivity: () => Effect.void,
              },
            }),
            FileSystem.layerNoop({
              realPath: (target) => Effect.succeed(target),
            }),
            Path.layer,
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const broker = yield* PhysicalResourceAdmission;
        assert.isTrue(yield* broker.reconcileStartup());
        const initial = yield* SubscriptionRef.get(broker.snapshot);
        assert.deepEqual(initial.operations, []);
        assert.equal(initial.reservedBytes, 0);
        assert.equal(initial.heavyAdmissionFreeSlots, 1);

        const light = yield* broker.handle({
          cwd: "/work",
          workload: { kind: "bounded_read", maxBytes: 1024 },
          action: "reserve",
          operationId: "light-1",
          sessionId: "session",
          runId: "run",
        });
        assert.equal(light.status, 204);
        assert.equal(light.reason, "bounded_read");

        const heavyBase: ResourceRequest = {
          cwd: "/work",
          workload: { kind: "shell" },
          action: "reserve",
          operationId: "heavy-1",
          sessionId: "session",
          runId: "run",
        };
        const reserved = yield* broker.handle(heavyBase);
        assert.equal(reserved.status, 200);
        assert.equal(reserved.reason, "reserved");
        assert.isDefined(reserved.operationId);

        const leased = {
          ...heavyBase,
          epoch: reserved.epoch,
          operationId: reserved.operationId!,
        };
        const launched = yield* broker.handle({ ...leased, action: "launch" });
        assert.equal(launched.status, 200);
        assert.equal(launched.reason, "launching");
        assert.isTrue(launched.directory?.startsWith("native-"));
        assert.isTrue(launched.native);

        const confirmed = yield* broker.handle({ ...leased, action: "confirm" });
        assert.equal(confirmed.status, 200);
        assert.equal(confirmed.reason, "running");

        const active = yield* SubscriptionRef.get(broker.snapshot);
        assert.equal(active.operations.length, 1);
        assert.equal(active.operations[0]?.phase, "running");
        assert.equal(active.operations[0]?.containment, "unknown");
        assert.equal(active.reservedBytes, GiB);
        assert.equal(active.heavyAdmissionFreeSlots, 0);

        const finished = yield* broker.handle({ ...leased, action: "finish" });
        assert.equal(finished.status, 200);
        assert.equal(finished.reason, "released");

        const released = yield* SubscriptionRef.get(broker.snapshot);
        assert.deepEqual(released.operations, []);
        assert.equal(released.reservedBytes, 0);
        assert.equal(released.heavyAdmissionFreeSlots, 1);

        // Native confirm rejects a mismatched cwd and releases the lease.
        const second = yield* broker.handle({ ...heavyBase, operationId: "heavy-2" });
        assert.equal(second.status, 200);
        const secondLease = {
          ...heavyBase,
          epoch: second.epoch,
          operationId: second.operationId!,
        };
        const secondLaunch = yield* broker.handle({ ...secondLease, action: "launch" });
        assert.equal(secondLaunch.status, 200);
        assert.isTrue(secondLaunch.native);
        const mismatched = yield* broker.handle({
          ...secondLease,
          cwd: "/other",
          action: "confirm",
        });
        assert.equal(mismatched.status, 409);
        assert.equal(mismatched.reason, "membership_unverified");
        const afterMismatch = yield* SubscriptionRef.get(broker.snapshot);
        assert.deepEqual(afterMismatch.operations, []);
        assert.equal(afterMismatch.reservedBytes, 0);
        assert.equal(afterMismatch.heavyAdmissionFreeSlots, 1);

        // Native confirm rejects a pid argument and releases the lease.
        const third = yield* broker.handle({ ...heavyBase, operationId: "heavy-3" });
        assert.equal(third.status, 200);
        const thirdLease = {
          ...heavyBase,
          epoch: third.epoch,
          operationId: third.operationId!,
        };
        const thirdLaunch = yield* broker.handle({ ...thirdLease, action: "launch" });
        assert.equal(thirdLaunch.status, 200);
        assert.isTrue(thirdLaunch.native);
        const pidRejected = yield* broker.handle({
          ...thirdLease,
          action: "confirm",
          pid: 4242,
        });
        assert.equal(pidRejected.status, 409);
        assert.equal(pidRejected.reason, "membership_unverified");
        const afterPidReject = yield* SubscriptionRef.get(broker.snapshot);
        assert.deepEqual(afterPidReject.operations, []);
        assert.equal(afterPidReject.reservedBytes, 0);
        assert.equal(afterPidReject.heavyAdmissionFreeSlots, 1);
      }).pipe(Effect.provide(serviceLayer));

      assert.deepEqual(linuxCalls, []);
    }),
);

it.effect(
  "rejects heavy admission on unsupported platforms through the production layer while keeping bounded reads open",
  () =>
    Effect.gen(function* () {
      const linuxCalls: string[] = [];
      const serviceLayer = physicalResourceAdmissionLayer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, "freebsd" as NodeJS.Platform),
            Layer.succeed(LinuxOperationScope, {
              ...linuxOperationScope,
              lockPhysicalDomain: async () => {
                linuxCalls.push("lock");
                return null;
              },
            }),
            Layer.succeed(HostResources, {
              read: Effect.succeed(toHostResourcesSnapshot(sample)),
              perception: {
                epoch: sample.epoch,
                latest: Effect.succeed(sample),
                refresh: Effect.succeed(sample),
                history: Effect.succeed([sample]),
                setHeavyActivity: () => Effect.void,
              },
            }),
            FileSystem.layerNoop({}),
            Path.layer,
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const broker = yield* PhysicalResourceAdmission;
        assert.isFalse(yield* broker.reconcileStartup());
        const snap = yield* SubscriptionRef.get(broker.snapshot);
        assert.deepEqual(snap.operations, []);
        assert.equal(snap.reservedBytes, 0);
        assert.isNull(snap.heavyAdmissionFreeSlots);

        const light = yield* broker.handle({
          cwd: "/work",
          workload: { kind: "bounded_read", maxBytes: 1024 },
          action: "reserve",
          operationId: "light-1",
          sessionId: "session",
          runId: "run",
        });
        assert.equal(light.status, 204);
        assert.equal(light.reason, "bounded_read");

        const heavyBase: ResourceRequest = {
          cwd: "/work",
          workload: { kind: "shell" },
          action: "reserve",
          operationId: "heavy-1",
          sessionId: "session",
          runId: "run",
        };
        const reserved = yield* broker.handle(heavyBase);
        assert.equal(reserved.status, 503);
        assert.equal(reserved.reason, "containment_unavailable");

        for (const action of ["launch", "confirm", "renew", "finish"] as const) {
          const denied = yield* broker.handle({
            ...heavyBase,
            action,
            epoch: snap.epoch,
            ...(action === "confirm" ? { pid: 4242 } : {}),
          });
          assert.equal(denied.status, 503);
          assert.equal(denied.reason, "containment_unavailable");
        }
      }).pipe(Effect.provide(serviceLayer));

      assert.deepEqual(linuxCalls, []);
    }),
);

it.effect(
  "preserves Linux admission, membership verification, and verified vs unverified drain through the production layer",
  () =>
    Effect.gen(function* () {
      let lockAcquires = 0;
      let lockClosed = false;
      let drainEmpty = true;
      let activeDirectory = "";
      const createdDirs = new Set<string>();
      const writtenFiles = new Map<string, string>();
      const drainCalls: Array<readonly [string, boolean | undefined]> = [];

      const linuxSample: ResourceSample = {
        ...sample,
        memoryDomains: [
          { path: workloadControlGroup, limitBytes: 6 * GiB, headroomBytes: 4 * GiB },
        ],
      };
      const serviceLayer = physicalResourceAdmissionLayer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, "linux"),
            Layer.succeed(LinuxOperationScope, {
              ...linuxOperationScope,
              lockPhysicalDomain: async () => {
                lockAcquires += 1;
                return {
                  close: async () => {
                    lockClosed = true;
                  },
                };
              },
              drainOperationScope: (directory, terminate) =>
                Effect.sync(() => {
                  drainCalls.push([directory, terminate]);
                  return drainEmpty
                    ? { empty: true, oomKilled: false }
                    : { empty: false, oomKilled: null };
                }),
            }),
            Layer.succeed(HostResources, {
              read: Effect.succeed(toHostResourcesSnapshot(linuxSample)),
              perception: {
                epoch: linuxSample.epoch,
                latest: Effect.succeed(linuxSample),
                refresh: Effect.succeed(linuxSample),
                history: Effect.succeed([linuxSample]),
                setHeavyActivity: () => Effect.void,
              },
            }),
            FileSystem.layerNoop({
              exists: (target) =>
                Effect.succeed(
                  target === "/usr/bin/bwrap" ||
                    target === workloadControlGroup ||
                    createdDirs.has(target),
                ),
              readDirectory: () => Effect.succeed([]),
              makeDirectory: (target) =>
                Effect.sync(() => {
                  createdDirs.add(target);
                  activeDirectory = target;
                }),
              writeFileString: (target, data) =>
                Effect.sync(() => {
                  writtenFiles.set(target, data);
                }),
              readFileString: (target) => {
                if (target === `${workloadControlGroup}/cgroup.subtree_control`) {
                  return Effect.succeed("memory");
                }
                if (target.endsWith("/memory.max")) {
                  return Effect.succeed(writtenFiles.get(target) ?? "");
                }
                if (target.endsWith("/cgroup.procs")) {
                  return Effect.succeed("4242\n");
                }
                if (target === "/proc/4242/cgroup") {
                  return Effect.succeed(`0::${activeDirectory.slice("/sys/fs/cgroup".length)}\n`);
                }
                return Effect.succeed("");
              },
              realPath: (target) =>
                Effect.succeed(
                  target === "/proc/4242/cwd" || target === "/work" ? "/work" : target,
                ),
            }),
            Path.layer,
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const broker = yield* PhysicalResourceAdmission;
        assert.isTrue(yield* broker.reconcileStartup());
        assert.equal(lockAcquires, 1);
        assert.equal((yield* SubscriptionRef.get(broker.snapshot)).heavyAdmissionFreeSlots, 1);

        const baseRequest: ResourceRequest = {
          cwd: "/work",
          workload: { kind: "shell" },
          action: "reserve",
          operationId: "first",
          sessionId: "session",
          runId: "run",
        };
        const reserved = yield* broker.handle(baseRequest);
        assert.equal(reserved.status, 200);
        const leased = {
          ...baseRequest,
          epoch: reserved.epoch,
          operationId: reserved.operationId!,
        };
        const launched = yield* broker.handle({ ...leased, action: "launch" });
        assert.equal(launched.status, 200);
        assert.isTrue(launched.directory?.startsWith(`${workloadControlGroup}/operation-`));

        const confirmed = yield* broker.handle({ ...leased, action: "confirm", pid: 4242 });
        assert.equal(confirmed.status, 200);
        assert.equal(confirmed.reason, "running");

        const finished = yield* broker.handle({ ...leased, action: "finish" });
        assert.equal(finished.status, 200);
        assert.equal(finished.reason, "released");
        assert.deepEqual(drainCalls, [[launched.directory!, true]]);
        const afterRelease = yield* SubscriptionRef.get(broker.snapshot);
        assert.equal(afterRelease.reservedBytes, 0);
        assert.equal(afterRelease.heavyAdmissionFreeSlots, 1);

        // An unverified drain keeps the scope quarantined and capacity charged.
        drainEmpty = false;
        const second = yield* broker.handle({ ...baseRequest, operationId: "second" });
        assert.equal(second.status, 200);
        const secondLease = {
          ...baseRequest,
          epoch: second.epoch,
          operationId: second.operationId!,
        };
        const secondLaunch = yield* broker.handle({ ...secondLease, action: "launch" });
        assert.equal(secondLaunch.status, 200);
        assert.equal(
          (yield* broker.handle({ ...secondLease, action: "confirm", pid: 4242 })).status,
          200,
        );
        const stuck = yield* broker.handle({ ...secondLease, action: "finish" });
        assert.equal(stuck.status, 409);
        assert.equal(stuck.reason, "cleanup_unknown");
        const quarantined = yield* SubscriptionRef.get(broker.snapshot);
        assert.equal(quarantined.reservedBytes, GiB);
        assert.equal(quarantined.heavyAdmissionFreeSlots, 0);
        assert.equal(quarantined.operations[0]?.phase, "cleanup_unknown");
      }).pipe(Effect.provide(serviceLayer));

      assert.isTrue(lockClosed);
    }),
);
