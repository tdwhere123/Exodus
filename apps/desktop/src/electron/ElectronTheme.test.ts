// @effect-diagnostics nodeBuiltinImport:off -- Event-driven fake of the portal transport.
import * as NodeEvents from "node:events";
import { DBusError, Message, MessageType, Variant, type MessageBus } from "dbus-next";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

const { nativeTheme } = vi.hoisted(() => ({
  nativeTheme: { themeSource: "system" as "system" | "light" | "dark" },
}));

vi.mock("electron", () => ({ nativeTheme }));

import * as ElectronTheme from "./ElectronTheme.ts";
import { watchLinuxColorScheme, type LinuxColorScheme } from "./ElectronTheme.ts";

function setup() {
  nativeTheme.themeSource = "system";
  const portal: { report: (scheme: LinuxColorScheme) => void; stopped: boolean } = {
    report: () => undefined,
    stopped: false,
  };
  const watch = (onChange: (scheme: LinuxColorScheme) => void) => {
    portal.report = onChange;
    return {
      stop: () => {
        portal.stopped = true;
      },
    };
  };
  return { portal, watch };
}

describe("ElectronTheme", () => {
  it.effect("resolves the system appearance from the desktop color scheme as it changes", () =>
    Effect.gen(function* () {
      const { portal, watch } = setup();
      const theme = yield* ElectronTheme.makeWith(watch);
      yield* theme.setSource("system");

      portal.report("dark");
      assert.equal(nativeTheme.themeSource, "dark");
      portal.report("light");
      assert.equal(nativeTheme.themeSource, "light");
      portal.report(null);
      assert.equal(nativeTheme.themeSource, "system");
    }),
  );

  it.effect("keeps an explicit appearance over the desktop color scheme", () =>
    Effect.gen(function* () {
      const { portal, watch } = setup();
      const theme = yield* ElectronTheme.makeWith(watch);
      portal.report("dark");

      yield* theme.setSource("light");
      portal.report("dark");
      assert.equal(nativeTheme.themeSource, "light");

      yield* theme.setSource("system");
      assert.equal(nativeTheme.themeSource, "dark");
    }),
  );

  it.effect("stops following the desktop when the layer is released", () =>
    Effect.gen(function* () {
      const { portal, watch } = setup();
      yield* ElectronTheme.makeWith(watch).pipe(Effect.scoped);
      assert.isTrue(portal.stopped);
    }),
  );

  it.effect("leaves the system appearance to Electron when the portal is unavailable", () =>
    Effect.gen(function* () {
      setup();
      const theme = yield* ElectronTheme.makeWith(() => {
        throw new Error("no session bus");
      });
      yield* theme.setSource("system");
      assert.equal(nativeTheme.themeSource, "system");
    }),
  );
});

const PORTAL_PATH = "/org/freedesktop/portal/desktop";
const PORTAL_SETTINGS = "org.freedesktop.portal.Settings";

class FakeBus extends NodeEvents.EventEmitter {
  calls: Message[] = [];
  disconnect = vi.fn();
  readonly settings: { readOne?: unknown; read?: unknown };
  constructor(settings: { readOne?: unknown; read?: unknown }) {
    super();
    this.settings = settings;
  }

  readonly readOneCalled = Promise.withResolvers<void>();

  async call(message: Message) {
    this.calls.push(message);
    if (message.member === "AddMatch")
      return new Message({ type: MessageType.METHOD_RETURN, replySerial: "1" });
    if (message.member === "ReadOne") this.readOneCalled.resolve();
    const value = await (message.member === "ReadOne" ? this.settings.readOne : this.settings.read);
    if (value === undefined) throw new DBusError("org.freedesktop.DBus.Error.UnknownMethod", "");
    return new Message({
      type: MessageType.METHOD_RETURN,
      replySerial: "1",
      signature: "v",
      body: [value],
    });
  }

  changed(namespace: string, key: string, value: number) {
    this.emit(
      "message",
      new Message({
        type: MessageType.SIGNAL,
        path: PORTAL_PATH,
        interface: PORTAL_SETTINGS,
        member: "SettingChanged",
        body: [namespace, key, new Variant("u", value)],
      }),
    );
  }
}

function watch(bus: FakeBus) {
  const schemes: LinuxColorScheme[] = [];
  const { ready, stop } = watchLinuxColorScheme(
    (scheme) => schemes.push(scheme),
    bus as unknown as MessageBus,
  );
  return { schemes, ready, stop };
}

describe("watchLinuxColorScheme", () => {
  it("reads the current color scheme and follows portal changes", async () => {
    const bus = new FakeBus({ readOne: new Variant("u", 1) });
    const { schemes, ready, stop } = watch(bus);
    await ready;

    bus.changed("org.freedesktop.appearance", "color-scheme", 2);
    bus.changed("org.freedesktop.appearance", "accent-color", 1);
    bus.changed("org.gnome.desktop.interface", "color-scheme", 1);
    bus.changed("org.freedesktop.appearance", "color-scheme", 1);
    // GNOME's light mode reports "no preference".
    bus.changed("org.freedesktop.appearance", "color-scheme", 0);
    bus.changed("org.freedesktop.appearance", "color-scheme", 3);
    expect(schemes).toEqual(["dark", "light", "dark", "light", null]);

    stop();
    bus.changed("org.freedesktop.appearance", "color-scheme", 1);
    expect(schemes).toEqual(["dark", "light", "dark", "light", null]);
    expect(bus.disconnect).toHaveBeenCalledOnce();
  });

  it("falls back to the nested Read reply on portals without ReadOne", async () => {
    const bus = new FakeBus({ read: new Variant("v", new Variant("u", 2)) });
    const { schemes, ready } = watch(bus);
    await ready;

    expect(schemes).toEqual(["light"]);
    expect(bus.calls.map((call) => call.member)).toEqual(["AddMatch", "ReadOne", "Read"]);
  });

  it("keeps a change that arrives while the initial read is pending", async () => {
    const reply = Promise.withResolvers<Variant>();
    const bus = new FakeBus({ readOne: reply.promise });
    const { schemes, ready } = watch(bus);

    await bus.readOneCalled.promise;
    bus.changed("org.freedesktop.appearance", "color-scheme", 1);
    reply.resolve(new Variant("u", 0));
    await ready;

    expect(schemes).toEqual(["dark"]);
  });
});
