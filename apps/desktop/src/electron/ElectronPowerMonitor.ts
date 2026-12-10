import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import * as Electron from "electron";

export type ElectronThermalState = ReturnType<Electron.PowerMonitor["getCurrentThermalState"]>;
export type ElectronIdleState = ReturnType<Electron.PowerMonitor["getSystemIdleState"]>;

export class ElectronPowerMonitor extends Context.Service<
  ElectronPowerMonitor,
  {
    readonly isOnBatteryPower: Effect.Effect<boolean>;
    readonly getSystemIdleTime: Effect.Effect<number>;
    readonly getSystemIdleState: (idleThresholdSeconds: number) => Effect.Effect<ElectronIdleState>;
    readonly getCurrentThermalState: Effect.Effect<ElectronThermalState>;
    readonly onSimpleEvent: (
      eventName: "lock-screen" | "unlock-screen" | "on-ac" | "on-battery" | "suspend" | "resume",
      listener: () => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
    readonly onThermalStateChange: (
      listener: (state: ElectronThermalState) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
    readonly onSpeedLimitChange: (
      listener: (limit: number) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@exodus/desktop/electron/ElectronPowerMonitor") {}

const addScopedPowerListener = <Args extends ReadonlyArray<unknown>>(
  eventName: string,
  listener: (...args: Args) => void,
) => {
  const monitor = Electron.powerMonitor as unknown as {
    on: (event: string, fn: (...args: Array<unknown>) => void) => void;
    removeListener: (event: string, fn: (...args: Array<unknown>) => void) => void;
  };
  const fn = listener as unknown as (...args: Array<unknown>) => void;
  return Effect.acquireRelease(
    Effect.sync(() => monitor.on(eventName, fn)),
    () => Effect.sync(() => monitor.removeListener(eventName, fn)),
  ).pipe(Effect.asVoid);
};

/** @public */
export const make = ElectronPowerMonitor.of({
  isOnBatteryPower: Effect.sync(() => Electron.powerMonitor.isOnBatteryPower()),
  getSystemIdleTime: Effect.sync(() => Electron.powerMonitor.getSystemIdleTime()),
  getSystemIdleState: Effect.fn("ElectronPowerMonitor.getSystemIdleState")(
    function (idleThresholdSeconds) {
      return Effect.sync(() => Electron.powerMonitor.getSystemIdleState(idleThresholdSeconds));
    },
  ),
  getCurrentThermalState: Effect.sync(() => Electron.powerMonitor.getCurrentThermalState()),
  onSimpleEvent: addScopedPowerListener,
  onThermalStateChange: Effect.fn("ElectronPowerMonitor.onThermalStateChange")((listener) =>
    addScopedPowerListener(
      "thermal-state-change",
      (event: Electron.Event<Electron.PowerMonitorThermalStateChangeEventParams>) => {
        listener(event.state);
      },
    ),
  ),
  onSpeedLimitChange: Effect.fn("ElectronPowerMonitor.onSpeedLimitChange")((listener) =>
    addScopedPowerListener(
      "speed-limit-change",
      (event: Electron.Event<Electron.PowerMonitorSpeedLimitChangeEventParams>) => {
        listener(event.limit);
      },
    ),
  ),
});

export const layer = Layer.succeed(ElectronPowerMonitor, make);
