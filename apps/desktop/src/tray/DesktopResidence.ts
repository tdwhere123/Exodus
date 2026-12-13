import * as Effect from "effect/Effect";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import type { DesktopAppSettings } from "../settings/DesktopAppSettings.ts";
import { applySummonShortcut, shellCatalog, shellHost } from "../window/DesktopWindowManager.ts";

const TRAY_ICON =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAA4AAAAOCAYAAAAfSC3RAAAALElEQVQokWNgGAWjYBSMglEwCkYBDQ0NY2Bg+A8DCIMB/jMwMDAwMDAwMDAAAAwAAf8B6nH2l2sAAAAASUVORK5CYII=";
const TRAY_ATTENTION_ICON =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAA4AAAAOCAYAAAAfSC3RAAAAKElEQVQokWNgGAWjYBSMglEwCkbBKBgFo2AUjIJRMApGwdDRAA0NDWMAAAwAAf8B6kH0m2QAAAAASUVORK5CYII=";

let tray: Electron.Tray | null = null;
let hostPlatform: NodeJS.Platform = "linux";
let attentionCount = 0;
let registeredShortcut: string | null = null;
let installed = false;

export function noteTrayAttention(count: number): void {
  attentionCount = count;
  refreshTrayImage();
}

function refreshTrayImage(): void {
  if (!tray || tray.isDestroyed()) return;
  try {
    const image = Electron.nativeImage.createFromDataURL(
      attentionCount > 0 ? TRAY_ATTENTION_ICON : TRAY_ICON,
    );
    tray.setImage(image);
    if (hostPlatform === "darwin") image.setTemplateImage(attentionCount === 0);
  } catch {
    // Linux Wayland tray icons are NOT_VERIFIED without a desktop session.
  }
}

function summon(): void {
  const target = shellCatalog().residence().shortcutTarget;
  if (target === "main") shellHost()?.revealMain();
  else shellHost()?.focusQuickComposer();
}

function syncShortcut(): void {
  const shortcut = Electron.globalShortcut;
  if (
    !shortcut ||
    typeof shortcut.register !== "function" ||
    typeof shortcut.unregister !== "function"
  ) {
    return;
  }
  const next = shellCatalog().residence().shortcut;
  const applied = applySummonShortcut({
    previous: registeredShortcut,
    next,
    register: (accelerator, onFire) => shortcut.register(accelerator, onFire),
    unregister: (accelerator) => shortcut.unregister(accelerator),
    onFire: summon,
  });
  registeredShortcut = applied.accelerator;
  shellCatalog().setResidence({ shortcut: applied.accelerator });
}

// The tray edits a startup preference. It never stops or starts a running Host.
export function syncLocalEnvironmentPreference(enabled: boolean): void {
  shellCatalog().setResidence({ localEnvironmentOnStartup: enabled });
  rebuildTrayMenu();
}

export const saveLocalEnvironmentPreference = Effect.fn(
  "desktop.tray.saveLocalEnvironmentPreference",
)(function* (
  settings: Pick<DesktopAppSettings["Service"], "setLocalEnvironmentEnabled">,
  enabled: boolean,
) {
  const saved = yield* settings.setLocalEnvironmentEnabled(enabled);
  syncLocalEnvironmentPreference(saved.settings.localEnvironmentEnabled);
});

function rebuildTrayMenu(): void {
  if (!tray || tray.isDestroyed()) return;
  const policy = shellCatalog().residence();
  const menu = Electron.Menu.buildFromTemplate([
    { label: m(msg("Open Main Window")), click: () => shellHost()?.revealMain() },
    { label: m(msg("Quick Composer")), click: () => shellHost()?.focusQuickComposer() },
    { type: "separator" },
    {
      label: policy.localEnvironmentOnStartup
        ? m(msg("Disable Local Environment on Next Launch"))
        : m(msg("Enable Local Environment on Next Launch")),
      click: () => shellHost()?.setLocalEnvironmentEnabled(!policy.localEnvironmentOnStartup),
    },
    {
      label: m(msg("Summon Main Window")),
      type: "checkbox",
      checked: policy.shortcutTarget === "main",
      click: () => {
        shellCatalog().setResidence({
          shortcutTarget:
            shellCatalog().residence().shortcutTarget === "main" ? "quick-composer" : "main",
        });
        rebuildTrayMenu();
      },
    },
    {
      label: m(msg("Enable Summon Shortcut")),
      type: "checkbox",
      checked: policy.shortcut !== null,
      click: () => {
        shellCatalog().setResidence({
          shortcut:
            shellCatalog().residence().shortcut === null ? "CommandOrControl+Shift+Space" : null,
        });
        syncShortcut();
        rebuildTrayMenu();
      },
    },
    {
      label: m(msg("Hide Quick Composer After Send")),
      type: "checkbox",
      checked: policy.autoHideQuickComposer,
      click: () => {
        shellCatalog().setResidence({
          autoHideQuickComposer: !shellCatalog().residence().autoHideQuickComposer,
        });
        rebuildTrayMenu();
      },
    },
    {
      label: m(msg("Minimize to Tray When Closing")),
      type: "checkbox",
      checked: policy.closeToTray,
      click: () => {
        shellCatalog().setResidence({ closeToTray: !shellCatalog().residence().closeToTray });
        rebuildTrayMenu();
      },
    },
    { type: "separator" },
    { label: m(msg("Quit")), click: () => shellHost()?.quit() },
  ]);
  tray.setContextMenu(menu);
}

function ensureTray(): void {
  if (!shellCatalog().residence().trayEnabled) {
    destroyTray();
    return;
  }
  if (
    typeof Electron.Tray !== "function" ||
    typeof Electron.nativeImage?.createFromDataURL !== "function"
  ) {
    return;
  }
  if (tray && !tray.isDestroyed()) return;
  try {
    tray = new Electron.Tray(Electron.nativeImage.createFromDataURL(TRAY_ICON));
    tray.setToolTip("Exodus");
    tray.on("click", () => shellHost()?.revealMain());
    shellCatalog().setResidence({ trayReady: true });
    refreshTrayImage();
    rebuildTrayMenu();
  } catch {
    // Linux Wayland tray icons are NOT_VERIFIED without a desktop session.
    shellCatalog().setResidence({ trayReady: false });
    tray = null;
  }
}

function destroyTray(): void {
  shellCatalog().setResidence({ trayReady: false });
  if (!tray) return;
  try {
    if (!tray.isDestroyed()) tray.destroy();
  } catch {
    // The tray may already be gone when the session display disconnects.
  }
  tray = null;
}

export function installDesktopResidence(platform?: NodeJS.Platform): void {
  if (platform !== undefined) hostPlatform = platform;
  if (installed) {
    syncShortcut();
    ensureTray();
    return;
  }
  if (
    typeof Electron.globalShortcut?.register !== "function" &&
    typeof Electron.Tray !== "function"
  ) {
    return;
  }
  installed = true;
  syncShortcut();
  ensureTray();
}
