import { T, useGT, useLocale, Var } from "gt-react";
import type { ReactNode } from "react";

import { DeviceMobile, HardDrives, Monitor, Plus } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import {
  SettingsDisclosure,
  SettingsGroup,
  SettingsSegmentedRow,
  SettingsSelectRow,
} from "../fields/SettingsFields";
import { StatusIndicator } from "../providers/ProviderModelsAccordion";
import type { RemoteAccessStatus } from "@exodus/contracts/host";
import type { SettingsSurfaceProps } from "../settingsSurfaceProps";
import type { BackgroundActivityProfilePreference, HostConnectionStatus } from "../settingsTypes";
import {
  localWindowsBackendPort,
  WindowsBackendSettingsConnection,
} from "./WindowsBackendSettings";
import "../settings.css";
import "./deviceConnections.css";

const HOST_STATUS: Record<
  HostConnectionStatus,
  { readonly tone: "healthy" | "warning" | "error"; readonly label: ReactNode }
> = {
  online: { tone: "healthy", label: <T>在线</T> },
  starting: { tone: "warning", label: <T>启动中</T> },
  offline: { tone: "error", label: <T>离线</T> },
};

function resolveRemoteAccessDisplay(
  hostAddress: string,
  remoteStatus: RemoteAccessStatus | null | undefined,
  gt: ReturnType<typeof useGT>,
): {
  readonly enabled: boolean;
  readonly title: string;
  readonly subtitle: string;
} {
  if (remoteStatus) {
    if (remoteStatus.state === "connected" && remoteStatus.publicUrl) {
      return {
        enabled: true,
        title: gt("远程访问：已开启"),
        subtitle: gt("当前可通过 {origin} 远程访问这台电脑", { origin: remoteStatus.publicUrl }),
      };
    }
    if (remoteStatus.state === "starting") {
      return {
        enabled: false,
        title: gt("远程访问：正在连接与测通…"),
        subtitle: gt("正在验证公网 HTTPS 连通性，测通后自动生效"),
      };
    }
    if (remoteStatus.state === "error") {
      return {
        enabled: false,
        title: gt("远程访问：未开启"),
        subtitle: remoteStatus.error ?? gt("远程隧道启动失败，请检查配置后重试"),
      };
    }
  }
  return classifyRemoteAccessStatus(hostAddress, gt);
}

function classifyRemoteAccessStatus(
  hostAddress: string,
  gt: ReturnType<typeof useGT>,
): {
  readonly enabled: boolean;
  readonly title: string;
  readonly subtitle: string;
} {
  const trimmed = hostAddress.trim();
  try {
    const url = new URL(trimmed);
    const host = url.hostname.toLowerCase();
    const isLoopback =
      host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
    const isLan =
      /^192\.168\./.test(host) ||
      /^10\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith(".local");
    const isTailscale =
      host.endsWith(".ts.net") || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host);

    if (url.protocol === "https:" && !isLoopback && !isLan) {
      return {
        enabled: true,
        title: gt("远程访问：已开启"),
        subtitle: gt("当前可通过 {origin} 远程访问这台电脑", { origin: url.origin }),
      };
    }
    if (isTailscale) {
      return {
        enabled: true,
        title: gt("远程访问：Tailscale 网络可用"),
        subtitle: gt("当前在同一 Tailscale 网络内可通过 {host} 连接", { host: url.host }),
      };
    }
    if (isLan) {
      return {
        enabled: false,
        title: gt("远程访问：未开启"),
        subtitle: gt("当前仅局域网内可连；开启公网隧道后，外出时也能连接这台电脑"),
      };
    }
  } catch {
    // Fall through to honest not-enabled state.
  }
  return {
    enabled: false,
    title: gt("远程访问：未开启"),
    subtitle: gt("开启后，外出时也能连接这台电脑"),
  };
}

function GitFetchPreference({
  cadence,
  onChange,
}: {
  readonly cadence: { readonly intervalMs: number; readonly presetMs: number };
  readonly onChange: SettingsSurfaceProps["onChangeAutomaticGitFetch"];
}) {
  const gt = useGT();
  const locale = useLocale();
  const { intervalMs, presetMs } = cadence;
  const format = (ms: number) => {
    if (ms === 0) return gt("Off");
    const minutes = ms % 60000 === 0;
    return new Intl.NumberFormat(locale, {
      style: "unit",
      unit: minutes ? "minute" : "second",
      unitDisplay: "short",
    }).format(ms / (minutes ? 60000 : 1000));
  };
  const intervals = new Set([0, 15000, 30000, 60000, 300000, 900000, 3600000, intervalMs]);
  intervals.delete(presetMs);
  return (
    <SettingsSelectRow
      label={<T>Automatic Git fetch</T>}
      ariaLabel={gt("Automatic Git fetch")}
      description={
        <T>
          Check for remote changes without merging. A custom interval stays in effect when the
          profile changes.
        </T>
      }
      value={intervalMs === presetMs ? "profile" : String(intervalMs)}
      disabled={!onChange}
      options={[
        {
          value: "profile",
          label: (
            <T>
              Use profile (<Var>{format(presetMs)}</Var>)
            </T>
          ),
        },
        ...Array.from(intervals)
          .sort((a, b) => a - b)
          .map((ms) => ({ value: String(ms), label: format(ms) })),
      ]}
      onValueChange={(value) => onChange?.(value === "profile" ? presetMs : Number(value))}
    />
  );
}

type DevicesProps = Pick<
  SettingsSurfaceProps,
  | "devices"
  | "deviceHostsSlot"
  | "remoteAccessStatus"
  | "onConfigureRemoteAccess"
  | "onPairNewClient"
  | "onRevokeDevice"
  | "onRevokePairingLink"
  | "onRevokeOtherClients"
  | "connectDevices"
  | "onRevokeConnectDevice"
  | "onToggleConnectDeviceApproval"
  | "onChangeBackgroundActivityProfile"
  | "onChangeAutomaticGitFetch"
>;

export function DevicesSettingsSection(p: DevicesProps) {
  const gt = useGT();
  const d = p.devices;
  const hostStatus = HOST_STATUS[d.hostStatus];
  const remoteAccess = resolveRemoteAccessDisplay(d.hostAddress, p.remoteAccessStatus, gt);

  return (
    <>
      {/* Layer 1: 本机 */}
      <SettingsGroup title={<T>本机</T>}>
        <div data-slot="device-host-card">
          <div data-slot="device-host-head">
            <span data-slot="device-host-icon" aria-hidden="true">
              <HardDrives size={20} />
            </span>
            <span data-slot="device-host-name">{d.hostName}</span>
            <div className="ms-auto">
              <StatusIndicator tone={hostStatus.tone} label={hostStatus.label} />
            </div>
          </div>

          <div data-slot="device-remote-row">
            <div className="min-w-0">
              <div data-slot="device-remote-title">{remoteAccess.title}</div>
              <div data-slot="device-remote-sub">{remoteAccess.subtitle}</div>
            </div>
            {p.onConfigureRemoteAccess ? (
              <Button size="xs" variant="secondary" onClick={p.onConfigureRemoteAccess}>
                <T>配置远程访问</T>
              </Button>
            ) : null}
          </div>

          {p.onPairNewClient ? (
            <div data-slot="device-host-actions">
              <Button
                size="sm"
                variant="default"
                disabled={d.canPairClient === false}
                onClick={p.onPairNewClient}
              >
                <Plus size={14} weight="regular" aria-hidden="true" />
                <T>添加设备</T>
              </Button>
            </div>
          ) : null}
        </div>

        {d.backgroundActivityProfile !== undefined || d.gitFetch ? (
          <SettingsDisclosure summary={<T>Power and background work</T>}>
            {d.backgroundActivityProfile !== undefined ? (
              <SettingsSegmentedRow<BackgroundActivityProfilePreference>
                label={<T>Background activity</T>}
                ariaLabel={gt("Background activity")}
                description={
                  <T>
                    Sets the default Git fetch interval and when background activity pauses to save
                    power.
                  </T>
                }
                optimistic={false}
                disabled={!p.onChangeBackgroundActivityProfile}
                items={[
                  ["balanced", <T key="balanced">Balanced</T>],
                  ["performance", <T key="performance">Performance</T>],
                  ["battery-saver", <T key="battery-saver">Battery saver</T>],
                ]}
                value={d.backgroundActivityProfile}
                onValueChange={(profile) => p.onChangeBackgroundActivityProfile?.(profile)}
              />
            ) : null}
            {d.gitFetch ? (
              <GitFetchPreference cadence={d.gitFetch} onChange={p.onChangeAutomaticGitFetch} />
            ) : null}
          </SettingsDisclosure>
        ) : null}
      </SettingsGroup>

      {/* Layer 2: 已连接设备 */}
      <ConnectedDevicesList {...p} />

      {p.deviceHostsSlot}
      <WindowsBackendSettingsConnection port={localWindowsBackendPort()} />
    </>
  );
}

function ConnectedDevicesList(p: DevicesProps) {
  const d = p.devices;
  return (
    <SettingsGroup
      title={<T>已连接设备</T>}
      action={
        d.pairedDevices && d.pairedDevices.some((c) => !c.current) && p.onRevokeOtherClients ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={d.canRevoke === false}
            onClick={p.onRevokeOtherClients}
          >
            <T>移除其他设备</T>
          </Button>
        ) : undefined
      }
    >
      <div data-slot="device-list-card">
        {d.pairedDevices === null ? (
          <div data-slot="device-list-row">
            <span data-slot="device-list-icon" aria-hidden="true">
              <Monitor size={18} />
            </span>
            <div data-slot="device-list-text">
              <span data-slot="device-list-name">
                <T>设备列表暂不可用</T>
              </span>
              <span data-slot="device-list-sub">
                <T>请检查本机连接状态与当前会话权限。</T>
              </span>
            </div>
          </div>
        ) : d.pairedDevices.length === 0 ? (
          <div data-slot="device-list-row">
            <span data-slot="device-list-icon" aria-hidden="true">
              <DeviceMobile size={18} />
            </span>
            <div data-slot="device-list-text">
              <span data-slot="device-list-name">
                <T>还没有已连接的设备</T>
              </span>
              <span data-slot="device-list-sub">
                <T>点击上方「添加设备」扫码或复制密钥即可连接。</T>
              </span>
            </div>
          </div>
        ) : (
          d.pairedDevices.map((client) => {
            const isMobile = /mobile|ios|android|iphone|ipad|tablet/iu.test(client.platform);
            const isOnline = client.connected === true;
            return (
              <div key={client.id} data-slot="device-list-row">
                <span data-slot="device-list-icon" aria-hidden="true">
                  {isMobile ? <DeviceMobile size={18} /> : <Monitor size={18} />}
                </span>
                <div data-slot="device-list-text">
                  <span data-slot="device-list-name">
                    {client.name}
                    {client.current ? <T>（当前设备）</T> : null}
                  </span>
                  {client.platform ? (
                    <span data-slot="device-list-sub">{client.platform}</span>
                  ) : null}
                </div>
                <span data-slot="device-list-status" data-online={isOnline ? "true" : "false"}>
                  {isOnline ? <span data-slot="device-list-status-dot" aria-hidden="true" /> : null}
                  {isOnline ? <T>在线</T> : client.lastSeen}
                </span>
                {p.onRevokeDevice && !client.current ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={d.canRevoke === false}
                    onClick={() => p.onRevokeDevice?.(client.id)}
                  >
                    <T>移除</T>
                  </Button>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </SettingsGroup>
  );
}
