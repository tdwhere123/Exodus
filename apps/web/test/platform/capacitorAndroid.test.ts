// @effect-diagnostics nodeBuiltinImport:off - Static guard scans packaging files in Node.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import capacitorConfig from "../../capacitor.config";
import {
  getPlatformBridge,
  getPlatformTarget,
  resetPlatformBridge,
} from "~/platform/platformBridge";
import {
  dispatchBackButton,
  isNativeCapacitorRuntime,
  setBackButtonHandler,
} from "~/platform/capacitorRuntime";
import {
  INITIAL_MOBILE_NAV_STATE,
  mobileNavReducer,
  resolveMobileBackAction,
} from "~/mobile/mobileState";

const WEB_ROOT = NodePath.resolve(import.meta.dirname, "../..");
const ANDROID_ROOT = NodePath.join(WEB_ROOT, "android");

function readWebPackage(): {
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
} {
  return JSON.parse(NodeFS.readFileSync(NodePath.join(WEB_ROOT, "package.json"), "utf8"));
}

describe("Capacitor Android packaging", () => {
  it("points the Capacitor shell at the mobile build output", () => {
    expect(capacitorConfig.webDir).toBe("dist-mobile");
    expect(capacitorConfig.android?.path ?? "android").toBe("android");
    expect(capacitorConfig.server?.url).toBeUndefined();
    expect(readWebPackage().scripts["build:mobile"]).toContain("VITE_APP_TARGET=mobile");
  });

  it("builds and syncs the mobile bundle before assembling the debug APK", () => {
    const scripts = readWebPackage().scripts;
    expect(scripts["cap:sync:android"]).toBe("pnpm build:mobile && cap sync android");
    expect(scripts["cap:apk:debug"]).toBe(
      "pnpm cap:sync:android && cd android && ./gradlew assembleDebug",
    );
  });

  it("ships an Android project under apps/web and no iOS project", () => {
    expect(NodeFS.existsSync(NodePath.join(ANDROID_ROOT, "app/src/main/AndroidManifest.xml"))).toBe(
      true,
    );
    expect(NodeFS.existsSync(NodePath.join(ANDROID_ROOT, "gradlew"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(WEB_ROOT, "ios"))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(WEB_ROOT, "../mobile-cap"))).toBe(false);
    const deps = readWebPackage().dependencies;
    expect(deps["@capacitor/android"]).toBeDefined();
    expect(deps["@capacitor/ios"]).toBeUndefined();
  });

  it("declares network access for self-hosted servers, including plain http on a LAN", () => {
    const manifest = NodeFS.readFileSync(
      NodePath.join(ANDROID_ROOT, "app/src/main/AndroidManifest.xml"),
      "utf8",
    );
    expect(manifest).toContain("android.permission.INTERNET");
    expect(manifest).toContain('android:usesCleartextTraffic="true"');
    expect(capacitorConfig.android?.allowMixedContent).toBe(true);
  });

  it("keeps generated Android web assets and local SDK paths out of git", () => {
    const ignore = NodeFS.readFileSync(NodePath.join(ANDROID_ROOT, ".gitignore"), "utf8");
    expect(ignore).toContain("app/src/main/assets/public");
    expect(ignore).toContain("local.properties");
  });
});

describe("PlatformBridge in the Capacitor runtime", () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    resetPlatformBridge();
    setBackButtonHandler(null);
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function stubWindow(value: Record<string, unknown>) {
    Object.defineProperty(globalThis, "window", {
      value,
      configurable: true,
      writable: true,
    });
  }

  it("selects the mobile target when the Capacitor runtime is present", () => {
    vi.stubEnv("VITE_APP_TARGET", "web");
    stubWindow({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } });

    expect(getPlatformTarget()).toBe("mobile");
    expect(getPlatformBridge().isMobile).toBe(true);
    expect(isNativeCapacitorRuntime()).toBe(true);
  });

  it("keeps the web target in a plain browser", () => {
    vi.stubEnv("VITE_APP_TARGET", "web");
    stubWindow({ open: vi.fn() });

    expect(getPlatformTarget()).toBe("web");
    expect(isNativeCapacitorRuntime()).toBe(false);
  });

  it("opens external links through the system browser inside the native shell", async () => {
    const open = vi.fn(async () => undefined);
    vi.doMock("@capacitor/browser", () => ({ Browser: { open } }));
    const windowOpen = vi.fn(() => ({}) as Window);
    stubWindow({
      Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" },
      open: windowOpen,
    });

    const bridge = getPlatformBridge();
    expect(await bridge.openExternal("https://example.com/docs")).toBe(true);
    expect(open).toHaveBeenCalledWith({ url: "https://example.com/docs" });
    expect(windowOpen).not.toHaveBeenCalled();
    expect(await bridge.openExternal("javascript:alert(1)")).toBe(false);
    vi.doUnmock("@capacitor/browser");
  });

  it("uses window.open for the mobile web/PWA target", async () => {
    vi.stubEnv("VITE_APP_TARGET", "mobile");
    const windowOpen = vi.fn(() => ({}) as Window);
    stubWindow({ open: windowOpen });

    expect(getPlatformTarget()).toBe("mobile");
    expect(await getPlatformBridge().openExternal("https://example.com")).toBe(true);
    expect(windowOpen).toHaveBeenCalledWith("https://example.com", "_blank", "noopener,noreferrer");
  });

  it("reports back presses as minimize only when no handler consumes them", () => {
    expect(dispatchBackButton()).toBe("minimize");
    setBackButtonHandler(() => true);
    expect(dispatchBackButton()).toBe("handled");
    setBackButtonHandler(() => false);
    expect(dispatchBackButton()).toBe("minimize");
  });
});

describe("Android back navigation in the R10 mobile shell", () => {
  it("closes an open overlay before anything else", () => {
    const state = {
      ...INITIAL_MOBILE_NAV_STATE,
      tab: "chat" as const,
      overlay: "model-picker" as const,
    };
    const action = resolveMobileBackAction(state);
    expect(action).toEqual({ type: "close-overlay" });
    expect(mobileNavReducer(state, action!).overlay).toBeNull();
  });

  it("steps settings sub-pages back through the existing close-overlay order", () => {
    const monitoring = { ...INITIAL_MOBILE_NAV_STATE, overlay: "settings-monitoring" as const };
    const afterMonitoring = mobileNavReducer(monitoring, resolveMobileBackAction(monitoring)!);
    expect(afterMonitoring.overlay).toBe("settings-overview");
    const afterOverview = mobileNavReducer(
      afterMonitoring,
      resolveMobileBackAction(afterMonitoring)!,
    );
    expect(afterOverview.overlay).toBe("workspace-menu");
  });

  it("returns from chat or bots to the inbox tab", () => {
    for (const tab of ["chat", "bots"] as const) {
      const state = { ...INITIAL_MOBILE_NAV_STATE, tab };
      const action = resolveMobileBackAction(state);
      expect(action).toEqual({ type: "select-tab", tab: "inbox" });
      expect(mobileNavReducer(state, action!).tab).toBe("inbox");
    }
  });

  it("leaves the root inbox unhandled so the shell can minimize the app", () => {
    expect(resolveMobileBackAction(INITIAL_MOBILE_NAV_STATE)).toBeNull();
  });
});
