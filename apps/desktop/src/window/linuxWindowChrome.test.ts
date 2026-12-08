import type * as Electron from "electron";
import { describe, expect, it, vi } from "vite-plus/test";

import { WINDOW_MAXIMIZED_STATE_CHANNEL } from "../ipc/channels.ts";

import {
  bindLinuxEdgeToEdge,
  LINUX_FLOATING_CORNER_RADIUS,
  linuxWindowRegion,
} from "./linuxWindowChrome.ts";

function covers(rects: readonly Electron.Rectangle[], x: number, y: number): boolean {
  return rects.some(
    (rect) => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height,
  );
}

function createWindow(size: readonly [number, number] = [800, 600]) {
  const listeners = new Map<string, Array<() => void>>();
  const shapes: Electron.Rectangle[][] = [];
  const state = { destroyed: false, fullScreen: false, maximized: false, size: [...size] };
  return {
    shapes,
    state,
    isDestroyed: () => state.destroyed,
    isFullScreen: () => state.fullScreen,
    isMaximized: () => state.maximized,
    getSize: () => state.size as [number, number],
    setShape: (rects: Electron.Rectangle[]) => {
      shapes.push(rects.map((rect) => ({ ...rect })));
    },
    webContents: { send: vi.fn() },
    on: (event: string, listener: () => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    emit: (event: string) => {
      for (const listener of listeners.get(event) ?? []) listener();
    },
  };
}

describe("linuxWindowRegion", () => {
  it("drops the square corner while the window is floating", () => {
    const region = linuxWindowRegion({
      width: 800,
      height: 600,
      radius: LINUX_FLOATING_CORNER_RADIUS,
      edgeToEdge: false,
    });
    expect(covers(region, 0, 0)).toBe(false);
    expect(covers(region, 400, 300)).toBe(true);
    expect(region.some((rect) => rect.x === 0 && rect.width === 800)).toBe(true);
  });

  it("returns an empty region when the window is edge to edge", () => {
    expect(
      linuxWindowRegion({
        width: 800,
        height: 600,
        radius: LINUX_FLOATING_CORNER_RADIUS,
        edgeToEdge: true,
      }),
    ).toEqual([]);
  });
});

describe("bindLinuxEdgeToEdge", () => {
  it("clips the OS window while floating and clears that clip for maximize and fullscreen", () => {
    const window = createWindow();
    bindLinuxEdgeToEdge(window as unknown as Electron.BrowserWindow, "linux");

    const floating = window.shapes.at(-1) ?? [];
    expect(floating.length).toBeGreaterThan(0);
    expect(covers(floating, 0, 0)).toBe(false);
    expect(covers(floating, 400, 300)).toBe(true);

    window.state.maximized = true;
    window.emit("maximize");
    expect(window.shapes.at(-1)).toEqual([]);

    window.state.maximized = false;
    window.emit("unmaximize");
    expect(covers(window.shapes.at(-1) ?? [], 0, 0)).toBe(false);

    window.state.fullScreen = true;
    window.emit("enter-full-screen");
    expect(window.shapes.at(-1)).toEqual([]);

    window.state.fullScreen = false;
    window.emit("leave-full-screen");
    window.state.size = [640, 480];
    window.emit("resize");
    const resized = window.shapes.at(-1) ?? [];
    expect(covers(resized, 0, 0)).toBe(false);
    expect(covers(resized, 320, 240)).toBe(true);
  });

  it("publishes native maximize and restore without treating fullscreen as maximize", () => {
    const window = createWindow();
    bindLinuxEdgeToEdge(window as unknown as Electron.BrowserWindow, "linux");
    window.state.maximized = true;
    window.emit("maximize");
    window.emit("resize");

    window.state.maximized = false;
    window.emit("unmaximize");
    window.state.fullScreen = true;
    window.emit("enter-full-screen");

    expect(
      window.webContents.send.mock.calls.filter(
        ([channel]) => channel === WINDOW_MAXIMIZED_STATE_CHANNEL,
      ),
    ).toEqual([
      [WINDOW_MAXIMIZED_STATE_CHANNEL, false],
      [WINDOW_MAXIMIZED_STATE_CHANNEL, true],
      [WINDOW_MAXIMIZED_STATE_CHANNEL, false],
    ]);
  });

  it("leaves non-Linux windows unshaped", () => {
    const window = createWindow();
    bindLinuxEdgeToEdge(window as unknown as Electron.BrowserWindow, "darwin");
    expect(window.shapes).toEqual([]);
  });
});
