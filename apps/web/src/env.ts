import { isDesktopPlatform } from "./platform/platformBridge";
// Preload installs desktopBridge before web code runs, so module-load detection is reliable.
export const isElectron = isDesktopPlatform();
