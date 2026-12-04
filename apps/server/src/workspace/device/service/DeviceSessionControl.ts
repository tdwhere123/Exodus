import type { DeviceControlSnapshot } from "@exodus/contracts/workspace";
import { DeviceControlInterrupted } from "@exodus/contracts/workspace";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

interface ControlSlot {
  controllerId: string | null;
  hostId?: string;
  epoch: number;
  handoff?: "pending";
}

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
    readonly deviceId: string;
    readonly hostId?: string | undefined;
  }) => Effect.Effect<SeizedDeviceControl, DeviceControlInterrupted>;
  readonly release: (input: {
    readonly viewerId: string;
    readonly deviceId: string;
  }) => Effect.Effect<DeviceControlSnapshot>;
  readonly runAgent: <A, E, R>(
    deviceId: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | DeviceControlInterrupted, R>;
  /** Epoch a launcher may bind, or undefined while a human holds the device. */
  readonly agentEpoch: (deviceId: string) => number | undefined;
  /** True when this epoch is still the one that admitted the bind. */
  readonly agentMayBind: (deviceId: string, epoch: number) => boolean;
  readonly snapshot: () => DeviceControlSnapshot;
  readonly changes: Stream.Stream<DeviceControlSnapshot>;
  /** The next seize of this device stays pending until that seize's close is confirmed. */
  readonly armLauncherHandoff: (deviceId: string) => number;
  readonly disarmLauncherHandoff: (deviceId: string, token: number) => void;
  /** Applies only when `epoch` is still this device's slot. Returns whether it did. */
  readonly settleLauncherHandoff: (deviceId: string, epoch: number, pending: boolean) => boolean;
  /** Publishes the current slots again after a launcher handoff changes. */
  readonly republish: () => Effect.Effect<void>;
}

/** One human controller per device. Observers do not call take. AI runs while the slot is empty. */
export const makeDeviceSessionControl = Effect.gen(function* () {
  const slots = new Map<string, ControlSlot>();
  const armTokens = new Map<string, number>();
  const launcherHandoffArmed = new Map<string, number>();
  const inflight = new Map<string, Set<AgentOp>>();
  const handoffs = new Map<string, ReadonlyArray<Deferred.Deferred<void>>>();
  const changes = yield* PubSub.unbounded<DeviceControlSnapshot>();

  const snapshot = (): DeviceControlSnapshot => ({
    devices: [...slots.entries()].map(([deviceId, slot]) => ({
      deviceId,
      ...(slot.hostId === undefined ? {} : { hostId: slot.hostId }),
      controllerId: slot.controllerId,
      epoch: slot.epoch,
      ...(slot.handoff === undefined ? {} : { handoff: slot.handoff }),
    })),
  });

  const publish = () => PubSub.publish(changes, snapshot());

  const agentEpoch = (deviceId: string): number | undefined => {
    const slot = slots.get(deviceId);
    if (slot?.controllerId != null) return undefined;
    return slot?.epoch ?? 0;
  };

  const agentMayBind = (deviceId: string, epoch: number): boolean => {
    const slot = slots.get(deviceId);
    if (slot?.controllerId != null) return false;
    return (slot?.epoch ?? 0) === epoch;
  };

  const take = Effect.fn("DeviceSessionControl.take")(function* (input: {
    readonly viewerId: string;
    readonly deviceId: string;
    readonly hostId?: string | undefined;
  }) {
    const seized = yield* Effect.sync(() => {
      const current = slots.get(input.deviceId);
      if (current?.controllerId != null && current.controllerId !== input.viewerId) {
        return { _tag: "occupied" as const };
      }
      const ops = [...(inflight.get(input.deviceId) ?? [])];
      inflight.delete(input.deviceId);
      const waiting = [
        ...(handoffs.get(input.deviceId) ?? []),
        ...ops.map((op) => op.completed),
      ];
      const sameViewer = current?.controllerId === input.viewerId;
      const epoch = (current?.epoch ?? 0) + (sameViewer ? 0 : 1);
      if (!sameViewer) {
        slots.set(input.deviceId, {
          controllerId: input.viewerId,
          ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
          epoch,
          ...(launcherHandoffArmed.has(input.deviceId) ? { handoff: "pending" as const } : {}),
        });
      }
      if (waiting.length > 0) handoffs.set(input.deviceId, waiting);
      return { _tag: "taken" as const, ops, waiting, changed: !sameViewer, epoch, snapshot: snapshot() };
    });
    if (seized._tag === "occupied") {
      return yield* new DeviceControlInterrupted({ deviceId: input.deviceId, reason: "occupied" });
    }
    const stillSeized = () => {
      const slot = slots.get(input.deviceId);
      return slot?.epoch === seized.epoch && slot.controllerId === input.viewerId;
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
        return yield* new DeviceControlInterrupted({ deviceId: input.deviceId, reason: "released" });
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
      if (handoffs.get(input.deviceId) === seized.waiting) handoffs.delete(input.deviceId);
    });
    yield* publish();
    return { snapshot: seized.snapshot, epoch: seized.epoch };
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
    const op = yield* Effect.sync(() => {
      const owner = slots.get(deviceId)?.controllerId;
      if (owner !== undefined && owner !== null) return undefined;
      const created: AgentOp = {
        gate: Deferred.makeUnsafe<never, DeviceControlInterrupted>(),
        completed: Deferred.makeUnsafe<void>(),
      };
      const ops = inflight.get(deviceId) ?? new Set();
      ops.add(created);
      inflight.set(deviceId, ops);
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
              const ops = inflight.get(deviceId);
              ops?.delete(op);
              if (ops !== undefined && ops.size === 0) inflight.delete(deviceId);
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
    armLauncherHandoff: (deviceId) => {
      const token = (armTokens.get(deviceId) ?? 0) + 1;
      armTokens.set(deviceId, token);
      launcherHandoffArmed.set(deviceId, token);
      return token;
    },
    disarmLauncherHandoff: (deviceId, token) => {
      if (launcherHandoffArmed.get(deviceId) === token) launcherHandoffArmed.delete(deviceId);
    },
    settleLauncherHandoff: (deviceId, epoch, pending) => {
      const slot = slots.get(deviceId);
      if (slot === undefined || slot.epoch !== epoch) return false;
      if (pending) slot.handoff = "pending";
      else delete slot.handoff;
      return true;
    },
    republish: () => PubSub.publish(changes, snapshot()),
  };
});
