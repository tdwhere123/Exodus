import { Wakeups } from "@exodus/client-runtime/host/connection";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";

const native = vi.hoisted(() => ({
  listeners: new Map<string, (event: { isActive: boolean }) => void>(),
}));
vi.mock("@capacitor/app", () => ({
  App: {
    addListener: async (name: string, listener: (event: { isActive: boolean }) => void) => {
      native.listeners.set(name, listener);
      return { remove: async () => native.listeners.delete(name) };
    },
    getLaunchUrl: async () => undefined,
    minimizeApp: async () => {},
  },
}));
vi.mock("@capacitor/status-bar", () => ({
  StatusBar: { setStyle: async () => {} },
  Style: { Dark: "DARK", Light: "LIGHT" },
}));

import { layerWakeups } from "~/connection/desktopCapabilities";
import { installCapacitorRuntime, subscribeCapacitorAppActive } from "~/platform/capacitorRuntime";

it.effect(
  "routes native foreground events into the existing connection wakeup stream and releases its listener",
  () =>
    Effect.gen(function* () {
      vi.stubGlobal("Capacitor", { isNativePlatform: () => true, getPlatform: () => "android" });
      const originalOpen = window.open;
      const received: Wakeups.ConnectionWakeup[] = [];
      let activeCount = 0;
      const unsubscribe = subscribeCapacitorAppActive(() => {
        activeCount += 1;
      });
      const fiber = yield* Effect.forkChild(
        Effect.gen(function* () {
          const wakeups = yield* Wakeups.ConnectionWakeups;
          yield* Stream.runForEach(wakeups.changes, (reason) =>
            Effect.sync(() => {
              received.push(reason);
            }),
          );
        }).pipe(Effect.provide(layerWakeups)),
      );
      try {
        yield* Effect.promise(async () => {
          installCapacitorRuntime();
          await expect.poll(() => native.listeners.has("appStateChange")).toBe(true);
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          native.listeners.get("appStateChange")!({ isActive: false });
          expect(activeCount).toBe(0);
          native.listeners.get("appStateChange")!({ isActive: true });
          await expect.poll(() => received).toContain("application-active");
          expect(activeCount).toBe(1);
          unsubscribe();
          native.listeners.get("appStateChange")!({ isActive: true });
          expect(activeCount).toBe(1);
        });
      } finally {
        unsubscribe();
        yield* Fiber.interrupt(fiber);
        window.open = originalOpen;
        vi.unstubAllGlobals();
      }
    }),
);
