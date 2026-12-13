import {
  DesktopWindowsBackendModeResultSchema,
  DesktopWslStateSchema,
} from "@exodus/contracts/host";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SynchronizedRef from "effect/SynchronizedRef";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";
import * as DesktopShutdown from "../../app/DesktopShutdown.ts";
import * as DesktopState from "../../app/DesktopState.ts";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as ElectronDialog from "../../electron/ElectronDialog.ts";
import * as ElectronTheme from "../../electron/ElectronTheme.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import * as DesktopWslBackend from "../../wsl/DesktopWslBackend.ts";
import * as DesktopWslEnvironment from "../../wsl/DesktopWslEnvironment.ts";
import { getWslState, setWindowsBackendMode } from "./wsl.ts";

const decodeWslState = Schema.decodeUnknownEffect(DesktopWslStateSchema);

function layerWslBackend() {
  return Layer.succeed(
    DesktopWslBackend.DesktopWslBackend,
    DesktopWslBackend.DesktopWslBackend.of({
      reconcile: Effect.die("must schedule a restart, not reconcile a running backend"),
      lastPreflightError: Effect.succeedNone,
    }),
  );
}

function layerLifecycle(relaunchReasons: Array<string>) {
  return Layer.succeed(
    DesktopLifecycle.DesktopLifecycle,
    DesktopLifecycle.DesktopLifecycle.of({
      relaunch: (reason) =>
        Effect.sync(() => {
          relaunchReasons.push(reason);
        }),
      register: Effect.void,
    }),
  );
}

const layerUnusedLifecycleRuntime = Layer.mergeAll(
  DesktopShutdown.layer,
  DesktopState.layer,
  Layer.succeed(
    DesktopEnvironment.DesktopEnvironment,
    DesktopEnvironment.DesktopEnvironment.of({
      platform: "win32",
    } as DesktopEnvironment.DesktopEnvironment["Service"]),
  ),
  Layer.succeed(
    DesktopWindow.DesktopWindow,
    DesktopWindow.DesktopWindow.of({} as DesktopWindow.DesktopWindow["Service"]),
  ),
  Layer.succeed(
    ElectronApp.ElectronApp,
    ElectronApp.ElectronApp.of({} as ElectronApp.ElectronApp["Service"]),
  ),
  Layer.succeed(
    ElectronTheme.ElectronTheme,
    ElectronTheme.ElectronTheme.of({} as ElectronTheme.ElectronTheme["Service"]),
  ),
  Layer.succeed(
    ElectronDialog.ElectronDialog,
    ElectronDialog.ElectronDialog.of({} as ElectronDialog.ElectronDialog["Service"]),
  ),
  Layer.succeed(
    ElectronWindow.ElectronWindow,
    ElectronWindow.ElectronWindow.of({} as ElectronWindow.ElectronWindow["Service"]),
  ),
  DesktopClientSettings.layerTest(),
);

describe("atomic Windows backend mode", () => {
  const invokeApply = (raw: unknown) =>
    setWindowsBackendMode
      .handler(raw)
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(DesktopWindowsBackendModeResultSchema)));
  const atomicLayer = (relaunchReasons: string[]) =>
    Layer.mergeAll(
      DesktopAppSettings.layerTest(),
      DesktopWslEnvironment.layerTest({
        isAvailable: true,
        distros: [
          { name: "Old", version: 1, isDefault: true },
          { name: "Debian", version: 2, isDefault: false },
        ],
      }),
      layerWslBackend(),
      layerLifecycle(relaunchReasons),
      layerUnusedLifecycleRuntime,
    );

  it.effect("never offers or persists WSL2 on a native-only Windows package", () => {
    const relaunchReasons: string[] = [];
    const layer = Layer.mergeAll(
      DesktopAppSettings.layerTest(),
      DesktopWslEnvironment.layerTest({
        availability: "notBundled",
        distros: [{ name: "Debian", version: 2, isDefault: true }],
      }),
      layerWslBackend(),
      layerLifecycle(relaunchReasons),
      layerUnusedLifecycleRuntime,
    );
    return Effect.gen(function* () {
      const state = yield* getWslState.handler(undefined).pipe(Effect.flatMap(decodeWslState));
      assert.equal(state.nativeOnlyPackage, true);
      assert.equal(state.available, false);
      assert.deepEqual(state.distros, []);
      assert.equal(state.preflightError, null);
      const rejected = yield* Effect.result(invokeApply({ mode: "wsl2", distro: "Debian" }));
      assert.equal(rejected._tag, "Failure");
      assert.equal(
        (yield* (yield* DesktopAppSettings.DesktopAppSettings).get).windowsBackendMode,
        undefined,
      );
      assert.deepEqual(relaunchReasons, []);
      const accepted = yield* invokeApply({ mode: "windows", distro: null });
      assert.equal(accepted.restartScheduled, true);
      assert.deepEqual(relaunchReasons, ["windowsBackendMode=windows"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([true, false])(
    "can switch legacy WSL (only=%s) to Windows without probing",
    (wslOnly) => {
      const relaunchReasons: string[] = [];
      return Effect.gen(function* () {
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        const result = yield* invokeApply({ mode: "windows", distro: null });
        assert.equal(result.restartScheduled, true);
        const saved = yield* settings.get;
        assert.equal(saved.windowsBackendMode, "windows");
        assert.equal(saved.wslBackendEnabled, false);
        assert.equal(saved.wslOnly, false);
        assert.equal(saved.wslDistro, null);
        assert.deepEqual(relaunchReasons, ["windowsBackendMode=windows"]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            DesktopAppSettings.layerTest({
              ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
              wslOnly,
              wslBackendEnabled: true,
              wslDistro: "Debian",
            }),
            Layer.mock(DesktopWslEnvironment.DesktopWslEnvironment, {
              availability: Effect.die("must not probe WSL"),
              probeDistros: Effect.die("must not list distributions"),
            }),
            layerLifecycle(relaunchReasons),
            layerUnusedLifecycleRuntime,
          ),
        ),
      );
    },
  );

  it.effect("reports positive effective backend and does not mask primary preflight", () => {
    const relaunchReasons: string[] = [];
    return Effect.gen(function* () {
      const state = yield* DesktopState.DesktopState;
      yield* SynchronizedRef.set(state.windowsBackendChoice, { kind: "wsl2", distro: "Debian" });
      yield* SubscriptionRef.set(state.primaryBackendStartup, {
        _tag: "Failing",
        reason: "Missing bundled Linux runtime",
        output: "ignored",
      });
      const reported = yield* getWslState.handler(undefined).pipe(Effect.flatMap(decodeWslState));
      assert.equal(reported.mode, "auto");
      assert.equal(reported.effectiveBackend, "wsl2");
      assert.equal(reported.effectiveDistro, "Debian");
      assert.equal(reported.preflightError, "Missing bundled Linux runtime");
      assert.deepEqual(relaunchReasons, []);
    }).pipe(Effect.provide(atomicLayer(relaunchReasons)));
  });

  it.effect("validates WSL2 without mutating mode, persists exact settings, schedules once", () => {
    const relaunchReasons: string[] = [];
    return Effect.gen(function* () {
      const settings = yield* DesktopAppSettings.DesktopAppSettings;
      const rejected = yield* Effect.result(invokeApply({ mode: "wsl2", distro: "Old" }));
      assert.equal(rejected._tag, "Failure");
      assert.equal((yield* settings.get).windowsBackendMode, undefined);
      assert.deepEqual(relaunchReasons, []);
      const accepted = yield* invokeApply({ mode: "wsl2", distro: "Debian" });
      assert.equal(accepted.restartScheduled, true);
      assert.equal((yield* settings.get).windowsBackendMode, "wsl2");
      assert.equal((yield* settings.get).wslDistro, "Debian");
      const competing = yield* Effect.result(invokeApply({ mode: "windows", distro: null }));
      assert.equal(competing._tag, "Failure");
      assert.equal((yield* settings.get).windowsBackendMode, "wsl2");
      assert.deepEqual(relaunchReasons, ["windowsBackendMode=wsl2"]);
    }).pipe(Effect.provide(atomicLayer(relaunchReasons)));
  });
});
