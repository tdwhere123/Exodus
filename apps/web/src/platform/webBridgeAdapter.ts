import type {
  DesktopTheme,
  PickFolderOptions,
  QuitShortcutHintEvent,
  SystemSettingsPane,
} from "@exodus/contracts/host";

import type { PlatformBridge, PlatformCapabilities } from "./types";

function buildWebCapabilities(target: "web" | "mobile"): PlatformCapabilities {
  return {
    isDesktop: false,
    isMobile: target === "mobile",
    isWeb: target === "web",
    hasNativeDialogs: false,
    hasNativeWindowControls: false,
    hasNativeContextMenu: false,
    hasNativeUpdates: false,
    hasSshProvisioning: false,
    hasAppleSpeech: false,
    hasNativePreview: false,
    hasSystemSettings: false,
  };
}

export function createWebBridgeAdapter(target: "web" | "mobile" = "web"): PlatformBridge {
  const capabilities = buildWebCapabilities(target);
  return {
    target,
    isDesktop: false,
    isMobile: target === "mobile",
    capabilities,
    getDesktopBridge() {
      return undefined;
    },
    getClientPlatform() {
      return null;
    },
    getAppBranding() {
      return null;
    },
    getLocalEnvironmentEnabled() {
      return true;
    },
    getLocalEnvironmentBootstraps() {
      return [];
    },
    getPreferredSystemLanguages() {
      if (typeof navigator === "undefined" || !Array.isArray(navigator.languages)) {
        return [];
      }
      return [...navigator.languages];
    },
    getHostEnvironmentId() {
      return Promise.resolve(null);
    },
    async openExternal(url: string) {
      if (typeof window === "undefined") return false;
      return window.open(url, "_blank", "noopener,noreferrer") !== null;
    },
    async openSystemSettings(_pane: SystemSettingsPane) {
      return false;
    },
    async pickFolder(_options?: PickFolderOptions) {
      return null;
    },
    async setTheme(_theme: DesktopTheme) {
      return;
    },
    onMenuAction(_listener: (action: string) => void) {
      return () => undefined;
    },
    onQuitShortcut(_listener: (hint: QuitShortcutHintEvent) => void) {
      return () => undefined;
    },
  };
}
