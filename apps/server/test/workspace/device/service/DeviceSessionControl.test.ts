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
        "phone",
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          return yield* Effect.never;
        }),
      ),
    );
    yield* Deferred.await(started);
    const taken = yield* control.take({ viewerId: "person", deviceId: "phone" });
    expect(taken.devices).toEqual([
      { deviceId: "phone", controllerId: "person", epoch: 1 },
    ]);
    const interrupted = yield* Fiber.join(fiber).pipe(Effect.flip);
    expect(interrupted).toBeInstanceOf(DeviceControlInterrupted);
    expect(interrupted.reason).toBe("human-takeover");
    const blocked = yield* control.runAgent("phone", Effect.void).pipe(Effect.flip);
    expect(blocked.reason).toBe("human-takeover");
    const occupied = yield* control.take({ viewerId: "other", deviceId: "phone" }).pipe(Effect.flip);
    expect(occupied.reason).toBe("occupied");
    yield* control.release({ viewerId: "person", deviceId: "phone" });
    expect(yield* control.runAgent("phone", Effect.succeed("ok"))).toBe("ok");
  }),
);

const holdUntilTake = (control: DeviceSessionControl, deviceId: string, entered: Deferred.Deferred<void>) =>
  control.runAgent(
    deviceId,
    Effect.gen(function* () {
      yield* Deferred.succeed(entered, undefined);
      return yield* Effect.never;
    }),
  );

type DeviceSessionControl = Effect.Effect.Success<typeof makeDeviceSessionControl>;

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
    yield* control.take({ viewerId: "viewer-1", deviceId: "device-1" });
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
    const second = yield* Effect.forkChild(control.runAgent("device-1", Effect.void));
    expect(yield* joinOrTimeout(second)).toMatchObject({ _tag: "Success" });
    yield* control.take({ viewerId: "viewer-1", deviceId: "device-1" });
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
    const running = yield* Effect.forkChild(control.runAgent("device-1", Effect.never));
    yield* Effect.promise(() => Promise.resolve());
    yield* control.take({ viewerId: "viewer-1", deviceId: "device-1" });
    const outcome = yield* joinOrTimeout(running);
    expect(outcome).not.toBe("timed-out");
    if (outcome !== "timed-out" && outcome._tag === "Failure") {
      expect(Cause.squash(outcome.cause)).toMatchObject({ reason: "human-takeover" });
    }
  }),
);
