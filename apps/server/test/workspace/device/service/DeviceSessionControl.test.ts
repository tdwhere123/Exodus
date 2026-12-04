import { expect, it } from "@effect/vitest";
import { DeviceControlInterrupted } from "@exodus/contracts/workspace";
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
