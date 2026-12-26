// @effect-diagnostics nodeBuiltinImport:off - Static guard scans packaging files in Node.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { isHostedStaticApp } from "~/host/hostedPairing";
import { normalizeMobilePairingLink } from "~/mobile/mobilePairing";
import { selectMobileEnvironmentId } from "~/mobile/mobileState";

const WEB_ROOT = NodePath.resolve(import.meta.dirname, "../..");
const ANDROID_ROOT = NodePath.join(WEB_ROOT, "android");
const RES_ROOT = NodePath.join(ANDROID_ROOT, "app/src/main/res");

describe("Capacitor Android branding", () => {
  it("uses launcher icons and splash screens generated from the Exodus dev icon", () => {
    const result = NodeChildProcess.spawnSync(
      process.execPath,
      [NodePath.join(WEB_ROOT, "scripts/capacitor-android-icons.mts"), "--check"],
      { encoding: "utf8" },
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("uses the Grove warm paper colour behind the adaptive icon", () => {
    const colors = NodeFS.readFileSync(
      NodePath.join(RES_ROOT, "values/ic_launcher_background.xml"),
      "utf8",
    );
    expect(colors).toContain("#F6F8F5");
    expect(NodeFS.existsSync(NodePath.join(RES_ROOT, "drawable/ic_launcher_background.xml"))).toBe(
      false,
    );
    expect(NodeFS.existsSync(NodePath.join(RES_ROOT, "drawable-v24"))).toBe(false);
  });

  it("drops the Capacitor template example tests", () => {
    expect(NodeFS.existsSync(NodePath.join(ANDROID_ROOT, "app/src/test"))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(ANDROID_ROOT, "app/src/androidTest"))).toBe(false);
  });

  it("uses the com.exodus.exodus application id everywhere the Android package is declared", () => {
    const javaRoot = NodePath.join(ANDROID_ROOT, "app/src/main/java");
    const read = (...parts: string[]) => NodeFS.readFileSync(NodePath.join(...parts), "utf8");
    expect(read(WEB_ROOT, "capacitor.config.ts")).toContain('appId: "com.exodus.exodus"');
    const gradle = read(ANDROID_ROOT, "app/build.gradle");
    expect(gradle).toContain('namespace = "com.exodus.exodus"');
    expect(gradle).toContain('applicationId "com.exodus.exodus"');
    expect(read(javaRoot, "com/exodus/exodus/MainActivity.java")).toMatch(
      /^package com\.exodus\.exodus;/,
    );
    expect(NodeFS.existsSync(NodePath.join(javaRoot, "dev"))).toBe(false);
    const strings = read(RES_ROOT, "values/strings.xml");
    expect(strings).toContain('<string name="package_name">com.exodus.exodus</string>');
    expect(strings).toContain('<string name="custom_url_scheme">com.exodus.exodus</string>');
  });

  it("registers the existing exodus://pair deep link", () => {
    const manifest = NodeFS.readFileSync(
      NodePath.join(ANDROID_ROOT, "app/src/main/AndroidManifest.xml"),
      "utf8",
    );
    expect(manifest).toContain('android:scheme="exodus" android:host="pair"');
    expect(manifest).toContain("android.intent.category.BROWSABLE");
  });
});

describe("Packaged Android shell connection", () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  });

  function stubWindow(value: Record<string, unknown>) {
    Object.defineProperty(globalThis, "window", { value, configurable: true, writable: true });
  }

  it("treats the native Capacitor runtime as a hosted-static client", () => {
    stubWindow({
      location: { href: "https://localhost/" },
      Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" },
    });
    expect(isHostedStaticApp()).toBe(true);
  });

  it("keeps a plain browser on https://localhost as a same-origin client", () => {
    stubWindow({ location: { href: "https://localhost/" } });
    expect(isHostedStaticApp()).toBe(false);
  });

  it("unwraps exodus://pair links and accepts http(s) pairing URLs", () => {
    const pairingUrl = "http://192.168.1.20:3773/pair#token=abc";
    const appLink = `exodus://pair?${new URLSearchParams([["pairingUrl", pairingUrl]])}`;
    expect(normalizeMobilePairingLink(appLink)).toBe(pairingUrl);
    expect(normalizeMobilePairingLink(`  ${pairingUrl}  `)).toBe(pairingUrl);
    expect(normalizeMobilePairingLink("exodus://pair")).toBeNull();
    expect(normalizeMobilePairingLink("not a link")).toBeNull();
    expect(normalizeMobilePairingLink("javascript:alert(1)")).toBeNull();
  });

  it("shows the primary environment when the host has one", () => {
    expect(
      selectMobileEnvironmentId({
        primaryEnvironmentId: "primary",
        savedEnvironments: [{ environmentId: "saved", connected: true }],
      }),
    ).toBe("primary");
  });

  it("shows a saved paired environment when there is no primary", () => {
    expect(
      selectMobileEnvironmentId({
        primaryEnvironmentId: null,
        savedEnvironments: [
          { environmentId: "b-offline", connected: false },
          { environmentId: "c-online", connected: true },
          { environmentId: "a-online", connected: true },
        ],
      }),
    ).toBe("a-online");
    expect(
      selectMobileEnvironmentId({
        primaryEnvironmentId: null,
        savedEnvironments: [{ environmentId: "only", connected: false }],
      }),
    ).toBe("only");
    expect(
      selectMobileEnvironmentId({ primaryEnvironmentId: null, savedEnvironments: [] }),
    ).toBeNull();
  });

  it("retains the chosen host through disconnect and removal instead of selecting an online peer", () => {
    const savedEnvironments = [
      { environmentId: "original", connected: false },
      { environmentId: "another", connected: true },
    ];
    expect(
      selectMobileEnvironmentId({
        primaryEnvironmentId: null,
        selectedEnvironmentId: "original",
        savedEnvironments,
      }),
    ).toBe("original");
    expect(
      selectMobileEnvironmentId({
        primaryEnvironmentId: null,
        selectedEnvironmentId: "original",
        savedEnvironments: savedEnvironments.slice(1),
      }),
    ).toBe("original");
    expect(
      selectMobileEnvironmentId({
        primaryEnvironmentId: null,
        savedEnvironments: [
          { environmentId: "a-offline", connected: false },
          { environmentId: "b-online", connected: true },
        ],
      }),
    ).toBe("a-offline");
  });
});
