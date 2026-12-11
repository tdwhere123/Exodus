import { assert, describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { beforeEach, vi } from "vite-plus/test";

const { getAppMetricsMock, getSystemLocaleMock, getUserDefaultMock, appEmitter } = vi.hoisted(
  () => {
    const EventEmitter = process.getBuiltinModule("node:events").EventEmitter;
    return {
      getAppMetricsMock: vi.fn(),
      getSystemLocaleMock: vi.fn(() => "en-GB"),
      getUserDefaultMock: vi.fn((_key: string) => false),
      appEmitter: new EventEmitter(),
    };
  },
);

vi.mock("electron", () => ({
  app: Object.assign(appEmitter, {
    getSystemLocale: getSystemLocaleMock,
    getAppMetrics: getAppMetricsMock,
  }),
  systemPreferences: {
    getUserDefault: getUserDefaultMock,
  },
}));

import * as ElectronApp from "./ElectronApp.ts";

describe("ElectronApp", () => {
  beforeEach(() => {
    getSystemLocaleMock.mockReset();
    getUserDefaultMock.mockReset();
  });

  it("keeps the macOS region override and hour cycle in the locale tag", () => {
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en_GB"), "en-GB");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en-US@rg=nlzzzz", "h12"), "en-NL-u-hc-h12");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en_US@rg=nlzzzz"), "en-NL");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en-GB", "h23"), "en-GB-u-hc-h23");
  });

  it("drops ICU keywords Intl cannot read instead of losing the whole locale", () => {
    assert.strictEqual(ElectronApp.toSystemLocaleTag("de_DE@calendar=buddhist"), "de-DE");
  });

  it.effect("follows LC_TIME on Linux when it differs from the language", () =>
    Effect.gen(function* () {
      const electronApp = yield* ElectronApp.ElectronApp;
      const systemLocale = yield* electronApp.systemLocale.pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Environment, {
          LANG: "en_US.UTF-8",
          LC_TIME: "de_DE.UTF-8",
        }),
      );

      assert.strictEqual(systemLocale, "de-DE");
    }).pipe(Effect.provide(ElectronApp.layer)),
  );

  it.effect("falls back to Chromium's locale on Linux when the time locale is C", () =>
    Effect.gen(function* () {
      getSystemLocaleMock.mockImplementationOnce(() => "fr-FR");
      const electronApp = yield* ElectronApp.ElectronApp;
      const systemLocale = yield* electronApp.systemLocale.pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Environment, { LANG: "C.UTF-8" }),
      );

      assert.strictEqual(systemLocale, "fr-FR");
    }).pipe(Effect.provide(ElectronApp.layer)),
  );
});

it.effect("reads both macOS hour preferences without overriding explicit formats", () =>
  Effect.gen(function* () {
    for (const [preference, expected] of [
      ["AppleICUForce12HourTime", "en-NL-u-hc-h12"],
      ["AppleICUForce24HourTime", "en-NL-u-hc-h23"],
      ["", "en-NL"],
    ]) {
      getSystemLocaleMock.mockReturnValue("en_US@rg=nlzzzz");
      getUserDefaultMock.mockImplementation((key) => key === preference);
      const locale = yield* ElectronApp.make.systemLocale.pipe(
        Effect.provideService(HostProcess.Platform, "darwin"),
      );
      assert.strictEqual(locale, expected);
      for (const hour12 of [true, false]) {
        assert.strictEqual(
          new Intl.DateTimeFormat(locale, { hour: "numeric", hour12 }).resolvedOptions().hour12,
          hour12,
        );
      }
    }
  }),
);

describe("ElectronApp.restartAudio", () => {
  const audio = { pid: 42, type: "Utility", serviceName: "audio.mojom.AudioService" };
  const kill = vi.fn();

  it.effect("coalesces recovery and waits for its own audio utility to exit", () =>
    Effect.gen(function* () {
      getAppMetricsMock.mockReturnValue([
        { pid: 1, type: "Utility", serviceName: "network.mojom.NetworkService" },
        { pid: 2, type: "Browser", serviceName: audio.serviceName },
        audio,
      ]);
      const started = Promise.withResolvers<void>();
      kill.mockReset().mockImplementation(() => {
        started.resolve();
      });
      const restart = ElectronApp.makeRestartAudio(kill);
      const pending = yield* Effect.forkChild(
        Effect.all([restart(), restart()], { concurrency: "unbounded" }),
      );
      yield* Effect.promise(() => started.promise);
      appEmitter.emit(
        "child-process-gone",
        {},
        { type: "Utility", serviceName: "network.mojom.NetworkService" },
      );
      expect(appEmitter.listenerCount("child-process-gone")).toBe(1);
      appEmitter.emit("child-process-gone", {}, audio);
      expect(yield* Fiber.join(pending)).toEqual([true, true]);
      expect(kill.mock.calls).toEqual([[42, "SIGTERM"]]);
      expect(appEmitter.listenerCount("child-process-gone")).toBe(0);
    }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect.each(["linux", "darwin", "win32"] as const)(
    "leaves other processes alone on %s",
    (platform) =>
      Effect.gen(function* () {
        getAppMetricsMock.mockReturnValue([
          { pid: 1, type: "Utility", serviceName: "network.mojom.NetworkService" },
        ]);
        kill.mockReset();
        const restart = ElectronApp.makeRestartAudio(kill);
        expect(yield* restart().pipe(Effect.provideService(HostProcess.Platform, platform))).toBe(
          false,
        );
        expect(kill).not.toHaveBeenCalled();
      }),
  );
});
