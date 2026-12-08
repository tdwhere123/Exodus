import type * as Electron from "electron";

import {
  WINDOW_FULLSCREEN_STATE_CHANNEL,
  WINDOW_MAXIMIZED_STATE_CHANNEL,
} from "../ipc/channels.ts";

const LINUX_BACKGROUND = "#00000000";

/** Matches `--ex-radius-floating`. The OS shape, not a descendant's CSS radius, clips the window. */
export const LINUX_FLOATING_CORNER_RADIUS = 16;

export function linuxWindowRegion(input: {
  readonly width: number;
  readonly height: number;
  readonly radius: number;
  readonly edgeToEdge: boolean;
}): Electron.Rectangle[] {
  if (input.edgeToEdge) return [];
  const width = Math.floor(input.width);
  const height = Math.floor(input.height);
  if (width <= 0 || height <= 0) return [];
  const radius = Math.min(
    Math.max(0, Math.floor(input.radius)),
    Math.floor(Math.min(width, height) / 2),
  );
  if (radius === 0) return [];
  const rows: Electron.Rectangle[] = [];
  for (let y = 0; y < height; y += 1) {
    const edge = Math.min(y, height - 1 - y);
    const inset = edge >= radius ? 0 : roundedInset(radius, edge);
    const span = width - inset * 2;
    if (span <= 0) continue;
    const previous = rows.at(-1);
    if (
      previous &&
      previous.x === inset &&
      previous.width === span &&
      previous.y + previous.height === y
    ) {
      rows[rows.length - 1] = { ...previous, height: previous.height + 1 };
      continue;
    }
    rows.push({ x: inset, y, width: span, height: 1 });
  }
  return rows;
}

function roundedInset(radius: number, distanceFromEdge: number): number {
  const delta = radius - distanceFromEdge - 0.5;
  return Math.min(
    radius,
    Math.max(0, Math.ceil(radius - Math.sqrt(Math.max(0, radius * radius - delta * delta)))),
  );
}

export function syncLinuxWindowShape(window: Electron.BrowserWindow): void {
  if (window.isDestroyed()) return;
  const [width = 0, height = 0] = window.getSize();
  window.setShape(
    linuxWindowRegion({
      width,
      height,
      radius: LINUX_FLOATING_CORNER_RADIUS,
      edgeToEdge: window.isFullScreen() || window.isMaximized(),
    }),
  );
}

export function platformTitleBar(
  platform: NodeJS.Platform,
  overlay: { readonly color: string; readonly height: number; readonly symbolColor: string },
): {
  readonly titleBarStyle: "hidden";
  readonly titleBarOverlay?: {
    readonly color: string;
    readonly height: number;
    readonly symbolColor: string;
  };
} {
  return platform === "linux"
    ? { titleBarStyle: "hidden" }
    : { titleBarStyle: "hidden", titleBarOverlay: overlay };
}

export function linuxWindowOptions(
  platform: NodeJS.Platform,
  fallbackBackground: string,
): { readonly backgroundColor: string; readonly transparent?: true } {
  return platform === "linux"
    ? { transparent: true, backgroundColor: LINUX_BACKGROUND }
    : { backgroundColor: fallbackBackground };
}

export function windowBackgroundColor(platform: NodeJS.Platform, fallback: string): string {
  return platform === "linux" ? LINUX_BACKGROUND : fallback;
}

export function bindLinuxEdgeToEdge(
  window: Electron.BrowserWindow,
  platform: NodeJS.Platform,
): void {
  if (platform !== "linux") return;
  let lastMaximized: boolean | undefined;
  const publishMaximized = () => {
    const maximized = window.isMaximized();
    if (lastMaximized === maximized) return;
    lastMaximized = maximized;
    window.webContents.send(WINDOW_MAXIMIZED_STATE_CHANNEL, maximized);
  };
  const publish = () => {
    if (window.isDestroyed()) return;
    syncLinuxWindowShape(window);
    publishMaximized();
    window.webContents.send(
      WINDOW_FULLSCREEN_STATE_CHANNEL,
      window.isFullScreen() || window.isMaximized(),
    );
  };
  window.on("enter-full-screen", publish);
  window.on("leave-full-screen", publish);
  window.on("maximize", publish);
  window.on("unmaximize", publish);
  window.on("resize", () => {
    if (window.isDestroyed()) return;
    syncLinuxWindowShape(window);
    publishMaximized();
  });
  publish();
}
