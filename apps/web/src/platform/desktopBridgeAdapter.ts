import type {
  DesktopBridge,
  DesktopTheme,
  PickFolderOptions,
  QuitShortcutHintEvent,
  SystemSettingsPane,
} from "@exodus/contracts/host";

import type { PlatformBridge, PlatformCapabilities } from "./types";

/**
 * Dynamically reads the Electron preload bridge from `window`.
 * Kept dynamic so desktop unit/browser tests that install or replace
 * `window.desktopBridge` mocks at runtime continue working without changes.
 */
export function readWindowDesktopBridge(): DesktopBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge;
}

function buildDesktopCapabilities(bridge: DesktopBridge | undefined): PlatformCapabilities {
  const isDesktop = bridge !== undefined;
  return {
    isDesktop,
    isMobile: false,
    isWeb: !isDesktop,
    hasNativeDialogs: isDesktop && typeof bridge.pickFolder === "function",
    hasNativeWindowControls: isDesktop && typeof bridge.windowCommand === "function",
    hasNativeContextMenu: isDesktop && typeof bridge.showContextMenu === "function",
    hasNativeUpdates: isDesktop && typeof bridge.getUpdateState === "function",
    hasSshProvisioning: isDesktop && typeof bridge.ensureSshEnvironment === "function",
    hasAppleSpeech: isDesktop && bridge.appleSpeech !== undefined,
    hasNativePreview: isDesktop && bridge.preview !== undefined,
    hasSystemSettings: isDesktop && typeof bridge.openSystemSettings === "function",
  };
}

export function createDesktopBridgeAdapter(
  readBridge: () => DesktopBridge | undefined = readWindowDesktopBridge,
): PlatformBridge {
  return {
    get target() {
      return readBridge() !== undefined ? "desktop" : "web";
    },
    get isDesktop() {
      return readBridge() !== undefined;
    },
    get isMobile() {
      return false;
    },
    get capabilities() {
      return buildDesktopCapabilities(readBridge());
    },
    getDesktopBridge() {
      return readBridge();
    },
    getClientPlatform() {
      const bridge = readBridge();
      return bridge ? bridge.getClientPlatform() : null;
    },
    getAppBranding() {
      const bridge = readBridge();
      return bridge ? bridge.getAppBranding() : null;
    },
    getLocalEnvironmentEnabled() {
      const bridge = readBridge();
      return bridge ? bridge.getLocalEnvironmentEnabled() : true;
    },
    getLocalEnvironmentBootstraps() {
      const bridge = readBridge();
      return bridge ? bridge.getLocalEnvironmentBootstraps() : [];
    },
    getPreferredSystemLanguages() {
      const bridge = readBridge();
      return bridge?.getPreferredSystemLanguages?.() ?? [];
    },
    getHostEnvironmentId() {
      const bridge = readBridge();
      return bridge?.getHostEnvironmentId?.() ?? Promise.resolve(null);
    },
    async openExternal(url: string) {
      const bridge = readBridge();
      if (!bridge) {
        if (typeof window === "undefined") return false;
        return window.open(url, "_blank", "noopener,noreferrer") !== null;
      }
      return bridge.openExternal(url);
    },
    async openSystemSettings(pane: SystemSettingsPane) {
      const bridge = readBridge();
      if (!bridge) return false;
      return bridge.openSystemSettings(pane);
    },
    async pickFolder(options?: PickFolderOptions) {
      const bridge = readBridge();
      if (!bridge) return null;
      return bridge.pickFolder(options);
    },
    async setTheme(theme: DesktopTheme) {
      const bridge = readBridge();
      if (!bridge || typeof bridge.setTheme !== "function") return;
      await bridge.setTheme(theme);
    },
    onMenuAction(listener: (action: string) => void) {
      const bridge = readBridge();
      return bridge ? bridge.onMenuAction(listener) : () => undefined;
    },
    onQuitShortcut(listener: (hint: QuitShortcutHintEvent) => void) {
      const bridge = readBridge();
      return bridge ? bridge.onQuitShortcut(listener) : () => undefined;
    },
  };
}
