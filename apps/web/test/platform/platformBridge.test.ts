// @effect-diagnostics nodeBuiltinImport:off - Static guard scans source files in Node.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { DesktopBridge } from "@exodus/contracts/host";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createDesktopBridgeAdapter } from "~/platform/desktopBridgeAdapter";
import {
  getDesktopBridge,
  getPlatformBridge,
  getPlatformTarget,
  isDesktopPlatform,
  isMobilePlatform,
  resetPlatformBridge,
  setPlatformBridge,
} from "~/platform/platformBridge";
import { createWebBridgeAdapter } from "~/platform/webBridgeAdapter";

function createMockDesktopBridge(overrides: Partial<DesktopBridge> = {}): DesktopBridge {
  return {
    getAppBranding: vi.fn(() => null),
    getClientPlatform: vi.fn(() => "darwin"),
    getLocalEnvironmentEnabled: vi.fn(() => true),
    getLocalEnvironmentBootstraps: vi.fn(() => []),
    getPreferredSystemLanguages: vi.fn(() => ["en-US"]),
    getHostEnvironmentId: vi.fn(async () => null),
    openExternal: vi.fn(async () => true),
    openSystemSettings: vi.fn(async () => true),
    pickFolder: vi.fn(async () => "/tmp/project"),
    setTheme: vi.fn(async () => {}),
    onMenuAction: vi.fn(() => () => {}),
    onQuitShortcut: vi.fn(() => () => {}),
    ...overrides,
  } as unknown as DesktopBridge;
}

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
    const full = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe("PlatformBridge", () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    resetPlatformBridge();
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
      Reflect.deleteProperty(window, "desktopBridge");
    }
    vi.restoreAllMocks();
  });

  it("defaults to web adapter when window.desktopBridge is absent", async () => {
    const openSpy = vi.fn(() => ({}) as Window);
    Object.defineProperty(globalThis, "window", {
      value: { open: openSpy },
      configurable: true,
      writable: true,
    });

    expect(getPlatformTarget()).toBe("web");
    expect(isDesktopPlatform()).toBe(false);
    expect(isMobilePlatform()).toBe(false);
    expect(getDesktopBridge()).toBeUndefined();

    const bridge = getPlatformBridge();
    expect(bridge.capabilities.isWeb).toBe(true);
    expect(bridge.capabilities.hasNativeDialogs).toBe(false);
    expect(await bridge.pickFolder()).toBeNull();
    expect(await bridge.openSystemSettings("full-disk-access")).toBe(false);
    expect(await bridge.getHostEnvironmentId()).toBeNull();
    expect(bridge.getLocalEnvironmentBootstraps()).toEqual([]);
    expect(bridge.getLocalEnvironmentEnabled()).toBe(true);
    expect(bridge.getAppBranding()).toBeNull();
    expect(bridge.getClientPlatform()).toBeNull();
    expect(await bridge.openExternal("https://example.com")).toBe(true);
    expect(openSpy).toHaveBeenCalledWith("https://example.com", "_blank", "noopener,noreferrer");

    const unsubMenu = bridge.onMenuAction(() => {});
    const unsubQuit = bridge.onQuitShortcut(() => {});
    expect(() => unsubMenu()).not.toThrow();
    expect(() => unsubQuit()).not.toThrow();
  });

  it("dynamically detects window.desktopBridge and forwards calls", async () => {
    const mockDesktop = createMockDesktopBridge();
    Object.defineProperty(globalThis, "window", {
      value: { desktopBridge: mockDesktop },
      configurable: true,
      writable: true,
    });

    expect(getPlatformTarget()).toBe("desktop");
    expect(isDesktopPlatform()).toBe(true);
    expect(isMobilePlatform()).toBe(false);
    expect(getDesktopBridge()).toBe(mockDesktop);

    const bridge = getPlatformBridge();
    expect(bridge.capabilities.isDesktop).toBe(true);
    expect(bridge.capabilities.hasNativeDialogs).toBe(true);
    expect(bridge.getClientPlatform()).toBe("darwin");
    expect(await bridge.pickFolder()).toBe("/tmp/project");
    expect(await bridge.openExternal("https://exodus.dev")).toBe(true);
    expect(await bridge.openSystemSettings("full-disk-access")).toBe(true);
    await bridge.setTheme("dark");

    expect(mockDesktop.pickFolder).toHaveBeenCalledTimes(1);
    expect(mockDesktop.openExternal).toHaveBeenCalledWith("https://exodus.dev");
    expect(mockDesktop.openSystemSettings).toHaveBeenCalledWith("full-disk-access");
    expect(mockDesktop.setTheme).toHaveBeenCalledWith("dark");

    // Removing window.desktopBridge dynamically switches back to web without reset
    Reflect.deleteProperty(window, "desktopBridge");
    expect(getPlatformTarget()).toBe("web");
    expect(isDesktopPlatform()).toBe(false);
    expect(getDesktopBridge()).toBeUndefined();
  });

  it("supports setPlatformBridge and resetPlatformBridge overrides", () => {
    const mobileAdapter = createWebBridgeAdapter("mobile");
    setPlatformBridge(mobileAdapter);

    expect(getPlatformTarget()).toBe("mobile");
    expect(isMobilePlatform()).toBe(true);
    expect(isDesktopPlatform()).toBe(false);
    expect(getPlatformBridge()).toBe(mobileAdapter);

    resetPlatformBridge();
    expect(getPlatformTarget()).toBe("web");
    expect(isMobilePlatform()).toBe(false);
  });

  it("desktopBridgeAdapter handles missing bridge safely", async () => {
    const adapter = createDesktopBridgeAdapter(() => undefined);
    expect(adapter.isDesktop).toBe(false);
    expect(adapter.target).toBe("web");
    expect(adapter.getDesktopBridge()).toBeUndefined();
    expect(await adapter.pickFolder()).toBeNull();
    expect(await adapter.openSystemSettings("full-disk-access")).toBe(false);
    expect(adapter.getLocalEnvironmentBootstraps()).toEqual([]);
    expect(adapter.getLocalEnvironmentEnabled()).toBe(true);
    await expect(adapter.setTheme("light")).resolves.toBeUndefined();
  });

  it("guards apps/web/src against direct window.desktopBridge regressions", () => {
    const webSrcDir = NodePath.resolve(import.meta.dirname, "../../src");
    const allowedFile = NodePath.resolve(webSrcDir, "platform/desktopBridgeAdapter.ts");
    const violations: string[] = [];

    for (const filePath of collectSourceFiles(webSrcDir)) {
      if (filePath === allowedFile) continue;
      const content = NodeFS.readFileSync(filePath, "utf8");
      if (/\bwindow\.desktopBridge\b/.test(content)) {
        violations.push(NodePath.relative(webSrcDir, filePath));
      }
    }

    expect(violations).toEqual([]);
  });
});
