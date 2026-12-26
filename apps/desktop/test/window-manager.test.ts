import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({
  screen: {
    getDisplayMatching: () => ({ id: 1 }),
  },
}));

import type * as Electron from "electron";

import {
  applySummonShortcut,
  attachLiveShellWindow,
  bindQuickComposerHidden,
  bindShellHost,
  chooseNextSpaceWindow,
  conversationDraftKey,
  createShellCatalog,
  decideLastWindowClose,
  DEFAULT_RESIDENCE,
  detachLiveShellWindow,
  hiddenQuickComposerShouldClose,
  installShellHost,
  mergeResourceAction,
  offsetSpaceBounds,
  parsePopoutResource,
  popoutShellRequest,
  primaryShellRequest,
  quickComposerShellRequest,
  releaseUnattendedQuickComposer,
  resolveSecondaryWindowBounds,
  resourceFromMergeAction,
  shellCatalog,
  shellHost,
  shellWindowHoldsProcess,
  shellWindowUrl,
  shellWindowsShareRendererOrigin,
  spaceShellRequest,
  summonShortcutEnabled,
  type ShellWindowPresence,
  type ShellWindowRecord,
} from "../src/window/DesktopWindowManager.ts";

const space = (id: number, role: ShellWindowRecord["role"] = "space"): ShellWindowRecord => ({
  id,
  webContentsId: id + 100,
  role,
  spaceId: role === "space" ? `space-${id}` : null,
  resource: role === "popout" ? '{"kind":"terminal","terminalId":"term-1"}' : null,
  bounds: null,
  displayId: null,
  alwaysOnTop: false,
});

describe("desktop shell windows", () => {
  it("restores each secondary role on a connected display and centers it after removal", () => {
    const displays = [{ x: -1280, y: 0, width: 1280, height: 960 }];
    const saved = { x: -970, y: 60, width: 480, height: 320 };
    const request = quickComposerShellRequest();
    assert.deepEqual(
      resolveSecondaryWindowBounds(request, { "quick-composer": saved }, displays),
      saved,
    );
    assert.deepEqual(resolveSecondaryWindowBounds(request, { "quick-composer": saved }, []), {
      width: 480,
      height: 320,
      center: true,
    });
    assert.deepEqual(
      resolveSecondaryWindowBounds(popoutShellRequest("{}"), { "quick-composer": saved }, displays),
      {
        width: 960,
        height: 720,
        center: true,
      },
    );
  });

  it("retains the popout until the main workspace acknowledges opening its exact resource", () => {
    const previous = shellHost();
    const main = fakeShellWindow(71);
    const popout = fakeShellWindow(72);
    const other = fakeShellWindow(73);
    const resource = JSON.stringify({ kind: "terminal", terminalId: "term-1" });
    const dispatchMerge = vi.fn();
    attachLiveShellWindow(main, space(main.id));
    attachLiveShellWindow(other, space(other.id));
    attachLiveShellWindow(popout, space(popout.id, "popout"));
    try {
      installShellHost({
        openWindow: vi.fn(),
        revealMain: vi.fn(),
        quit: vi.fn(),
        setLocalEnvironmentEnabled: vi.fn(),
        dispatchMerge,
      });
      const host = shellHost()!;
      assert.isTrue(host.mergePopout(popout.webContents.id));
      assert.equal(dispatchMerge.mock.calls[0]?.[0], mergeResourceAction(resource));
      assert.isFalse(popout.isDestroyed());
      assert.isFalse(host.acceptMerge(other.webContents.id, resource));
      assert.isFalse(host.acceptMerge(main.webContents.id, "{}"));
      assert.isTrue(host.replayMerges(main.webContents.id));
      assert.equal(dispatchMerge.mock.calls.length, 2);
      assert.isTrue(host.acceptMerge(main.webContents.id, resource));
      assert.isTrue(popout.isDestroyed());
      assert.isFalse(host.acceptMerge(main.webContents.id, resource));
    } finally {
      for (const window of [main, popout, other]) detachLiveShellWindow(window.id);
      if (previous) bindShellHost(previous);
    }
  });
  it("remembers bounds and focuses another space window", () => {
    const catalog = createShellCatalog();
    catalog.open(space(1));
    catalog.open(space(2));
    catalog.rememberBounds(2, { x: 40, y: 80, width: 960, height: 720 }, 4);
    assert.equal(catalog.focusedId(), 2);
    assert.equal(catalog.record(2)?.displayId, 4);
    assert.deepEqual(catalog.record(2)?.bounds, { x: 40, y: 80, width: 960, height: 720 });
    catalog.focus(1);
    assert.equal(catalog.close(1)?.id, 1);
    assert.equal(catalog.focusedId(), 2);
    catalog.open(space(3, "popout"));
    assert.equal(catalog.focusedId(), 3);
    assert.equal(catalog.close(2)?.id, 2);
    assert.equal(catalog.focusedId(), 3);
    assert.equal(catalog.close(3)?.id, 3);
    assert.equal(catalog.focusedId(), null);
    assert.equal(chooseNextSpaceWindow(catalog.records(), 3), null);
    assert.deepEqual(offsetSpaceBounds({ x: 1, y: 2, width: 3, height: 4 }, 2), {
      x: 57,
      y: 58,
      width: 3,
      height: 4,
    });
  });

  it("refuses a device popout and round-trips a merge action", () => {
    const device = parsePopoutResource(
      JSON.stringify({ kind: "device", hostId: "host", deviceId: "phone" }),
    );
    assert.deepEqual(device, { ok: false, reason: "device" });
    assert.deepEqual(parsePopoutResource("{"), { ok: false, reason: "invalid" });
    const parsed = parsePopoutResource(JSON.stringify({ kind: "terminal", terminalId: "term-1" }));
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const action = mergeResourceAction(parsed.resource);
    assert.equal(resourceFromMergeAction(action), parsed.resource);
    assert.equal(parsePopoutResource(parsed.resource).ok, true);
  });

  it("defaults to exiting Windows and Linux even with a tray unless the user opted in, while macOS stays resident", () => {
    for (const platform of ["win32", "linux"] as const) {
      const catalog = createShellCatalog(platform);
      const decide = () =>
        decideLastWindowClose({ platform, quitting: false, ...catalog.residence() });
      assert.equal(catalog.residence().closeToTray, false);
      catalog.setResidence({ trayReady: true });
      assert.equal(decide(), "quit");
      catalog.setResidence({ closeToTray: true });
      assert.equal(decide(), "reside");
      catalog.setResidence({ trayReady: false });
      assert.equal(decide(), "quit");
    }

    const macCatalog = createShellCatalog("darwin");
    assert.equal(
      decideLastWindowClose({ platform: "darwin", quitting: false, ...macCatalog.residence() }),
      "stay",
    );
  });

  it("keeps the server running when the tray is ready and quits otherwise", () => {
    assert.equal(
      decideLastWindowClose({
        platform: "linux",
        quitting: false,
        closeToTray: true,
        trayReady: false,
      }),
      "quit",
    );
    assert.equal(
      decideLastWindowClose({
        platform: "win32",
        quitting: false,
        closeToTray: true,
        trayReady: true,
      }),
      "reside",
    );
    assert.equal(
      decideLastWindowClose({
        platform: "linux",
        quitting: false,
        closeToTray: false,
        trayReady: true,
      }),
      "quit",
    );
    assert.equal(
      decideLastWindowClose({
        platform: "darwin",
        quitting: false,
        closeToTray: false,
        trayReady: false,
      }),
      "stay",
    );
    assert.equal(
      decideLastWindowClose({
        platform: "linux",
        quitting: true,
        closeToTray: true,
        trayReady: true,
      }),
      "stay",
    );
  });

  it("degrades a conflicting or missing summon shortcut without throwing", () => {
    const disabled = applySummonShortcut({
      previous: "CommandOrControl+Shift+Space",
      next: null,
      register: () => true,
      unregister: () => undefined,
      onFire: () => undefined,
    });
    assert.deepEqual(disabled, { accelerator: null, status: "disabled" });
    const conflict = applySummonShortcut({
      previous: null,
      next: "CommandOrControl+Shift+Space",
      register: () => false,
      unregister: () => undefined,
      onFire: () => undefined,
    });
    assert.deepEqual(conflict, { accelerator: null, status: "conflict" });
    const thrown = applySummonShortcut({
      previous: null,
      next: "CommandOrControl+Shift+Space",
      register: () => {
        throw new Error("wayland");
      },
      unregister: () => undefined,
      onFire: () => undefined,
    });
    assert.deepEqual(thrown, { accelerator: null, status: "conflict" });
    let fired = false;
    const registered = applySummonShortcut({
      previous: null,
      next: "CommandOrControl+Shift+Space",
      register: (_accelerator, onFire) => {
        onFire();
        return true;
      },
      unregister: () => undefined,
      onFire: () => {
        fired = true;
      },
    });
    assert.equal(fired, true);
    assert.deepEqual(registered, {
      accelerator: "CommandOrControl+Shift+Space",
      status: "registered",
    });

    // Replacing an active shortcut rolls back to the previous shortcut on conflict, error, or invalid length.
    const active = new Set<string>(["CommandOrControl+Shift+Space"]);
    const conflictRollback = applySummonShortcut({
      previous: "CommandOrControl+Shift+Space",
      next: "CommandOrControl+Alt+Taken",
      register: (accelerator) => {
        if (accelerator === "CommandOrControl+Alt+Taken") return false;
        active.add(accelerator);
        return true;
      },
      unregister: (accelerator) => {
        active.delete(accelerator);
      },
      onFire: () => undefined,
    });
    assert.deepEqual(conflictRollback, {
      accelerator: "CommandOrControl+Shift+Space",
      status: "conflict",
    });
    assert.isTrue(active.has("CommandOrControl+Shift+Space"));

    const thrownRollback = applySummonShortcut({
      previous: "CommandOrControl+Shift+Space",
      next: "Invalid++Shortcut",
      register: (accelerator) => {
        if (accelerator === "Invalid++Shortcut") throw new Error("invalid accelerator");
        active.add(accelerator);
        return true;
      },
      unregister: (accelerator) => {
        active.delete(accelerator);
      },
      onFire: () => undefined,
    });
    assert.deepEqual(thrownRollback, {
      accelerator: "CommandOrControl+Shift+Space",
      status: "conflict",
    });
    assert.isTrue(active.has("CommandOrControl+Shift+Space"));

    let unregisteredOnOverlong = false;
    const overlongRollback = applySummonShortcut({
      previous: "CommandOrControl+Shift+Space",
      next: "A".repeat(65),
      register: () => true,
      unregister: () => {
        unregisteredOnOverlong = true;
      },
      onFire: () => undefined,
    });
    assert.deepEqual(overlongRollback, {
      accelerator: "CommandOrControl+Shift+Space",
      status: "conflict",
    });
    assert.equal(unregisteredOnOverlong, false);

    const unrecoverableRollback = applySummonShortcut({
      previous: "CommandOrControl+Shift+Space",
      next: "CommandOrControl+Alt+Taken",
      register: () => false,
      unregister: () => undefined,
      onFire: () => undefined,
    });
    assert.deepEqual(unrecoverableRollback, {
      accelerator: null,
      status: "conflict",
    });
  });

  it("keeps extra windows on the main renderer origin and drafts on the conversation", () => {
    const applicationUrl = "exodus://app/index.html";
    assert.equal(shellWindowUrl(applicationUrl, primaryShellRequest), applicationUrl);
    const spaceUrl = shellWindowUrl(applicationUrl, spaceShellRequest("new", null));
    const popoutUrl = shellWindowUrl(
      applicationUrl,
      popoutShellRequest(JSON.stringify({ kind: "terminal", terminalId: "term-1" })),
    );
    const composerUrl = shellWindowUrl(applicationUrl, quickComposerShellRequest());
    assert.equal(spaceUrl.includes("windowMode=space"), true);
    assert.equal(spaceUrl.includes("spaceId=new"), true);
    assert.equal(popoutUrl.includes("windowMode=popout"), true);
    assert.equal(composerUrl.includes("windowMode=quick-composer"), true);
    assert.equal(shellWindowsShareRendererOrigin(applicationUrl, spaceUrl), true);
    assert.equal(shellWindowsShareRendererOrigin(applicationUrl, popoutUrl), true);
    assert.equal(shellWindowsShareRendererOrigin(applicationUrl, composerUrl), true);
    assert.equal(conversationDraftKey("conversation-1"), "conversation:conversation-1");
    assert.equal(conversationDraftKey("conversation-1").includes("window"), false);
  });

  it("closes a dismissed quick composer after the last ordinary window when tray and shortcut are off", () => {
    const previousHost = shellHost();
    const quick = fakeShellWindow(41);
    const spaceWindow = fakeShellWindow(42);
    const minimized = fakeShellWindow(43);
    attachLiveShellWindow(spaceWindow, {
      role: "space",
      spaceId: "space-42",
      resource: null,
      alwaysOnTop: false,
    });
    attachLiveShellWindow(quick, {
      role: "quick-composer",
      spaceId: null,
      resource: null,
      alwaysOnTop: true,
    });
    try {
      shellCatalog().setResidence({
        trayEnabled: false,
        trayReady: false,
        closeToTray: false,
        shortcut: null,
        autoHideQuickComposer: true,
      });
      installShellHost({
        openWindow: () => undefined,
        revealMain: () => undefined,
        dispatchMerge: () => undefined,
        setLocalEnvironmentEnabled: () => undefined,
        quit: () => undefined,
      });
      shellHost()?.focusQuickComposer();
      assert.equal(quick.isVisible(), true);
      shellHost()?.hideQuickComposer();
      assert.equal(quick.isVisible(), false);
      assert.equal(quick.isDestroyed(), false);

      const decision = decideLastWindowClose({
        platform: "win32",
        quitting: false,
        closeToTray: false,
        trayReady: false,
      });
      assert.equal(decision, "quit");
      assert.equal(
        releaseUnattendedQuickComposer({
          platform: "linux",
          quitting: false,
          closedWindowId: spaceWindow.id,
        }),
        true,
      );
      assert.equal(quick.isDestroyed(), true);
      assert.equal(summonShortcutEnabled(null), false);
      assert.equal(shellWindowHoldsProcess(presence("quick-composer", { visible: true })), true);
      assert.equal(
        shellWindowHoldsProcess(presence("space", { visible: false, minimized: true })),
        true,
      );

      quick.revive();
      attachLiveShellWindow(minimized, {
        role: "space",
        spaceId: "space-43",
        resource: null,
        alwaysOnTop: false,
      });
      minimized.minimize();
      assert.equal(
        releaseUnattendedQuickComposer({
          platform: "win32",
          quitting: false,
          closedWindowId: spaceWindow.id,
        }),
        false,
      );
      assert.equal(quick.isDestroyed(), false);
    } finally {
      if (previousHost) bindShellHost(previousHost);
      resetShellCatalog();
    }
  });

  it("keeps a hidden quick composer when darwin, the tray, or the summon shortcut can recover it", () => {
    const hidden = presence("quick-composer", { visible: false });
    const closedSpace = presence("space", { destroyed: true });
    const base = {
      quitting: false,
      closeToTray: false,
      trayReady: false,
      shortcut: null,
      windows: [hidden, closedSpace],
    };
    assert.equal(hiddenQuickComposerShouldClose({ ...base, platform: "darwin" }), false);
    assert.equal(
      decideLastWindowClose({
        platform: "darwin",
        quitting: false,
        closeToTray: false,
        trayReady: false,
      }),
      "stay",
    );
    assert.equal(
      hiddenQuickComposerShouldClose({
        ...base,
        platform: "linux",
        closeToTray: true,
        trayReady: true,
      }),
      false,
    );
    assert.equal(
      decideLastWindowClose({
        platform: "linux",
        quitting: false,
        closeToTray: true,
        trayReady: true,
      }),
      "reside",
    );
    assert.equal(
      hiddenQuickComposerShouldClose({
        ...base,
        platform: "win32",
        shortcut: "CommandOrControl+Shift+Space",
      }),
      true,
    );
    assert.equal(
      hiddenQuickComposerShouldClose({
        ...base,
        platform: "linux",
        shortcut: "CommandOrControl+Shift+Space",
      }),
      false,
    );
    assert.equal(
      hiddenQuickComposerShouldClose({
        ...base,
        platform: "linux",
        windows: [hidden, presence("space", { visible: true })],
      }),
      false,
    );
    assert.equal(hiddenQuickComposerShouldClose({ ...base, platform: "win32" }), true);
    assert.equal(hiddenQuickComposerShouldClose({ ...base, platform: "linux" }), true);
  });

  it("recomputes quit when quick input hides after the last ordinary window closes", () => {
    const previousHost = shellHost();
    const quick = fakeShellWindow(51);
    const spaceWindow = fakeShellWindow(52);
    attachLiveShellWindow(spaceWindow, {
      role: "space",
      spaceId: "space-52",
      resource: null,
      alwaysOnTop: false,
    });
    attachLiveShellWindow(quick, {
      role: "quick-composer",
      spaceId: null,
      resource: null,
      alwaysOnTop: true,
    });
    try {
      installShellHost({
        openWindow: () => undefined,
        revealMain: () => undefined,
        dispatchMerge: () => undefined,
        setLocalEnvironmentEnabled: () => undefined,
        quit: () => undefined,
      });
      bindQuickComposerHidden(() => {
        releaseUnattendedQuickComposer({ platform: "win32", quitting: false });
      });
      shellCatalog().setResidence({
        trayEnabled: false,
        trayReady: false,
        closeToTray: false,
        shortcut: null,
        autoHideQuickComposer: true,
      });
      shellHost()?.focusQuickComposer();
      spaceWindow.show();
      spaceWindow.close();
      assert.equal(quick.isVisible(), true);
      assert.equal(quick.isDestroyed(), false);
      shellHost()?.hideQuickComposer();
      assert.equal(quick.isDestroyed(), true);

      quick.revive();
      spaceWindow.revive();
      bindQuickComposerHidden(() => {
        releaseUnattendedQuickComposer({ platform: "darwin", quitting: false });
      });
      shellHost()?.focusQuickComposer();
      spaceWindow.show();
      spaceWindow.close();
      shellHost()?.hideQuickComposer();
      assert.equal(quick.isVisible(), false);
      assert.equal(quick.isDestroyed(), false);

      quick.revive();
      spaceWindow.revive();
      shellCatalog().setResidence({ closeToTray: true, trayReady: true, shortcut: null });
      bindQuickComposerHidden(() => {
        releaseUnattendedQuickComposer({ platform: "linux", quitting: false });
      });
      shellHost()?.focusQuickComposer();
      spaceWindow.close();
      shellHost()?.hideQuickComposer();
      assert.equal(quick.isDestroyed(), false);

      quick.revive();
      spaceWindow.revive();
      shellCatalog().setResidence({
        closeToTray: false,
        trayReady: false,
        shortcut: "CommandOrControl+Shift+Space",
      });
      bindQuickComposerHidden(() => {
        releaseUnattendedQuickComposer({ platform: "linux", quitting: false });
      });
      shellHost()?.focusQuickComposer();
      spaceWindow.close();
      shellHost()?.hideQuickComposer();
      assert.equal(quick.isDestroyed(), false);
    } finally {
      bindQuickComposerHidden(null);
      if (previousHost) bindShellHost(previousHost);
      resetShellCatalog();
    }
  });
});

function presence(
  role: ShellWindowPresence["role"],
  patch: Partial<Omit<ShellWindowPresence, "role">> = {},
): ShellWindowPresence {
  return {
    role,
    destroyed: false,
    visible: false,
    minimized: false,
    ...patch,
  };
}

function resetShellCatalog(): void {
  bindQuickComposerHidden(null);
  for (const record of shellCatalog().records()) {
    detachLiveShellWindow(record.id);
  }
  shellCatalog().setResidence({ ...DEFAULT_RESIDENCE });
}

function fakeShellWindow(id: number): Electron.BrowserWindow & {
  readonly revive: () => void;
  readonly minimize: () => void;
} {
  let visible = false;
  let destroyed = false;
  let minimized = false;
  const listeners = new Map<string, Array<() => void>>();
  const window = {
    id,
    webContents: { id: id + 100 },
    isDestroyed: () => destroyed,
    isVisible: () => visible && !destroyed,
    isMinimized: () => minimized,
    hide: () => {
      visible = false;
    },
    show: () => {
      visible = true;
      minimized = false;
    },
    focus: () => undefined,
    restore: () => {
      minimized = false;
      visible = true;
    },
    close: () => {
      if (destroyed) return;
      destroyed = true;
      visible = false;
      for (const listener of listeners.get("closed") ?? []) listener();
    },
    on: (event: string, listener: () => void) => {
      const current = listeners.get(event) ?? [];
      current.push(listener);
      listeners.set(event, current);
      return window;
    },
    revive: () => {
      destroyed = false;
      visible = false;
      minimized = false;
    },
    minimize: () => {
      minimized = true;
      visible = false;
    },
  };
  return window as Electron.BrowserWindow & {
    readonly revive: () => void;
    readonly minimize: () => void;
  };
}
