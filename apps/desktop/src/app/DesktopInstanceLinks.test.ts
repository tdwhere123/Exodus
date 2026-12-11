// @effect-diagnostics nodeBuiltinImport:off - Uses a temporary profile directory to verify synchronous pre-ready GPU cache clearing.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodePathLayer from "@effect/platform-node/NodePath";
import * as HostProcess from "@exodus/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { afterAll, beforeEach, vi } from "vite-plus/test";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLifecycle from "./DesktopLifecycle.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";

const tempAppDataDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-desktop-links-"));
afterAll(() => {
  NodeFS.rmSync(tempAppDataDir, { recursive: true, force: true });
});

const ignoreWebLinks = DesktopWebLinks.DesktopWebLinks.of({
  receive: () => Effect.void,
  setRendererReady: () => Effect.void,
});

function layerPreReadyHarness(input: {
  readonly isDevelopment?: boolean;
  readonly events?: Array<string>;
  readonly platform?: NodeJS.Platform;
  readonly lockAcquired?: boolean;
  readonly listeners?: Map<string, (...args: Array<unknown>) => void>;
}) {
  const events = input.events ?? [];
  const listeners = input.listeners ?? new Map<string, (...args: Array<unknown>) => void>();
  const environment = DesktopEnvironment.DesktopEnvironment.of({
    stateDir: tempAppDataDir,
    isDevelopment: input.isDevelopment ?? true,
    appDataDirectory: tempAppDataDir,
    appImagePath: Option.none(),
    platform: input.platform ?? "darwin",
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);

  const electronApp = {
    setPath: (name: string, value: string) =>
      Effect.sync(() => {
        events.push(`setPath:${name}:${value}`);
      }),
    requestSingleInstanceLock: Effect.sync(() => {
      events.push("requestSingleInstanceLock");
      return input.lockAcquired ?? true;
    }),
    quit: Effect.sync(() => {
      events.push("quit");
    }),
    onBeforeQuitForUpdate: () => Effect.void,
    on: (name: string, listener: (...args: Array<unknown>) => void) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          events.push(`on:${name}`);
          listeners.set(name, listener);
        }),
        () =>
          Effect.sync(() => {
            listeners.delete(name);
          }),
      ).pipe(Effect.asVoid),
  } as unknown as ElectronApp.ElectronApp["Service"];

  const preReady = DesktopLifecycle.layerPreReady.pipe(
    Layer.provide(
      Layer.mergeAll(
        NodePathLayer.layerPosix,
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, environment),
        Layer.succeed(ElectronApp.ElectronApp, electronApp),
      ),
    ),
  );

  return {
    preReady,
    baseServices: Layer.mergeAll(
      DesktopLifecycle.layer,
      DesktopShutdown.layer,
      DesktopState.layer,
      Layer.succeed(DesktopEnvironment.DesktopEnvironment, environment),
      Layer.mock(DesktopWindow.DesktopWindow, {}),
      Layer.mock(ElectronTheme.ElectronTheme, { onUpdated: () => Effect.void }),
    ),
  };
}

describe("DesktopLifecycle pre-ready lock and instance links", () => {
  beforeEach(() => {
    NodeFS.rmSync(NodePath.join(tempAppDataDir, "exodus-release"), {
      recursive: true,
      force: true,
    });
    NodeFS.rmSync(NodePath.join(tempAppDataDir, "exodus-dev"), { recursive: true, force: true });
  });

  it.each([
    {
      name: "packaged macOS",
      isDevelopment: false,
      platform: "darwin" as const,
      userData: NodePath.join(tempAppDataDir, "exodus-release"),
    },
    {
      name: "packaged Linux",
      isDevelopment: false,
      platform: "linux" as const,
      userData: NodePath.join(tempAppDataDir, "exodus-release"),
    },
    {
      name: "packaged Windows",
      isDevelopment: false,
      platform: "win32" as const,
      userData: NodePath.join(tempAppDataDir, "exodus-release"),
    },
    {
      name: "development",
      isDevelopment: true,
      platform: "win32" as const,
      userData: NodePath.join(tempAppDataDir, "exodus-dev"),
    },
  ])(
    "configures userData, lock, GPU caches, and early listeners synchronously ($name)",
    ({ isDevelopment, platform, userData }) => {
      const events: Array<string> = [];
      NodeFS.mkdirSync(NodePath.join(userData, "GPUCache"), { recursive: true });
      const { preReady } = layerPreReadyHarness({ isDevelopment, events, platform });

      // oxlint-disable-next-line exodus/no-manual-effect-runtime-in-tests -- The assertion IS that the layer builds synchronously; it.effect would mask a regression to async.
      Effect.runSync(Effect.scoped(Layer.build(preReady)));

      assert.deepEqual(events, [
        `setPath:userData:${userData}`,
        "requestSingleInstanceLock",
        "on:second-instance",
        "on:open-url",
      ]);
      assert.isFalse(NodeFS.existsSync(NodePath.join(userData, "GPUCache")));
    },
  );

  it.effect.each(["before register", "after register"] as const)(
    "reveals the running window when a second instance launches %s",
    (entry) => {
      const quit = vi.fn();
      const listeners = new Map<string, (...args: Array<unknown>) => void>();
      const revealed = Promise.withResolvers<unknown>();
      const window = { id: 1 };
      const electronApp = {
        quit: Effect.sync(quit),
        onBeforeQuitForUpdate: () => Effect.void,
        on: (eventName: string, listener: (...args: Array<unknown>) => void) =>
          Effect.sync(() => {
            listeners.set(eventName, listener);
          }),
      } as unknown as ElectronApp.ElectronApp["Service"];
      const electronWindow = {
        currentMainOrFirst: Effect.succeedSome(window),
        reveal: (value: unknown) => Effect.sync(() => revealed.resolve(value)),
      } as unknown as ElectronWindow.ElectronWindow["Service"];
      const { preReady, baseServices } = layerPreReadyHarness({ listeners });

      return Effect.gen(function* () {
        const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
        if (entry === "before register") listeners.get("second-instance")?.({}, ["exodus"]);
        yield* lifecycle.register;

        assert.equal(quit.mock.calls.length, 0);
        if (entry === "after register") listeners.get("second-instance")!({}, ["exodus"]);
        assert.strictEqual(yield* Effect.promise(() => revealed.promise), window);
      }).pipe(
        Effect.scoped,
        Effect.provide(Layer.mergeAll(baseServices, preReady)),
        Effect.provideService(ElectronApp.ElectronApp, electronApp),
        Effect.provideService(ElectronWindow.ElectronWindow, electronWindow),
        Effect.provideService(DesktopWebLinks.DesktopWebLinks, ignoreWebLinks),
      );
    },
  );

  it.effect("delivers each queued startup link once, before later links", () => {
    const listeners = new Map<string, (...args: Array<unknown>) => void>();
    const received: Array<string> = [];
    const first = "exodus://new?prompt=first";
    const second = "exodus://threads/env-1/thread-1";
    const later = "exodus://new?prompt=later";
    const launchPair = "exodus://pair?pairingUrl=https%3A%2F%2Fvps.example.com%2F%23token%3Dabc";
    const delivered = Promise.withResolvers<void>();
    const electronApp = {
      onBeforeQuitForUpdate: () => Effect.void,
      on: (name: string, listener: (...args: Array<unknown>) => void) =>
        Effect.sync(() => {
          listeners.set(name, listener);
        }),
    } as unknown as ElectronApp.ElectronApp["Service"];
    const { preReady, baseServices } = layerPreReadyHarness({ listeners });

    return Effect.gen(function* () {
      const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
      listeners.get("second-instance")?.({}, ["exodus", first]);
      listeners.get("second-instance")?.({}, ["exodus", second]);
      listeners.get("open-url")?.({ preventDefault: () => undefined }, launchPair);
      assert.deepEqual(received, []);

      yield* lifecycle.register;
      listeners.get("second-instance")!({}, ["exodus", later]);
      yield* Effect.promise(() => delivered.promise);

      assert.deepEqual(received, [launchPair, first, second, later]);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.mergeAll(baseServices, preReady)),
      Effect.provideService(ElectronApp.ElectronApp, electronApp),
      Effect.provideService(
        ElectronWindow.ElectronWindow,
        {} as ElectronWindow.ElectronWindow["Service"],
      ),
      Effect.provideService(
        DesktopWebLinks.DesktopWebLinks,
        DesktopWebLinks.DesktopWebLinks.of({
          receive: (url) =>
            Effect.sync(() => {
              received.push(url);
              if (url === later) delivered.resolve();
            }),
          setRendererReady: () => Effect.void,
        }),
      ),
    );
  });

  it.effect.each(["darwin", "win32", "linux"] as const)(
    "quits a second launch before initializing the application runtime on %s",
    (platform) =>
      Effect.gen(function* () {
        const events: Array<string> = [];
        const { preReady } = layerPreReadyHarness({
          isDevelopment: false,
          events,
          platform,
          lockAcquired: false,
        });
        const runtime = preReady.pipe(
          Layer.flatMap(() =>
            Layer.effectDiscard(
              Effect.sync(() => {
                events.push("initializeApplicationRuntime");
              }),
            ),
          ),
        );
        const exit = yield* Effect.exit(Effect.scoped(Layer.build(runtime)));

        assert.isTrue(Exit.hasInterrupts(exit));
        assert.deepEqual(events, [
          `setPath:userData:${NodePath.join(tempAppDataDir, "exodus-release")}`,
          "requestSingleInstanceLock",
          "quit",
        ]);
      }),
  );

  it.effect("provider auth deep links navigate and reveal the running desktop", () => {
    const listeners = new Map<string, (...args: Array<unknown>) => void>();
    const revealed = Promise.withResolvers<void>();
    const loadURL = vi.fn(async (_url: string) => undefined);
    const window = { loadURL };
    const electronApp = {
      onBeforeQuitForUpdate: () => Effect.void,
      on: (name: string, listener: (...args: Array<unknown>) => void) =>
        Effect.sync(() => {
          listeners.set(name, listener);
        }),
    } as unknown as ElectronApp.ElectronApp["Service"];
    const electronWindow = {
      currentMainOrFirst: Effect.succeedSome(window),
      reveal: () => Effect.sync(() => revealed.resolve()),
    } as unknown as ElectronWindow.ElectronWindow["Service"];
    const { preReady, baseServices } = layerPreReadyHarness({ listeners });

    return Effect.gen(function* () {
      const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
      yield* lifecycle.register;
      const event = { preventDefault: vi.fn() };
      listeners.get("open-url")!(event, "exodus-dev://app/auth/callback?code=ignored-code");
      listeners.get("open-url")!(event, "exodus://app/welcome");
      assert.equal(loadURL.mock.calls.length, 0);
      assert.equal(event.preventDefault.mock.calls.length, 0);

      listeners.get("second-instance")!({}, [
        "exodus",
        "exodus-dev://app/settings/providers?instanceId=work&code=never-forward",
      ]);
      yield* Effect.promise(() => revealed.promise);
      assert.deepEqual(loadURL.mock.calls, [
        ["exodus-dev://app/settings/providers?instanceId=work"],
      ]);

      listeners.get("open-url")!(event, "exodus-dev://app/welcome#agents:machine-id");
      assert.equal(event.preventDefault.mock.calls.length, 1);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.mergeAll(baseServices, preReady)),
      Effect.provideService(ElectronApp.ElectronApp, electronApp),
      Effect.provideService(ElectronWindow.ElectronWindow, electronWindow),
      Effect.provideService(DesktopWebLinks.DesktopWebLinks, ignoreWebLinks),
    );
  });

  it.effect("hands web and app links to the renderer and leaves other links alone", () =>
    Effect.gen(function* () {
      const listeners = new Map<string, (...args: Array<unknown>) => void>();
      const electronApp = {
        whenReady: Effect.void,
        onBeforeQuitForUpdate: () => Effect.void,
        on: (name: string, listener: (...args: Array<unknown>) => void) =>
          Effect.sync(() => {
            listeners.set(name, listener);
          }),
      } as unknown as ElectronApp.ElectronApp["Service"];
      const received: Array<string> = [];
      const pairLink = "exodus://pair?pairingUrl=https%3A%2F%2Fvps.example.com%2F%23token%3Dabc";
      const { preReady, baseServices } = layerPreReadyHarness({ listeners });

      yield* Effect.gen(function* () {
        const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
        yield* lifecycle.register;
        const open = (url: string) => {
          const event = { preventDefault: vi.fn() };
          listeners.get("open-url")!(event, url);
          return event.preventDefault.mock.calls.length;
        };
        assert.strictEqual(open("https://example.com/page"), 1);
        assert.strictEqual(open("http://localhost:3000/"), 1);
        assert.strictEqual(open("exodus://new?prompt=hi"), 1);
        assert.strictEqual(open("exodus://threads/env-1/thread-1"), 1);
        assert.strictEqual(open(pairLink), 1);
        assert.strictEqual(open("exodus://pair"), 0);
        assert.strictEqual(open("mailto:hello@example.com"), 0);
        assert.strictEqual(open("exodus://somewhere-else"), 0);
        yield* Effect.yieldNow;
        assert.deepStrictEqual(received, [
          "https://example.com/page",
          "http://localhost:3000/",
          "exodus://new?prompt=hi",
          "exodus://threads/env-1/thread-1",
          pairLink,
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provide(Layer.mergeAll(baseServices, preReady)),
        Effect.provideService(HostProcess.Arguments, ["exodus"]),
        Effect.provideService(ElectronApp.ElectronApp, electronApp),
        Effect.provideService(
          ElectronWindow.ElectronWindow,
          {} as ElectronWindow.ElectronWindow["Service"],
        ),
        Effect.provideService(
          DesktopWebLinks.DesktopWebLinks,
          DesktopWebLinks.DesktopWebLinks.of({
            receive: (url) => Effect.sync(() => void received.push(url)),
            setRendererReady: () => Effect.void,
          }),
        ),
      );
    }),
  );
});
