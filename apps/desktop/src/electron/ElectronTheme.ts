import type { Message, MessageBus } from "dbus-next";
import { DesktopThemeSchema, type DesktopTheme } from "@exodus/contracts/host";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import * as Electron from "electron";

const PORTAL = "org.freedesktop.portal.Desktop";
const PORTAL_PATH = "/org/freedesktop/portal/desktop";
const PORTAL_SETTINGS = "org.freedesktop.portal.Settings";
const DBUS_SERVICE = "org.freedesktop.DBus";
const APPEARANCE_NAMESPACE = "org.freedesktop.appearance";
const COLOR_SCHEME_KEY = "color-scheme";

export type LinuxColorScheme = "dark" | "light" | null;

/**
 * Follows the desktop color scheme through the XDG settings portal. Without a session bus or
 * portal it reports nothing, so Chromium's own resolution stays in charge.
 */
export function watchLinuxColorScheme(
  onChange: (scheme: LinuxColorScheme) => void,
  busOverride?: MessageBus,
) {
  let closed = false;
  let changed = false;
  let bus: MessageBus | undefined = busOverride;
  let onMessage: ((message: Message) => void) | undefined;
  const ignore = () => undefined;

  const ready = (async () => {
    const { Message, MessageType, Variant, sessionBus } = await import("dbus-next");
    if (closed) return;
    // Portal reports 1 for prefer-dark, 2 for prefer-light, 0 for no preference (GNOME light mode).
    // The deprecated Read method nests the value in a second variant.
    const decodeColorScheme = (value: unknown): LinuxColorScheme => {
      let scheme = value;
      while (scheme instanceof Variant) scheme = scheme.value;
      return scheme === 1 ? "dark" : scheme === 0 || scheme === 2 ? "light" : null;
    };
    const settingsCall = (member: "ReadOne" | "Read") =>
      new Message({
        destination: PORTAL,
        path: PORTAL_PATH,
        interface: PORTAL_SETTINGS,
        member,
        signature: "ss",
        body: [APPEARANCE_NAMESPACE, COLOR_SCHEME_KEY],
      });
    bus ??= sessionBus();
    const activeBus = bus;
    const report = (value: unknown) => {
      if (!closed) onChange(decodeColorScheme(value));
    };
    onMessage = (message: Message) => {
      if (
        message.type !== MessageType.SIGNAL ||
        message.path !== PORTAL_PATH ||
        message.interface !== PORTAL_SETTINGS ||
        message.member !== "SettingChanged"
      )
        return;
      const [namespace, key, value] = message.body;
      if (namespace !== APPEARANCE_NAMESPACE || key !== COLOR_SCHEME_KEY) return;
      changed = true;
      report(value);
    };
    activeBus.on("error", ignore);
    activeBus.on("message", onMessage);
    await activeBus.call(
      new Message({
        destination: DBUS_SERVICE,
        path: "/org/freedesktop/DBus",
        interface: DBUS_SERVICE,
        member: "AddMatch",
        signature: "s",
        body: [
          `type='signal',interface='${PORTAL_SETTINGS}',member='SettingChanged',path='${PORTAL_PATH}',arg0='${APPEARANCE_NAMESPACE}',arg1='${COLOR_SCHEME_KEY}'`,
        ],
      }),
    );
    // ReadOne needs Settings portal version 2; older portals only offer Read.
    const reply = await activeBus
      .call(settingsCall("ReadOne"))
      .catch(() => activeBus.call(settingsCall("Read")));
    if (reply && !changed) report(reply.body[0]);
  })().catch(ignore);

  return {
    ready,
    stop: () => {
      closed = true;
      if (bus && onMessage) bus.removeListener("message", onMessage);
      bus?.disconnect();
    },
  };
}

export class ElectronThemeSetSourceError extends Schema.TaggedError<ElectronThemeSetSourceError>()(
  "ElectronThemeSetSourceError",
  {
    source: DesktopThemeSchema,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to set the Electron theme source to ${this.source}.`;
  }
}

export class ElectronTheme extends Context.Service<
  ElectronTheme,
  {
    readonly shouldUseDarkColors: Effect.Effect<boolean>;
    readonly setSource: (theme: DesktopTheme) => Effect.Effect<void, ElectronThemeSetSourceError>;
    readonly onUpdated: (listener: () => void) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@exodus/desktop/electron/ElectronTheme") {}

type WatchSystemColorScheme = (onChange: (scheme: LinuxColorScheme) => void) => {
  readonly stop: () => void;
};

export const makeWith = Effect.fn("ElectronTheme.make")(function* (
  watchSystemColorScheme: WatchSystemColorScheme | undefined,
) {
  let source: DesktopTheme = Electron.nativeTheme.themeSource;
  let systemScheme: LinuxColorScheme = null;
  // On Linux, Electron reads the desktop color scheme once and then ignores the settings
  // portal (electron/electron#48736), so "system" is resolved from the portal directly.
  const apply = () => {
    Electron.nativeTheme.themeSource = source === "system" ? (systemScheme ?? source) : source;
  };

  if (watchSystemColorScheme) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        try {
          return watchSystemColorScheme((scheme) => {
            systemScheme = scheme;
            apply();
          });
        } catch {
          return undefined;
        }
      }),
      (watcher) => Effect.sync(() => watcher?.stop()),
    );
  }

  return ElectronTheme.of({
    shouldUseDarkColors: Effect.sync(() => Electron.nativeTheme.shouldUseDarkColors),
    setSource: Effect.fn("ElectronTheme.setSource")(function (theme) {
      return Effect.try({
        try: () => {
          source = theme;
          apply();
        },
        catch: (cause) => new ElectronThemeSetSourceError({ source: theme, cause }),
      });
    }),
    onUpdated: Effect.fn("ElectronTheme.onUpdated")(function (listener) {
      return Effect.acquireRelease(
        Effect.suspend(() => {
          Electron.nativeTheme.on("updated", listener);
          return Effect.void;
        }),
        () =>
          Effect.suspend(() => {
            Electron.nativeTheme.removeListener("updated", listener);
            return Effect.void;
          }),
      );
    }),
  });
});

/** @public */
export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  return yield* makeWith(platform === "linux" ? watchLinuxColorScheme : undefined);
});

export const layer = Layer.effect(ElectronTheme, make);
