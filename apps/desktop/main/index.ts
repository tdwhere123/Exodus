import { app, BrowserWindow } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Empty Electron main shell — loads Vite-built renderer UI when present. */
async function createWindow(): Promise<void> {
  const win = new BrowserWindow({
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
  await win.loadFile(target);
}

app.whenReady().then(() => {
  void createWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
