// @effect-diagnostics-next-line nodeBuiltinImport:off - Linux tray host availability is probed synchronously when initializing Electron.Tray.
import * as NodeChildProcess from "node:child_process";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import type {
  DesktopAppSettings,
  DesktopShellPreferences,
} from "../settings/DesktopAppSettings.ts";
import { applySummonShortcut, shellCatalog, shellHost } from "../window/DesktopWindowManager.ts";

const TRAY_ICON =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAA4AAAAOCAYAAAAfSC3RAAAALElEQVQokWNgGAWjYBSMglEwCkYBDQ0NY2Bg+A8DCIMB/jMwMDAwMDAwMDAAAAwAAf8B6nH2l2sAAAAASUVORK5CYII=";
const TRAY_ATTENTION_ICON =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAA4AAAAOCAYAAAAfSC3RAAAAKElEQVQokWNgGAWjYBSMglEwCkbBKBgFo2AUjIJRMApGwdDRAA0NDWMAAAwAAf8B6kH0m2QAAAAASUVORK5CYII=";

const LINUX_STATUS_NOTIFIER_WATCHERS = [
  "org.kde.StatusNotifierWatcher",
  "org.freedesktop.StatusNotifierWatcher",
] as const;

function probeDbusNameHasOwner(name: string, env: NodeJS.ProcessEnv): boolean {
  const result = NodeChildProcess.spawnSync(
    "dbus-send",
    [
      "--session",
      "--print-reply",
      "--dest=org.freedesktop.DBus",
      "/org/freedesktop/DBus",
      "org.freedesktop.DBus.NameHasOwner",
      `string:${name}`,
    ],
    {
      env,
      encoding: "utf8",
      timeout: 300,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  return (
    result.status === 0 && typeof result.stdout === "string" && /boolean\s+true/.test(result.stdout)
  );
}

export function hasLinuxTrayHost(options?: {
  readonly env?: NodeJS.ProcessEnv;
  readonly probeDbusName?: (name: string) => boolean;
}): boolean {
  const env = options?.env ?? process.env;
  if (!env.DBUS_SESSION_BUS_ADDRESS?.trim()) {
    return false;
  }
  const probe = options?.probeDbusName ?? ((name: string) => probeDbusNameHasOwner(name, env));
  return LINUX_STATUS_NOTIFIER_WATCHERS.some((name) => {
    try {
      return probe(name);
    } catch {
      return false;
    }
  });
}

let tray: Electron.Tray | null = null;
let hostPlatform: NodeJS.Platform = "linux";
let attentionCount = 0;
let registeredShortcut: string | null = null;
let installed = false;
let linuxTrayHostProbe: () => boolean = () => hasLinuxTrayHost();
const preferenceWrites = Semaphore.makeUnsafe(1);
type ResidencePreferences = NonNullable<DesktopShellPreferences["residence"]>;
let preferences: ResidencePreferences | null = null;
let settings: Pick<DesktopAppSettings["Service"], "setShellPreferences"> | null = null;

export function configureResidence(
  service: Pick<DesktopAppSettings["Service"], "setShellPreferences">,
  saved: ResidencePreferences | undefined,
) {
  settings = service;
  const { trayEnabled, closeToTray, shortcut, shortcutTarget, autoHideQuickComposer } =
    shellCatalog().residence();
  preferences = saved ?? {
    trayEnabled,
    closeToTray,
    shortcut,
    shortcutTarget,
    autoHideQuickComposer,
  };
  shellCatalog().setResidence(preferences);
}

function showWarning(message: string) {
  void Electron.dialog.showMessageBox({ type: "warning", message });
}

export const saveResidence = Effect.fn("desktop.tray.saveResidence")(function* (
  patch: Partial<ResidencePreferences>,
) {
  if (!settings || !preferences) return false;
  const residence = { ...preferences, ...patch };
  const saved = yield* settings.setShellPreferences({ residence }).pipe(Effect.option);
  if (saved._tag === "None") {
    showWarning(
      m(msg("Could not save the desktop preferences. Your previous settings are still in use.")),
    );
    rebuildTrayMenu();
    return false;
  }
  const shortcutChanged = preferences.shortcut !== residence.shortcut;
  preferences = residence;
  shellCatalog().setResidence({ ...residence, shortcut: registeredShortcut });
  if (shortcutChanged) syncShortcut();
  ensureTray();
  rebuildTrayMenu();
  return !shortcutChanged || registeredShortcut === residence.shortcut;
}, preferenceWrites.withPermits(1));

function changeResidence(patch: Partial<ResidencePreferences>) {
  Effect.runFork(saveResidence(patch));
}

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
  const next = preferences ? preferences.shortcut : shellCatalog().residence().shortcut;
  if (next === registeredShortcut) return;
  if (
    !shortcut ||
    typeof shortcut.register !== "function" ||
    typeof shortcut.unregister !== "function"
  ) {
    shellCatalog().setResidence({ shortcut: null });
    if (preferences && next)
      showWarning(m(msg("Global shortcuts are unavailable. Open Quick Composer from the menu.")));
    return;
  }
  const applied = applySummonShortcut({
    previous: registeredShortcut,
    next,
    register: (accelerator, onFire) => shortcut.register(accelerator, onFire),
    unregister: (accelerator) => shortcut.unregister(accelerator),
    onFire: summon,
  });
  registeredShortcut = applied.accelerator;
  shellCatalog().setResidence({ shortcut: applied.accelerator });
  if (applied.status === "conflict") {
    showWarning(
      m(msg("Could not register the summon shortcut. Check whether another app is using it.")),
    );
  }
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
        changeResidence({
          shortcutTarget:
            shellCatalog().residence().shortcutTarget === "main" ? "quick-composer" : "main",
        });
      },
    },
    {
      label: m(msg("Enable Summon Shortcut")),
      type: "checkbox",
      checked: (preferences ?? policy).shortcut !== null,
      click: () => {
        changeResidence({
          shortcut:
            (preferences ?? policy).shortcut === null ? "CommandOrControl+Shift+Space" : null,
        });
      },
    },
    {
      label: m(msg("Hide Quick Composer After Send")),
      type: "checkbox",
      checked: policy.autoHideQuickComposer,
      click: () => {
        changeResidence({
          autoHideQuickComposer: !shellCatalog().residence().autoHideQuickComposer,
        });
      },
    },
    {
      label: m(msg("Minimize to Tray When Closing")),
      type: "checkbox",
      checked: policy.closeToTray,
      click: () => {
        changeResidence({ closeToTray: !shellCatalog().residence().closeToTray });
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
  const trayHostAvailable = hostPlatform !== "linux" || linuxTrayHostProbe();
  try {
    tray = new Electron.Tray(Electron.nativeImage.createFromDataURL(TRAY_ICON));
    tray.setToolTip("Exodus");
    tray.on("click", () => shellHost()?.revealMain());
    shellCatalog().setResidence({ trayReady: trayHostAvailable });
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

export function installDesktopResidence(
  platform?: NodeJS.Platform,
  options?: { readonly linuxTrayHostAvailable?: () => boolean },
): void {
  if (platform !== undefined) hostPlatform = platform;
  if (options?.linuxTrayHostAvailable !== undefined) {
    linuxTrayHostProbe = options.linuxTrayHostAvailable;
  }
  if (installed) {
    syncShortcut();
    if (tray && !tray.isDestroyed()) {
      const trayHostAvailable = hostPlatform !== "linux" || linuxTrayHostProbe();
      shellCatalog().setResidence({ trayReady: trayHostAvailable });
    }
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
