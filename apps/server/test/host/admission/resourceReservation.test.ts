import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  PhysicalResourceAdmission,
  type ResourceRequest,
} from "../../../src/host/admission/resourceAdmission.ts";
import { reserveHeavyOperation } from "../../../src/host/admission/resourceReservation.ts";
import { heavySlot } from "../../../src/content/conversion/FormatConversion.ts";
import { layerTestAdmission } from "./resourceAdmission.testkit.ts";

const policy = {
  heavyMemoryEstimateBytes: 1024 ** 3,
  linuxOperationLimitBytes: 1024 ** 3,
  safetyWatermarkBytes: 2 * 1024 ** 3,
  maxConcurrentHeavy: 4,
  maxQueue: 1,
};
const request = (id: string): ResourceRequest => ({
  cwd: "",
  runId: id,
  sessionId: id,
  operationId: id,
  workload: { kind: "script" },
  action: "reserve",
});

it.effect(
  "fills all four slots before applying the single-waiter limit and recovers on cancellation",
  () =>
    Effect.gen(function* () {
      const broker = yield* PhysicalResourceAdmission;
      assert.equal((yield* SubscriptionRef.get(broker.snapshot)).heavyAdmissionFreeSlots, 4);
      const permits = [];
      for (let index = 0; index < 4; index++) {
        const permit = yield* broker.handle(request(String(index)));
        assert.equal(permit.status, 200);
        permits.push(permit);
        assert.equal(
          (yield* SubscriptionRef.get(broker.snapshot)).heavyAdmissionFreeSlots,
          3 - index,
        );
      }
      const waiting = yield* broker.handle(request("wait"));
      assert.equal(waiting.status, 202);
      assert.equal((yield* broker.handle(request("overflow"))).status, 429);
      yield* broker.handle({
        ...request("0"),
        action: "finish",
        epoch: permits[0]!.epoch,
        operationId: permits[0]!.operationId!,
      });
      const admitted = yield* broker.handle({
        ...request("wait"),
        epoch: waiting.epoch,
        operationId: waiting.operationId!,
      });
      assert.equal(admitted.status, 200);
      assert.equal((yield* SubscriptionRef.get(broker.snapshot)).heavyAdmissionFreeSlots, 0);
      yield* broker.handle({
        ...request("wait"),
        action: "finish",
        epoch: waiting.epoch,
        operationId: waiting.operationId!,
      });
      assert.equal((yield* SubscriptionRef.get(broker.snapshot)).heavyAdmissionFreeSlots, 1);
    }).pipe(Effect.provide(layerTestAdmission(policy))),
);

it.effect("keeps unavailable capacity unknown and refuses conversion before work starts", () =>
  Effect.gen(function* () {
    const broker = yield* PhysicalResourceAdmission;
    assert.isNull((yield* SubscriptionRef.get(broker.snapshot)).heavyAdmissionFreeSlots);
    let started = false;
    const denied = yield* heavySlot(
      Effect.sync(() => {
        started = true;
      }),
    ).pipe(Effect.flip);
    assert.equal(denied.code, "ADMISSION_DENIED");
    assert.isFalse(started);
    assert.isEmpty((yield* SubscriptionRef.get(broker.snapshot)).operations);
  }).pipe(Effect.provide(layerTestAdmission(policy, false))),
);

it.effect(
  "conversion shares the heavy queue with sparse checkout while bounded reads and cancellation remain available",
  () =>
    Effect.gen(function* () {
      const broker = yield* PhysicalResourceAdmission;
      const started = yield* Deferred.make<void>();
      const conversion = yield* heavySlot(
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(started);
      const snapshot = yield* SubscriptionRef.get(broker.snapshot);
      assert.equal(snapshot.reservedBytes, 1024 ** 3);
      assert.equal(snapshot.heavyAdmissionFreeSlots, 0);
      const git = yield* reserveHeavyOperation(broker, {
        cwd: "",
        runId: "native:sparse-checkout",
      }).pipe(
        Effect.andThen((permit) => permit.supervise(Effect.never)),
        Effect.scoped,
        Effect.forkScoped,
      );
      yield* SubscriptionRef.changes(broker.snapshot).pipe(
        Stream.filter((snapshot) => snapshot.operations.some((op) => op.phase === "waiting")),
        Stream.runHead,
      );
      assert.equal(
        (yield* SubscriptionRef.get(broker.snapshot)).operations.filter(
          (op) => op.phase === "waiting",
        ).length,
        1,
      );
      assert.equal(
        (yield* broker.handle({
          ...request("read"),
          workload: { kind: "bounded_read", maxBytes: 1024 },
        })).status,
        204,
      );
      yield* Fiber.interrupt(conversion);
      yield* TestClock.adjust("500 millis");
      assert.equal((yield* SubscriptionRef.get(broker.snapshot)).operations[0]?.phase, "reserved");
      yield* Fiber.interrupt(git);
      assert.isEmpty((yield* SubscriptionRef.get(broker.snapshot)).operations);
      assert.equal((yield* SubscriptionRef.get(broker.snapshot)).heavyAdmissionFreeSlots, 1);
    }).pipe(Effect.scoped, Effect.provide(layerTestAdmission())),
);

it.effect("renews a host conversion reservation for work exceeding the lease", () =>
  Effect.gen(function* () {
    const broker = yield* PhysicalResourceAdmission;
    const started = yield* Deferred.make<void>();
    const conversion = yield* heavySlot(
      Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
    ).pipe(Effect.forkScoped);
    yield* Deferred.await(started);
    for (let i = 0; i < 8; i++) yield* TestClock.adjust("5 seconds");
    assert.equal((yield* SubscriptionRef.get(broker.snapshot)).operations[0]?.phase, "reserved");
    yield* Fiber.interrupt(conversion);
    assert.isEmpty((yield* SubscriptionRef.get(broker.snapshot)).operations);
  }).pipe(Effect.scoped, Effect.provide(layerTestAdmission())),
);

it.effect(
  "cancelling a queued reservation frees the waiting limit without releasing another operation",
  () =>
    Effect.gen(function* () {
      const broker = yield* PhysicalResourceAdmission;
      const holder = yield* broker.handle(request("holder"));
      assert.equal(holder.status, 200);
      const pending = yield* reserveHeavyOperation(broker, { cwd: "", runId: "cancelled" }).pipe(
        Effect.scoped,
        Effect.forkScoped,
      );
      yield* SubscriptionRef.changes(broker.snapshot).pipe(
        Stream.filter((snapshot) => snapshot.operations.some((op) => op.phase === "waiting")),
        Stream.runHead,
      );
      yield* Fiber.interrupt(pending);
      const after = yield* SubscriptionRef.get(broker.snapshot);
      assert.equal(after.operations.length, 1);
      assert.equal(after.operations[0]?.runId, "holder");
      assert.equal(after.operations[0]?.phase, "reserved");
      assert.equal((yield* broker.handle(request("replacement"))).status, 202);
    }).pipe(
      Effect.scoped,
      Effect.provide(layerTestAdmission({ ...policy, maxConcurrentHeavy: 1 })),
    ),
);
