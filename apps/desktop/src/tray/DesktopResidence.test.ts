import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

const tray = vi.hoisted(() => ({
  items: [] as ReadonlyArray<{ label?: string; click?: () => void }>,
}));

vi.mock("electron", () => ({
  globalShortcut: undefined,
  nativeImage: { createFromDataURL: () => ({}) },
  Menu: { buildFromTemplate: (items: typeof tray.items) => items },
  Tray: class {
    isDestroyed() {
      return false;
    }
    on() {}
    setToolTip() {}
    setImage() {}
    setContextMenu(items: typeof tray.items) {
      tray.items = items;
    }
  },
}));

import {
  DEFAULT_DESKTOP_SETTINGS,
  DesktopSettingsWriteError,
} from "../settings/DesktopAppSettings.ts";
import { installShellHost, shellCatalog } from "../window/DesktopWindowManager.ts";
import {
  hasLinuxTrayHost,
  installDesktopResidence,
  saveLocalEnvironmentPreference,
  syncLocalEnvironmentPreference,
} from "./DesktopResidence.ts";

it.effect(
  "shows startup intent from saved settings only, without pausing or relaunching the Host",
  () =>
    Effect.gen(function* () {
      const requested: boolean[] = [];
      installShellHost({
        openWindow: () => undefined,
        dispatchMerge: () => undefined,
        quit: () => assert.fail("a startup preference must not quit the desktop"),
        revealMain: () => undefined,
        setLocalEnvironmentEnabled: (enabled) => requested.push(enabled),
      });
      syncLocalEnvironmentPreference(false);
      installDesktopResidence("linux");
      const enable = () =>
        tray.items.find((item) => item.label === "Enable Local Environment on Next Launch");
      const disable = () =>
        tray.items.find((item) => item.label === "Disable Local Environment on Next Launch");
      enable()?.click?.();
      assert.deepEqual(requested, [true]);
      // A pending or failed write must not invert the next action.
      assert.isDefined(enable());
      assert.isUndefined(disable());
      const error = new DesktopSettingsWriteError({
        operation: "write-temporary-file",
        path: "desktop-settings.json",
        cause: "disk full",
      });
      const failed = yield* Effect.flip(
        saveLocalEnvironmentPreference(
          {
            setLocalEnvironmentEnabled: () => Effect.fail(error),
          },
          true,
        ),
      );
      assert.equal(failed, error);
      assert.isDefined(enable());
      yield* saveLocalEnvironmentPreference(
        {
          setLocalEnvironmentEnabled: (enabled) =>
            Effect.succeed({
              changed: true,
              settings: { ...DEFAULT_DESKTOP_SETTINGS, localEnvironmentEnabled: enabled },
            }),
        },
        true,
      );
      assert.isUndefined(enable());
      disable()?.click?.();
      assert.deepEqual(requested, [true, false]);
      assert.isDefined(disable());
    }),
);

it("detects Linux tray host availability via D-Bus StatusNotifierWatcher", () => {
  assert.equal(hasLinuxTrayHost({ env: {} }), false);
  assert.equal(
    hasLinuxTrayHost({
      env: { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" },
      probeDbusName: () => false,
    }),
    false,
  );
  assert.equal(
    hasLinuxTrayHost({
      env: { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" },
      probeDbusName: (name) => name === "org.kde.StatusNotifierWatcher",
    }),
    true,
  );
  assert.equal(
    hasLinuxTrayHost({
      env: { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" },
      probeDbusName: (name) => name === "org.freedesktop.StatusNotifierWatcher",
    }),
    true,
  );
});

it("marks trayReady false on Linux when no system tray host exists and true when one does", () => {
  installDesktopResidence("linux", { linuxTrayHostAvailable: () => false });
  assert.equal(shellCatalog().residence().trayReady, false);

  installDesktopResidence("linux", { linuxTrayHostAvailable: () => true });
  assert.equal(shellCatalog().residence().trayReady, true);
});
