import type { DeviceControlSnapshot } from "@exodus/contracts/workspace";
import { DeviceControlInterrupted } from "@exodus/contracts/workspace";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

interface ControlSlot {
  readonly hostId: string;
  readonly deviceId: string;
  controllerId: string | null;
  epoch: number;
  handoff?: "pending";
}

const controlKey = (hostId: string, deviceId: string) => JSON.stringify([hostId, deviceId]);

interface AgentOp {
  readonly gate: Deferred.Deferred<never, DeviceControlInterrupted>;
  readonly completed: Deferred.Deferred<void>;
}

/** The slot this call seized. `epoch` stays that seize even if the live slot moves while cleanup runs. */
export interface SeizedDeviceControl {
  readonly snapshot: DeviceControlSnapshot;
  readonly epoch: number;
}

export interface DeviceSessionControl {
  readonly take: (input: {
    readonly viewerId: string;
    readonly hostId: string;
    readonly deviceId: string;
  }) => Effect.Effect<SeizedDeviceControl, DeviceControlInterrupted>;
  readonly release: (input: {
    readonly viewerId: string;
    readonly hostId: string;
    readonly deviceId: string;
  }) => Effect.Effect<DeviceControlSnapshot>;
  readonly runAgent: <A, E, R>(
    hostId: string,
    deviceId: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | DeviceControlInterrupted, R>;
  /** Epoch a launcher may bind, or undefined while a human holds the device. */
  readonly agentEpoch: (device: {
    readonly hostId: string;
    readonly deviceId: string;
  }) => number | undefined;
  /** True when this epoch is still the one that admitted the bind. */
  readonly agentMayBind: (
    device: { readonly hostId: string; readonly deviceId: string },
    epoch: number,
  ) => boolean;
  readonly snapshot: () => DeviceControlSnapshot;
  readonly changes: Stream.Stream<DeviceControlSnapshot>;
  /** The next seize of this device stays pending until that seize's close is confirmed. */
  readonly armLauncherHandoff: (device: {
    readonly hostId: string;
    readonly deviceId: string;
  }) => number;
  readonly disarmLauncherHandoff: (
    device: { readonly hostId: string; readonly deviceId: string },
    token: number,
  ) => void;
  /** Applies only when `epoch` is still this device's slot. Returns whether it did. */
  readonly settleLauncherHandoff: (
    device: { readonly hostId: string; readonly deviceId: string },
    epoch: number,
    pending: boolean,
  ) => boolean;
  /** Publishes the current slots again after a launcher handoff changes. */
  readonly republish: () => Effect.Effect<void>;
}

/** One human controller per host and device. Observers do not call take. AI runs while the slot is empty. */
export const makeDeviceSessionControl = Effect.gen(function* () {
  const slots = new Map<string, ControlSlot>();
  const armTokens = new Map<string, number>();
  const launcherHandoffArmed = new Map<string, number>();
  const inflight = new Map<string, Set<AgentOp>>();
  const handoffs = new Map<string, ReadonlyArray<Deferred.Deferred<void>>>();
  const changes = yield* PubSub.unbounded<DeviceControlSnapshot>();

  const snapshot = (): DeviceControlSnapshot => ({
    devices: [...slots.values()].map((slot) => ({
      deviceId: slot.deviceId,
      hostId: slot.hostId,
      controllerId: slot.controllerId,
      epoch: slot.epoch,
      ...(slot.handoff === undefined ? {} : { handoff: slot.handoff }),
    })),
  });

  const publish = () => PubSub.publish(changes, snapshot());

  const agentEpoch = (device: {
    readonly hostId: string;
    readonly deviceId: string;
  }): number | undefined => {
    const slot = slots.get(controlKey(device.hostId, device.deviceId));
    if (slot?.controllerId != null) return undefined;
    return slot?.epoch ?? 0;
  };

  const agentMayBind = (
    device: { readonly hostId: string; readonly deviceId: string },
    epoch: number,
  ): boolean => {
    const slot = slots.get(controlKey(device.hostId, device.deviceId));
    if (slot?.controllerId != null) return false;
    return (slot?.epoch ?? 0) === epoch;
  };

  const take = Effect.fn("DeviceSessionControl.take")(function* (input: {
    readonly viewerId: string;
    readonly hostId: string;
    readonly deviceId: string;
  }) {
    const key = controlKey(input.hostId, input.deviceId);
    const seized = yield* Effect.sync(() => {
      const current = slots.get(key);
      if (current?.controllerId != null && current.controllerId !== input.viewerId) {
        return { _tag: "occupied" as const };
      }
      const ops = [...(inflight.get(key) ?? [])];
      inflight.delete(key);
      const waiting = [...(handoffs.get(key) ?? []), ...ops.map((op) => op.completed)];
      const sameViewer = current?.controllerId === input.viewerId;
      const epoch = (current?.epoch ?? 0) + (sameViewer ? 0 : 1);
      if (!sameViewer) {
        slots.set(key, {
          hostId: input.hostId,
          deviceId: input.deviceId,
          controllerId: input.viewerId,
          epoch,
          ...(launcherHandoffArmed.has(key) ? { handoff: "pending" as const } : {}),
        });
      }
      if (waiting.length > 0) handoffs.set(key, waiting);
      return {
        _tag: "taken" as const,
        ops,
        waiting,
        changed: !sameViewer,
        epoch,
        snapshot: snapshot(),
      };
    });
    if (seized._tag === "occupied") {
      return yield* new DeviceControlInterrupted({ deviceId: input.deviceId, reason: "occupied" });
    }
    const stillSeized = () => {
      const slot = slots.get(key);
      return (
        slot?.epoch === seized.epoch &&
        slot.controllerId === input.viewerId &&
        slot.hostId === input.hostId
      );
    };
    yield* Effect.forEach(
      seized.ops,
      (op) =>
        Deferred.fail(
          op.gate,
          new DeviceControlInterrupted({ deviceId: input.deviceId, reason: "human-takeover" }),
        ).pipe(Effect.ignore),
      { discard: true },
    );
    if (seized.waiting.length === 0) {
      if (!stillSeized()) {
        return yield* new DeviceControlInterrupted({
          deviceId: input.deviceId,
          reason: "released",
        });
      }
      if (seized.changed) yield* publish();
      return { snapshot: seized.snapshot, epoch: seized.epoch };
    }
    const waited = yield* Effect.forEach(seized.waiting, (done) => Deferred.await(done), {
      concurrency: "unbounded",
      discard: true,
    }).pipe(Effect.exit);
    if (!stillSeized()) {
      return yield* new DeviceControlInterrupted({ deviceId: input.deviceId, reason: "released" });
    }
    if (Exit.isFailure(waited)) {
      return { snapshot: { ...seized.snapshot, handoff: "pending" as const }, epoch: seized.epoch };
    }
    yield* Effect.sync(() => {
      if (handoffs.get(key) === seized.waiting) handoffs.delete(key);
    });
    yield* publish();
    return { snapshot: seized.snapshot, epoch: seized.epoch };
  });

  const release = Effect.fn("DeviceSessionControl.release")(function* (input: {
    readonly viewerId: string;
    readonly hostId: string;
    readonly deviceId: string;
  }) {
    const key = controlKey(input.hostId, input.deviceId);
    const current = slots.get(key);
    if (current?.controllerId !== input.viewerId || current.hostId !== input.hostId)
      return snapshot();
    slots.set(key, {
      hostId: current.hostId,
      deviceId: current.deviceId,
      controllerId: null,
      epoch: current.epoch + 1,
    });
    yield* publish();
    return snapshot();
  });

  const runAgent = Effect.fn("DeviceSessionControl.runAgent")(function* <A, E, R>(
    hostId: string,
    deviceId: string,
    effect: Effect.Effect<A, E, R>,
  ) {
    const key = controlKey(hostId, deviceId);
    const op = yield* Effect.sync(() => {
      const owner = slots.get(key)?.controllerId;
      if (owner !== undefined && owner !== null) return undefined;
      const created: AgentOp = {
        gate: Deferred.makeUnsafe<never, DeviceControlInterrupted>(),
        completed: Deferred.makeUnsafe<void>(),
      };
      const ops = inflight.get(key) ?? new Set();
      ops.add(created);
      inflight.set(key, ops);
      return created;
    });
    if (op === undefined) {
      return yield* new DeviceControlInterrupted({ deviceId, reason: "human-takeover" });
    }
    return yield* effect.pipe(
      Effect.raceFirst(Deferred.await(op.gate)),
      Effect.ensuring(
        Effect.uninterruptible(
          Effect.gen(function* () {
            yield* Effect.sync(() => {
              const ops = inflight.get(key);
              ops?.delete(op);
              if (ops !== undefined && ops.size === 0) inflight.delete(key);
            });
            yield* Deferred.succeed(op.completed, undefined);
          }),
        ),
      ),
    );
  });

  return {
    take,
    release,
    runAgent,
    agentEpoch,
    agentMayBind,
    snapshot,
    changes: Stream.fromPubSub(changes),
    armLauncherHandoff: (device: { readonly hostId: string; readonly deviceId: string }) => {
      const key = controlKey(device.hostId, device.deviceId);
      const token = (armTokens.get(key) ?? 0) + 1;
      armTokens.set(key, token);
      launcherHandoffArmed.set(key, token);
      return token;
    },
    disarmLauncherHandoff: (
      device: { readonly hostId: string; readonly deviceId: string },
      token: number,
    ) => {
      const key = controlKey(device.hostId, device.deviceId);
      if (launcherHandoffArmed.get(key) === token) launcherHandoffArmed.delete(key);
    },
    settleLauncherHandoff: (
      device: { readonly hostId: string; readonly deviceId: string },
      epoch: number,
      pending: boolean,
    ) => {
      const slot = slots.get(controlKey(device.hostId, device.deviceId));
      if (slot === undefined || slot.epoch !== epoch || slot.hostId !== device.hostId) return false;
      if (pending) slot.handoff = "pending";
      else delete slot.handoff;
      return true;
    },
    republish: () => PubSub.publish(changes, snapshot()),
  };
});
