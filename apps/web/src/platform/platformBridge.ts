import type { DesktopBridge } from "@exodus/contracts/host";

import { createDesktopBridgeAdapter, readWindowDesktopBridge } from "./desktopBridgeAdapter";
import type { PlatformBridge, PlatformTarget } from "./types";
import { createWebBridgeAdapter } from "./webBridgeAdapter";
import {
  isCapacitorRuntime,
  isNativeCapacitorRuntime,
  openExternalInCapacitor,
} from "./capacitorRuntime";

const defaultDesktopBridge = createDesktopBridgeAdapter();
const defaultWebBridge = createWebBridgeAdapter("web");
const webMobileBridge = createWebBridgeAdapter("mobile");
// Android Capacitor shell: same mobile target, external links open in the system browser.
const capacitorMobileBridge: PlatformBridge = {
  ...webMobileBridge,
  openExternal: openExternalInCapacitor,
};

function defaultMobileBridge(): PlatformBridge {
  return isNativeCapacitorRuntime() ? capacitorMobileBridge : webMobileBridge;
}

let overrideBridge: PlatformBridge | null = null;

function isMobileBuildTarget(): boolean {
  return import.meta.env.VITE_APP_TARGET === "mobile" || isCapacitorRuntime();
}

export function getPlatformTarget(): PlatformTarget {
  if (overrideBridge !== null) {
    return overrideBridge.target;
  }
  if (readWindowDesktopBridge() !== undefined) {
    return "desktop";
  }
  return isMobileBuildTarget() ? "mobile" : "web";
}

export function getPlatformBridge(): PlatformBridge {
  if (overrideBridge !== null) {
    return overrideBridge;
  }
  if (readWindowDesktopBridge() !== undefined) {
    return defaultDesktopBridge;
  }
  return isMobileBuildTarget() ? defaultMobileBridge() : defaultWebBridge;
}

export function isDesktopPlatform(): boolean {
  return getPlatformBridge().isDesktop;
}

export function isMobilePlatform(): boolean {
  return getPlatformBridge().isMobile;
}

export function getDesktopBridge(): DesktopBridge | undefined {
  return getPlatformBridge().getDesktopBridge();
}

export function setPlatformBridge(bridge: PlatformBridge): void {
  overrideBridge = bridge;
}

export function resetPlatformBridge(): void {
  overrideBridge = null;
}
