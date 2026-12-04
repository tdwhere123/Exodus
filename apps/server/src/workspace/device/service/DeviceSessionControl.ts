import type { DeviceControlSnapshot } from "@exodus/contracts/workspace";
import { DeviceControlInterrupted } from "@exodus/contracts/workspace";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

interface ControlSlot {
  controllerId: string | null;
  hostId?: string;
  epoch: number;
}

export interface DeviceSessionControl {
  readonly take: (input: {
    readonly viewerId: string;
    readonly deviceId: string;
    readonly hostId?: string | undefined;
  }) => Effect.Effect<DeviceControlSnapshot, DeviceControlInterrupted>;
  readonly release: (input: {
    readonly viewerId: string;
    readonly deviceId: string;
  }) => Effect.Effect<DeviceControlSnapshot>;
  readonly runAgent: <A, E, R>(
    deviceId: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | DeviceControlInterrupted, R>;
  readonly snapshot: () => DeviceControlSnapshot;
  readonly changes: Stream.Stream<DeviceControlSnapshot>;
}

/** One human controller per device. Observers do not call take. AI runs while the slot is empty. */
export const makeDeviceSessionControl = Effect.gen(function* () {
  const slots = new Map<string, ControlSlot>();
  const inflight = new Map<string, Deferred.Deferred<never, DeviceControlInterrupted>>();
  const changes = yield* PubSub.unbounded<DeviceControlSnapshot>();

  const snapshot = (): DeviceControlSnapshot => ({
    devices: [...slots.entries()].map(([deviceId, slot]) => ({
      deviceId,
      ...(slot.hostId === undefined ? {} : { hostId: slot.hostId }),
      controllerId: slot.controllerId,
      epoch: slot.epoch,
    })),
  });

  const publish = () => PubSub.publish(changes, snapshot());

  const failInflight = (deviceId: string) => {
    const gate = inflight.get(deviceId);
    if (gate === undefined) return Effect.void;
    return Deferred.fail(
      gate,
      new DeviceControlInterrupted({ deviceId, reason: "human-takeover" }),
    ).pipe(Effect.ignore);
  };

  const take = Effect.fn("DeviceSessionControl.take")(function* (input: {
    readonly viewerId: string;
    readonly deviceId: string;
    readonly hostId?: string | undefined;
  }) {
    const current = slots.get(input.deviceId);
    if (
      current?.controllerId !== null &&
      current?.controllerId !== undefined &&
      current.controllerId !== input.viewerId
    ) {
      return yield* new DeviceControlInterrupted({ deviceId: input.deviceId, reason: "occupied" });
    }
    if (current?.controllerId === input.viewerId) return snapshot();
    slots.set(input.deviceId, {
      controllerId: input.viewerId,
      ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
      epoch: (current?.epoch ?? 0) + 1,
    });
    yield* failInflight(input.deviceId);
    yield* publish();
    return snapshot();
  });

  const release = Effect.fn("DeviceSessionControl.release")(function* (input: {
    readonly viewerId: string;
    readonly deviceId: string;
  }) {
    const current = slots.get(input.deviceId);
    if (current?.controllerId !== input.viewerId) return snapshot();
    slots.set(input.deviceId, {
      controllerId: null,
      ...(current.hostId === undefined ? {} : { hostId: current.hostId }),
      epoch: current.epoch + 1,
    });
    yield* publish();
    return snapshot();
  });

  const runAgent = Effect.fn("DeviceSessionControl.runAgent")(function* <A, E, R>(
    deviceId: string,
    effect: Effect.Effect<A, E, R>,
  ) {
    const owner = slots.get(deviceId)?.controllerId;
    if (owner !== undefined && owner !== null) {
      return yield* new DeviceControlInterrupted({ deviceId, reason: "human-takeover" });
    }
    const gate = yield* Deferred.make<never, DeviceControlInterrupted>();
    inflight.set(deviceId, gate);
    return yield* effect.pipe(
      Effect.raceFirst(Deferred.await(gate)),
      Effect.ensuring(
        Effect.sync(() => {
          if (inflight.get(deviceId) === gate) inflight.delete(deviceId);
        }),
      ),
    );
  });

  return { take, release, runAgent, snapshot, changes: Stream.fromPubSub(changes) };
});
