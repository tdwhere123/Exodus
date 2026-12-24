import { createBrowserHistory, createHashHistory } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import {
  startAppearanceFontSync,
  TYPOGRAPHY_ADVANCED_STORAGE_KEY,
} from "./appearance/appearanceFonts";
import { startAppearanceRuntime, syncBrowserChromeTheme } from "./appearance/themeRuntime";
import { APP_BASE_NAME, APP_DISPLAY_NAME, APP_STAGE_LABEL } from "./host/branding";
import { resolveServerBackedAppDisplayName } from "./host/branding.logic";
import { installDesktopPasteAsText } from "./host/desktop/desktopPasteAsText";
import { guardDomAgainstPageTranslation } from "./host/desktop/pageTranslationGuard";
import {
  syncDocumentElectronPlatformClasses,
  syncDocumentWindowControlsOverlayClass,
} from "./host/desktop/windowControlsOverlay";
import { startSshPasswordPromptQueue } from "./host/overlays/SshPasswordPromptDialog";
import { readLocalStorageValue, subscribeLocalStorageKey } from "./host/storage/localStorage";
import { isElectron } from "./env";
import { startI18n, subscribeI18n } from "./i18n/runtime";
import { getRouter, type AppRouter } from "./router";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { startHostEnvironmentLookup } from "./environments/primaryEnvironment";
import { primaryServerConfigAtom } from "./environments/server";
import { startBrowserProfileReporting } from "./environments/settings/browserProfileReporter";
import { getClientSettings, subscribeClientSettings } from "./environments/settings/clientSettings";
import { getDesktopBridge, getPlatformTarget } from "./platform/platformBridge";
import { installCapacitorRuntime } from "./platform/capacitorRuntime";

function startDocumentTitle(): void {
  const write = () => {
    const title =
      resolveServerBackedAppDisplayName({
        baseName: APP_BASE_NAME,
        fallbackDisplayName: APP_DISPLAY_NAME,
        fallbackStageLabel: APP_STAGE_LABEL,
        primaryServerVersion:
          appAtomRegistry.get(primaryServerConfigAtom)?.environment.serverVersion ?? null,
      }) || APP_DISPLAY_NAME;
    if (document.title !== title) document.title = title;
  };
  appAtomRegistry.subscribe(primaryServerConfigAtom, write, { immediate: true });
  subscribeI18n(write);
}

/**
 * Each route paints its own surface, which the browser chrome samples once it is on screen.
 * onRendered only fires for a new href; onResolved also covers `router.invalidate()`, which
 * can swap the root between the bare outlet and the shell at the same address.
 */
function startBrowserChromeThemeSync(router: AppRouter): void {
  const resync = () => window.requestAnimationFrame(syncBrowserChromeTheme);
  router.subscribe("onRendered", resync);
  router.subscribe("onResolved", resync);
}

/**
 * Starts every app-lifetime service once, before the first render, and returns the router.
 * They run for the life of the page, so their disposers are dropped here.
 */
export function startAppServices(): AppRouter {
  // Electron loads the app from a file-backed shell, so hash history avoids path resolution issues.
  const router = getRouter(isElectron ? createHashHistory() : createBrowserHistory());

  if (isElectron) {
    syncDocumentElectronPlatformClasses(navigator.platform);
    syncDocumentWindowControlsOverlayClass();
  }

  document.documentElement.dataset.appTarget = getPlatformTarget();
  installCapacitorRuntime();
  installDesktopPasteAsText(getDesktopBridge(), window);
  guardDomAgainstPageTranslation();

  startAppearanceRuntime();
  startAppearanceFontSync({
    getSettings: getClientSettings,
    subscribeSettings: subscribeClientSettings,
    readAdvancedToggle: () =>
      readLocalStorageValue(TYPOGRAPHY_ADVANCED_STORAGE_KEY, false, Schema.Boolean),
    subscribeAdvancedToggle: (listener) =>
      subscribeLocalStorageKey(TYPOGRAPHY_ADVANCED_STORAGE_KEY, listener),
  });
  startI18n();
  startDocumentTitle();
  startHostEnvironmentLookup();
  startBrowserChromeThemeSync(router);
  startBrowserProfileReporting();
  startSshPasswordPromptQueue();

  return router;
}
