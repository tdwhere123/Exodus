/**
 * Android Capacitor shell integration. PlatformBridge stays the only platform entry:
 * this module is loaded by platformBridge/appInit and never imported by feature code.
 */

interface CapacitorGlobalLike {
  readonly isNativePlatform?: () => boolean;
  readonly getPlatform?: () => string;
}

function readCapacitorGlobal(): CapacitorGlobalLike | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { Capacitor?: CapacitorGlobalLike }).Capacitor;
}

export function isCapacitorRuntime(): boolean {
  return readCapacitorGlobal() !== undefined;
}

/** True only inside the native Android/iOS WebView shell, not when the web runtime shim is present. */
export function isNativeCapacitorRuntime(): boolean {
  const capacitor = readCapacitorGlobal();
  if (capacitor === undefined) return false;
  return typeof capacitor.isNativePlatform === "function" ? capacitor.isNativePlatform() : true;
}

function isExternalWebUrl(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** Opens http(s) links in the system browser instead of navigating the app WebView away. */
export async function openExternalInCapacitor(url: string): Promise<boolean> {
  if (!isExternalWebUrl(url)) return false;
  const { Browser } = await import("@capacitor/browser");
  await Browser.open({ url });
  return true;
}

/** Returns true when the press was consumed by in-app navigation. */
export type BackButtonHandler = () => boolean;

let backButtonHandler: BackButtonHandler | null = null;

export function setBackButtonHandler(handler: BackButtonHandler | null): void {
  backButtonHandler = handler;
}

export function dispatchBackButton(): "handled" | "minimize" {
  return backButtonHandler?.() === true ? "handled" : "minimize";
}

function syncStatusBarStyle(): void {
  const dark = document.documentElement.classList.contains("dark");
  void import("@capacitor/status-bar").then(({ StatusBar, Style }) =>
    // Style.Dark = light text for dark backgrounds.
    StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }).catch(() => undefined),
  );
}

let installed = false;

/**
 * Wires Android system behaviour once at startup: hardware back button, status bar
 * icon contrast following the app theme, and external links leaving the WebView.
 * Safe-area insets need no JS: index.html sets viewport-fit=cover and Capacitor's
 * SystemBars plugin fills env(safe-area-inset-*), which the R10 CSS already reads.
 */
export function installCapacitorRuntime(): void {
  if (installed || !isNativeCapacitorRuntime()) return;
  installed = true;

  void import("@capacitor/app").then(({ App }) =>
    App.addListener("backButton", () => {
      if (dispatchBackButton() === "minimize") {
        void App.minimizeApp();
      }
    }),
  );

  syncStatusBarStyle();
  new MutationObserver(syncStatusBarStyle).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });

  // Anchors and window.open calls that bypass localApi still leave through the system browser.
  const openInSystemBrowser = (url: string | URL | undefined): Window | null => {
    if (url !== undefined) void openExternalInCapacitor(String(url));
    return null;
  };
  window.open = ((url?: string | URL) => openInSystemBrowser(url)) as typeof window.open;
  document.addEventListener(
    "click",
    (event) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      const anchor = event.target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const href = anchor.href;
      if (!isExternalWebUrl(href) || new URL(href).origin === window.location.origin) return;
      event.preventDefault();
      void openExternalInCapacitor(href);
    },
    { capture: true },
  );
}
