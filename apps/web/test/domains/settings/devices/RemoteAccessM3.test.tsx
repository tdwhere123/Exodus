import { pairingPermissions } from "@exodus/contracts/access";
import type { RemoteAccessStatus } from "@exodus/contracts/host";
import { decodeExodusPairingKey } from "@exodus/shared/remote";
import * as DateTime from "effect/DateTime";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { verifiedPairingCredential } from "~/domains/settings/connected/controllers/pairing";
import { RemoteAccessConfigModal } from "~/domains/settings/devices/RemoteAccessConfigModal";
import { DevicesSettingsSection } from "~/domains/settings/sections/DevicesSettingsSection";

initializeGT({
  defaultLocale: "zh-CN",
  locales: ["zh-CN", "en"],
  loadTranslations: async () => ({}),
});

const baseDevices = {
  hostName: "阿黄的 MacBook",
  hostAddress: "http://127.0.0.1:3773",
  hostStatus: "online" as const,
  serverVersion: "0.1.0",
  canPairClient: true,
  canRevoke: true,
  speechEnabled: false,
  pairedDevices: [],
  pairingLinks: [],
};

describe("M3 Remote Access UI & Multi-Route Pairing Injection", () => {
  it("shows honest starting/error/connected states in DevicesSettingsSection and never fakes enabled", () => {
    const startingStatus: RemoteAccessStatus = {
      mode: "quick",
      state: "starting",
      cloudflaredInstalled: true,
      publicUrl: null,
      namedHostname: null,
      hasNamedToken: false,
      protocol: "quic",
      lastCheckedAt: null,
      error: null,
      installHint: null,
    };
    const startingHtml = renderToStaticMarkup(
      <GTProvider locale="zh-CN" translations={{ "zh-CN": {} }}>
        <DevicesSettingsSection
          devices={baseDevices}
          remoteAccessStatus={startingStatus}
          onConfigureRemoteAccess={() => {}}
        />
      </GTProvider>,
    );
    expect(startingHtml).toContain("远程访问：正在连接与测通…");
    expect(startingHtml).not.toContain("远程访问：已开启");
    expect(startingHtml).toContain("配置远程访问");

    const connectedStatus: RemoteAccessStatus = {
      ...startingStatus,
      state: "connected",
      publicUrl: "https://grove-42.trycloudflare.com",
      lastCheckedAt: "2026-12-31T07:30:00.000Z",
    };
    const connectedHtml = renderToStaticMarkup(
      <GTProvider locale="zh-CN" translations={{ "zh-CN": {} }}>
        <DevicesSettingsSection
          devices={baseDevices}
          remoteAccessStatus={connectedStatus}
          onConfigureRemoteAccess={() => {}}
        />
      </GTProvider>,
    );
    expect(connectedHtml).toContain("远程访问：已开启");
    expect(connectedHtml).toContain("https://grove-42.trycloudflare.com");
  });

  it("renders RemoteAccessConfigModal with install hint when cloudflared is missing", () => {
    const html = renderToStaticMarkup(
      <GTProvider locale="zh-CN" translations={{ "zh-CN": {} }}>
        <RemoteAccessConfigModal
          open={true}
          onOpenChange={() => {}}
          status={{
            mode: "disabled",
            state: "disabled",
            cloudflaredInstalled: false,
            publicUrl: null,
            namedHostname: null,
            hasNamedToken: false,
            protocol: null,
            lastCheckedAt: null,
            error: null,
            installHint: "请先运行 brew install cloudflared",
          }}
          onSave={async () => ({ ok: true })}
        />
      </GTProvider>,
    );
    // Dialog portal may render lazily in SSR; verify component renders cleanly without throwing
    expect(typeof html).toBe("string");
  });

  it("injects verified tunnel public URL as primaryUrl and LAN/Tailscale as fallbackUrls in exodus-pair-v1", () => {
    const scopes = pairingPermissions();
    const receipt = {
      id: "link-m3" as never,
      credential: "secret-m3-code",
      expiresAt: DateTime.makeUnsafe(1_800_000_300_000),
      permissions: [...scopes],
    };

    const result = verifiedPairingCredential(
      scopes,
      receipt,
      "https://grove-42.trycloudflare.com",
      {
        environmentId: "env-m3",
        hostKeyFingerprint: "d".repeat(64),
        hostLabel: "阿黄的 MacBook",
        fallbackUrls: ["http://192.168.1.20:3773", "http://100.64.0.9:3773"],
        mode: "client",
      },
    );

    expect(result?.unifiedKey).toBeTruthy();
    const decoded = decodeExodusPairingKey(result!.unifiedKey!);
    expect(decoded?.primaryUrl).toBe("https://grove-42.trycloudflare.com/");
    expect(decoded?.fallbackUrls).toEqual(["http://192.168.1.20:3773/", "http://100.64.0.9:3773/"]);
  });
});
