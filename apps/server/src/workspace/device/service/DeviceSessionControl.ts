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
  const inflight = new Map<string, Set<Deferred.Deferred<never, DeviceControlInterrupted>>>();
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

  const take = Effect.fn("DeviceSessionControl.take")(function* (input: {
    readonly viewerId: string;
    readonly deviceId: string;
    readonly hostId?: string | undefined;
  }) {
    const seized = yield* Effect.sync(() => {
      const current = slots.get(input.deviceId);
      if (
        current?.controllerId !== null &&
        current?.controllerId !== undefined &&
        current.controllerId !== input.viewerId
      ) {
        return { _tag: "occupied" as const };
      }
      if (current?.controllerId === input.viewerId) return { _tag: "same" as const };
      slots.set(input.deviceId, {
        controllerId: input.viewerId,
        ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
        epoch: (current?.epoch ?? 0) + 1,
      });
      const gates = [...(inflight.get(input.deviceId) ?? [])];
      inflight.delete(input.deviceId);
      return { _tag: "taken" as const, gates };
    });
    if (seized._tag === "occupied") {
      return yield* new DeviceControlInterrupted({ deviceId: input.deviceId, reason: "occupied" });
    }
    if (seized._tag === "same") return snapshot();
    yield* Effect.forEach(
      seized.gates,
      (gate) =>
        Deferred.fail(
          gate,
          new DeviceControlInterrupted({ deviceId: input.deviceId, reason: "human-takeover" }),
        ).pipe(Effect.ignore),
      { discard: true },
    );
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
    const gate = yield* Effect.sync(() => {
      const owner = slots.get(deviceId)?.controllerId;
      if (owner !== undefined && owner !== null) return undefined;
      const created = Deferred.makeUnsafe<never, DeviceControlInterrupted>();
      const gates = inflight.get(deviceId) ?? new Set();
      gates.add(created);
      inflight.set(deviceId, gates);
      return created;
    });
    if (gate === undefined) {
      return yield* new DeviceControlInterrupted({ deviceId, reason: "human-takeover" });
    }
    return yield* effect.pipe(
      Effect.raceFirst(Deferred.await(gate)),
      Effect.ensuring(
        Effect.sync(() => {
          const gates = inflight.get(deviceId);
          gates?.delete(gate);
          if (gates !== undefined && gates.size === 0) inflight.delete(deviceId);
        }),
      ),
    );
  });

  return { take, release, runAgent, snapshot, changes: Stream.fromPubSub(changes) };
});
