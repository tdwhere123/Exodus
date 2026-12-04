import * as Electron from "electron";

import { WINDOW_FULLSCREEN_STATE_CHANNEL } from "../ipc/channels.ts";

const LINUX_BACKGROUND = "#00000000";

export function platformTitleBar(
  platform: NodeJS.Platform,
  overlay: { readonly color: string; readonly height: number; readonly symbolColor: string },
): {
  readonly titleBarStyle: "hidden";
  readonly titleBarOverlay?: { readonly color: string; readonly height: number; readonly symbolColor: string };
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
  const publish = () => {
    if (window.isDestroyed()) return;
    window.webContents.send(
      WINDOW_FULLSCREEN_STATE_CHANNEL,
      window.isFullScreen() || window.isMaximized(),
    );
  };
  window.on("enter-full-screen", publish);
  window.on("leave-full-screen", publish);
  window.on("maximize", publish);
  window.on("unmaximize", publish);
}
