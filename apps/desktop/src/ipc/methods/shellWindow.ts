import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import { forgetShellWebContents, shellWebContentsHas } from "../../electron/ElectronWindow.ts";
import { installDesktopResidence } from "../../tray/DesktopResidence.ts";
import {
  parsePopoutResource,
  shellCatalog,
  shellHost,
  shellRecordByWebContents,
} from "../../window/DesktopWindowManager.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const ChromeAction = Schema.Literals([
  "query",
  "minimize",
  "maximize",
  "restore",
  "close",
  "toggleAlwaysOnTop",
  "hide-quick-composer",
  "merge-popout",
  "focus-quick-composer",
]);

const ShellCommand = Schema.Union([
  Schema.Struct({ action: ChromeAction }),
  Schema.Struct({
    action: Schema.Literal("open-popout"),
    resource: Schema.String.check(Schema.isMaxLength(8_000)),
  }),
  Schema.Struct({
    action: Schema.Literal("open-space"),
    spaceId: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))),
  }),
  Schema.Struct({
    action: Schema.Literal("set-residence"),
    closeToTray: Schema.Boolean,
    trayEnabled: Schema.Boolean,
    shortcut: Schema.NullOr(Schema.String.check(Schema.isMaxLength(64))),
    autoHideQuickComposer: Schema.Boolean,
  }),
]);

export function browserWindowForWebContents(
  webContentsId: number | undefined,
): Electron.BrowserWindow | null {
  if (webContentsId === undefined || !shellWebContentsHas(webContentsId)) return null;
  try {
    return (
      Electron.BrowserWindow.getAllWindows().find(
        (window) => !window.isDestroyed() && window.webContents.id === webContentsId,
      ) ?? null
    );
  } catch {
    return null;
  }
}

function windowForSender(senderId: number | undefined): Electron.BrowserWindow | null {
  const registered = browserWindowForWebContents(senderId);
  if (registered) return registered;
  if (senderId === undefined) return null;
  try {
    return (
      Electron.BrowserWindow.getAllWindows().find(
        (candidate) => !candidate.isDestroyed() && candidate.webContents.id === senderId,
      ) ?? null
    );
  } catch {
    return null;
  }
}

function runChromeAction(window: Electron.BrowserWindow, action: string): boolean {
  if (window.isDestroyed()) return false;
  if (action === "minimize") window.minimize();
  else if (action === "maximize") window.maximize();
  else if (action === "restore") {
    if (window.isMinimized()) window.restore();
    else if (window.isMaximized()) window.unmaximize();
  } else if (action === "close") window.close();
  else if (action === "toggleAlwaysOnTop") window.setAlwaysOnTop(!window.isAlwaysOnTop());
  else if (action === "hide-quick-composer") {
    const record = shellRecordByWebContents(window.webContents.id);
    // Host hide recomputes quit. Hiding this BrowserWindow alone leaves no closed event.
    if (record?.role === "quick-composer") shellHost()?.hideQuickComposer();
  } else if (action === "merge-popout") shellHost()?.mergePopout(window.webContents.id);
  else if (action === "focus-quick-composer") shellHost()?.focusQuickComposer();
  return window.isDestroyed() ? false : window.isMaximized();
}

function runShellCommand(
  command: typeof ShellCommand.Type,
  event: Parameters<DesktopIpc.DesktopIpcHandleListener>[0] | undefined,
): boolean {
    const host = shellHost();
    if (command.action === "open-popout") {
      const parsed = parsePopoutResource(command.resource);
      if (!parsed.ok) return false;
      host?.openPopout(parsed.resource);
      return true;
    }
    if (command.action === "open-space") {
      host?.openSpace(command.spaceId ?? "new");
      return true;
    }
    if (command.action === "set-residence") {
      shellCatalog().setResidence({
        closeToTray: command.closeToTray,
        trayEnabled: command.trayEnabled,
        shortcut: command.shortcut,
        autoHideQuickComposer: command.autoHideQuickComposer,
      });
      installDesktopResidence();
      return true;
    }
    if (command.action === "focus-quick-composer") {
      host?.focusQuickComposer();
      return true;
    }
    const senderId = event?.sender.id;
    const window = windowForSender(senderId);
    if (!window) return false;
    if (command.action === "close") forgetShellWebContents(senderId);
    return runChromeAction(window, command.action);
}

export const shellWindowCommand = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.DESKTOP_SHELL_CHANNEL,
  payload: ShellCommand,
  result: Schema.Boolean,
  handler: (command, event) =>
    Effect.sync(() => runShellCommand(command, event)).pipe(
      Effect.withSpan("desktop.ipc.shellWindow.command"),
    ),
});
