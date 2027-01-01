import { encodeExodusPairingKey } from "@exodus/shared/remote";
import { GTProvider, initializeGT } from "gt-react";

initializeGT({
  defaultLocale: "en",
  locales: ["en", "zh"],
  loadTranslations: async () => ({}),
});
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { describeMobilePairingHost, normalizeMobilePairingLink } from "~/mobile/mobilePairing";
import { verifiedPairingCredential } from "~/domains/settings/connected/controllers/pairing";
import { DevicesSettingsSection } from "~/domains/settings/sections/DevicesSettingsSection";
import { buildQrSvgPath, PairingQrCode } from "~/domains/settings/devices/PairingQrCode";
import * as DateTime from "effect/DateTime";
import { pairingPermissions } from "@exodus/contracts/access";
import zh from "~/i18n/translations/zh.json";

describe("M2 PairingQrCode & DevicesSettingsSection & Unified Pairing Key & Mobile Pairing", () => {
  it("renders a real scannable SVG QR code from exodus-pair-v1 key", () => {
    const key = encodeExodusPairingKey({
      v: 1,
      mode: "client",
      envId: "env-qr-test",
      primaryUrl: "http://192.168.1.20:3773",
      fp: "a".repeat(64),
      code: "pair-secret-123",
      label: "阿黄的 MacBook",
    });

    const { size, path } = buildQrSvgPath(key);
    expect(size).toBeGreaterThan(25);
    expect(path.length).toBeGreaterThan(200);

    const html = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <PairingQrCode value={key} />
      </GTProvider>,
    );
    expect(html).toContain("<svg");
    expect(html).toContain('aria-label="Pairing QR code"');
    const translated = renderToStaticMarkup(
      <GTProvider locale="zh" translations={{ zh }}>
        <PairingQrCode value={key} />
      </GTProvider>,
    );
    expect(translated).toContain('aria-label="配对二维码"');
    expect(html).toContain(path);
  });

  it("renders minimal two-layer DevicesSettingsSection with honest remote status and no raw protocol noise", () => {
    const view = (
      <DevicesSettingsSection
        devices={{
          hostName: "阿黄的 MacBook",
          hostAddress: "http://127.0.0.1:3773",
          hostStatus: "online",
          serverVersion: "0.1.0",
          canPairClient: true,
          canRevoke: true,
          speechEnabled: false,
          pairedDevices: [
            {
              id: "sess-phone",
              name: "Pixel 9 Pro",
              platform: "Android",
              lastSeen: "刚刚",
              connected: true,
              current: false,
            },
          ],
          pairingLinks: [],
        }}
        onPairNewClient={() => {}}
        onRevokeDevice={() => {}}
      />
    );
    const html = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        {view}
      </GTProvider>,
    );

    expect(html).toContain("This host");
    expect(html).toContain("Connected devices");
    expect(html).toContain("阿黄的 MacBook");
    expect(html).toContain("Remote access: Off");
    expect(html).toContain("Pixel 9 Pro");
    expect(html).toContain("Add device");
    expect(html).toContain("Remove");
    expect(html).not.toContain("添加设备");
    const translated = renderToStaticMarkup(
      <GTProvider locale="zh" translations={{ zh }}>
        {view}
      </GTProvider>,
    );
    expect(translated).toContain("本机");
    expect(translated).toContain("已连接设备");
    expect(translated).toContain("添加设备");
    expect(translated).toContain("远程访问：未开启");
    expect(translated).toContain("阿黄的 MacBook");
  });

  it("packs unified exodus-pair-v1 key in verifiedPairingCredential for both client and peer modes", () => {
    const scopes = pairingPermissions();
    const receipt = {
      id: "link-1" as never,
      credential: "secret-5min-code",
      expiresAt: DateTime.makeUnsafe(1_800_000_300_000),
      permissions: [...scopes],
    };

    const clientResult = verifiedPairingCredential(scopes, receipt, "https://host.example.com/", {
      environmentId: "env-host-1",
      hostKeyFingerprint: "b".repeat(64),
      hostLabel: "阿黄的 MacBook",
      mode: "client",
    });
    expect(clientResult?.unifiedKey?.startsWith("exodus-pair-v1:")).toBe(true);
    expect(clientResult?.mode).toBe("client");

    const peerResult = verifiedPairingCredential(scopes, receipt, "https://host.example.com/", {
      environmentId: "env-host-1",
      hostKeyFingerprint: "b".repeat(64),
      hostLabel: "阿衡的服务器",
      mode: "peer",
    });
    expect(peerResult?.unifiedKey?.startsWith("exodus-pair-v1:")).toBe(true);
    expect(peerResult?.mode).toBe("peer");
  });

  it("normalizes and describes exodus-pair-v1 keys without leaking raw environmentId or fingerprint", () => {
    const fp = "c".repeat(64);
    const key = encodeExodusPairingKey({
      v: 1,
      mode: "client",
      envId: "env-secret-uuid-999",
      primaryUrl: "https://home.example.com:3773/",
      fallbackUrls: ["http://192.168.1.50:3773"],
      fp,
      code: "once-5min",
      label: "阿黄的 MacBook",
    });

    expect(normalizeMobilePairingLink(`  ${key}  `)).toBe(key);
    expect(normalizeMobilePairingLink("exodus-pair-v1:invalid!!!")).toBeNull();

    const hostLabel = describeMobilePairingHost(key);
    expect(hostLabel).toBe("阿黄的 MacBook（https://home.example.com:3773）");
    expect(hostLabel).not.toContain("env-secret-uuid-999");
    expect(hostLabel).not.toContain(fp);
  });
});
