import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as HostProcess from "@exodus/shared/HostProcess";

import type * as Electron from "electron";

const electronWindows = vi.hoisted(() => ({ list: [] as Electron.BrowserWindow[] }));
vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => electronWindows.list },
}));

import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import { shellWindowCommand } from "../ipc/methods/shellWindow.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLifecycle from "./DesktopLifecycle.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import {
  attachLiveShellWindow,
  bindQuickComposerHidden,
  bindShellHost,
  createShellCatalog,
  detachLiveShellWindow,
  installShellHost,
  shellCatalog,
  shellHost,
} from "../window/DesktopWindowManager.ts";

function layerElectronApp(
  appListeners: Map<string, (...args: readonly unknown[]) => void>,
  quit: Effect.Effect<void> = Effect.void,
  exit: (code: number) => Effect.Effect<void> = () => Effect.void,
  relaunch: (options: Electron.RelaunchOptions) => Effect.Effect<void> = () => Effect.void,
) {
  const registerListener = (eventName: string, listener: (...args: readonly unknown[]) => void) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        appListeners.set(eventName, listener);
      }),
      () =>
        Effect.sync(() => {
          appListeners.delete(eventName);
        }),
    ).pipe(Effect.asVoid);

  return Layer.succeed(ElectronApp.ElectronApp, {
    metadata: Effect.die("unexpected metadata read"),
    name: Effect.succeed("T3 Code"),
    systemLocale: Effect.succeed("en-US"),
    preferredSystemLanguages: Effect.succeed(["en-US"]),
    whenReady: Effect.void,
    requestSingleInstanceLock: Effect.succeed(true),
    quit,
    exit,
    relaunch,
    setPath: () => Effect.void,
    setName: () => Effect.void,
    setAboutPanelOptions: () => Effect.void,
    setAppUserModelId: () => Effect.void,
    getAppMetrics: Effect.succeed([]),
    setAsDefaultProtocolClient: () => Effect.succeed(true),
    setDesktopName: () => Effect.void,
    setDockIcon: () => Effect.void,
    appendCommandLineSwitch: () => Effect.void,
    removeCommandLineSwitch: () => Effect.void,
    onBeforeQuitForUpdate: (listener) => registerListener("before-quit-for-update", listener),
    on: (eventName, listener) =>
      registerListener(eventName, listener as unknown as (...args: readonly unknown[]) => void),
  } satisfies ElectronApp.ElectronApp["Service"]);
}

const layerElectronTheme = Layer.succeed(ElectronTheme.ElectronTheme, {
  shouldUseDarkColors: Effect.succeed(false),
  setSource: () => Effect.void,
  onUpdated: () => Effect.void,
});

const layerDesktopWebLinks = Layer.succeed(DesktopWebLinks.DesktopWebLinks, {
  receive: () => Effect.void,
  setRendererReady: () => Effect.void,
});

function layerElectronWindow(destroyAll: Effect.Effect<void> = Effect.void) {
  return Layer.succeed(ElectronWindow.ElectronWindow, {
    create: () => Effect.die("unexpected window creation"),
    main: Effect.die("unexpected main window read"),
    currentMainOrFirst: Effect.die("unexpected current window read"),
    focusedMainOrFirst: Effect.die("unexpected focused window read"),
    setMain: () => Effect.void,
    clearMain: () => Effect.void,
    prepareReveal: () => Effect.succeed(false),
    reveal: () => Effect.void,
    sendAll: () => Effect.void,
    destroyAll,
    syncAllAppearance: () => Effect.void,
  });
}

function layerDesktopWindow(
  input: {
    readonly activate?: Effect.Effect<void>;
    readonly flushMainWindowBounds?: Effect.Effect<void>;
  } = {},
) {
  return Layer.succeed(DesktopWindow.DesktopWindow, {
    createMain: Effect.die("unexpected window creation"),
    ensureMain: Effect.die("unexpected window creation"),
    revealOrCreateMain: Effect.die("unexpected window creation"),
    activate: input.activate ?? Effect.void,
    createMainIfBackendReady: Effect.void,
    showConnectingSplash: Effect.void,
    handleBackendReady: () => Effect.void,
    handleBackendNotReady: Effect.void,
    flushMainWindowBounds: input.flushMainWindowBounds ?? Effect.void,
    prepareCaptureReveal: Effect.void,
    dispatchMenuAction: () => Effect.void,
    dispatchSnapShotEvent: () => Effect.void,
    zoomMain: () => Effect.void,
    runMainContentsCommand: () => Effect.void,
    syncAppearance: Effect.void,
  });
}

describe("DesktopLifecycle", () => {
  it.effect.each(["darwin", "win32", "linux"] satisfies ReadonlyArray<NodeJS.Platform>)(
    "lets the updater's quit event proceed on %s",
    (platform) => {
      const appListeners = new Map<string, (...args: readonly unknown[]) => void>();
      let windowsDestroyed = false;
      const layerEnvironment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        platform,
        isDevelopment: false,
        appImagePath: Option.none(),
      } as DesktopEnvironment.DesktopEnvironment["Service"]);

      const layer = DesktopLifecycle.layer.pipe(
        Layer.provideMerge(layerElectronApp(appListeners)),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(
          layerElectronWindow(
            Effect.sync(() => {
              windowsDestroyed = true;
            }),
          ),
        ),
        Layer.provideMerge(layerDesktopWindow()),
        Layer.provideMerge(layerEnvironment),
        Layer.provideMerge(DesktopShutdown.layer),
        Layer.provideMerge(DesktopState.layer),
        Layer.provideMerge(layerDesktopWebLinks),
      );

      return Effect.scoped(
        Effect.gen(function* () {
          const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
          yield* lifecycle.register;

          appListeners.get("before-quit-for-update")?.();
          yield* Effect.yieldNow;

          let prevented = false;
          const event = {
            preventDefault: () => {
              prevented = true;
            },
          } as Electron.Event;
          appListeners.get("before-quit")?.(event);

          assert.isFalse(
            prevented,
            "cancelling this event prevents the updater from completing its relaunch",
          );
          assert.isTrue(windowsDestroyed);

          const state = yield* DesktopState.DesktopState;
          assert.isTrue(yield* Ref.get(state.quitting));
        }),
      ).pipe(Effect.provide(layer));
    },
  );

  it.effect("destroys windows before waiting for backend shutdown", () =>
    Effect.gen(function* () {
      const appListeners = new Map<string, (...args: readonly unknown[]) => void>();
      const shutdownRequested = yield* Deferred.make<void>();
      const allowShutdown = yield* Deferred.make<void>();
      const quitRequested = yield* Deferred.make<void>();
      const events: string[] = [];

      const quit = Effect.sync(() => {
        events.push("quit");
      }).pipe(Effect.andThen(Deferred.succeed(quitRequested, undefined)), Effect.asVoid);
      const destroyAll = Effect.sync(() => {
        events.push("destroy");
      });
      const flushMainWindowBounds = Effect.sync(() => {
        events.push("flush");
      });

      const layerDesktopShutdown = Layer.succeed(DesktopShutdown.DesktopShutdown, {
        request: Effect.sync(() => {
          events.push("request");
        }).pipe(Effect.andThen(Deferred.succeed(shutdownRequested, undefined)), Effect.asVoid),
        awaitRequest: Deferred.await(shutdownRequested),
        markComplete: Deferred.succeed(allowShutdown, undefined).pipe(Effect.asVoid),
        awaitComplete: Deferred.await(allowShutdown),
        isComplete: Deferred.isDone(allowShutdown),
      });

      const layerEnvironment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        platform: "darwin",
        isDevelopment: false,
      } as DesktopEnvironment.DesktopEnvironment["Service"]);

      const layer = DesktopLifecycle.layer.pipe(
        Layer.provideMerge(layerElectronApp(appListeners, quit)),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(layerElectronWindow(destroyAll)),
        Layer.provideMerge(layerDesktopWindow({ flushMainWindowBounds })),
        Layer.provideMerge(layerEnvironment),
        Layer.provideMerge(layerDesktopShutdown),
        Layer.provideMerge(DesktopState.layer),
        Layer.provideMerge(layerDesktopWebLinks),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
          yield* lifecycle.register;

          const event = { preventDefault: () => undefined } as Electron.Event;
          appListeners.get("before-quit")?.(event);

          yield* Deferred.await(shutdownRequested);
          const eventsBeforeCleanup = [...events];
          yield* Deferred.succeed(allowShutdown, undefined);
          yield* Deferred.await(quitRequested);

          assert.deepEqual(eventsBeforeCleanup, ["flush", "destroy", "request"]);
          assert.deepEqual(events, ["flush", "destroy", "request", "quit"]);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("relaunches without the app link that launched it", () =>
    Effect.gen(function* () {
      const relaunched = yield* Deferred.make<Electron.RelaunchOptions>();
      const layerEnvironment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        platform: "linux",
        isDevelopment: false,
      } as DesktopEnvironment.DesktopEnvironment["Service"]);
      const layer = DesktopLifecycle.layer.pipe(
        Layer.provideMerge(
          layerElectronApp(
            new Map(),
            Effect.void,
            () => Effect.void,
            (options) => Deferred.succeed(relaunched, options).pipe(Effect.asVoid),
          ),
        ),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(layerElectronWindow()),
        Layer.provideMerge(layerDesktopWindow()),
        Layer.provideMerge(layerEnvironment),
        Layer.provideMerge(DesktopShutdown.layer),
        Layer.provideMerge(DesktopState.layer),
      );

      const options = yield* Effect.gen(function* () {
        const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
        yield* (yield* DesktopShutdown.DesktopShutdown).markComplete;
        yield* lifecycle.relaunch("network access changed");
        return yield* Deferred.await(relaunched);
      }).pipe(
        Effect.provide(layer),
        Effect.provideService(HostProcess.ExecutablePath, "/opt/T3 Code/t3code"),
        Effect.provideService(HostProcess.Arguments, [
          "/opt/T3 Code/t3code",
          "--no-sandbox",
          "EXODUS://pair?token=spent",
          "exodus://new?prompt=hello",
        ]),
      );

      assert.deepEqual(options, { execPath: "/opt/T3 Code/t3code", args: ["--no-sandbox"] });
    }),
  );

  it.effect("exits on a repeated quit only once shutdown has stalled", () =>
    Effect.gen(function* () {
      const appListeners = new Map<string, (...args: readonly unknown[]) => void>();
      const exitCodes: number[] = [];
      const exit = (code: number) =>
        Effect.sync(() => {
          exitCodes.push(code);
        });
      const layerEnvironment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        platform: "darwin",
        isDevelopment: false,
      } as DesktopEnvironment.DesktopEnvironment["Service"]);
      const layer = DesktopLifecycle.layer.pipe(
        Layer.provideMerge(layerElectronApp(appListeners, Effect.void, exit)),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(layerElectronWindow()),
        Layer.provideMerge(layerDesktopWindow()),
        Layer.provideMerge(layerEnvironment),
        // Nothing marks this shutdown complete, so it stays pending.
        Layer.provideMerge(DesktopShutdown.layer),
        Layer.provideMerge(DesktopState.layer),
        Layer.provideMerge(layerDesktopWebLinks),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
          yield* lifecycle.register;

          let prevented = 0;
          const event = {
            preventDefault: () => {
              prevented += 1;
            },
          } as Electron.Event;
          appListeners.get("before-quit")?.(event);
          appListeners.get("before-quit")?.(event);
          yield* TestClock.adjust("9999 millis");
          appListeners.get("before-quit")?.(event);
          assert.deepEqual(
            exitCodes,
            [],
            "a repeat before the threshold must not cut shutdown short",
          );

          yield* TestClock.adjust("1 millis");
          appListeners.get("before-quit")?.(event);

          assert.deepEqual(exitCodes, [0]);
          assert.equal(prevented, 4);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("ignores app activation while quitting", () =>
    Effect.gen(function* () {
      const appListeners = new Map<string, (...args: readonly unknown[]) => void>();
      let activationCount = 0;
      const activate = Effect.sync(() => {
        activationCount += 1;
      });
      const layerEnvironment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        platform: "darwin",
        isDevelopment: false,
      } as DesktopEnvironment.DesktopEnvironment["Service"]);
      const layer = DesktopLifecycle.layer.pipe(
        Layer.provideMerge(layerElectronApp(appListeners)),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(layerElectronWindow()),
        Layer.provideMerge(layerDesktopWindow({ activate })),
        Layer.provideMerge(layerEnvironment),
        Layer.provideMerge(DesktopShutdown.layer),
        Layer.provideMerge(DesktopState.layer),
        Layer.provideMerge(layerDesktopWebLinks),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
          const state = yield* DesktopState.DesktopState;
          yield* lifecycle.register;
          yield* Ref.set(state.quitting, true);

          appListeners.get("activate")?.();

          assert.equal(activationCount, 0);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect.each([false, true])(
    "uses the Windows close policy and always honors explicit Exit (tray opt-in: %s)",
    (closeToTray) =>
      Effect.gen(function* () {
        const appListeners = new Map<string, (...args: readonly unknown[]) => void>();
        const finalQuit = yield* Deferred.make<void>();
        let quitCount = 0;
        let destroyCount = 0;
        const previous = shellCatalog().residence();
        shellCatalog().setResidence({
          ...createShellCatalog("win32").residence(),
          closeToTray,
          trayReady: true,
        });
        const environment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          platform: "win32",
          isDevelopment: false,
          appImagePath: Option.none(),
        } as DesktopEnvironment.DesktopEnvironment["Service"]);
        const layer = DesktopLifecycle.layer.pipe(
          Layer.provideMerge(
            layerElectronApp(
              appListeners,
              Effect.gen(function* () {
                quitCount++;
                if (destroyCount > 0) yield* Deferred.succeed(finalQuit, undefined);
              }),
            ),
          ),
          Layer.provideMerge(layerElectronTheme),
          Layer.provideMerge(
            layerElectronWindow(
              Effect.sync(() => {
                destroyCount++;
              }),
            ),
          ),
          Layer.provideMerge(layerDesktopWindow()),
          Layer.provideMerge(environment),
          Layer.provideMerge(DesktopShutdown.layer),
          Layer.provideMerge(DesktopState.layer),
          Layer.provideMerge(layerDesktopWebLinks),
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
            const shutdown = yield* DesktopShutdown.DesktopShutdown;
            yield* lifecycle.register;

            // X on the last normal window; a ready tray by itself cannot keep Windows alive.
            appListeners.get("window-all-closed")?.();
            assert.equal(quitCount, closeToTray ? 0 : 1);
            assert.equal(destroyCount, 0);
            // Native Windows File > Exit / tray Quit uses before-quit in both modes.
            appListeners.get("before-quit")?.({ preventDefault: () => undefined });
            yield* shutdown.awaitRequest;
            assert.equal(destroyCount, 1);
            assert.equal(quitCount, closeToTray ? 0 : 1, "must wait for owned backend cleanup");
            yield* shutdown.markComplete;
            yield* Deferred.await(finalQuit);
            assert.equal(quitCount, closeToTray ? 1 : 2);
          }),
        ).pipe(
          Effect.provide(layer),
          Effect.ensuring(
            Effect.sync(() => {
              shellCatalog().setResidence(previous);
            }),
          ),
        );
      }),
  );

  it.effect(
    "quits after dismissing quick input when the last ordinary window closes without tray or shortcut",
    () => {
      const previousHost = shellHost();
      const previousResidence = shellCatalog().residence();
      const appListeners = new Map<string, (...args: readonly unknown[]) => void>();
      let quitCount = 0;
      const quick = fakeLifecycleWindow(81);
      const ordinary = fakeLifecycleWindow(82);
      attachLiveShellWindow(ordinary, {
        role: "space",
        spaceId: "space-82",
        resource: null,
        alwaysOnTop: false,
      });
      attachLiveShellWindow(quick, {
        role: "quick-composer",
        spaceId: null,
        resource: null,
        alwaysOnTop: true,
      });
      shellCatalog().setResidence({
        trayEnabled: false,
        trayReady: false,
        closeToTray: false,
        shortcut: null,
        autoHideQuickComposer: true,
      });
      installShellHost({
        openWindow: () => undefined,
        revealMain: () => undefined,
        dispatchMerge: () => undefined,
        setLocalEnvironmentEnabled: () => undefined,
        quit: () => undefined,
      });
      const quit = Effect.sync(() => {
        quitCount += 1;
      });
      const layerEnvironment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        platform: "win32",
        isDevelopment: false,
        appImagePath: Option.none(),
      } as DesktopEnvironment.DesktopEnvironment["Service"]);
      const layer = DesktopLifecycle.layer.pipe(
        Layer.provideMerge(layerElectronApp(appListeners, quit)),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(layerElectronWindow()),
        Layer.provideMerge(layerDesktopWindow()),
        Layer.provideMerge(layerEnvironment),
        Layer.provideMerge(DesktopShutdown.layer),
        Layer.provideMerge(DesktopState.layer),
        Layer.provideMerge(layerDesktopWebLinks),
      );

      return Effect.scoped(
        Effect.gen(function* () {
          const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
          yield* lifecycle.register;
          shellHost()?.focusQuickComposer();
          shellHost()?.hideQuickComposer();
          assert.equal(quick.isVisible(), false);
          assert.equal(quick.isDestroyed(), false);

          const created = appListeners.get("browser-window-created");
          created?.({}, ordinary);
          created?.({}, quick);
          ordinary.close();

          assert.equal(
            quick.isDestroyed(),
            true,
            "the hidden quick composer has to close so window-all-closed can run",
          );
          appListeners.get("window-all-closed")?.();
          assert.equal(quitCount, 1);
        }),
      ).pipe(
        Effect.provide(layer),
        Effect.ensuring(
          Effect.sync(() => {
            bindQuickComposerHidden(null);
            if (previousHost) bindShellHost(previousHost);
            detachLiveShellWindow(81);
            detachLiveShellWindow(82);
            shellCatalog().setResidence(previousResidence);
          }),
        ),
      );
    },
  );

  it.effect.each(["win32", "linux"] as const)(
    "quits on %s when the registered renderer IPC hides the last quick input",
    (platform) => {
      const previousHost = shellHost();
      const previousResidence = shellCatalog().residence();
      const appListeners = new Map<string, (...args: readonly unknown[]) => void>();
      let quitCount = 0;
      const quick = fakeLifecycleWindow(83);
      const ordinary = fakeLifecycleWindow(84);
      attachLiveShellWindow(ordinary, {
        role: "space",
        spaceId: "space-84",
        resource: null,
        alwaysOnTop: false,
      });
      attachLiveShellWindow(quick, {
        role: "quick-composer",
        spaceId: null,
        resource: null,
        alwaysOnTop: true,
      });
      shellCatalog().setResidence({
        trayEnabled: false,
        trayReady: false,
        closeToTray: false,
        shortcut: null,
        autoHideQuickComposer: true,
      });
      installShellHost({
        openWindow: () => undefined,
        revealMain: () => undefined,
        dispatchMerge: () => undefined,
        setLocalEnvironmentEnabled: () => undefined,
        quit: () => undefined,
      });
      const quit = Effect.sync(() => {
        quitCount += 1;
      });
      const layerEnvironment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
        platform,
        isDevelopment: false,
        appImagePath: Option.none(),
      } as DesktopEnvironment.DesktopEnvironment["Service"]);
      const layer = DesktopLifecycle.layer.pipe(
        Layer.provideMerge(layerElectronApp(appListeners, quit)),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(layerElectronWindow()),
        Layer.provideMerge(layerDesktopWindow()),
        Layer.provideMerge(layerEnvironment),
        Layer.provideMerge(DesktopShutdown.layer),
        Layer.provideMerge(DesktopState.layer),
        Layer.provideMerge(layerDesktopWebLinks),
      );

      return Effect.scoped(
        Effect.gen(function* () {
          const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
          yield* lifecycle.register;
          const invoke = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
          const ipc = yield* DesktopIpc.DesktopIpc.pipe(
            Effect.provide(
              DesktopIpc.layer({
                removeHandler: (channel) => void invoke.delete(channel),
                handle: (channel, handler) => void invoke.set(channel, handler),
                removeAllListeners: () => undefined,
                on: () => undefined,
              }).pipe(
                Layer.provide(
                  Layer.mock(ElectronWindow.ElectronWindow, { main: Effect.succeedNone }),
                ),
              ),
            ),
          );
          yield* ipc.handle(shellWindowCommand);
          electronWindows.list = [ordinary, quick];
          ElectronWindow.rememberShellWebContents(quick.webContents.id);
          shellHost()?.focusQuickComposer();
          ordinary.show();
          const created = appListeners.get("browser-window-created");
          created?.({}, ordinary);
          created?.({}, quick);
          // Fake Electron emits window-all-closed only when the actual last window closes.
          quick.on("closed", () => {
            if (ordinary.isDestroyed()) appListeners.get("window-all-closed")?.();
          });
          ordinary.close();

          assert.equal(quick.isVisible(), true);
          assert.equal(quick.isDestroyed(), false);
          assert.equal(quitCount, 0);

          const send = invoke.get(shellWindowCommand.channel);
          assert.isDefined(send);
          const sendHide = (senderFrame: unknown) =>
            Promise.resolve(
              send!(
                { sender: { id: quick.webContents.id }, senderFrame },
                { action: "hide-quick-composer" },
              ),
            );
          const untrusted = yield* Effect.promise(() =>
            sendHide({}).then(
              () => "accepted",
              () => "denied",
            ),
          );
          assert.equal(untrusted, "denied", "subframe is not the shell IPC owner");
          assert.equal(quick.isVisible(), true);

          yield* Effect.promise(() => sendHide(quick.webContents.mainFrame));
          assert.equal(
            quick.isDestroyed(),
            true,
            "hiding the last quick input has to close it so window-all-closed can run",
          );
          assert.equal(quitCount, 1);
        }),
      ).pipe(
        Effect.provide(layer),
        Effect.ensuring(
          Effect.sync(() => {
            bindQuickComposerHidden(null);
            ElectronWindow.forgetShellWebContents(quick.webContents.id);
            electronWindows.list = [];
            if (previousHost) bindShellHost(previousHost);
            detachLiveShellWindow(83);
            detachLiveShellWindow(84);
            shellCatalog().setResidence(previousResidence);
          }),
        ),
      );
    },
  );
});

function fakeLifecycleWindow(id: number): Electron.BrowserWindow & {
  readonly close: () => void;
} {
  let visible = false;
  let destroyed = false;
  const listeners = new Map<string, Array<() => void>>();
  const window = {
    get id() {
      if (destroyed) throw new TypeError("Object has been destroyed");
      return id;
    },
    webContents: { id: id + 100, mainFrame: {} },
    isDestroyed: () => destroyed,
    isVisible: () => visible && !destroyed,
    isMinimized: () => false,
    isMaximized: () => false,
    hide: () => {
      visible = false;
    },
    show: () => {
      visible = true;
    },
    focus: () => undefined,
    restore: () => {
      visible = true;
    },
    close: () => {
      if (destroyed) return;
      destroyed = true;
      visible = false;
      for (const listener of listeners.get("closed") ?? []) listener();
    },
    on: (event: string, listener: () => void) => {
      const current = listeners.get(event) ?? [];
      current.push(listener);
      listeners.set(event, current);
    },
  };
  return window as Electron.BrowserWindow & { readonly close: () => void };
}
