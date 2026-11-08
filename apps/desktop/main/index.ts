import { app, BrowserWindow } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import {
  getRuntimeBridgeConfig,
  registerRuntimeBridgeIpc,
  setRuntimeBridgeConfig,
  tryLoadRuntimeUrlFile,
} from "./runtime-bridge.js";

const here = path.dirname(fileURLToPath(import.meta.url));

let mainWindow: BrowserWindow | null = null;

/**
 * Configure Runtime connection from env (no secrets in argv logs):
 * - EXODUS_RUNTIME_BASE_URL=http://127.0.0.1:<port>
 * - EXODUS_PROFILE_DIR=<profile>  (main reads local-auth.json)
 * Optional: EXODUS_RUNTIME_URL_FILE with a single URL line.
 */
function configureRuntimeFromEnv(): void {
  const fromFile = process.env.EXODUS_RUNTIME_URL_FILE
    ? tryLoadRuntimeUrlFile(process.env.EXODUS_RUNTIME_URL_FILE)
    : null;
  setRuntimeBridgeConfig({
    baseUrl:
      process.env.EXODUS_RUNTIME_BASE_URL?.trim() ||
      fromFile ||
      getRuntimeBridgeConfig().baseUrl,
    profileDir: process.env.EXODUS_PROFILE_DIR?.trim() || getRuntimeBridgeConfig().profileDir,
  });
}

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    webPreferences: {
      preload: path.join(here, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const viteIndex = path.join(here, "../renderer-ui/index.html");
  const legacyIndex = path.join(here, "../../renderer/index.html");
  const target = existsSync(viteIndex) ? viteIndex : legacyIndex;
  await mainWindow.loadFile(target);
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  configureRuntimeFromEnv();
  registerRuntimeBridgeIpc(() => mainWindow);
  void createWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
