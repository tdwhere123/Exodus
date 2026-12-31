// @effect-diagnostics nodeBuiltinImport:off - Static guard scans mobile sources in Node.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import {
  describeMobilePairingHost,
  normalizeMobilePairingLink,
  readMobilePairingDeepLink,
} from "~/mobile/mobilePairing";

const MOBILE_ROOT = NodePath.resolve(import.meta.dirname, "../../src/mobile");

function pairingAppLink(pairingUrl: string): string {
  return `exodus://pair?${new URLSearchParams([["pairingUrl", pairingUrl]])}`;
}

describe("Pairing deep links in the packaged Android shell", () => {
  it("returns the link to show for exodus://pair deep links and ignores other links", () => {
    const link = pairingAppLink("http://192.168.1.20:3773/pair#token=abc");
    expect(readMobilePairingDeepLink(link)).toBe(link);
    expect(readMobilePairingDeepLink("exodus://new")).toBeNull();
    expect(readMobilePairingDeepLink("https://example.com/pair")).toBeNull();
  });

  it("shows the backend host origin so the user can confirm it before connecting", () => {
    expect(
      describeMobilePairingHost(pairingAppLink("http://192.168.1.20:3773/pair#token=abc")),
    ).toBe("http://192.168.1.20:3773");
    expect(describeMobilePairingHost("https://host.example.ts.net/pair#token=abc")).toBe(
      "https://host.example.ts.net",
    );
    expect(describeMobilePairingHost("not a link")).toBeNull();
    expect(normalizeMobilePairingLink("exodus://pair")).toBeNull();
  });

  it("does not pair when a deep link arrives; the mobile shell only opens the pairing screen", () => {
    const workspace = NodeFS.readFileSync(
      NodePath.join(MOBILE_ROOT, "MobileAppWorkspace.tsx"),
      "utf8",
    );
    const start = workspace.indexOf("const showPairingLink = useEffectEvent((url: string) => {");
    expect(start).toBeGreaterThan(-1);
    const handler = workspace.slice(start, workspace.indexOf("});", start));
    expect(handler).toContain("readMobilePairingDeepLink(url)");
    expect(handler).toContain("setNativePairingLink(link)");
    expect(workspace).toContain(
      'if (!showOnboarding) dispatch({ type: "open-overlay", overlay: "settings-connection" })',
    );
    expect(handler).not.toMatch(/pairWithLink|connectPairing|pairFromAppLink/);

    const pairing = NodeFS.readFileSync(NodePath.join(MOBILE_ROOT, "mobilePairing.ts"), "utf8");
    const deepLinkReader = pairing.slice(
      pairing.indexOf("export function readMobilePairingDeepLink"),
      pairing.indexOf("export function describeMobilePairingHost"),
    );
    expect(deepLinkReader).not.toContain("connectPairing");
  });
});

describe("R10 mobile slots", () => {
  function collectFiles(dir: string): string[] {
    return NodeFS.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) return collectFiles(full);
      return /\.tsx?$/.test(entry.name) ? [full] : [];
    });
  }

  it("defines every data-mobile-slot used by mobile sources in mobileR10.css", () => {
    const css = NodeFS.readFileSync(NodePath.join(MOBILE_ROOT, "mobileR10.css"), "utf8");
    const defined = new Set(
      [...css.matchAll(/\[data-mobile-slot="([^"]+)"\]/g)].map((match) => match[1]),
    );
    expect(defined.size).toBeGreaterThan(20);

    const missing: string[] = [];
    let used = 0;
    for (const file of collectFiles(MOBILE_ROOT)) {
      const source = NodeFS.readFileSync(file, "utf8");
      for (const match of source.matchAll(/data-mobile-slot=(?:"([^"]+)"|\{\s*"([^"]+)"\s*\})/g)) {
        used += 1;
        const slot = match[1] ?? match[2]!;
        if (!defined.has(slot)) missing.push(`${NodePath.relative(MOBILE_ROOT, file)}: ${slot}`);
      }
    }
    expect(used).toBeGreaterThan(50);
    expect(missing).toEqual([]);
  });
});
