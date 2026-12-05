import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({
  screen: {
    getDisplayMatching: () => ({ id: 1 }),
  },
}));

import {
  applySummonShortcut,
  chooseNextSpaceWindow,
  conversationDraftKey,
  createShellCatalog,
  decideLastWindowClose,
  mergeResourceAction,
  offsetSpaceBounds,
  parsePopoutResource,
  popoutShellRequest,
  primaryShellRequest,
  quickComposerShellRequest,
  resourceFromMergeAction,
  shellWindowUrl,
  shellWindowsShareRendererOrigin,
  spaceShellRequest,
  type ShellWindowRecord,
} from "../src/window/DesktopWindowManager.ts";

const space = (
  id: number,
  role: ShellWindowRecord["role"] = "space",
): ShellWindowRecord => ({
  id,
  webContentsId: id + 100,
  role,
  spaceId: role === "space" ? `space-${id}` : null,
  resource: role === "popout" ? "{\"kind\":\"terminal\",\"terminalId\":\"term-1\"}" : null,
  bounds: null,
  displayId: null,
  alwaysOnTop: false,
});

describe("desktop shell windows", () => {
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
    const parsed = parsePopoutResource(
      JSON.stringify({ kind: "terminal", terminalId: "term-1" }),
    );
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const action = mergeResourceAction(parsed.resource);
    assert.equal(resourceFromMergeAction(action), parsed.resource);
    assert.equal(parsePopoutResource(parsed.resource).ok, true);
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
});
