import { T, useGT, useLocale, Var } from "gt-react";
import type { ReactNode } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { DeviceMobile, HardDrives, Key, Link, Monitor, Plus } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import {
  SettingsDisclosure,
  SettingsGroup,
  SettingsSegmentedRow,
  SettingsSelectRow,
  SettingsSwitchRow,
} from "../fields/SettingsFields";
import { StatusIndicator } from "../providers/ProviderModelsAccordion";
import type { SettingsSurfaceProps } from "../settingsSurfaceProps";
import type { BackgroundActivityProfilePreference, HostConnectionStatus } from "../settingsTypes";
import {
  localWindowsBackendPort,
  WindowsBackendSettingsConnection,
} from "./WindowsBackendSettings";
import "../settings.css";
import "./deviceConnections.css";

function DeviceRow({
  primary,
  icon,
  permissions,
  ...row
}: {
  icon: ReactNode;
  primary?: boolean;
  permissions?: readonly string[] | undefined;
  label: ReactNode;
  description: ReactNode;
  control?: ReactNode;
}) {
  return (
    <div data-slot="device-connection" data-primary={primary}>
      <span aria-hidden="true">{icon}</span>
      <div className="min-w-0">
        <FormRow {...row} />
        {permissions?.length ? <ClientPermissions scopes={permissions} /> : null}
      </div>
    </div>
  );
}

function ClientPermissions({ scopes }: { scopes: readonly string[] }) {
  const gt = useGT();
  return (
    <details className="mt-1 min-w-0 text-(length:--ex-text-caption) text-(--ex-text-muted)">
      <summary className="w-fit cursor-pointer tabular-nums">
        {scopes.length === 1
          ? gt("1 permission")
          : gt("{count} permissions", { count: scopes.length })}
      </summary>
      <ul className="mt-1 flex flex-wrap gap-1">
        {scopes.map((scope) => (
          <li
            key={scope}
            className="rounded-(--ex-radius-row) bg-(--ex-well-bg) px-2 py-0.5 font-mono"
          >
            {scope}
          </li>
        ))}
      </ul>
    </details>
  );
}

const HOST_STATUS: Record<
  HostConnectionStatus,
  { readonly tone: "healthy" | "warning" | "error"; readonly label: ReactNode }
> = {
  online: { tone: "healthy", label: <T>Online</T> },
  starting: { tone: "warning", label: <T>Starting</T> },
  offline: { tone: "error", label: <T>Offline</T> },
};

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
  return (
    <>
      <SettingsGroup title={<T>Primary host</T>}>
        <DeviceRow
          primary
          icon={<HardDrives size={25} />}
          label={d.hostName}
          description={
            <span data-slot="settings-mono-value">
              {d.serverVersion ? `${d.hostAddress} · v${d.serverVersion}` : d.hostAddress}
            </span>
          }
          control={<StatusIndicator tone={hostStatus.tone} label={hostStatus.label} />}
        />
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

      <PairedClients {...p} />
      <PairingCredentials {...p} />
      {p.deviceHostsSlot}
      <WindowsBackendSettingsConnection port={localWindowsBackendPort()} />
    </>
  );
}

function PairedClients(p: DevicesProps) {
  const gt = useGT();
  const d = p.devices;
  return (
    <SettingsGroup
      title={<T>Paired clients</T>}
      description={<T>Paired clients access the primary host. Execution nodes run tools for it.</T>}
      action={
        p.onPairNewClient ? (
          <Button
            size="xs"
            variant="secondary"
            disabled={d.canPairClient === false}
            onClick={p.onPairNewClient}
          >
            <Plus size={13} weight="regular" aria-hidden="true" />
            <T>Pair new client</T>
          </Button>
        ) : undefined
      }
    >
      {d.pairedDevices === null ? (
        <DeviceRow
          icon={<Monitor size={18} />}
          label={<T>Device list unavailable</T>}
          description={
            <T>
              Paired sessions, codes and Connect keys are unknown. Check the host connection and
              access permissions.
            </T>
          }
        />
      ) : d.pairedDevices.length === 0 ? (
        <DeviceRow
          icon={<DeviceMobile size={18} />}
          label={<T>No paired clients</T>}
          description={<T>Connect another browser or mobile device to see it here.</T>}
        />
      ) : (
        d.pairedDevices.map((client) => (
          <DeviceRow
            key={client.id}
            permissions={client.permissions}
            icon={
              /mobile|ios|android|iphone|ipad|tablet/iu.test(client.platform) ? (
                <DeviceMobile size={19} />
              ) : (
                <Monitor size={19} />
              )
            }
            label={
              <span data-slot="device-identity">
                {client.name}
                {client.connected === true ? (
                  <StatusIndicator tone="healthy" label={<T>Online</T>} />
                ) : client.connected === false ? (
                  <span>
                    <T>Disconnected</T>
                  </span>
                ) : null}
              </span>
            }
            description={
              <>
                {[
                  client.platform,
                  client.connected !== true && client.lastSeen,
                  client.expiresAt && gt("Expires {date}", { date: client.expiresAt }),
                ]
                  .filter(Boolean)
                  .join(" · ")}
                {!client.permissions?.length && (
                  <span data-slot="device-permissions">
                    <Key size={12} aria-hidden="true" />
                    {client.permissions === undefined
                      ? gt("Permissions unknown")
                      : gt("No permissions")}
                  </span>
                )}
              </>
            }
            control={
              client.current ? (
                <Badge size="sm" variant="secondary">
                  <T>This device</T>
                </Badge>
              ) : p.onRevokeDevice ? (
                <Button
                  size="xs"
                  variant="ghost-destructive"
                  disabled={d.canRevoke === false}
                  onClick={() => p.onRevokeDevice?.(client.id)}
                >
                  <T>Revoke session</T>
                </Button>
              ) : undefined
            }
          />
        ))
      )}
      {d.pairedDevices?.some((client) => !client.current) && p.onRevokeOtherClients ? (
        <FormRow
          label={<T>Other devices</T>}
          description={<T>Revoke every paired client except this one.</T>}
          control={
            <Button
              size="xs"
              variant="ghost-destructive"
              disabled={d.canRevoke === false}
              onClick={p.onRevokeOtherClients}
            >
              <T>Revoke other devices</T>
            </Button>
          }
        />
      ) : null}
    </SettingsGroup>
  );
}

function PairingCredentials(p: DevicesProps) {
  const gt = useGT();
  const d = p.devices;
  const permissionsLabel = (permissions?: readonly string[]) =>
    permissions === undefined
      ? gt("Permissions unknown")
      : permissions.join(" · ") || gt("No permissions");
  return d.requireConnectDeviceApproval !== undefined ||
    (d.pairedDevices && (d.pairingLinks?.length || p.connectDevices?.length)) ? (
    <SettingsGroup title={<T>Pairing codes and Connect keys</T>}>
      {d.requireConnectDeviceApproval !== undefined ? (
        <SettingsSwitchRow
          label={<T>Require approval for new Connect device keys</T>}
          description={
            <T>
              Only Connect keys need this confirmation. Ordinary pairing codes are preauthorized.
            </T>
          }
          disabled={!p.onToggleConnectDeviceApproval}
          checked={d.requireConnectDeviceApproval}
          onCheckedChange={(next) => p.onToggleConnectDeviceApproval?.(next)}
        />
      ) : null}
      {d.pairedDevices &&
        d.pairingLinks?.map((link) => (
          <DeviceRow
            icon={<Link size={18} />}
            key={link.id}
            label={
              link.connectRequest ? (
                <T>Connect request awaiting approval</T>
              ) : (
                <T>Preauthorized pairing code</T>
              )
            }
            description={[
              link.label,
              permissionsLabel(link.permissions),
              gt("Expires {date}", { date: link.expiresAt }),
            ]
              .filter(Boolean)
              .join(" · ")}
            control={
              p.onRevokePairingLink ? (
                <Button
                  size="xs"
                  variant="ghost-destructive"
                  disabled={d.canRevoke === false}
                  onClick={() => p.onRevokePairingLink?.(link.id)}
                >
                  {link.connectRequest ? <T>Deny request</T> : <T>Revoke code</T>}
                </Button>
              ) : undefined
            }
          />
        ))}
      {d.pairedDevices &&
        p.connectDevices?.map((dev) => (
          <DeviceRow
            icon={<Key size={18} />}
            key={dev.id}
            label={dev.label}
            description={<T>Trusted Connect device key</T>}
            control={
              p.onRevokeConnectDevice ? (
                <Button
                  size="xs"
                  variant="ghost-destructive"
                  disabled={d.canRevoke === false}
                  onClick={() => p.onRevokeConnectDevice?.(dev.id)}
                >
                  <T>Revoke key</T>
                </Button>
              ) : undefined
            }
          />
        ))}
    </SettingsGroup>
  ) : null;
}
