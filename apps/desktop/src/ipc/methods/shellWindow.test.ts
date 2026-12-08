import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";
import type * as Electron from "electron";

const electronWindows = vi.hoisted(() => ({ list: [] as Electron.BrowserWindow[] }));

vi.mock("electron", () => ({
  screen: {
    getDisplayMatching: () => ({ id: 1 }),
  },
  BrowserWindow: {
    getAllWindows: () => electronWindows.list,
  },
}));

import { shellWindowCommand } from "./shellWindow.ts";
import {
  attachLiveShellWindow,
  bindQuickComposerHidden,
  bindShellHost,
  detachLiveShellWindow,
  installShellHost,
  releaseUnattendedQuickComposer,
  shellCatalog,
  shellHost,
} from "../../window/DesktopWindowManager.ts";

describe("shell window hide-quick-composer", () => {
  it.effect("quits from the IPC hide after the last ordinary window closes", () => {
    const previousHost = shellHost();
    const previousResidence = shellCatalog().residence();
    return Effect.gen(function* () {
      const quick = fakeIpcWindow(61);
      const ordinary = fakeIpcWindow(62);
      electronWindows.list = [quick, ordinary];
      attachLiveShellWindow(ordinary, {
        role: "space",
        spaceId: "space-62",
        resource: null,
        alwaysOnTop: false,
      });
      attachLiveShellWindow(quick, {
        role: "quick-composer",
        spaceId: null,
        resource: null,
        alwaysOnTop: true,
      });
      installShellHost({
        openWindow: () => undefined,
        revealMain: () => undefined,
        dispatchMerge: () => undefined,
        setLocalEnvironmentEnabled: () => undefined,
        quit: () => undefined,
      });
      shellCatalog().setResidence({
        trayEnabled: false,
        trayReady: false,
        closeToTray: false,
        shortcut: null,
        autoHideQuickComposer: true,
      });
      bindQuickComposerHidden(() => {
        releaseUnattendedQuickComposer({ platform: "win32", quitting: false });
      });
      quick.show();
      ordinary.show();
      ordinary.close();
      assert.equal(quick.isVisible(), true);
      assert.equal(quick.isDestroyed(), false);

      yield* shellWindowCommand.handler(
        { action: "hide-quick-composer" },
        { sender: { id: quick.webContents.id } },
      );
      assert.equal(quick.isDestroyed(), true);

      quick.revive();
      ordinary.revive();
      quick.show();
      ordinary.show();
      yield* shellWindowCommand.handler(
        { action: "hide-quick-composer" },
        { sender: { id: quick.webContents.id } },
      );
      assert.equal(quick.isVisible(), false);
      assert.equal(quick.isDestroyed(), false);
      assert.equal(
        releaseUnattendedQuickComposer({
          platform: "linux",
          quitting: false,
          closedWindowId: ordinary.id,
        }),
        true,
      );
      assert.equal(quick.isDestroyed(), true);

      quick.revive();
      ordinary.revive();
      quick.show();
      ordinary.show();
      ordinary.close();
      bindQuickComposerHidden(() => {
        releaseUnattendedQuickComposer({ platform: "darwin", quitting: false });
      });
      yield* shellWindowCommand.handler(
        { action: "hide-quick-composer" },
        { sender: { id: quick.webContents.id } },
      );
      assert.equal(quick.isDestroyed(), false);

      shellCatalog().setResidence({ closeToTray: true, trayReady: true, shortcut: null });
      bindQuickComposerHidden(() => {
        releaseUnattendedQuickComposer({ platform: "linux", quitting: false });
      });
      yield* shellWindowCommand.handler(
        { action: "hide-quick-composer" },
        { sender: { id: quick.webContents.id } },
      );
      assert.equal(quick.isDestroyed(), false);

      // A Windows global shortcut does not replace an explicit close-to-tray choice.
      // Linux keeps its existing recoverable shortcut behavior.
      for (const platform of ["win32", "linux"] as const) {
        quick.revive();
        ordinary.revive();
        shellCatalog().setResidence({
          closeToTray: false,
          trayReady: false,
          shortcut: "CommandOrControl+Shift+Space",
        });
        quick.show();
        ordinary.show();
        ordinary.close();
        bindQuickComposerHidden(() => {
          releaseUnattendedQuickComposer({ platform, quitting: false });
        });
        yield* shellWindowCommand.handler(
          { action: "hide-quick-composer" },
          { sender: { id: quick.webContents.id } },
        );
        assert.equal(quick.isVisible(), false);
        assert.equal(quick.isDestroyed(), platform === "win32");
      }
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          resetIpcShell();
          shellCatalog().setResidence(previousResidence);
          if (previousHost) bindShellHost(previousHost);
        }),
      ),
    );
  });
});

function resetIpcShell(): void {
  bindQuickComposerHidden(null);
  electronWindows.list = [];
  detachLiveShellWindow(61);
  detachLiveShellWindow(62);
}

function fakeIpcWindow(id: number): Electron.BrowserWindow & {
  readonly revive: () => void;
} {
  let visible = false;
  let destroyed = false;
  const window = {
    id,
    webContents: { id: id + 100 },
    isDestroyed: () => destroyed,
    isVisible: () => visible && !destroyed,
    isMinimized: () => false,
    isMaximized: () => false,
    isAlwaysOnTop: () => false,
    hide: () => {
      visible = false;
    },
    show: () => {
      visible = true;
    },
    focus: () => undefined,
    close: () => {
      if (destroyed) return;
      destroyed = true;
      visible = false;
    },
    revive: () => {
      destroyed = false;
      visible = false;
    },
  };
  return window as Electron.BrowserWindow & { readonly revive: () => void };
}
