import { expect, it } from "@effect/vitest";
import { DeviceControlInterrupted } from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { makeDeviceSessionControl } from "../../../../src/workspace/device/service/DeviceSessionControl.ts";

it.effect("lets a human preempt an in-flight agent and block the next one", () =>
  Effect.gen(function* () {
    const control = yield* makeDeviceSessionControl;
    const started = yield* Deferred.make<void>();
    const fiber = yield* Effect.forkChild(
      control.runAgent(
        "host",
        "phone",
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          return yield* Effect.never;
        }),
      ),
    );
    yield* Deferred.await(started);
    const taken = yield* control.take({ viewerId: "person", hostId: "host", deviceId: "phone" });
    expect(taken.snapshot.devices).toEqual([
      { hostId: "host", deviceId: "phone", controllerId: "person", epoch: 1 },
    ]);
    expect(taken.epoch).toBe(1);
    const interrupted = yield* Fiber.join(fiber).pipe(Effect.flip);
    expect(interrupted).toBeInstanceOf(DeviceControlInterrupted);
    expect(interrupted.reason).toBe("human-takeover");
    const blocked = yield* control.runAgent("host", "phone", Effect.void).pipe(Effect.flip);
    expect(blocked.reason).toBe("human-takeover");
    const occupied = yield* control.take({ viewerId: "other", hostId: "host", deviceId: "phone" }).pipe(Effect.flip);
    expect(occupied.reason).toBe("occupied");
    yield* control.release({ viewerId: "person", hostId: "host", deviceId: "phone" });
    expect(yield* control.runAgent("host", "phone", Effect.succeed("ok"))).toBe("ok");
  }),
);

const holdUntilTake = (control: DeviceSessionControl, deviceId: string, entered: Deferred.Deferred<void>) =>
  control.runAgent(
    "host",
    deviceId,
    Effect.gen(function* () {
      yield* Deferred.succeed(entered, undefined);
      return yield* Effect.never;
    }),
  );

type DeviceSessionControl = Effect.Effect.Success<typeof makeDeviceSessionControl>;

const untilController = (control: DeviceSessionControl, deviceId: string) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 30; attempt++) {
      if (control.snapshot().devices.some((device) => device.deviceId === deviceId && device.controllerId === "person")) {
        return;
      }
      yield* Effect.yieldNow;
    }
    expect(control.snapshot().devices[0]?.controllerId).toBe("person");
  });

const joinOrTimeout = <A, E>(fiber: Fiber.Fiber<A, E>) =>
  Effect.exit(Fiber.join(fiber)).pipe(
    Effect.timeout("2 seconds"),
    Effect.catchTag("TimeoutError", () => Effect.succeed("timed-out" as const)),
  );

it.effect("take interrupts every overlapping agent operation", () =>
  Effect.gen(function* () {
    const control = yield* makeDeviceSessionControl;
    const firstEntered = yield* Deferred.make<void>();
    const secondEntered = yield* Deferred.make<void>();
    const first = yield* Effect.forkChild(holdUntilTake(control, "device-1", firstEntered));
    const second = yield* Effect.forkChild(holdUntilTake(control, "device-1", secondEntered));
    yield* Deferred.await(firstEntered);
    yield* Deferred.await(secondEntered);
    yield* control.take({ viewerId: "viewer-1", hostId: "host", deviceId: "device-1" });
    for (const fiber of [first, second]) {
      const outcome = yield* joinOrTimeout(fiber);
      expect(outcome).not.toBe("timed-out");
      if (outcome !== "timed-out" && outcome._tag === "Failure") {
        expect(Cause.squash(outcome.cause)).toMatchObject({ reason: "human-takeover" });
      }
    }
  }),
);

it.effect("take still reaches the first agent after a later one finishes", () =>
  Effect.gen(function* () {
    const control = yield* makeDeviceSessionControl;
    const entered = yield* Deferred.make<void>();
    const first = yield* Effect.forkChild(holdUntilTake(control, "device-1", entered));
    yield* Deferred.await(entered);
    const second = yield* Effect.forkChild(control.runAgent("host", "device-1", Effect.void));
    expect(yield* joinOrTimeout(second)).toMatchObject({ _tag: "Success" });
    yield* control.take({ viewerId: "viewer-1", hostId: "host", deviceId: "device-1" });
    const outcome = yield* joinOrTimeout(first);
    expect(outcome).not.toBe("timed-out");
    if (outcome !== "timed-out" && outcome._tag === "Failure") {
      expect(Cause.squash(outcome.cause)).toMatchObject({ reason: "human-takeover" });
    }
  }),
);

it.effect("take covers an agent between the owner check and registration", () =>
  Effect.gen(function* () {
    const control = yield* makeDeviceSessionControl;
    const running = yield* Effect.forkChild(control.runAgent("host", "device-1", Effect.never));
    yield* Effect.promise(() => Promise.resolve());
    yield* control.take({ viewerId: "viewer-1", hostId: "host", deviceId: "device-1" });
    const outcome = yield* joinOrTimeout(running);
    expect(outcome).not.toBe("timed-out");
    if (outcome !== "timed-out" && outcome._tag === "Failure") {
      expect(Cause.squash(outcome.cause)).toMatchObject({ reason: "human-takeover" });
    }
  }),
);

const delayedCleanup = (
  control: DeviceSessionControl,
  deviceId: string,
  started: Deferred.Deferred<void>,
  releaseCleanup: Deferred.Deferred<void>,
  cleaned: Deferred.Deferred<void>,
) =>
  control.runAgent(
    "host",
    deviceId,
    Effect.gen(function* () {
      yield* Deferred.succeed(started, undefined);
      return yield* Effect.never;
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Deferred.await(releaseCleanup);
          yield* Deferred.succeed(cleaned, undefined);
        }),
      ),
    ),
  );

it.effect("take succeeds only after delayed agent cleanup finishes", () =>
  Effect.gen(function* () {
    const control = yield* makeDeviceSessionControl;
    const started = yield* Deferred.make<void>();
    const releaseCleanup = yield* Deferred.make<void>();
    const cleaned = yield* Deferred.make<void>();
    yield* Effect.addFinalizer(() => Deferred.succeed(releaseCleanup, undefined).pipe(Effect.ignore));
    yield* Effect.forkChild(delayedCleanup(control, "phone", started, releaseCleanup, cleaned));
    yield* Deferred.await(started);
    const takeFiber = yield* Effect.forkChild(control.take({ viewerId: "person", hostId: "host", deviceId: "phone" }));
    yield* untilController(control, "phone");
    expect(takeFiber.pollUnsafe()).toBeUndefined();
    yield* Deferred.succeed(releaseCleanup, undefined);
    yield* Deferred.await(cleaned);
    const taken = yield* Fiber.join(takeFiber);
    expect(taken.snapshot.handoff).toBeUndefined();
    expect(taken.epoch).toBe(1);
    expect(taken.snapshot.devices).toEqual([{ hostId: "host", deviceId: "phone", controllerId: "person", epoch: 1 }]);
  }),
);

it.effect("a second take by the same viewer waits for the handoff", () =>
  Effect.gen(function* () {
    const control = yield* makeDeviceSessionControl;
    const started = yield* Deferred.make<void>();
    const releaseCleanup = yield* Deferred.make<void>();
    const cleaned = yield* Deferred.make<void>();
    yield* Effect.addFinalizer(() => Deferred.succeed(releaseCleanup, undefined).pipe(Effect.ignore));
    yield* Effect.forkChild(delayedCleanup(control, "phone", started, releaseCleanup, cleaned));
    yield* Deferred.await(started);
    const first = yield* Effect.forkChild(control.take({ viewerId: "person", hostId: "host", deviceId: "phone" }));
    yield* untilController(control, "phone");
    const second = yield* Effect.forkChild(control.take({ viewerId: "person", hostId: "host", deviceId: "phone" }));
    yield* Effect.promise(() => Promise.resolve());
    expect(first.pollUnsafe()).toBeUndefined();
    expect(second.pollUnsafe()).toBeUndefined();
    yield* Deferred.succeed(releaseCleanup, undefined);
    yield* Deferred.await(cleaned);
    const taken = yield* Fiber.join(first);
    const again = yield* Fiber.join(second);
    expect(taken.snapshot.handoff).toBeUndefined();
    expect(again.snapshot.handoff).toBeUndefined();
    expect(again.epoch).toBe(taken.epoch);
    expect(again.snapshot.devices).toEqual(taken.snapshot.devices);
  }),
);
