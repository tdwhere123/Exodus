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
  online: { tone: "healthy", label: <T>Online</T> },
  starting: { tone: "warning", label: <T>Starting</T> },
  offline: { tone: "error", label: <T>Offline</T> },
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
        title: gt("Remote access: On"),
        subtitle: gt("Use {origin} to access this computer remotely.", {
          origin: remoteStatus.publicUrl,
        }),
      };
    }
    if (remoteStatus.state === "starting") {
      return {
        enabled: false,
        title: gt("Remote access: Connecting…"),
        subtitle: gt("Testing public HTTPS connectivity. Access starts after verification."),
      };
    }
    if (remoteStatus.state === "error") {
      return {
        enabled: false,
        title: gt("Remote access: Off"),
        subtitle:
          remoteStatus.error ??
          gt("Could not start the remote tunnel. Check the configuration and try again."),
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
        title: gt("Remote access: On"),
        subtitle: gt("Use {origin} to access this computer remotely.", { origin: url.origin }),
      };
    }
    if (isTailscale) {
      return {
        enabled: true,
        title: gt("Remote access: Tailscale available"),
        subtitle: gt("Connect through {host} from the same Tailscale network.", { host: url.host }),
      };
    }
    if (isLan) {
      return {
        enabled: false,
        title: gt("Remote access: Off"),
        subtitle: gt(
          "Only available on the local network. Enable a public tunnel for remote access.",
        ),
      };
    }
  } catch {
    // Fall through to honest not-enabled state.
  }
  return {
    enabled: false,
    title: gt("Remote access: Off"),
    subtitle: gt("Enable remote access to reach this computer when away."),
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
      <SettingsGroup title={<T>This host</T>}>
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
                <T>Configure remote access</T>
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
                <T>Add device</T>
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
      title={<T>Connected devices</T>}
      action={
        d.pairedDevices && d.pairedDevices.some((c) => !c.current) && p.onRevokeOtherClients ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={d.canRevoke === false}
            onClick={p.onRevokeOtherClients}
          >
            <T>Remove other devices</T>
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
                <T>Device list unavailable</T>
              </span>
              <span data-slot="device-list-sub">
                <T>Check the host connection and your current session permissions.</T>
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
                <T>No connected devices yet</T>
              </span>
              <span data-slot="device-list-sub">
                <T>Select Add device to scan a QR code or copy a pairing key.</T>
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
                    {client.current ? (
                      <>
                        {" "}
                        <T>(current device)</T>
                      </>
                    ) : null}
                  </span>
                  {client.platform ? (
                    <span data-slot="device-list-sub">{client.platform}</span>
                  ) : null}
                </div>
                <span data-slot="device-list-status" data-online={isOnline ? "true" : "false"}>
                  {isOnline ? <span data-slot="device-list-status-dot" aria-hidden="true" /> : null}
                  {isOnline ? <T>Online</T> : client.lastSeen}
                </span>
                {p.onRevokeDevice && !client.current ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={d.canRevoke === false}
                    onClick={() => p.onRevokeDevice?.(client.id)}
                  >
                    <T>Remove</T>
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
