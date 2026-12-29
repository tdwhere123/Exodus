import { ResourceAdmissionSettings } from "@exodus/contracts/host";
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
  __testing,
  classifyAuthorizedOperation,
  decideReservation,
  type ResourceRequest,
} from "../../../src/host/admission/resourceAdmission.ts";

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
      policy: { safetyWatermarkBytes: 5 * GiB, maxConcurrentHeavy: 1, maxQueue: 32 },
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
    const first = yield* __testing.make(acquire, () =>
      Effect.succeed({ empty: true, oomKilled: false }),
    );
    const second = yield* __testing.make(acquire);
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
    const broker = yield* __testing.make(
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
